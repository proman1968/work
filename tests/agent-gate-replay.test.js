/**
 * Офлайн-реплей recall событийного gate + журнал изменений данных/классов в ядре + хэш состояния.
 * Покрывает: nodeStateHash (файлы любых расширений, глубина, WAL БД), change_journal (tx/recordChange,
 * kinds data/classes, journal:false), источник events.changes в collectNodeEventMarkers,
 * аудит/реплей recall (auditEventGate, replayAuditGate, replayAuditGates, rsaGate/replayRsaGate).
 */
import '../sources/reactor.js';
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { tx, dataDb, recordChange, countChangesSince, closeBaseDb, closeDataDb } from '../sources/data/db.js';
import { indexDb, closeIndexDb } from '../sources/host/index-db.js';
import {
    nodeStateHash, auditEventGate, collectNodeEventMarkers, collectNodeChangeMarkers,
    replayAuditGate, replayAuditGates,
} from '../sources/modules/agent/node-rules.js';
import { rsaGate, replayRsaGate, resetRsaStateForTests } from '../sources/modules/agent/rsa.js';

describe('Событийный gate: журнал изменений и офлайн-реплей recall', () => {
    let tmp, prevCwd, prevWork;
    const nodePath = '/PROJECTS/Org';

    before(async () => {
        prevCwd = process.cwd();
        prevWork = globalThis.WORK;
        const tempRoot = path.join(process.env.TEMP || os.tmpdir(), 'opencode');
        await fsp.mkdir(tempRoot, { recursive: true });
        tmp = await fsp.mkdtemp(path.join(tempRoot, 'gate-replay-'));
        await fsp.mkdir(path.join(tmp, 'PROJECTS/Org/$project'), { recursive: true });
        process.chdir(tmp);
        globalThis.WORK = {
            id: 'WORK',
            path: '/',
            bosses: [{ id: 'BOSS000000000001' }],
            items: [],
            $users: { get_item: async () => ({ id: 'BOSS000000000001' }) },
        };
    });

    after(async () => {
        try { closeDataDb(); } catch { /* ignore */ }
        try { closeBaseDb(nodePath, tmp); } catch { /* ignore */ }
        try { closeBaseDb('', tmp); } catch { /* ignore */ }
        try { closeIndexDb(); } catch { /* ignore */ }
        globalThis.WORK = prevWork;
        process.chdir(prevCwd);
        await fsp.rm(tmp, { recursive: true, force: true }).catch(() => {});
    });

    beforeEach(async () => {
        const d = await indexDb();
        if (d) {
            d.prepare('DELETE FROM agent_audit_state').run();
            d.prepare('DELETE FROM agent_rsa_state').run();
        }
        try { await resetRsaStateForTests(); } catch { /* ignore */ }
    });

    function projectNode() {
        const metaDir = path.join(tmp, 'PROJECTS/Org/$project');
        return {
            id: 'Org',
            path: nodePath,
            label: 'Орг',
            DATA: { label: 'Орг', isProject: true },
            bosses: [{ id: 'BOSS000000000001' }],
            meta_folder: {
                dir: metaDir,
                real_dir: metaDir,
                get_item: () => null,
            },
            async save_file(params) {
                const full = this.path + '/' + params.filename;
                return { path: full, logFullPath: full };
            },
        };
    }

    it('nodeStateHash ловит изменения файлов любых расширений (csv/eml) и вложенных папок глубже 5 уровней', async () => {
        const node = projectNode();
        const dir = node.meta_folder.dir;
        await fsp.mkdir(path.join(dir, 'a/b/c/d/e/f/g/h'), { recursive: true });
        const h0 = await nodeStateHash(node);
        await fsp.writeFile(path.join(dir, 'a/b/c/d/e/f/g/h/deep.csv'), 'a,b\n1,2\n', 'utf-8');
        const h1 = await nodeStateHash(node);
        assert.notEqual(h1, h0, 'изменение csv на глубине 8 меняет хэш (без ограничения глубины)');
        await fsp.writeFile(path.join(dir, 'mail.eml'), 'Subject: test\n\nbody', 'utf-8');
        const h2 = await nodeStateHash(node);
        assert.notEqual(h2, h1, 'изменение .eml меняет хэш');
    });

    it('журнал изменений: tx пишет kind=data, recordChange — classes, journal:false не пишет', async () => {
        const db = await dataDb(nodePath, tmp);
        const t0 = Date.now() - 5;
        // запись данных через tx — журналируется автоматически
        tx(db, () => {
            db.prepare('INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run('gate-test', '1');
        });
        assert.ok(countChangesSince(db, nodePath, t0) >= 1, 'tx верхнего уровня записан в change_journal');
        const rows = db.prepare("SELECT kind, path FROM change_journal WHERE at > ? ORDER BY seq").all(t0);
        assert.ok(rows.some(r => r.kind === 'data' && r.path === nodePath), 'kind=data и путь базы');

        // изменение классов — отдельный вид
        recordChange(db, { kind: 'classes', detail: 'changed=2' });
        const cls = db.prepare("SELECT kind, detail FROM change_journal WHERE kind = 'classes' ORDER BY seq DESC LIMIT 1").get();
        assert.equal(cls?.detail, 'changed=2');

        // журнал можно отключить (синхронизация кэша классов пишет свой вид)
        const before = countChangesSince(db, nodePath, 0);
        tx(db, () => db.prepare('UPDATE settings SET value = ? WHERE key = ?').run('2', 'gate-test'), { journal: false });
        assert.equal(countChangesSince(db, nodePath, 0), before, 'journal:false не добавляет запись');
    });

    it('событийный источник changes: маркеры узла видят изменения данных/классов ближайшей БД', async () => {
        const node = projectNode();
        const db = await dataDb(nodePath, tmp);
        const quietSince = Date.now() + 60_000;
        const quiet = await collectNodeEventMarkers(node, quietSince);
        assert.equal(quiet.sources.changes || 0, 0, 'в тишине изменений нет');
        tx(db, () => db.prepare('INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run('marker-test', '1'));
        const after = await collectNodeEventMarkers(node, Date.now() - 5000);
        assert.ok((after.sources.changes || 0) >= 1, 'журнал изменений даёт маркер changes');
        assert.ok(after.count >= 1);
    });

    it('nodeStateHash учитывает WAL-файл БД: запись в WAL меняет хэш состояния', async () => {
        const node = projectNode();
        const db = await dataDb(nodePath, tmp);
        const h0 = await nodeStateHash(node);
        tx(db, () => db.prepare('INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run('wal-test', String(Date.now())));
        const h1 = await nodeStateHash(node);
        assert.notEqual(h1, h0, 'изменение (WAL/журнал) меняет хэш');
    });

    it('replayAuditGate: корректный скип → recall 1; ошибочный скип по эталону → recall 0 и missed', async () => {
        const node = projectNode();
        const now = Date.now() + 60_000;
        const hash = await nodeStateHash(node);
        const prev = { last_run: now, state_at: now, last_full_run: now - 3600_000, state_hash: hash };
        const cfg = { fullReviewDays: 7 };
        const quiet = await replayAuditGate(node, prev, cfg, now);
        assert.equal(quiet.skipped, true, 'тихий узел пропускается');
        assert.equal(quiet.recall, 1, 'ложных пропусков нет');
        assert.deepEqual(quiet.missed, []);

        // Инъекция эталона: gate пропускает, но независимая проверка видит изменение → recall 0
        const missed = await replayAuditGate(node, prev, cfg, now, {
            groundTruth: async () => ({ count: 1, paths: ['data.csv'] }),
        });
        assert.equal(missed.skipped, true);
        assert.equal(missed.recall, 0, 'ошибочный пропуск снижает recall');
        assert.deepEqual(missed.missed, ['data.csv']);

        // Событие есть (устаревший хэш) → gate не пропускает
        const stale = await replayAuditGate(node, { ...prev, state_hash: 'stale-hash' }, cfg, now);
        assert.equal(stale.skipped, false, 'изменённое состояние не пропускается');
        assert.equal(stale.recall, 1);
    });

    it('collectNodeChangeMarkers видит свежие файлы и собственные служебные .task исключает', async () => {
        const node = projectNode();
        const since = Date.now() - 10;
        await fsp.writeFile(path.join(node.meta_folder.dir, 'fresh.txt'), 'x', 'utf-8');
        // служебная .task (rsa/autonomous-audit) не считается эталонным изменением
        await fsp.mkdir(path.join(node.meta_folder.dir, 'task'), { recursive: true });
        await fsp.writeFile(path.join(node.meta_folder.dir, 'task/1.uid.task'), JSON.stringify({ source: 'rsa', title: 'RSA' }), 'utf-8');
        const truth = await collectNodeChangeMarkers(node, since);
        assert.ok(truth.paths.some(p => String(p).endsWith('fresh.txt')), 'свежий файл виден');
        assert.ok(!truth.paths.some(p => String(p).endsWith('.task')), 'собственный служебный .task не считается');

        await fsp.writeFile(path.join(node.meta_folder.dir, 'task/2.uid.task'), JSON.stringify({ source: 'user', title: 'Рабочая' }), 'utf-8');
        const truth2 = await collectNodeChangeMarkers(node, since);
        assert.ok(truth2.paths.some(p => String(p).endsWith('2.uid.task')), 'рабочая .task — значимое изменение');
    });

    it('replayRsaGate и аггрегация replayAuditGates возвращают сводку recall', async () => {
        const node = projectNode();
        const now = Date.now() + 60_000;
        const hash = await nodeStateHash(node);
        const prev = { last_pulse: now, last_run: now, state_at: now, state_hash: hash };
        const rsa = await replayRsaGate(node, prev, now);
        assert.equal(rsa.skipped, true, 'RSA gate: тихий узел — тихий выход');
        assert.equal(rsa.recall, 1);

        const d = await indexDb();
        d.prepare('INSERT INTO agent_audit_state(node_path, last_run, last_status, last_task, last_summary, state_hash, state_at, last_full_run, last_events, last_digest_day) VALUES(?,?,?,?,?,?,?,?,?,?)')
            .run(nodePath, now, 'ok', '', '', hash, now, now - 3600_000, 0, '');
        const agg = await replayAuditGates({ nodes: [node], now });
        assert.equal(agg.summary.total, 1);
        assert.equal(agg.summary.missed, 0);
        assert.equal(agg.summary.recall, 1);
        assert.equal(agg.results[0].nodePath, nodePath);
    });
});
