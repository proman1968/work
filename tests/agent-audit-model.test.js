/**
 * F4 (1.0.280): фактически использованная модель пишется в task.model.
 * Автоаудит узла (runNodeAutonomousAudit): runOnce возвращает model реально разрешённой
 * модели — она сохраняется в тело фоновой .task (а не только модель из конфига аудита).
 * Обычный прогон задачи пишет body.model в session.js (ядро) — здесь покрыт контур автоаудита.
 */
import '../sources/reactor.js';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { runNodeAutonomousAudit } from '../sources/modules/agent/node-rules.js';
import { closeIndexDb } from '../sources/host/index-db.js';

describe('автоаудит: фактически использованная модель в task.model (F4)', () => {
    let tmp, prevCwd;

    before(async () => {
        prevCwd = process.cwd();
        const tempRoot = path.join(process.env.TEMP || os.tmpdir(), 'opencode');
        await fsp.mkdir(tempRoot, { recursive: true });
        tmp = await fsp.mkdtemp(path.join(tempRoot, 'audit-model-'));
        process.chdir(tmp);
    });

    after(async () => {
        try { closeIndexDb(); } catch { /* ignore */ }
        process.chdir(prevCwd);
        await fsp.rm(tmp, { recursive: true, force: true }).catch(() => {});
    });

    /** Узел-заглушка с конфигом аудита и перехватом сохраняемой .task. */
    function fakeNode({ auditModel = '', saved = [] } = {}) {
        return {
            id: 'audit-node',
            path: '/TESTS/audit-model',
            label: 'Тестовый узел',
            DATA: {
                label: 'Тестовый узел',
                proactivity: { audit: { enabled: true, model: auditModel } },
            },
            async save_file(params) {
                saved.push(params);
                const full = this.path + '/' + params.filename;
                return { path: full, logFullPath: full };
            },
        };
    }

    it('модель из runOnce.model приоритетнее модели конфига аудита', async () => {
        const saved = [];
        const node = fakeNode({ auditModel: '/MODELS/Prov/cfg-model', saved });
        const res = await runNodeAutonomousAudit(node, {
            force: true,
            session: { uid: 'BOSS000000000001' },
            runner: async () => ({ status: 'done', content: '[OK]', items: [], model: '/MODELS/Prov/actual-model' }),
        });
        assert.equal(res.ok, true);
        assert.equal(saved.length, 1, 'фоновая .task сохранена');
        const body = JSON.parse(saved[0].post);
        assert.equal(body.model, '/MODELS/Prov/actual-model', 'в task.model записана фактически использованная модель (runOnce.model)');
        assert.equal(body.source, 'autonomous-audit');
    });

    it('runOnce без model — фолбэк на модель конфига аудита', async () => {
        const saved = [];
        const node = fakeNode({ auditModel: '/MODELS/Prov/cfg-model', saved });
        const res = await runNodeAutonomousAudit(node, {
            force: true,
            session: { uid: 'BOSS000000000001' },
            runner: async () => ({ status: 'done', content: '[OK]', items: [] }),
        });
        assert.equal(res.ok, true);
        const body = JSON.parse(saved[0].post);
        assert.equal(body.model, '/MODELS/Prov/cfg-model', 'без runOnce.model берётся модель конфига');
    });

    it('нет модели ни в runOnce, ни в конфиге — task.model пустой', async () => {
        const saved = [];
        const node = fakeNode({ saved });
        const res = await runNodeAutonomousAudit(node, {
            force: true,
            session: { uid: 'BOSS000000000001' },
            runner: async () => ({ status: 'done', content: '[OK]', items: [] }),
        });
        assert.equal(res.ok, true);
        const body = JSON.parse(saved[0].post);
        assert.equal(body.model, '', 'модель не выдумывается');
    });
});
