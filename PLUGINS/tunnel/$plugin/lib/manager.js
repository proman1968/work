/**
 * Клиентский менеджер процесса `piko agent` плагина `/PLUGINS/tunnel`:
 *  - криптографическая авторизация на `/api/tunnel/session` (`owk1` + Ed25519 `node-key.json` + `WORK-MOD-LIC-v1`);
 *  - скачивание и строгая проверка `SHA-256` бинарника `piko` в `$plugin/#system/bin/`;
 *  - запись защищённого конфига `$plugin/#system/piko-agent.yaml` с правами `0600` (без утечки JWT в `ps aux`);
 *  - идемпотентный запуск/остановка дочернего процесса `piko agent start`, фоновое продление JWT
 *    с мягким перезапуском агента (Piko отключает upstream по истечении токена);
 *  - бережная синхронизация выданного HTTPS-адреса с `publicUrl` корня WORK (без затирания ручного домена).
 *
 * Схема YAML соответствует Piko v0.10.x (agent/config/config.go): `listeners[].endpoint_id/addr/timeout`,
 * `connect.url/token/timeout/proxy_url`, обязательный ненулевой `grace_period`.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export const TUNNEL_SESSION_PROTOCOL = 'WORK-TUNNEL-SESSION-v1';

/** Коды отказа хаба, означающие окончательный отзыв доступа (агент останавливается). */
const REVOCATION_CODES = new Set(['LICENSE_REQUIRED', 'TUNNEL_SUSPENDED', 'SLUG_IN_QUARANTINE', 'INVALID_NODE_SIGNATURE']);

/**
 * Идемпотентное решение системной подсистемы автозапуска/автостопа (без побочных эффектов).
 *  - 'stop': плагин выключен, лицензии нет/истекла за пределами grace, или BOSS явно остановил (manualOverride='stop');
 *  - 'start': лицензия действительна (включая grace), BOSS не останавливал, агент не запущен;
 *  - 'none': агент уже работает/подключается — ничего не делать.
 * licValid должен учитывать grace (checkModuleLicenseSync.valid), чтобы не останавливать агент в буфере.
 */
export function decideTunnelAutoAction({ disabled = false, licValid = false, manualIntent = null, state = 'stopped' } = {}) {
    if (disabled || !licValid || manualIntent === 'stop')
        return 'stop';
    if (state === 'running' || state === 'starting')
        return 'none';
    return 'start';
}

export function resolvePlatformKey(plat = process.platform, arch = process.arch) {
    const p = String(plat || '').toLowerCase();
    const a = String(arch || '').toLowerCase();
    if (p === 'win32' && a === 'x64') return 'win32-x64';
    if (p === 'linux' && a === 'x64') return 'linux-x64';
    if (p === 'linux' && a === 'arm64') return 'linux-arm64';
    if (p === 'darwin' && a === 'arm64') return 'darwin-arm64';
    if (p === 'darwin' && a === 'x64') return 'darwin-x64';
    return `${p}-${a}`;
}

export function normalizeSlug(raw = '') {
    return String(raw || '').trim().toLowerCase();
}

function isLoopbackHost(host) {
    const h = String(host || '').toLowerCase().replace(/^\[|\]$/g, '');
    return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h.startsWith('127.');
}

/** Прокси не нужен для loopback-адресов Piko (иначе локальный E2E/тест идёт через внешний прокси). */
export function effectiveProxyUrl(connectUrl, requestedProxyUrl) {
    if (!requestedProxyUrl)
        return '';
    try {
        if (isLoopbackHost(new URL(connectUrl).hostname))
            return '';
    }
    catch { /* некорректный URL — оставляем как есть */ }
    return requestedProxyUrl;
}

export function signSessionRequest({ serverId = '', requestedSlug = '', timestamp = Date.now(), privateKeyB64 = '' } = {}) {
    const priv = crypto.createPrivateKey({
        key: Buffer.from(String(privateKeyB64), 'base64'),
        format: 'der',
        type: 'pkcs8',
    });
    const input = `${TUNNEL_SESSION_PROTOCOL}:${String(serverId || '')}:${normalizeSlug(requestedSlug)}:${Number(timestamp || 0)}`;
    return crypto.sign(null, Buffer.from(input, 'utf8'), priv).toString('base64');
}

export function computeFileSha256Sync(filePath) {
    const buf = fs.readFileSync(filePath);
    return crypto.createHash('sha256').update(buf).digest('hex').toLowerCase();
}

/** YAML конфигурации `piko agent start` (Piko v0.10.x). */
export function buildPikoAgentYaml({ slug, localAddr, connectUrl, jwt, proxyUrl = '' }) {
    const esc = s => String(s || '').replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    const lines = [
        'listeners:',
        `  - endpoint_id: "${esc(slug)}"`,
        `    addr: "${esc(localAddr)}"`,
        '    protocol: http',
        '    timeout: 24h',
        'connect:',
        `  url: "${esc(connectUrl)}"`,
        `  token: "${esc(jwt)}"`,
        '  timeout: 30s',
    ];
    if (proxyUrl)
        lines.push(`  proxy_url: "${esc(proxyUrl)}"`);
    lines.push('grace_period: 30s', '');
    return lines.join('\n');
}

export function createTunnelAgentManager({
    systemDir,
    localOrigin = 'http://127.0.0.1:8001',
    fetchImpl = globalThis.fetch,
    spawnImpl = spawn,
    onPublicUrlSync = null,
    onStateChange = null,
} = {}) {
    fs.mkdirSync(systemDir, { recursive: true });
    const binDir = path.join(systemDir, 'bin');
    const stateFile = path.join(systemDir, 'state.json');
    const agentConfigFile = path.join(systemDir, 'piko-agent.yaml');

    let childProc = null;
    let refreshTimer = null;
    let stopping = false;
    let stderrTail = '';
    let runtime = {
        state: 'stopped', // stopped | starting | running | error
        slug: '',
        publicUrl: '',
        connectUrl: '',
        pid: 0,
        grace: false,
        graceUntil: null,
        expiresAt: 0,
        connectedAt: 0,
        lastError: '',
        iceServers: [],
        iceExpiresAt: 0,
    };
    let lastStartArgs = null;
    let activeBinaryPath = '';

    function readPersistedState() {
        try {
            if (!fs.existsSync(stateFile))
                return {};
            return JSON.parse(fs.readFileSync(stateFile, 'utf8')) || {};
        }
        catch {
            return {};
        }
    }

    function writePersistedState(patch = {}) {
        const next = { ...readPersistedState(), ...patch, updatedAt: Date.now() };
        const tmp = `${stateFile}.tmp-${process.pid}`;
        fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
        fs.renameSync(tmp, stateFile);
        return next;
    }

    /** Персистентное намерение BOSS: 'stop' подавляет автозапуск до явного tunnel_start; 'start'/null разрешают. */
    function getManualIntent() {
        const v = String(readPersistedState().manualOverride || '').trim();
        return (v === 'stop' || v === 'start') ? v : null;
    }

    function setManualIntent(intent) {
        const v = (intent === 'stop' || intent === 'start') ? intent : null;
        writePersistedState({ manualOverride: v });
        return v;
    }

    function notify(ok, err = '') {
        if (typeof onStateChange === 'function') {
            try { onStateChange({ ok, error: err, runtime: getStatus() }); } catch { /* ignore */ }
        }
    }

    function binaryPathFor(platform = resolvePlatformKey()) {
        const exe = String(platform).startsWith('win32') ? 'piko.exe' : 'piko';
        return path.join(binDir, exe);
    }

    async function ensureBinary({ hubUrl, platform = resolvePlatformKey(), binaryMeta = null } = {}) {
        fs.mkdirSync(binDir, { recursive: true });
        const targetPath = binaryPathFor(platform);
        let expectedSha = String(binaryMeta?.sha256 || '').trim().toLowerCase();
        let downloadPath = String(binaryMeta?.downloadPath || `/api/tunnel/binary/${encodeURIComponent(platform)}`);

        if (!expectedSha) {
            const manRes = await fetchImpl(`${hubUrl}/api/tunnel/binary/manifest`);
            if (!manRes?.ok)
                throw new Error(`Не удалось получить манифест бинарника агента (HTTP ${manRes?.status || 0})`);
            const man = await manRes.json();
            const entry = man?.platforms?.[platform];
            if (!entry?.sha256)
                throw new Error(`На сервере отсутствует сборка агента piko для платформы ${platform}`);
            expectedSha = String(entry.sha256).trim().toLowerCase();
            if (entry.downloadPath)
                downloadPath = String(entry.downloadPath);
        }

        if (!/^[0-9a-f]{64}$/.test(expectedSha))
            throw new Error('Некорректная контрольная сумма SHA-256 бинарника piko в манифесте');

        if (fs.existsSync(targetPath)) {
            const localSha = computeFileSha256Sync(targetPath);
            if (localSha === expectedSha)
                return { binaryPath: targetPath, sha256: localSha, downloaded: false };
        }

        const dlUrl = /^https?:\/\//i.test(downloadPath) ? downloadPath : `${hubUrl}${downloadPath}`;
        const res = await fetchImpl(dlUrl);
        if (!res?.ok)
            throw new Error(`Ошибка загрузки агента piko (HTTP ${res?.status || 0})`);

        const partPath = `${targetPath}.part-${process.pid}-${Date.now()}`;
        try {
            if (res.body && typeof res.body.getReader === 'function') {
                await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(partPath, { mode: 0o755 }));
            }
            else if (typeof res.arrayBuffer === 'function') {
                const ab = await res.arrayBuffer();
                fs.writeFileSync(partPath, Buffer.from(ab), { mode: 0o755 });
            }
            else {
                throw new Error('Неподдерживаемый поток ответа при загрузке бинарника');
            }

            const actualSha = computeFileSha256Sync(partPath);
            if (actualSha !== expectedSha) {
                throw new Error(`Контрольная сумма SHA-256 агента piko не совпала (ожидалось ${expectedSha}, получено ${actualSha})`);
            }
            try { fs.chmodSync(partPath, 0o755); } catch { /* Windows */ }
            fs.renameSync(partPath, targetPath);
            return { binaryPath: targetPath, sha256: actualSha, downloaded: true };
        }
        catch (err) {
            try { if (fs.existsSync(partPath)) fs.unlinkSync(partPath); } catch { /* ignore */ }
            throw err;
        }
    }

    function writeSecureAgentConfig({ slug, localAddr, connectUrl, jwt, proxyUrl }) {
        const yaml = buildPikoAgentYaml({ slug, localAddr, connectUrl, jwt, proxyUrl });
        const tmp = `${agentConfigFile}.tmp-${process.pid}`;
        fs.writeFileSync(tmp, yaml, { encoding: 'utf8', mode: 0o600 });
        try { fs.chmodSync(tmp, 0o600); } catch { /* Windows */ }
        fs.renameSync(tmp, agentConfigFile);
        try { fs.chmodSync(agentConfigFile, 0o600); } catch { /* Windows */ }
        return agentConfigFile;
    }

    async function requestSession({
        hubUrl,
        ownerToken,
        serverId,
        nodeKeys,
        moduleLicense,
        requestedSlug = '',
        label = '',
        platform = resolvePlatformKey(),
    }) {
        const cleanHub = String(hubUrl || '').trim().replace(/\/+$/, '');
        if (!cleanHub)
            throw new Error('Не задан URL сервера поддержки (привяжите токен владельца owk1 или укажите hubUrl)');
        if (!ownerToken)
            throw new Error('Не привязан токен владельца сервера (owk1)');
        if (!nodeKeys?.publicKey || !nodeKeys?.privateKey)
            throw new Error('Отсутствует ключевая пара узла (#system/node-key.json)');

        const timestamp = Date.now();
        const signature = signSessionRequest({
            serverId,
            requestedSlug,
            timestamp,
            privateKeyB64: nodeKeys.privateKey,
        });

        const res = await fetchImpl(`${cleanHub}/api/tunnel/session`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-Work-Owner-Token': ownerToken,
            },
            body: JSON.stringify({
                serverId,
                nodePublicKey: nodeKeys.publicKey,
                timestamp,
                signature,
                slug: normalizeSlug(requestedSlug),
                label,
                moduleLicense,
                platform,
            }),
        });
        let data = null;
        try { data = await res.json(); } catch { data = null; }
        if (!res?.ok || !data?.ok) {
            const err = new Error(data?.error || `Сервер туннелей отклонил сессию (HTTP ${res?.status || 0})`);
            err.code = data?.code || '';
            err.statusCode = res?.status || 0;
            throw err;
        }
        return data;
    }

    async function applyPublicUrlIfAllowed(newPublicUrl, syncEnabled = true) {
        if (!syncEnabled || !newPublicUrl || typeof onPublicUrlSync !== 'function')
            return false;
        const persisted = readPersistedState();
        const prevManaged = String(persisted.managedPublicUrl || '').trim();
        const updated = await onPublicUrlSync({ newPublicUrl, prevManaged });
        if (updated) {
            writePersistedState({ managedPublicUrl: newPublicUrl });
        }
        return Boolean(updated);
    }

    function clearRefreshTimer() {
        if (refreshTimer) {
            clearTimeout(refreshTimer);
            refreshTimer = null;
        }
    }

    function localAddrOf(origin) {
        const u = new URL(origin);
        return `${u.hostname}:${u.port || (u.protocol === 'https:' ? 443 : 80)}`;
    }

    function spawnAgent(cfgFile) {
        const proc = spawnImpl(activeBinaryPath, ['agent', 'start', '--config.path', cfgFile], {
            stdio: ['ignore', 'pipe', 'pipe'],
            windowsHide: true,
        });
        childProc = proc;

        proc.stderr?.on?.('data', (chunk) => {
            stderrTail = (stderrTail + String(chunk || '')).slice(-1500);
        });

        proc.on?.('error', (err) => {
            if (childProc === proc) {
                runtime.state = 'error';
                runtime.lastError = String(err?.message || err);
                runtime.pid = 0;
                notify(false, runtime.lastError);
            }
        });

        proc.on?.('exit', (code, signal) => {
            if (childProc === proc) {
                childProc = null;
                runtime.pid = 0;
                if (!stopping) {
                    runtime.state = 'error';
                    runtime.lastError = stderrTail.trim() || `Процесс агента piko завершился (code=${code ?? 'null'}, signal=${signal ?? 'none'})`;
                    notify(false, runtime.lastError);
                }
            }
        });

        runtime.pid = Number(proc?.pid) || 0;
        return proc;
    }

    async function killChild() {
        if (!childProc)
            return;
        const proc = childProc;
        childProc = null;
        if (proc.exitCode !== null || proc.killed)
            return;
        await new Promise((resolve) => {
            const timer = setTimeout(() => {
                try { proc.kill('SIGKILL'); } catch { /* ignore */ }
                resolve();
            }, 35_000);
            timer.unref?.();
            proc.once('exit', () => {
                clearTimeout(timer);
                resolve();
            });
            try { proc.kill('SIGTERM'); } catch { resolve(); }
        });
    }

    /** Продление JWT: Piko отключает upstream по истечении токена, поэтому мягко перезапускаем агент. */
    function scheduleTokenRefresh() {
        clearRefreshTimer();
        if (!lastStartArgs || runtime.state !== 'running' || !runtime.expiresAt)
            return;
        const msUntilRefresh = Math.max(30_000, (runtime.expiresAt - Date.now()) - 5 * 60_000);
        refreshTimer = setTimeout(async () => {
            if (stopping || !lastStartArgs)
                return;
            try {
                const session = await requestSession(lastStartArgs);
                const cfgFile = writeSecureAgentConfig({
                    slug: session.slug,
                    localAddr: localAddrOf(lastStartArgs.localOrigin || localOrigin),
                    connectUrl: session.connectUrl,
                    jwt: session.jwt,
                    proxyUrl: effectiveProxyUrl(session.connectUrl, lastStartArgs.proxyUrl || ''),
                });
                runtime.slug = session.slug;
                runtime.publicUrl = session.publicUrl;
                runtime.connectUrl = session.connectUrl;
                runtime.expiresAt = Number(session.expiresAt) || (Date.now() + 3600_000);
                runtime.grace = Boolean(session.grace);
                runtime.graceUntil = session.graceUntil || null;
                if (Array.isArray(session.iceServers)) {
                    runtime.iceServers = session.iceServers;
                    runtime.iceExpiresAt = Date.now() + 6 * 3600_000;
                }
                writePersistedState({ lastSlug: session.slug, lastPublicUrl: session.publicUrl });
                await applyPublicUrlIfAllowed(session.publicUrl, lastStartArgs.syncPublicUrl);
                // Мягкий перезапуск: piko завершает активные запросы за grace_period, затем новый процесс с новым токеном.
                await killChild();
                if (!stopping) {
                    spawnAgent(cfgFile);
                    runtime.state = 'running';
                    runtime.connectedAt = Date.now();
                    runtime.lastError = '';
                    notify(true, '');
                }
                scheduleTokenRefresh();
            }
            catch (err) {
                if (REVOCATION_CODES.has(String(err?.code || ''))) {
                    // Доступ отозван (лицензия/блокировка/карантин) — останавливаем агент локально.
                    await stop();
                    runtime.state = 'error';
                    runtime.lastError = String(err?.message || err);
                    notify(false, runtime.lastError);
                    return;
                }
                // Временный сбой сети/хаба: повторяем через минуту, старый токен ещё действует.
                runtime.lastError = String(err?.message || err);
                notify(false, runtime.lastError);
                clearRefreshTimer();
                refreshTimer = setTimeout(() => scheduleTokenRefresh(), 60_000);
                refreshTimer.unref?.();
            }
        }, msUntilRefresh);
        refreshTimer.unref?.();
    }

    async function start(opts = {}) {
        const args = {
            hubUrl: String(opts.hubUrl || '').trim().replace(/\/+$/, ''),
            ownerToken: String(opts.ownerToken || '').trim(),
            serverId: String(opts.serverId || '').trim(),
            nodeKeys: opts.nodeKeys,
            moduleLicense: opts.moduleLicense || null,
            requestedSlug: normalizeSlug(opts.requestedSlug || ''),
            label: String(opts.label || ''),
            syncPublicUrl: opts.syncPublicUrl !== false,
            localOrigin: String(opts.localOrigin || localOrigin),
            platform: opts.platform || resolvePlatformKey(),
            skipBinaryDownload: opts.skipBinaryDownload === true,
            binaryPath: String(opts.binaryPath || ''),
            proxyUrl: opts.proxyUrl !== undefined
                ? String(opts.proxyUrl)
                : String(process.env.HTTPS_PROXY || process.env.https_proxy || ''),
        };

        stopping = false;
        runtime.state = 'starting';
        runtime.lastError = '';

        try {
            const session = await requestSession(args);
            if (args.binaryPath) {
                activeBinaryPath = args.binaryPath;
            }
            else if (!args.skipBinaryDownload) {
                const ensured = await ensureBinary({
                    hubUrl: args.hubUrl,
                    platform: args.platform,
                    binaryMeta: session.binary || null,
                });
                activeBinaryPath = ensured.binaryPath;
            }
            else {
                activeBinaryPath = binaryPathFor(args.platform);
            }

            const cfgFile = writeSecureAgentConfig({
                slug: session.slug,
                localAddr: localAddrOf(args.localOrigin),
                connectUrl: session.connectUrl,
                jwt: session.jwt,
                proxyUrl: effectiveProxyUrl(session.connectUrl, args.proxyUrl),
            });

            await killChild();
            spawnAgent(cfgFile);

            lastStartArgs = args;
            runtime = {
                state: 'running',
                slug: session.slug,
                publicUrl: session.publicUrl,
                connectUrl: session.connectUrl,
                pid: runtime.pid,
                grace: Boolean(session.grace),
                graceUntil: session.graceUntil || null,
                expiresAt: Number(session.expiresAt) || (Date.now() + 3600_000),
                connectedAt: Date.now(),
                lastError: '',
                iceServers: Array.isArray(session.iceServers) ? session.iceServers : [],
                iceExpiresAt: Date.now() + 6 * 3600_000,
            };

            writePersistedState({
                lastSlug: session.slug,
                lastPublicUrl: session.publicUrl,
            });
            await applyPublicUrlIfAllowed(session.publicUrl, args.syncPublicUrl);
            scheduleTokenRefresh();
            notify(true, '');
            return getStatus();
        }
        catch (err) {
            runtime.state = 'error';
            runtime.lastError = String(err?.message || err);
            notify(false, runtime.lastError);
            throw err;
        }
    }

    async function stop() {
        stopping = true;
        clearRefreshTimer();
        await killChild();
        runtime.state = 'stopped';
        runtime.pid = 0;
        return getStatus();
    }

    function getStatus() {
        const persisted = readPersistedState();
        return {
            state: runtime.state,
            slug: runtime.slug || persisted.lastSlug || '',
            publicUrl: runtime.publicUrl || persisted.lastPublicUrl || '',
            connectUrl: runtime.connectUrl || '',
            pid: runtime.pid || 0,
            grace: Boolean(runtime.grace),
            graceUntil: runtime.graceUntil || null,
            connectedAt: runtime.connectedAt || 0,
            lastError: runtime.lastError || '',
            lastStderr: stderrTail,
            managedPublicUrl: persisted.managedPublicUrl || '',
            hasTurn: Array.isArray(runtime.iceServers) && runtime.iceServers.length > 0,
        };
    }

    function getIceServers() {
        if (runtime.state !== 'running' && (!runtime.iceServers?.length || Date.now() > runtime.iceExpiresAt))
            return [];
        return Array.isArray(runtime.iceServers) ? runtime.iceServers : [];
    }

    return {
        start,
        stop,
        getStatus,
        getIceServers,
        getManualIntent,
        setManualIntent,
        ensureBinary,
        binaryPathFor,
        agentConfigFile,
    };
}
