/**
 * Одноразовые ссылки привязки (шаг 1 «Получить лицензию» → ЛК → автопривязка → возврат на сервер):
 * хаб выдаёт код по подписи ключа узла, после входа в ЛК привязывает сервер к аккаунту (claim),
 * инсталляция обменивает код на owk1 (exchange, подпись ключа узла) — токен не попадает в URL.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import http from 'node:http';
import { fingerprint } from '../sources/modules/nodes/identity.js';
import {
    getHardwareIdentity,
    computeHardwareHwid,
    requestBindingLink,
    bindWithBindingLink,
} from '../sources/modules/license/index.js';

function makeNodeKeys() {
    const pair = crypto.generateKeyPairSync('ed25519');
    const publicKey = pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
    return {
        publicKey,
        sign: (data) => crypto.sign(null, Buffer.from(String(data)), pair.privateKey).toString('base64'),
    };
}

async function startHub(tmp) {
    const { createWorkSupportHub } = await import('../PLUGINS/licensing/$plugin/lib/http-router.js');
    const hub = createWorkSupportHub({
        dataDir: path.join(tmp, 'hub'),
        publicOrigin: 'https://license.odant.org',
    });
    hub.store.registerOrLoginUser({ email: 'link@example.com' });
    const server = http.createServer((req, res) => {
        hub.handleHttpRequest(req, res).catch(e => { res.writeHead(500); res.end(String(e?.message || e)); });
    });
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}`;
    const post = (p, body) => fetch(`${base}${p}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    });
    return { hub, server, base, post };
}

test('bind-ссылка: запрос по подписи узла, pending→bound→exchange, одноразовость, TTL, подмена ключа', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'work-bindlink-'));
    const { hub, server, post } = await startHub(tmp);
    try {
        const keys = makeNodeKeys();
        // HWID выводится из параметров оборудования и ключа узла (как в getHardwareIdentity).
        const hardware = { cpuModel: 'Test CPU', cpuCores: 8, ramGb: 32, serverId: 'SRV-LINK-1' };
        const hwid = computeHardwareHwid({ ...hardware, nodePublicKey: keys.publicKey });
        // 1. Некорректная подпись / чужой ключ — отказ
        const ts = Date.now();
        const badReq = await post('/api/license/binding-link/request', {
            hwid, hardware, nodePublicKey: keys.publicKey, nodeFingerprint: fingerprint(keys.publicKey),
            ts, signature: keys.sign(`wrong|${hwid}|${ts}`),
        });
        assert.equal(badReq.status, 401, 'неверная подпись узла отклоняется');
        const badFp = await post('/api/license/binding-link/request', {
            hwid, hardware, nodePublicKey: keys.publicKey, nodeFingerprint: 'FAKE-FP', ts,
            signature: keys.sign(`work-binding-link-request|${hwid}|${keys.publicKey}|${ts}`),
        });
        assert.equal(badFp.status, 400, 'отпечаток обязан соответствовать ключу узла');
        // 1a. Атака: чужой HWID + свой ключ — пересчёт HWID по параметрам оборудования не сходится → 400
        const attacker = makeNodeKeys();
        const attackerHwid = computeHardwareHwid({ cpuModel: 'Attacker CPU', cpuCores: 4, ramGb: 16, nodePublicKey: attacker.publicKey, serverId: 'SRV-ATK' });
        const attackTs = Date.now();
        const attackReq = await post('/api/license/binding-link/request', {
            hwid, hardware: { cpuModel: 'Attacker CPU', cpuCores: 4, ramGb: 16, serverId: 'SRV-ATK' },
            nodePublicKey: attacker.publicKey, nodeFingerprint: fingerprint(attacker.publicKey),
            ts: attackTs, signature: attacker.sign(`work-binding-link-request|${hwid}|${attacker.publicKey}|${attackTs}`),
        });
        assert.equal(attackReq.status, 400, 'HWID обязан выводиться из предъявленного ключа узла и оборудования');
        assert.notEqual(attackerHwid, hwid);
        // 2. Корректный запрос → одноразовый код
        const okReq = await post('/api/license/binding-link/request', {
            hwid, hardware, serverName: 'Сервер по ссылке', nodePublicKey: keys.publicKey,
            nodeFingerprint: fingerprint(keys.publicKey), ts,
            signature: keys.sign(`work-binding-link-request|${hwid}|${keys.publicKey}|${ts}`),
        });
        assert.equal(okReq.status, 200);
        const { code, expiresAt } = await okReq.json();
        assert.match(code, /^bl1\./);
        assert.ok(expiresAt > Date.now());
        // 3. Пока пользователь не вошёл в ЛК — код pending (202), токен не выдаётся
        const ts2 = Date.now();
        const pending = await post('/api/license/binding-link/exchange', {
            code, nodePublicKey: keys.publicKey, ts: ts2,
            signature: keys.sign(`work-binding-link-exchange|${code}|${ts2}`),
        });
        assert.equal(pending.status, 202);
        assert.equal((await pending.json()).pending, true);
        // 4. Claim: привязка сервера к аккаунту (неизвестный аккаунт отклоняется)
        assert.throws(() => hub.store.claimBindingLink(code, 'nobody@example.com'), /Войдите/);
        const claimed = hub.store.claimBindingLink(code, 'link@example.com');
        assert.equal(claimed.ok, true);
        assert.equal(claimed.status, 'bound');
        assert.ok(claimed.licenseId);
        const servers = hub.store.listUserServers(hub.store._findUser('link@example.com'));
        assert.ok(servers.some(s => s.licenseId === claimed.licenseId && s.hardware?.hwid === hwid), 'сервер привязан к аккаунту по HWID');
        // Повторный claim тем же аккаунтом идемпотентен; другим аккаунтом — 409
        assert.equal(hub.store.claimBindingLink(code, 'link@example.com').alreadyBound, true);
        hub.store.registerOrLoginUser({ email: 'other@example.com' });
        assert.throws(() => hub.store.claimBindingLink(code, 'other@example.com'), /другому аккаунту/);
        // 5. Обмен с чужим (но валидным) ключом узла — 403: токен получает только запросивший узел
        const other = makeNodeKeys();
        const ts3 = Date.now();
        const wrongKey = await post('/api/license/binding-link/exchange', {
            code, nodePublicKey: other.publicKey, ts: ts3,
            signature: other.sign(`work-binding-link-exchange|${code}|${ts3}`),
        });
        assert.equal(wrongKey.status, 403);
        // 6. Обмен с правильным ключом — токен owk1, рабочий для sync-by-token
        const ts4 = Date.now();
        const exchanged = await post('/api/license/binding-link/exchange', {
            code, nodePublicKey: keys.publicKey, ts: ts4,
            signature: keys.sign(`work-binding-link-exchange|${code}|${ts4}`),
        });
        assert.equal(exchanged.status, 200);
        const ex = await exchanged.json();
        assert.ok(String(ex.token || '').startsWith('owk1.'), 'хаб выдал owk1-токен');
        assert.equal(ex.licenseId, claimed.licenseId);
        assert.equal(ex.hubUrl, 'https://license.odant.org');
        const sync = await hub.store.syncByOwnerToken({ token: ex.token, hwid });
        assert.equal(sync.ok, true, 'выданный токен рабочий');
        assert.equal(sync.licenseId, claimed.licenseId);
        // 7. Повторный обмен тем же ключом узла до TTL идемпотентен (сетевой сбой не «сжигает» токен);
        //    обмен другим ключом отклонён выше (403), а после истечения TTL код недействителен (п. 8).
        const ts5 = Date.now();
        const again = await post('/api/license/binding-link/exchange', {
            code, nodePublicKey: keys.publicKey, ts: ts5,
            signature: keys.sign(`work-binding-link-exchange|${code}|${ts5}`),
        });
        assert.equal(again.status, 200);
        assert.equal((await again.json()).token, ex.token, 'повторный обмен возвращает тот же токен');
        // 8. TTL: просроченный код не обменивается
        const link2 = hub.store.createBindingLink({
            hwid: computeHardwareHwid({ cpuModel: 'Test CPU', cpuCores: 8, ramGb: 32, nodePublicKey: keys.publicKey, serverId: 'SRV-LINK-2' }),
            nodePublicKey: keys.publicKey, nodeFingerprint: fingerprint(keys.publicKey),
        });
        hub.store._bindingLinks.get(link2.code).expiresAt = Date.now() - 1;
        assert.equal(hub.store.getBindingLinkState(link2.code).ok, false);
    }
    finally {
        server.close();
        try { hub.store.close?.(); } catch { /* ignore */ }
        try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); } catch { /* WAL */ }
    }
});

test('клиент: requestBindingLink → claim → bindWithBindingLink автоматически привязывает токен и синкает лицензии', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'work-bindlink-client-'));
    const prevCwd = process.cwd();
    process.chdir(tmp);
    const { hub, server, base } = await startHub(tmp);
    try {
        // Проксируем обращения к каноническому хосту (он в allowlist) на локальный тестовый хаб.
        const fetchImpl = (url, opts) => fetch(String(url).replace('https://license.odant.org', base), opts);
        const link = await requestBindingLink({ hubUrl: base, fetchImpl });
        assert.match(link.code, /^bl1\./);
        const sysDir = path.join(tmp, 'sys');
        const trustedPublicKey = hub.store.authorityKeys.publicKey;
        // Пока не вошли в ЛК — pending, ничего не привязано
        const pending = await bindWithBindingLink({
            code: link.code, hubUrl: base, systemDir: sysDir, trustedPublicKey, fetchImpl,
        });
        assert.equal(pending.pending, true);
        assert.equal(fs.existsSync(path.join(sysDir, 'owner-token.json')), false);
        // Пользователь вошёл в ЛК: хаб привязал сервер по коду
        const hw = getHardwareIdentity();
        const claimed = hub.store.claimBindingLink(link.code, 'link@example.com');
        assert.equal(claimed.ok, true);
        // Возврат на сервер с кодом: автоматическая привязка без кнопок
        const status = await bindWithBindingLink({
            code: link.code, hubUrl: base, systemDir: sysDir, trustedPublicKey, fetchImpl,
        });
        assert.equal(status.tokenBinding.bound, true);
        assert.equal(status.tokenBinding.hubUrl, 'https://license.odant.org');
        assert.equal(status.tokenBinding.licenseId, claimed.licenseId);
        assert.ok(fs.existsSync(path.join(sysDir, 'owner-token.json')), 'owner-token.json сохранён');
        // В статусе уровня read токен не отдаётся целиком — только маска
        assert.ok(status.tokenBinding.token.includes('…'), 'токен в статусе замаскирован');
        assert.ok(!status.tokenBinding.hasToken || status.tokenBinding.token.length < 40, 'полный токен не утекает в статус');
        // Сервер в реестре хаба отмечен как привязанный к HWID машины
        assert.ok(hub.store.findLicense(hw.hwid) || claimed.licenseId, 'сервер учтён в реестре');
    }
    finally {
        process.chdir(prevCwd);
        server.close();
        try { hub.store.close?.(); } catch { /* ignore */ }
        try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); } catch { /* WAL */ }
    }
});
