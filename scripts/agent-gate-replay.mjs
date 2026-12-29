/**
 * Офлайн-реплей recall событийного gate обзоров (канон §4.3; LLM не используется).
 *
 * Сверяет решение gate (`auditEventGate` / `rsaGate`) с независимым эталоном изменений поддерева
 * (`collectNodeChangeMarkers`: широкий скан файлов + журнал изменений данных/классов ядра + WAL БД).
 * Для каждого узла из `agent_audit_state` / `agent_rsa_state` печатает: пропустил бы gate узел,
 * сколько изменений видит эталон, были ли ошибочные пропуски и recall.
 *
 *   node scripts/agent-gate-replay.mjs [--json]
 */
import '../sources/reactor.js';
import { $server } from '../sources/server/server.js';
import { indexDb, closeIndexDb } from '../sources/host/index-db.js';
import { closeDataDb } from '../sources/data/db.js';
import * as LINKS from '../sources/server/access/links.js';
import { replayAuditGate, resolveAuditConfig } from '../sources/modules/agent/node-rules.js';
import { replayRsaGate } from '../sources/modules/agent/rsa.js';

const wantJson = process.argv.includes('--json');

async function resolveNode(path) {
    const WORK = globalThis.WORK;
    if (path === '/')
        return WORK;
    const raw = await WORK?.get_item?.(path).catch(() => null);
    return Array.isArray(raw) ? (raw.at(-1) || null) : raw;
}

globalThis.WORK = new $server();
await globalThis.WORK.init;
LINKS.reset();

const d = await indexDb();
const auditRows = d?.prepare('SELECT node_path FROM agent_audit_state').all() || [];
const rsaRows = d?.prepare('SELECT node_path FROM agent_rsa_state').all() || [];
const now = Date.now();
const results = [];

for (const row of auditRows) {
    const node = await resolveNode(row.node_path);
    if (!node) {
        results.push({ kind: 'audit', nodePath: row.node_path, skipped: null, recall: 1, missed: [], error: 'узел не найден в дереве' });
        continue;
    }
    const prev = d.prepare('SELECT * FROM agent_audit_state WHERE node_path = ?').get(row.node_path);
    const cfg = await resolveAuditConfig(node);
    const r = await replayAuditGate(node, prev, cfg, now).catch(e => ({ error: String(e?.message || e), missed: [], recall: 1 }));
    results.push({ kind: 'audit', nodePath: row.node_path, ...r });
}

for (const row of rsaRows) {
    const node = await resolveNode(row.node_path);
    if (!node) {
        results.push({ kind: 'rsa', nodePath: row.node_path, skipped: null, recall: 1, missed: [], error: 'узел не найден в дереве' });
        continue;
    }
    const prev = d.prepare('SELECT * FROM agent_rsa_state WHERE node_path = ?').get(row.node_path);
    const r = await replayRsaGate(node, prev, now).catch(e => ({ error: String(e?.message || e), missed: [], recall: 1 }));
    results.push({ kind: 'rsa', nodePath: row.node_path, ...r });
}

const missed = results.filter(r => (r.missed?.length || 0) > 0).length;
const summary = {
    total: results.length,
    audit: auditRows.length,
    rsa: rsaRows.length,
    skipped: results.filter(r => r.skipped === true).length,
    missed,
    recall: results.length ? Number(((results.length - missed) / results.length).toFixed(4)) : 1,
};

if (wantJson) {
    console.log(JSON.stringify({ summary, results }, null, 2));
}
else {
    console.log(`Recall-реплей событийного gate: узлов ${summary.total} (аудит ${summary.audit}, RSA ${summary.rsa}), пропущено gate ${summary.skipped}, ошибочных пропусков ${summary.missed}, recall ${summary.recall}`);
    for (const r of results) {
        const verdict = r.error ? 'ошибка: ' + r.error : (r.skipped ? 'скип' : 'прогон');
        const detail = r.error ? '' : ` (${r.reason || ''}${r.truthCount ? ', эталон изменений: ' + r.truthCount : ''}${r.missed?.length ? ', MISSED: ' + r.missed.join(', ') : ''})`;
        console.log(`  ${r.kind === 'rsa' ? 'RSA  ' : 'AUDIT'} ${r.nodePath} — ${verdict}${detail}`);
    }
}

try { closeDataDb(); } catch { /* ignore */ }
try { closeIndexDb(); } catch { /* ignore */ }
process.exit(missed > 0 ? 1 : 0);
