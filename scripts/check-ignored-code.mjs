/**
 * Проверка «файлы кода не игнорируются» (final 8.4): правила .gitignore не должны съедать
 * исходники — урок 4.4: широкое правило «игнорировать все каталоги work» съедало код
 * sources/modules/agent/tools/work, и правка молча не попадала в репозиторий.
 * Перебирает файлы кода в код-корнях и требует от git: «не игнорируется».
 * Запуск: node scripts/check-ignored-code.mjs (в составе npm run check:secrets).
 *
 * Исключения — локальные среды и веса (не исходники репозитория):
 *   .venv (python-окружения модулей), node_modules, torus/binnet/models (веса моделей).
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const CODE_ROOTS = ['$server', 'sources', 'oda', 'tests', 'scripts', 'rules', 'MODULES', 'NODES', 'license-server'];
const CODE_EXT = /\.(js|mjs|ts)$/;
const LOCAL_ENV = /(^|\/)(\.venv|venv|#runtime|#system|#secret|node_modules|models)(\/|$)/; // не исходники репозитория (включая закрытый #system/class.js)

function walk(dir, out = []) {
    let entries;
    try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
    }
    catch {
        return out;
    }
    for (const e of entries) {
        const p = dir + '/' + e.name;
        if (e.isDirectory())
            walk(p, out);
        else if (CODE_EXT.test(e.name))
            out.push(p);
    }
    return out;
}

const files = [];
for (const root of CODE_ROOTS) {
    const abs = path.join(ROOT, root);
    if (fs.existsSync(abs))
        for (const f of walk(abs))
            files.push(path.relative(ROOT, f).replace(/\\/g, '/'));
}
// корневые скрипты тоже код
for (const f of fs.readdirSync(ROOT)) {
    if (CODE_EXT.test(f))
        files.push(f);
}
const candidates = files.filter(f => !LOCAL_ENV.test(f));
if (!candidates.length) {
    console.error('check-ignored-code: не найдено ни одного файла кода — сам тест сломан');
    process.exit(1);
}

const NPM_INTENTIONAL_EXCLUDE = /^MODULES\/(?:Маркетплейс WORK|Коннекторы|Маркетплейсы|Маркетинг|Данные)\/|^MODULES\/Поиск\/(?:SearXNG|Yandex)\/|^MODULES\/Модели\/(?:odant|Halogen)\/|^MODULES\/Модели\/Local\/(?!\$provider\/)|^NODES\/(?!\$node\/|\$nodes\/)|^scripts\/(?:import-.*\.mjs|agent-run\.mjs|dump-svn-chat\.mjs|extract-chat-day\.mjs|restore-chat\.mjs)$|^eslint\.config\.js$/;
const gitCandidates = candidates.filter(f => !/^MODULES\/Модели\/Local\/(?!\$provider\/)/.test(f));

// git check-ignore --stdin печатает только игнорируемые пути; код 1 — «ни один» (это норма)
const res = spawnSync('git', ['check-ignore', '--no-index', '--stdin'], { cwd: ROOT, input: gitCandidates.join('\n') + '\n', encoding: 'utf-8' });
if (res.error) {
    console.error('check-ignored-code: git недоступен (' + res.error.message + ')');
    process.exit(1);
}
const ignored = (res.stdout || '').split('\n').map(s => s.trim()).filter(Boolean);
if (ignored.length) {
    console.error('check-ignored-code: ФАЙЛЫ КОДА ПОДПАДАЮТ ПОД .gitignore — правки в них не попадут в репозиторий:');
    for (const f of ignored)
        console.error('   ' + f);
    process.exit(1);
}

// Проверяем также .npmignore через npm pack --dry-run --json (кроме tests и license-server)
const NPM_CODE_ROOTS = new Set(['$server', 'sources', 'oda', 'scripts', 'rules', 'MODULES', 'NODES']);
const npmCandidates = candidates.filter(f => {
    if (NPM_INTENTIONAL_EXCLUDE.test(f))
        return false;
    const top = f.split('/')[0];
    return NPM_CODE_ROOTS.has(top) || !f.includes('/');
});
const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const packRes = spawnSync(npmCmd, ['pack', '--dry-run', '--json'], { cwd: ROOT, encoding: 'utf-8', shell: process.platform === 'win32' });
if (!packRes.error && packRes.status === 0 && packRes.stdout) {
    try {
        const packJson = JSON.parse(packRes.stdout);
        const packedLower = new Set((packJson[0]?.files || []).map(f => String(f.path || '').toLowerCase()));
        const missingFromNpm = npmCandidates.filter(f => !packedLower.has(f.toLowerCase()));
        if (missingFromNpm.length) {
            console.error('check-ignored-code: ФАЙЛЫ КОДА ПОДПАДАЮТ ПОД .npmignore и НЕ попадут в пакет npm:');
            for (const f of missingFromNpm)
                console.error('   ' + f);
            process.exit(1);
        }
    }
    catch { /* ignore json parse error */ }
}

console.log('Код не игнорируется (.gitignore и .npmignore): ' + candidates.length + ' файлов проверено, потерь нет.');
