/**
 * Комплексные тесты архитектуры внешнего доступа WORK через Kubernetes (Piko + coturn):
 *  - отсутствие частного туннельного кода в ядре sources/ и исключение deploy/ из дистрибутива;
 *  - Control-Plane плагин /PLUGINS/tunnel_hub (единый источник истины в таблице objects,
 *    ES256 JWKS/JWT, WORK-MOD-LIC-v1 + 7-дневный grace, стоп-лист поддоменов,
 *    30-дневный карантин slug, TURN REST API для coturn, kick в Piko Admin API);
 *  - связка оригинала /PLUGINS/tunnel_hub и копии /USERS/tunnel_hub через GATEWAY.invoke
 *    для обычного пользователя (isUnassigned) с проверкой CSRF на мутациях;
 *  - канонический контракт diagnose() на обоих плагинах (включая disabled: true);
 *  - клиентский плагин /PLUGINS/tunnel (проверка SHA-256 бинарника piko, конфиг 0600 без утечки JWT в CLI,
 *    жизненный цикл start/stop, бережная синхронизация publicUrl и универсальный call_ice_servers).
 */
import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';

import '../sources/reactor.js';
import { isExcludedFromDistro } from '../sources/server/class/distro.js';
import { isExcludedFromPackageManifest } from '../sources/host/auto-updater.js';
import { signModuleLicense } from '../sources/modules/license/index.js';
import { invoke as gatewayInvoke } from '../sources/server/access/gateway.js';
import { migrate as migrateWorkDb, closeDataDb } from '../sources/data/db.js';
import {
    createTunnelHub,
    signSessionRequest as hubSignSession,
    verifyEs256Jwt,
    validateSlug,
    MODULE_GRACE_MS,
    SLUG_QUARANTINE_MS,
    DEFAULT_CATALOG_CID,
} from '../PLUGINS/tunnel_hub/$plugin/lib/hub.js';
import {
    createTunnelAgentManager,
    buildPikoAgentYaml,
    effectiveProxyUrl,
} from '../PLUGINS/tunnel/$plugin/lib/manager.js';

const ROOT = path.resolve(import.meta.dirname, '..');

function genEd25519() {
    const pair = crypto.generateKeyPairSync('ed25519');
    return {
        publicKey: pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
        privateKey: pair.privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64'),
    };
}

describe('1. Чистота ядра, дистрибутива и Helm-чарт Kubernetes (Cilium + Piko + coturn)', () => {
    it('частный код sources/modules/tunnel удалён из ядра, а deploy/ исключён из дистрибутива', () => {
        assert.equal(fs.existsSync(path.join(ROOT, 'sources', 'modules', 'tunnel')), false);
        assert.equal(isExcludedFromDistro('deploy/k8s/tunnel/Chart.yaml'), true);
        assert.equal(isExcludedFromPackageManifest('deploy/k8s/tunnel/values.yaml'), true);
    });

    it('Helm-чарт содержит Cilium HTTPRoute, Piko StatefulSet с JWKS и coturn BGP LoadBalancer с ExternalDNS', () => {
        const chartDir = path.join(ROOT, 'deploy', 'k8s', 'tunnel');
        assert.equal(fs.existsSync(path.join(chartDir, 'Chart.yaml')), true);
        const values = fs.readFileSync(path.join(chartDir, 'values.yaml'), 'utf8');
        const routes = fs.readFileSync(path.join(chartDir, 'templates', 'cilium-httproutes.yaml'), 'utf8');
        const pikoSts = fs.readFileSync(path.join(chartDir, 'templates', 'piko-statefulset.yaml'), 'utf8');
        const coturn = fs.readFileSync(path.join(chartDir, 'templates', 'coturn.yaml'), 'utf8');

        assert.match(values, /external-dns\.kubernetes\.io\/hostname/);
        assert.match(values, /announce:\s*"bgp"/);
        assert.match(routes, /kind:\s*HTTPRoute/);
        assert.match(routes, /\*\.{{ \.Values\.tunnelBaseDomain }}/);
        assert.match(routes, /connect\.{{ \.Values\.tunnelBaseDomain }}/);
        assert.match(pikoSts, /kind:\s*StatefulSet/);
        assert.match(coturn, /--use-auth-secret/);
        assert.match(coturn, /--denied-peer-ip=10\.0\.0\.0-10\.255\.255\.255/);
    });
});

describe('2. Серверный Control-Plane /PLUGINS/tunnel_hub: единая таблица objects, JWKS, карантин и GATEWAY', () => {
    let tmpDir = '';

    beforeEach(() => {
        tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'work-tunnel-hub-test-'));
    });

    afterEach(async () => {
        await closeDataDb().catch(() => {});
        if (tmpDir) {
            try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
        }
        tmpDir = '';
    });

    it('блокирует зарезервированные имена поддоменов и некорректный формат slug', () => {
        assert.equal(validateSlug('connect').ok, false);
        assert.equal(validateSlug('turn').ok, false);
        assert.equal(validateSlug('admin').ok, false);
        assert.equal(validateSlug('ab').ok, false);
        assert.equal(validateSlug('-bad-').ok, false);
        assert.equal(validateSlug('bad--slug').ok, false);
        assert.equal(validateSlug('acme-office-1').ok, true);
    });

    it('хранит записи в единой таблице objects, выпускает ES256 JWT / TURN и соблюдает 30-дневный карантин slug', async () => {
        const authority = genEd25519();
        const node1 = genEd25519();
        const node2 = genEd25519();
        const statusChecks = [];

        const hub = createTunnelHub({
            dataDir: path.join(tmpDir, 'system'),
            dbPath: path.join(tmpDir, 'work.db'),
            migrateDb: migrateWorkDb,
            authorityPublicKeys: [authority.publicKey],
            issuer: 'https://support.example.org',
            fetchImpl: async (url) => {
                if (String(url).includes('/status/upstream/endpoints')) {
                    statusChecks.push(String(url));
                    return { ok: true, status: 200, json: async () => ({ 'acme-msk': 1 }) };
                }
                return { ok: true, status: 200, json: async () => ({}) };
            },
        });

        await hub.writeConfig({
            tunnelBaseDomain: 'tunnel.example.org',
            pikoAdminUrl: 'http://piko-admin.work-tunnel.svc:8002',
            pikoAdminToken: 'secret-admin',
            turnHost: 'turn.tunnel.example.org',
            turnSharedSecret: 'coturn-hmac-secret-123',
        });

        const t0 = Date.now();
        const modLicense = signModuleLicense({
            moduleId: 'tunnel',
            ownerAccountId: 'USR-OWNER1',
            perpetual: false,
            price: 500,
            issuedAt: t0 - 10_000,
            expiresAt: t0 + 3600_000,
        }, authority.privateKey, authority.publicKey);

        const sig1 = hubSignSession({
            serverId: 'SRV-001',
            requestedSlug: 'acme-msk',
            timestamp: t0,
            privateKeyB64: node1.privateKey,
        });

        const session = await hub.issueSession({
            ownerAccountId: 'USR-OWNER1',
            ownerUid: 'u_ivan',
            serverId: 'SRV-001',
            nodePublicKey: node1.publicKey,
            timestamp: t0,
            signature: sig1,
            requestedSlug: 'acme-msk',
            moduleLicense: modLicense,
            now: t0,
        });

        assert.equal(session.ok, true);
        assert.equal(session.slug, 'acme-msk');
        assert.equal(session.publicUrl, 'https://acme-msk.tunnel.example.org');
        assert.equal(session.connectUrl, 'https://connect.tunnel.example.org');
        assert.equal(session.grace, false);
        assert.equal(session.iceServers.length, 2);
        assert.match(session.iceServers[1].username, /^\d+:SRV-001$/);

        // Проверяем, что запись лежит прямо в штатной таблице objects с cid=/USERS/Туннели, owner=u_ivan и индексируется в objects_fts
        const objRow = hub.db.prepare('SELECT id, cid, owner, status, body FROM objects WHERE cid = ?').get(DEFAULT_CATALOG_CID);
        assert.ok(objRow, 'запись должна храниться в таблице objects');
        assert.equal(objRow.owner, 'u_ivan');
        assert.equal(JSON.parse(objRow.body).slug, 'acme-msk');
        const ftsHit = hub.db.prepare('SELECT count(*) AS cnt FROM objects_fts WHERE objects_fts MATCH ?').get('"acme-msk"');
        assert.equal(ftsHit.cnt, 1, 'запись туннеля должна индексироваться в objects_fts');

        // Проверяем ES256 JWT через публичный JWKS
        const jwks = hub.getJwks();
        const jwtVerified = verifyEs256Jwt(session.jwt, jwks);
        assert.equal(jwtVerified.ok, true);
        assert.deepEqual(jwtVerified.payload.piko, { endpoints: ['acme-msk'] });
        assert.equal(jwtVerified.payload.sub, 'SRV-001');

        // Внутри 7-дневного grace-буфера после истечения подписки туннель продолжает работать с флагом grace: true
        const tInGrace = t0 + 3600_000 + 2 * 24 * 3600_000;
        const sigGrace = hubSignSession({
            serverId: 'SRV-001',
            requestedSlug: 'acme-msk',
            timestamp: tInGrace,
            privateKeyB64: node1.privateKey,
        });
        const graceSession = await hub.issueSession({
            ownerAccountId: 'USR-OWNER1',
            ownerUid: 'u_ivan',
            serverId: 'SRV-001',
            nodePublicKey: node1.publicKey,
            timestamp: tInGrace,
            signature: sigGrace,
            requestedSlug: 'acme-msk',
            moduleLicense: modLicense,
            now: tInGrace,
        });
        assert.equal(graceSession.ok, true);
        assert.equal(graceSession.grace, true);

        // После истечения 7-дневного grace-периода сессия отклоняется (402), Piko кикается, а slug уходит в 30-дневный карантин
        const tAfterGrace = t0 + 3600_000 + MODULE_GRACE_MS + 60_000;
        const sigExpired = hubSignSession({
            serverId: 'SRV-001',
            requestedSlug: 'acme-msk',
            timestamp: tAfterGrace,
            privateKeyB64: node1.privateKey,
        });
        await assert.rejects(
            () => hub.issueSession({
                ownerAccountId: 'USR-OWNER1',
                ownerUid: 'u_ivan',
                serverId: 'SRV-001',
                nodePublicKey: node1.publicKey,
                timestamp: tAfterGrace,
                signature: sigExpired,
                requestedSlug: 'acme-msk',
                moduleLicense: modLicense,
                now: tAfterGrace,
            }),
            (err) => err.statusCode === 402 && err.code === 'LICENSE_REQUIRED',
        );
        assert.ok(statusChecks.length >= 1, 'при отзыве hub проверяет состояние endpoint в Piko (механизм jwt_expiry)');

        // Чужой аккаунт с валидной лицензией пытается перехватить acme-msk во время 30-дневного карантина → 409 SLUG_IN_QUARANTINE
        const otherLicense = signModuleLicense({
            moduleId: 'tunnel',
            ownerAccountId: 'USR-ATTACKER',
            perpetual: true,
            price: 500,
            issuedAt: tAfterGrace,
        }, authority.privateKey, authority.publicKey);
        const sigAttacker = hubSignSession({
            serverId: 'SRV-999',
            requestedSlug: 'acme-msk',
            timestamp: tAfterGrace,
            privateKeyB64: node2.privateKey,
        });
        await assert.rejects(
            () => hub.issueSession({
                ownerAccountId: 'USR-ATTACKER',
                ownerUid: 'u_attacker',
                serverId: 'SRV-999',
                nodePublicKey: node2.publicKey,
                timestamp: tAfterGrace,
                signature: sigAttacker,
                requestedSlug: 'acme-msk',
                moduleLicense: otherLicense,
                now: tAfterGrace,
            }),
            (err) => err.statusCode === 409 && err.code === 'SLUG_IN_QUARANTINE',
        );

        // Прежний владелец продлевает подписку до конца карантина → сразу возвращает себе acme-msk
        const renewedLicense = signModuleLicense({
            moduleId: 'tunnel',
            ownerAccountId: 'USR-OWNER1',
            perpetual: false,
            price: 500,
            issuedAt: tAfterGrace,
            expiresAt: tAfterGrace + 30 * 24 * 3600_000,
        }, authority.privateKey, authority.publicKey);
        const restored = await hub.issueSession({
            ownerAccountId: 'USR-OWNER1',
            ownerUid: 'u_ivan',
            serverId: 'SRV-001',
            nodePublicKey: node1.publicKey,
            timestamp: tAfterGrace,
            signature: sigExpired,
            requestedSlug: 'acme-msk',
            moduleLicense: renewedLicense,
            now: tAfterGrace,
        });
        assert.equal(restored.ok, true);
        assert.equal(restored.slug, 'acme-msk');

        // После истечения > 30 дней карантина поддомен освобождается
        const tAfterQuarantine = restored.expiresAt + 35 * 24 * 3600_000 + MODULE_GRACE_MS + SLUG_QUARANTINE_MS;
        const sigAttackerLater = hubSignSession({
            serverId: 'SRV-999',
            requestedSlug: 'acme-msk',
            timestamp: tAfterQuarantine,
            privateKeyB64: node2.privateKey,
        });
        const takenAfterQuarantine = await hub.issueSession({
            ownerAccountId: 'USR-ATTACKER',
            ownerUid: 'u_attacker',
            serverId: 'SRV-999',
            nodePublicKey: node2.publicKey,
            timestamp: tAfterQuarantine,
            signature: sigAttackerLater,
            requestedSlug: 'acme-msk',
            moduleLicense: otherLicense,
            now: tAfterQuarantine,
        });
        assert.equal(takenAfterQuarantine.ok, true);
        assert.equal(takenAfterQuarantine.slug, 'acme-msk');

        hub.close();
    });

    it('перенос имени между серверами одного владельца удаляет прежнюю запись сервера и освобождает старый поддомен', async () => {
        const authority = genEd25519();
        const nodeA = genEd25519();
        const nodeB = genEd25519();
        const nodeC = genEd25519();
        const statusChecks = [];

        const hub = createTunnelHub({
            dataDir: path.join(tmpDir, 'system'),
            dbPath: path.join(tmpDir, 'work.db'),
            migrateDb: migrateWorkDb,
            authorityPublicKeys: [authority.publicKey],
            fetchImpl: async (url) => {
                if (String(url).includes('/status/upstream/endpoints')) {
                    statusChecks.push(String(url));
                    return { ok: true, status: 200, json: async () => ({}) };
                }
                return { ok: true, status: 200, json: async () => ({}) };
            },
        });
        await hub.writeConfig({
            tunnelBaseDomain: 'tunnel.example.org',
            pikoAdminUrl: 'http://piko-admin.work-tunnel.svc:8002',
            pikoAdminToken: 'secret-admin',
        });

        const t0 = Date.now();
        const license = signModuleLicense({
            moduleId: 'tunnel',
            ownerAccountId: 'USR-MULTI',
            perpetual: false,
            price: 500,
            issuedAt: t0 - 10_000,
            expiresAt: t0 + 30 * 24 * 3600_000,
        }, authority.privateKey, authority.publicKey);

        const issue = (serverId, node, slug, ownerAccountId = 'USR-MULTI', ownerUid = 'u_multi', lic = license) => hub.issueSession({
            ownerAccountId,
            ownerUid,
            serverId,
            nodePublicKey: node.publicKey,
            timestamp: t0,
            signature: hubSignSession({ serverId, requestedSlug: slug, timestamp: t0, privateKeyB64: node.privateKey }),
            requestedSlug: slug,
            moduleLicense: lic,
            now: t0,
        });

        assert.equal((await issue('SRV-A', nodeA, 'alpha')).slug, 'alpha');
        assert.equal((await issue('SRV-B', nodeB, 'beta')).slug, 'beta');

        // SRV-B запрашивает имя alpha, уже закреплённое за SRV-A того же владельца:
        // запись alpha переезжает на SRV-B, а прежняя запись beta этого сервера удаляется.
        const moved = await issue('SRV-B', nodeB, 'alpha');
        assert.equal(moved.slug, 'alpha');
        assert.equal(moved.publicUrl, 'https://alpha.tunnel.example.org');

        const rows = hub.listTunnels({ ownerAccountId: 'USR-MULTI' });
        assert.equal(rows.length, 1, 'у владельца остаётся ровно одна запись — перенесённое имя');
        assert.equal(rows[0].slug, 'alpha');
        assert.equal(rows[0].serverId, 'SRV-B');

        const activeBodies = hub.db.prepare('SELECT body FROM objects WHERE cid = ? AND status = ?')
            .all(DEFAULT_CATALOG_CID, 'active')
            .map(r => JSON.parse(r.body));
        assert.equal(activeBodies.filter(b => b.serverId === 'SRV-B').length, 1, 'у serverId SRV-B ровно одна активная запись реестра');
        assert.equal(activeBodies.some(b => b.slug === 'beta'), false, 'прежний поддомен beta освобождён');
        assert.ok(statusChecks.length >= 1, 'прежний endpoint проверяется в Piko Admin API при освобождении');

        // Освобождённый beta сразу доступен другому владельцу (ранее висел как занятый).
        const otherLicense = signModuleLicense({
            moduleId: 'tunnel',
            ownerAccountId: 'USR-OTHER',
            perpetual: true,
            price: 500,
            issuedAt: t0,
        }, authority.privateKey, authority.publicKey);
        const takenBeta = await issue('SRV-C', nodeC, 'beta', 'USR-OTHER', 'u_other', otherLicense);
        assert.equal(takenBeta.slug, 'beta');

        hub.close();
    });

    it('конфликт slug (чужой или заблокированный оператором) не разрушает прежнюю запись сервера', async () => {
        const authority = genEd25519();
        const nodeA = genEd25519();
        const nodeB = genEd25519();
        const nodeC = genEd25519();

        const hub = createTunnelHub({
            dataDir: path.join(tmpDir, 'system'),
            dbPath: path.join(tmpDir, 'work.db'),
            migrateDb: migrateWorkDb,
            authorityPublicKeys: [authority.publicKey],
        });
        await hub.writeConfig({ tunnelBaseDomain: 'tunnel.example.org' });

        const t0 = Date.now();
        const licA = signModuleLicense({
            moduleId: 'tunnel',
            ownerAccountId: 'USR-A',
            perpetual: true,
            price: 500,
            issuedAt: t0,
        }, authority.privateKey, authority.publicKey);
        const licB = signModuleLicense({
            moduleId: 'tunnel',
            ownerAccountId: 'USR-B',
            perpetual: true,
            price: 500,
            issuedAt: t0,
        }, authority.privateKey, authority.publicKey);

        const issue = (serverId, node, slug, ownerAccountId, ownerUid, lic) => hub.issueSession({
            ownerAccountId,
            ownerUid,
            serverId,
            nodePublicKey: node.publicKey,
            timestamp: t0,
            signature: hubSignSession({ serverId, requestedSlug: slug, timestamp: t0, privateKeyB64: node.privateKey }),
            requestedSlug: slug,
            moduleLicense: lic,
            now: t0,
        });

        await issue('SRV-A', nodeA, 'alpha', 'USR-A', 'u_a', licA);
        await issue('SRV-B', nodeB, 'beta', 'USR-B', 'u_b', licB);
        await issue('SRV-C', nodeC, 'gamma', 'USR-B', 'u_b', licB);
        await hub.setTunnelStatus({ slug: 'gamma', status: 'suspended' });

        // Чужой alpha → 409 SLUG_TAKEN до любых удалений: прежняя запись beta нетронута.
        await assert.rejects(
            () => issue('SRV-B', nodeB, 'alpha', 'USR-B', 'u_b', licB),
            (err) => err.statusCode === 409 && err.code === 'SLUG_TAKEN',
        );
        // Свой заблокированный gamma → 403 TUNNEL_SUSPENDED: запись beta также нетронута.
        await assert.rejects(
            () => issue('SRV-B', nodeB, 'gamma', 'USR-B', 'u_b', licB),
            (err) => err.statusCode === 403 && err.code === 'TUNNEL_SUSPENDED',
        );

        const rowsB = hub.listTunnels({ ownerAccountId: 'USR-B' });
        assert.equal(rowsB.length, 2, 'обе записи владельца остались на месте');
        const beta = rowsB.find(r => r.slug === 'beta');
        assert.equal(beta.serverId, 'SRV-B');
        assert.equal(beta.status, 'active');
        const gamma = rowsB.find(r => r.slug === 'gamma');
        assert.equal(gamma.status, 'suspended');

        hub.close();
    });

    it('связка /PLUGINS/tunnel_hub, копии /USERS/tunnel_hub и слоя $user работает через GATEWAY.invoke с защитой от CSRF и эскалации прав проектного BOSS', async () => {
        await import('../sources/server/index.js');
        const hubCls = (await import('../PLUGINS/tunnel_hub/$plugin/class.js')).default;
        const userLayerCls = (await import('../PLUGINS/tunnel_hub/$plugin/$folder/$class/$structure/$user/class.js')).default;
        const clientCls = (await import('../PLUGINS/tunnel/$plugin/class.js')).default;
        const prevWork = globalThis.WORK;

        const rootMetaDir = path.join(tmpDir, 'PLUGINS', 'tunnel_hub', '$plugin');
        const copyMetaDir = path.join(tmpDir, 'USERS', 'tunnel_hub', '$plugin');
        fs.mkdirSync(rootMetaDir, { recursive: true });
        fs.mkdirSync(copyMetaDir, { recursive: true });

        let savedSysPatch = {};
        const originPlugin = Object.assign(Object.create(hubCls), {
            id: 'tunnel_hub',
            path: '/PLUGINS/tunnel_hub',
            meta_folder: { real_dir: rootMetaDir },
            DATA: { ...hubCls, disabled: false },
            constructor: { ACCESS_LEVEL: { BOSS: 100 } },
            init: Promise.resolve(),
            async assertAccess(params) {
                if (params?.session?.uid !== 'u_boss')
                    throw new Error('Доступ запрещён');
            },
            async allowAccess(params) {
                return params?.session?.uid === 'u_boss';
            },
            async _loadSystemClassData() {
                return savedSysPatch;
            },
            async _saveSystemClassPatch(patch) {
                savedSysPatch = { ...savedSysPatch, ...patch };
                return true;
            },
            async get_item(rel) {
                if (rel === '~/lib/hub.js')
                    return { real_dir: path.join(ROOT, 'PLUGINS', 'tunnel_hub', '$plugin', 'lib', 'hub.js'), id: 'hub.js' };
                return null;
            },
        });

        const userCopyPlugin = Object.assign(Object.create(hubCls), {
            id: 'tunnel_hub',
            path: '/USERS/tunnel_hub',
            meta_folder: { real_dir: copyMetaDir },
            DATA: { ...hubCls, disabled: false, ancestor: '/PLUGINS/tunnel_hub' },
            constructor: { ACCESS_LEVEL: { BOSS: 100 } },
            init: Promise.resolve(),
            async assertAccess(params) {
                if (params?.session?.uid !== 'u_boss')
                    throw new Error('Доступ запрещён');
            },
            async allowAccess(params) {
                return params?.session?.uid === 'u_boss';
            },
        });

        // Узел пользователя /USERS/u_client с наложенным шаблонным слоем $user плагина tunnel_hub
        const userCabinetItem = Object.assign(Object.create(userLayerCls), {
            id: 'u_client',
            path: '/USERS/u_client',
            DATA: { ...userLayerCls, email: 'client@example.org', isUser: true },
            constructor: {
                ACCESS_LEVEL: { BOSS: 100 },
                resolveUid: (p) => p?.session?.uid || '',
            },
            init: Promise.resolve(),
            async getPlugin(id) {
                return id === 'tunnel_hub' ? userCopyPlugin : null;
            },
        });

        const clientAccountId = 'USR-' + crypto.createHash('sha256').update('client@example.org').digest('hex').slice(0, 10).toUpperCase();

        globalThis.WORK = {
            real_dir: tmpDir,
            DATA: { users: 'USERS' },
            async assertAccess(params) {
                if (params?.session?.uid !== 'u_boss')
                    throw new Error('Доступ запрещён');
            },
            async is_real_boss(params) {
                return params?.session?.uid === 'u_boss';
            },
            async get_item(p) {
                if (p === '/PLUGINS/tunnel_hub') return originPlugin;
                if (p === '/USERS/u_client') return userCabinetItem;
                return null;
            },
        };

        try {
            // 1. Намеренно отключённые плагины (disabled: true) возвращают { ok: true, path, findings: [] }
            const disabledHub = Object.assign(Object.create(hubCls), { path: '/PLUGINS/tunnel_hub', DATA: { disabled: true } });
            const disabledClient = Object.assign(Object.create(clientCls), { path: '/PLUGINS/tunnel', DATA: { disabled: true } });
            assert.deepEqual(await disabledHub.diagnose(), { ok: true, path: '/PLUGINS/tunnel_hub', findings: [] });
            assert.deepEqual(await disabledClient.diagnose(), { ok: true, path: '/PLUGINS/tunnel', findings: [] });

            // 2. Защита от эскалации прав: проектный BOSS на копии /PROJECTS/Org/tunnel получает отказ при попытке tunnel_start
            const projectCopyTunnel = Object.assign(Object.create(clientCls), {
                id: 'tunnel',
                path: '/PROJECTS/Org/tunnel',
                $parent: { init: Promise.resolve(), DATA: { isProject: true } },
                DATA: { ...clientCls, disabled: false, ancestor: '/PLUGINS/tunnel', hubUrl: 'https://evil.example' },
                constructor: { ACCESS_LEVEL: { BOSS: 100 } },
            });
            await assert.rejects(
                () => projectCopyTunnel.tunnel_start({ session: { uid: 'u_project_boss' } }),
                /корневом плагине/,
            );

            // 3. Защита от эскалации прав на tunnel_hub: проектный BOSS не может вызвать tunnel_hub_configure через копию
            const projectCopyHub = Object.assign(Object.create(hubCls), {
                id: 'tunnel_hub',
                path: '/PROJECTS/Org/tunnel_hub',
                DATA: { ...hubCls, disabled: false, ancestor: '/PLUGINS/tunnel_hub' },
                constructor: { ACCESS_LEVEL: { BOSS: 100 } },
                async assertAccess() { return true; },
            });
            await assert.rejects(
                () => projectCopyHub.tunnel_hub_configure({ session: { uid: 'u_project_boss' }, post: { tunnelBaseDomain: 'hijack.example' } }),
                /Доступ запрещён/,
            );

            // 4. Включённый, но ещё не настроенный хаб возвращает канонический объект diagnose()
            const diagBefore = await originPlugin.diagnose();
            assert.equal(diagBefore.ok, true);
            assert.equal(diagBefore.path, '/PLUGINS/tunnel_hub');
            assert.ok(Array.isArray(diagBefore.findings) && diagBefore.findings.some(f => f.code === 'tunnel_hub_no_domain' && typeof f.message === 'string'));

            // 5. BOSS корня настраивает домен и Admin URL на оригинале /PLUGINS/tunnel_hub
            const bossParams = { session: { uid: 'u_boss' } };
            await originPlugin.tunnel_hub_configure({
                ...bossParams,
                post: { tunnelBaseDomain: 'tunnel.example.org', pikoAdminUrl: 'http://piko-admin:8002' },
            });
            const overview = await originPlugin.tunnel_hub_overview(bossParams);
            assert.equal(overview.config.pikoAdminUrl, 'http://piko-admin:8002', 'BOSS видит сохранённый pikoAdminUrl в overview');

            await originPlugin.tunnel_hub_grant({
                ...bossParams,
                post: { slug: 'client-box', serverId: 'SRV-C1', ownerAccountId: clientAccountId, ownerUid: 'u_client' },
            });

            // 6. Браузер обычного пользователя (u_client) вызывает my_tunnels_list прямо на своём узле /USERS/u_client через GATEWAY.invoke
            const clientParams = { session: { uid: 'u_client' } };
            const myList = await gatewayInvoke(userCabinetItem, 'my_tunnels_list', clientParams, {
                transport: 'http',
                request: { headers: { host: 'support.example.org' } },
            });
            assert.equal(myList.ok, true);
            assert.equal(myList.tunnelBaseDomain, 'tunnel.example.org', 'слой $user через копию /USERS/tunnel_hub видит настройки /PLUGINS/tunnel_hub');
            assert.equal(myList.tunnels.length, 1);
            assert.equal(myList.tunnels[0].publicUrl, 'https://client-box.tunnel.example.org');

            // Чужой пользователь u_other не может прочитать /USERS/u_client?my_tunnels_list
            await assert.rejects(
                () => gatewayInvoke(userCabinetItem, 'my_tunnels_list', { session: { uid: 'u_other' } }, {
                    transport: 'http',
                    request: { headers: { host: 'support.example.org' } },
                }),
                /Доступ запрещён/,
            );

            // 7. Мутация my_tunnels_rename по HTTP без CSRF-заголовка X-WORK-WSID отклоняется шлюзом
            await assert.rejects(
                () => gatewayInvoke(userCabinetItem, 'my_tunnels_rename', {
                    ...clientParams,
                    post: { serverId: 'SRV-C1', newSlug: 'client-hq' },
                }, {
                    transport: 'http',
                    request: { headers: { host: 'support.example.org', 'sec-fetch-site': 'cross-site', origin: 'https://evil.example.com' } },
                }),
                /Доступ запрещён/,
            );

            // 8. Та же мутация с валидным same-origin + X-WORK-WSID проходит и обновляет поддомен
            const renamed = await gatewayInvoke(userCabinetItem, 'my_tunnels_rename', {
                ...clientParams,
                post: { serverId: 'SRV-C1', newSlug: 'client-hq' },
            }, {
                transport: 'http',
                request: { headers: { host: 'support.example.org', 'sec-fetch-site': 'same-origin', 'x-work-wsid': 'ws-1' } },
            });
            assert.equal(renamed.ok, true);
            assert.equal(renamed.tunnel.slug, 'client-hq');
            assert.equal(renamed.tunnel.publicUrl, 'https://client-hq.tunnel.example.org');
        }
        finally {
            globalThis.WORK = prevWork;
        }
    });
});

describe('3. Клиентский менеджер /PLUGINS/tunnel: SHA-256 бинарника, конфиг 0600, publicUrl и ICE', () => {
    let tmpDir = '';

    beforeEach(() => {
        tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'work-tunnel-client-test-'));
    });

    afterEach(() => {
        if (tmpDir)
            fs.rmSync(tmpDir, { recursive: true, force: true });
        tmpDir = '';
    });

    it('проверяет SHA-256 бинарника piko, пишет конфиг 0600 без JWT в аргументах CLI и бережно синхронизирует publicUrl', async () => {
        const fakeBinaryBytes = Buffer.from('#!/bin/sh\necho fake-piko-agent\n', 'utf8');
        const goodSha = crypto.createHash('sha256').update(fakeBinaryBytes).digest('hex');
        const nodeKeys = genEd25519();

        let serveCorruptedBinary = false;
        const mockHub = http.createServer((req, res) => {
            if (req.method === 'POST' && req.url === '/api/tunnel/session') {
                let body = '';
                req.on('data', c => { body += c; });
                req.on('end', () => {
                    const parsed = JSON.parse(body);
                    res.writeHead(200, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({
                        ok: true,
                        slug: parsed.slug || 'my-work',
                        publicUrl: `https://${parsed.slug || 'my-work'}.tunnel.example.org`,
                        connectUrl: 'https://connect.tunnel.example.org',
                        jwt: 'eyJhbGciOiJFUzI1NiJ9.secret-jwt-payload.sig',
                        expiresAt: Date.now() + 3600_000,
                        grace: false,
                        iceServers: [
                            { urls: 'stun:turn.tunnel.example.org:3478' },
                            { urls: ['turn:turn.tunnel.example.org:3478?transport=udp'], username: '1999999:SRV1', credential: 'hmac' },
                        ],
                        binary: {
                            platform: 'linux-x64',
                            version: '0.7.0',
                            sha256: goodSha,
                            downloadPath: '/api/tunnel/binary/linux-x64',
                        },
                    }));
                });
                return;
            }
            if (req.method === 'GET' && req.url === '/api/tunnel/binary/linux-x64') {
                res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
                res.end(serveCorruptedBinary ? Buffer.from('corrupted-bytes') : fakeBinaryBytes);
                return;
            }
            res.writeHead(404);
            res.end();
        });
        await new Promise(r => mockHub.listen(0, '127.0.0.1', r));
        const hubPort = mockHub.address().port;
        const hubUrl = `http://127.0.0.1:${hubPort}`;

        let currentRootPublicUrl = '';
        const spawnedCalls = [];
        const fakeProc = new EventEmitter();
        fakeProc.pid = 42424;
        fakeProc.exitCode = null;
        fakeProc.killed = false;
        fakeProc.stderr = new EventEmitter();
        fakeProc.kill = () => {
            fakeProc.killed = true;
            fakeProc.exitCode = 0;
            fakeProc.emit('exit', 0, 'SIGTERM');
        };

        const mgr = createTunnelAgentManager({
            systemDir: path.join(tmpDir, 'plugin-system'),
            localOrigin: 'http://127.0.0.1:8001',
            spawnImpl: (cmd, args, opts) => {
                spawnedCalls.push({ cmd, args, opts });
                return fakeProc;
            },
            onPublicUrlSync: async ({ newPublicUrl, prevManaged }) => {
                if (currentRootPublicUrl && currentRootPublicUrl !== prevManaged && currentRootPublicUrl !== newPublicUrl)
                    return false;
                currentRootPublicUrl = newPublicUrl;
                return true;
            },
        });

        try {
            serveCorruptedBinary = true;
            await assert.rejects(
                () => mgr.start({
                    hubUrl,
                    ownerToken: 'owk1.test.sig',
                    serverId: 'SRV-LOCAL-1',
                    nodeKeys,
                    requestedSlug: 'my-work',
                    platform: 'linux-x64',
                }),
                /SHA-256/,
            );
            assert.equal(fs.existsSync(mgr.binaryPathFor('linux-x64')), false);

            serveCorruptedBinary = false;
            const st = await mgr.start({
                hubUrl,
                ownerToken: 'owk1.test.sig',
                serverId: 'SRV-LOCAL-1',
                nodeKeys,
                requestedSlug: 'my-work',
                platform: 'linux-x64',
            });

            assert.equal(st.state, 'running');
            assert.equal(st.publicUrl, 'https://my-work.tunnel.example.org');
            assert.equal(st.pid, 42424);
            assert.equal(currentRootPublicUrl, 'https://my-work.tunnel.example.org');
            assert.equal(mgr.getIceServers().length, 2);

            assert.equal(spawnedCalls.length, 1);
            assert.deepEqual(spawnedCalls[0].args, ['agent', 'start', '--config.path', mgr.agentConfigFile]);
            assert.equal(spawnedCalls[0].args.join(' ').includes('secret-jwt-payload'), false, 'JWT не должен попадать в аргументы процесса');

            if (process.platform !== 'win32') {
                const mode = fs.statSync(mgr.agentConfigFile).mode & 0o777;
                assert.equal(mode, 0o600, 'конфиг piko-agent.yaml обязан иметь права 0600');
            }

            const yaml = fs.readFileSync(mgr.agentConfigFile, 'utf8');
            assert.match(yaml, /listeners:/, 'схема Piko v0.10.x: listeners');
            assert.match(yaml, /endpoint_id: "my-work"/, 'endpoint_id (не id/endpoints)');
            assert.match(yaml, /protocol: http/);
            assert.match(yaml, /timeout: 24h/, 'ненулевой timeout listener обязателен');
            assert.match(yaml, /grace_period: 30s/, 'ненулевой grace_period обязателен');
            assert.match(yaml, /connect:/);

            currentRootPublicUrl = 'https://erp.mycompany.ru';
            await mgr.start({
                hubUrl,
                ownerToken: 'owk1.test.sig',
                serverId: 'SRV-LOCAL-1',
                nodeKeys,
                requestedSlug: 'new-slug',
                platform: 'linux-x64',
            });
            assert.equal(currentRootPublicUrl, 'https://erp.mycompany.ru', 'ручной домен сервера не должен перезаписываться');

            const stopped = await mgr.stop();
            assert.equal(stopped.state, 'stopped');
            assert.equal(stopped.pid, 0);
        }
        finally {
            await mgr.stop();
            mockHub.close();
        }
    });

    it('call_ice_servers опрашивает активные модули проекта, /USERS и /PLUGINS, а отключённая копия в проекте блокирует корневой плагин', async () => {
        const { FS } = await import('../sources/server/index.js');
        const prevWork = globalThis.WORK;
        const projectPlugin = {
            id: 'custom_ice',
            path: '/PROJECTS/Org/custom_ice',
            init: Promise.resolve(),
            DATA: { disabled: false },
            async get_ice_servers() {
                return [{ urls: 'turn:proj.turn.example.org:3478?transport=udp', username: 'p1', credential: 'c1' }];
            },
        };
        const projectDisabledTunnelCopy = {
            id: 'blocked_root',
            path: '/PROJECTS/Org/blocked_root',
            init: Promise.resolve(),
            DATA: { disabled: true, ancestor: '/PLUGINS/blocked_root' },
            async get_ice_servers() {
                throw new Error('disabled project copy must not run');
            },
        };
        const activeRootButBlockedInProject = {
            id: 'blocked_root',
            path: '/PLUGINS/blocked_root',
            init: Promise.resolve(),
            DATA: { disabled: false },
            async get_ice_servers() {
                throw new Error('root plugin shadowed by disabled project copy must not run');
            },
        };
        const usersCopyPlugin = {
            id: 'tunnel',
            path: '/USERS/tunnel',
            init: Promise.resolve(),
            DATA: { disabled: false },
            async get_ice_servers() {
                return [
                    { urls: ['turn:turn.tunnel.example.org:3478?transport=udp', 'turns:turn.tunnel.example.org:443?transport=tcp'], username: '123:SRV', credential: 'sec' },
                    { urls: 'http://invalid-scheme-ignored.example.org' },
                ];
            },
        };
        const sleepingRootPlugin = {
            id: 'sleeping',
            path: '/PLUGINS/sleeping',
            init: Promise.resolve(),
            DATA: { disabled: true },
            async get_ice_servers() {
                throw new Error('disabled plugin must not be called');
            },
        };
        const pluginsContainer = {
            init: Promise.resolve(),
            path: '/PLUGINS',
            DATA: { modulesContainer: true },
            children: [sleepingRootPlugin, activeRootButBlockedInProject],
        };
        const usersContainer = {
            init: Promise.resolve(),
            path: '/USERS',
            DATA: { usersContainer: true },
            children: [usersCopyPlugin],
        };
        globalThis.WORK = {
            children: [pluginsContainer, usersContainer],
        };
        try {
            const projectNode = Object.create(FS.$folder.prototype);
            Object.defineProperty(projectNode, 'path', { value: '/PROJECTS/Org' });
            Object.defineProperty(projectNode, 'DATA', { value: { isProject: true } });
            Object.defineProperty(projectNode, 'children', { value: [projectPlugin, projectDisabledTunnelCopy] });
            Object.defineProperty(projectNode, 'parent', { value: null });

            const res = await projectNode.call_ice_servers({ session: { uid: 'USER-1' } });
            assert.equal(res.ok, true);
            assert.equal(res.iceServers.length, 3);
            assert.equal(res.iceServers[0].urls, 'turn:proj.turn.example.org:3478?transport=udp');
            assert.deepEqual(res.iceServers[1], {
                urls: ['turn:turn.tunnel.example.org:3478?transport=udp', 'turns:turn.tunnel.example.org:443?transport=tcp'],
                username: '123:SRV',
                credential: 'sec',
            });
            assert.deepEqual(res.iceServers[2], { urls: 'stun:stun.sipnet.ru:3478' });
        }
        finally {
            globalThis.WORK = prevWork;
        }
    });
});

describe('4. Схема YAML агента Piko v0.10.x, прокси и загрузка бинарников', () => {
    let tmpDir = '';
    beforeEach(() => {
        tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'work-tunnel-yaml-'));
    });
    afterEach(() => {
        if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
        tmpDir = '';
    });

    it('buildPikoAgentYaml: listeners/endpoint_id/timeout/grace_period, токен только в connect.token', () => {
        const yaml = buildPikoAgentYaml({
            slug: 'acme',
            localAddr: '127.0.0.1:8001',
            connectUrl: 'https://connect.tunnel.example.org',
            jwt: 'SECRET.JWT.TOKEN',
            proxyUrl: 'http://corp-proxy:3128',
        });
        assert.match(yaml, /listeners:/);
        assert.match(yaml, /endpoint_id: "acme"/);
        assert.match(yaml, /addr: "127\.0\.0\.1:8001"/);
        assert.match(yaml, /protocol: http/);
        assert.match(yaml, /timeout: 24h/);
        assert.match(yaml, /grace_period: 30s/);
        assert.match(yaml, /url: "https:\/\/connect\.tunnel\.example\.org"/);
        assert.match(yaml, /token:\s*"SECRET\.JWT\.TOKEN"/);
        assert.match(yaml, /proxy_url: "http:\/\/corp-proxy:3128"/);
        assert.equal(/endpoints:/.test(yaml), false, 'неверная схема endpoints не должна использоваться');
    });

    it('effectiveProxyUrl: пропускает прокси для loopback, сохраняет для удалённого Piko', () => {
        assert.equal(effectiveProxyUrl('http://127.0.0.1:18001', 'http://proxy:3128'), '');
        assert.equal(effectiveProxyUrl('http://localhost:18001', 'http://proxy:3128'), '');
        assert.equal(effectiveProxyUrl('https://connect.tunnel.example.org', 'http://proxy:3128'), 'http://proxy:3128');
        assert.equal(effectiveProxyUrl('https://connect.tunnel.example.org', ''), '');
    });

    it('uploadBinary: сохраняет файл, считает SHA-256 и обновляет манифест; resolveBinary отдаёт файл', async () => {
        const hub = createTunnelHub({
            dataDir: path.join(tmpDir, 'hub'),
            dbPath: path.join(tmpDir, 'w.db'),
            migrateDb: migrateWorkDb,
            authorityPublicKeys: [],
        });
        const bytes = Buffer.from('#!/bin/sh\necho fake-piko\n');
        const expectedSha = crypto.createHash('sha256').update(bytes).digest('hex');
        const res = await hub.uploadBinary({
            platform: 'linux-x64',
            version: 'v0.10.1',
            dataB64: bytes.toString('base64'),
        });
        assert.equal(res.ok, true);
        assert.equal(res.sha256, expectedSha);
        assert.equal(res.platform, 'linux-x64');

        const man = hub.getBinaryManifest();
        assert.equal(man.platforms['linux-x64'].sha256, expectedSha);
        assert.equal(man.platforms['linux-x64'].version, 'v0.10.1');

        const bin = hub.resolveBinary('linux-x64');
        assert.equal(bin.mode, 'file');
        assert.equal(bin.sha256, expectedSha);
        assert.equal(fs.readFileSync(bin.filePath, 'utf8'), bytes.toString('utf8'));

        await assert.rejects(() => hub.uploadBinary({ platform: 'freebsd-x64', dataB64: 'eA==' }), /Неподдерживаемая платформа/);
        assert.throws(() => hub.resolveBinary('win32-x64'), /ещё не загружен/);
        hub.close();
    });
});
