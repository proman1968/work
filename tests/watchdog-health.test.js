/**
 * Watchdog: health-check живого процесса (зависание event loop), классификация выхода
 * (код 0 без work.stopped — не «исчезать», а перезапускать), флаги node из окружения.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
    RESTART_EXIT_CODE, classifyExit, resolveHealthCheckConfig, buildChildNodeArgs, checkHttpReady, isHeapSnapshotBusy,
} from '../scripts/watchdog.mjs';

describe('watchdog: health-check и классификация выхода', () => {
    it('classifyExit: стоп только по маркеру, код 0 без маркера — рестарт, код 75 и restart-request — немедленный', () => {
        assert.equal(classifyExit({ exitCode: 0, stopped: true }), 'stop');
        assert.equal(classifyExit({ exitCode: 0, exitSignal: null }), 'restart', 'код 0 без work.stopped не останавливает watchdog');
        assert.equal(classifyExit({ exitCode: 1 }), 'restart');
        assert.equal(classifyExit({ exitCode: null, exitSignal: 'SIGTERM' }), 'restart');
        assert.equal(classifyExit({ exitCode: RESTART_EXIT_CODE }), 'restart-now');
        assert.equal(classifyExit({ exitCode: 0, restartRequest: true }), 'restart-now');
        assert.equal(classifyExit({ exitCode: 0, stopped: true, restartRequest: true }), 'stop');
        assert.equal(
            classifyExit({ exitCode: RESTART_EXIT_CODE, restartRequest: true, restartReason: 'heap_guard' }),
            'restart',
            'перезапуск по охране heap — с backoff (антицикл при стойком превышении порога)',
        );
    });

    it('resolveHealthCheckConfig: включён по умолчанию, отключается WORK_HEALTHCHECK=0, клампит параметры', () => {
        const d = resolveHealthCheckConfig({});
        assert.equal(d.enabled, true);
        assert.equal(d.intervalMs, 60_000);
        assert.equal(d.timeoutMs, 5000);
        assert.equal(d.fails, 3);
        assert.equal(d.graceMs, 60_000);
        assert.equal(resolveHealthCheckConfig({ WORK_HEALTHCHECK: '0' }).enabled, false);
        assert.equal(resolveHealthCheckConfig({ WORK_HEALTHCHECK_GRACE_MS: '0' }).graceMs, 0, 'нулевая пауза старта уважается');
        const c = resolveHealthCheckConfig({ WORK_HEALTHCHECK_MS: '100', WORK_HEALTHCHECK_TIMEOUT_MS: '5', WORK_HEALTHCHECK_FAILS: '99' });
        assert.equal(c.intervalMs, 5000, 'не чаще раза в 5 с');
        assert.equal(c.timeoutMs, 500, 'таймаут не меньше 0.5 с');
        assert.equal(c.fails, 20, 'потолок числа неудач');
        const d2 = resolveHealthCheckConfig({ WORK_HEALTHCHECK_MS: '5000', WORK_HEALTHCHECK_TIMEOUT_MS: '60000' });
        assert.equal(d2.timeoutMs, 5000, 'таймаут не длиннее интервала (без наложений проверок)');
    });

    it('buildChildNodeArgs: WORK_INSPECT и WORK_HEAP_MB → флаги node (NODE_OPTIONS watchdog вырезает)', () => {
        assert.deepEqual(buildChildNodeArgs({}), []);
        assert.deepEqual(buildChildNodeArgs({ WORK_INSPECT: '1' }), ['--inspect=127.0.0.1:9229']);
        assert.deepEqual(buildChildNodeArgs({ WORK_INSPECT: '1', WORK_INSPECT_PORT: '9230' }), ['--inspect=127.0.0.1:9230']);
        assert.deepEqual(buildChildNodeArgs({ WORK_HEAP_MB: '8192' }), ['--max-old-space-size=8192']);
        assert.deepEqual(buildChildNodeArgs({ WORK_HEAP_MB: '10' }), [], 'слишком малый лимит игнорируется');
    });

    it('isHeapSnapshotBusy: живой pid текущего сервера — пауза снимка; мёртвый/битый/старый маркер — убирается', () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'work-busy-'));
        const dir = path.join(root, '.data');
        fs.mkdirSync(dir, { recursive: true });
        const marker = path.join(dir, 'heap-snapshot.busy');
        try {
            assert.equal(isHeapSnapshotBusy(root), false, 'нет маркера — не занято');
            fs.writeFileSync(marker, String(process.pid), 'utf8');
            assert.equal(isHeapSnapshotBusy(root, { expectedPid: process.pid }), true, 'идёт снимок текущего процесса');
            assert.equal(isHeapSnapshotBusy(root, { expectedPid: process.pid + 1 }), false, 'чужой pid — не наш снимок');
            assert.equal(fs.existsSync(marker), false, 'чужой/устаревший маркер удалён');
            fs.writeFileSync(marker, 'not-a-pid', 'utf8');
            assert.equal(isHeapSnapshotBusy(root), false, 'битый pid — не занято');
            fs.writeFileSync(marker, '999999', 'utf8');
            assert.equal(isHeapSnapshotBusy(root), false, 'мёртвый pid — не занято');
            assert.equal(fs.existsSync(marker), false, 'мёртвый маркер убран');
            fs.writeFileSync(marker, String(process.pid), 'utf8');
            const old = new Date(Date.now() - 20 * 60_000);
            fs.utimesSync(marker, old, old);
            assert.equal(isHeapSnapshotBusy(root, { expectedPid: process.pid }), false, 'маркер старше TTL — устарел');
        }
        finally {
            try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* ignore */ }
        }
    });

    it('checkHttpReady: живой сервер → true, закрытый порт → false', async () => {
        const server = http.createServer((req, res) => { res.statusCode = 200; res.end('ok'); });
        await new Promise(r => server.listen(0, '127.0.0.1', r));
        const port = server.address().port;
        try {
            assert.equal(await checkHttpReady(port, '127.0.0.1', 1500), true);
        }
        finally {
            await new Promise(r => server.close(r));
        }
        assert.equal(await checkHttpReady(port, '127.0.0.1', 500), false, 'после закрытия — недоступен');
    });
});
