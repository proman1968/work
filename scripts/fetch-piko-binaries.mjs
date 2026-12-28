#!/usr/bin/env node
/**
 * Скачивание релизных бинарников Piko и подготовка манифеста SHA-256 для tunnel_hub.
 *
 * Официальные релизы Piko (build/artifacts.sh) содержат только linux/amd64, linux/arm64,
 * darwin/amd64, darwin/arm64. Для win32-x64 бинарник собирается через Go
 * (`go install github.com/andydunstall/piko@<version>` с GOOS=windows GOARCH=amd64):
 * кросс-компиляцией с другой ОС либо нативно на самом Windows x64.
 *
 * Использование:
 *   node scripts/fetch-piko-binaries.mjs --version v0.10.1 --out ./piko-binaries
 *   node scripts/fetch-piko-binaries.mjs --platforms linux-x64,linux-arm64 --skip-windows-build
 *
 * Результат: <out>/piko-<platform>[.exe] + <out>/manifest.json.
 * Загрузите файлы на сервер поддержки через «Админка → Шлюз туннелей → Бинарники агента piko»
 * (метод tunnel_hub_binary_upload) или разместите по внешнему URL и пропишите binaries в настройках.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

const args = process.argv.slice(2);
const getArg = (flag, fallback) => {
    const idx = args.indexOf(flag);
    return (idx >= 0 && args[idx + 1]) ? args[idx + 1] : fallback;
};
const hasFlag = (flag) => args.includes(flag);

const version = getArg('--version', 'v0.10.1');
const outDir = path.resolve(getArg('--out', 'piko-binaries'));
const platforms = String(getArg('--platforms', 'linux-x64,linux-arm64,darwin-arm64,darwin-x64,win32-x64'))
    .split(',').map(s => s.trim()).filter(Boolean);

const ASSET_MAP = {
    'linux-x64': 'piko-linux-amd64',
    'linux-arm64': 'piko-linux-arm64',
    'darwin-x64': 'piko-darwin-amd64',
    'darwin-arm64': 'piko-darwin-arm64',
};

fs.mkdirSync(outDir, { recursive: true });
const manifest = { version, generatedAt: new Date().toISOString(), platforms: {} };

async function downloadAsset(platform) {
    const asset = ASSET_MAP[platform];
    const url = `https://github.com/andydunstall/piko/releases/download/${version}/${asset}`;
    console.log(`[fetch-piko] ${platform}: ${url}`);
    const res = await fetch(url);
    if (!res.ok)
        throw new Error(`HTTP ${res.status} для ${url}`);
    const buf = Buffer.from(await res.arrayBuffer());
    const fileName = `piko-${platform}`;
    const filePath = path.join(outDir, fileName);
    fs.writeFileSync(filePath, buf, { mode: 0o755 });
    const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
    manifest.platforms[platform] = { version, sha256, file: fileName, url };
    console.log(`[fetch-piko] ${platform}: ${buf.length} байт, sha256=${sha256}`);
}

function buildWindows() {
    let goBin = 'go';
    try {
        execFileSync(goBin, ['version'], { stdio: 'pipe' });
    }
    catch {
        console.warn('[fetch-piko] win32-x64: Go не найден — официальная Windows-сборка Piko отсутствует.');
        console.warn('[fetch-piko] Установите Go и повторите, либо соберите piko.exe вручную:');
        console.warn(`[fetch-piko]   GOOS=windows GOARCH=amd64 go install github.com/andydunstall/piko@${version}`);
        return;
    }
    console.log(`[fetch-piko] win32-x64: сборка через go install (GOOS=windows GOARCH=amd64, CGO_ENABLED=0)…`);
    const env = { ...process.env, GOOS: 'windows', GOARCH: 'amd64', CGO_ENABLED: '0' };
    execFileSync(goBin, ['install', `github.com/andydunstall/piko@${version}`], { env, stdio: 'inherit' });
    // go install кладёт бинарник в GOBIN (если задан) либо в bin первого GOPATH.
    // Подпапка windows_amd64 появляется только при кросс-компиляции (цель ≠ хост);
    // на самом Windows x64 сборка нативная и piko.exe лежит прямо в bin/.
    const goEnv = String(execFileSync(goBin, ['env', 'GOBIN', 'GOPATH'], { encoding: 'utf8' })).split(/\r?\n/);
    const gobin = (goEnv[0] || '').trim();
    const gopath = (goEnv[1] || '').trim().split(path.delimiter)[0];
    const candidates = [
        gobin && path.join(gobin, 'windows_amd64', 'piko.exe'),
        gobin && path.join(gobin, 'piko.exe'),
        gopath && path.join(gopath, 'bin', 'windows_amd64', 'piko.exe'),
        gopath && path.join(gopath, 'bin', 'piko.exe'),
    ].filter(Boolean);
    const built = candidates.find(p => fs.existsSync(p));
    if (!built)
        throw new Error(`Собранный piko.exe не найден; проверены пути: ${candidates.join(', ')}`);
    const buf = fs.readFileSync(built);
    const filePath = path.join(outDir, 'piko-win32-x64.exe');
    fs.writeFileSync(filePath, buf);
    const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
    manifest.platforms['win32-x64'] = { version, sha256, file: 'piko-win32-x64.exe' };
    console.log(`[fetch-piko] win32-x64: ${buf.length} байт, sha256=${sha256}`);
}

for (const platform of platforms) {
    try {
        if (platform === 'win32-x64') {
            if (!hasFlag('--skip-windows-build'))
                buildWindows();
        }
        else if (ASSET_MAP[platform]) {
            await downloadAsset(platform);
        }
        else {
            console.warn(`[fetch-piko] Неизвестная платформа: ${platform}`);
        }
    }
    catch (err) {
        console.error(`[fetch-piko] Ошибка ${platform}: ${err?.message || err}`);
        process.exitCode = 1;
    }
}

const manifestPath = path.join(outDir, 'manifest.json');
fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
console.log(`[fetch-piko] Манифест: ${manifestPath}`);
console.log(`[fetch-piko] Готово: ${Object.keys(manifest.platforms).length} платформ(ы).`);
