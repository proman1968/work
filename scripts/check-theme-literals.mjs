#!/usr/bin/env node
/**
 * Храповик цветовых литералов: компоненты обязаны использовать дизайн-токены (oda/tools/styles/styles.js),
 * а не хардкодить цвета (#hex, rgb/rgba, light-dark с литералами). Реестр docs/theme-literals-baseline.json
 * может только сокращаться: рост literals в файле или новый файл с literals — ошибка.
 *
 *   node scripts/check-theme-literals.mjs           отчёт; код 1 при росте/новых
 *   node scripts/check-theme-literals.mjs --prune   зафиксировать текущее (только сокращение)
 *   node scripts/check-theme-literals.mjs --init    создать реестр
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const REGISTRY = 'docs/theme-literals-baseline.json';
// источник токенов и vendor/demo не считаем
const SKIP = [
    /oda[\\/]tools[\\/]styles[\\/]styles\.js$/,
    /oda[\\/]components[\\/]editors[\\/]code-editor[\\/]src[\\/]/,
    /markdown-viewer[\\/]lib[\\/]/,
    /[\\/](mermaid|mathjax|highlight|markdown-wasm)[^\\/]*\.js$/,
    /[\\/]node_modules[\\/]/,
    /[\\/]vendor[\\/]/,
    /\.min\.js$/,
    /index\.html$/,
];
const SCAN_DIRS = ['oda/components', 'oda/tools', '$server/$folder/lib', '$server/$folder/handlers', '$server/$folder/$class', '$server/$folder/$file', 'PLUGINS'];
// цветовые литералы: #rgb/#rrggbb/#rrggbbaa, rgb/rgba()/hsl/hsla(), light-dark( с литералом
const LITERAL = /#[0-9a-fA-F]{3,8}\b|rgba?\(\s*\d|hsla?\(\s*\d|light-dark\(\s*#/g;

function walk(dir, out) {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
    for (const e of entries) {
        const full = path.join(dir, e.name);
        const rel = path.relative(ROOT, full);
        if (e.isDirectory()) {
            if (e.name === 'node_modules' || e.name === '#system' || e.name === 'dist-plugins') continue;
            walk(full, out);
        } else if (e.name.endsWith('.js') && !SKIP.some(re => re.test(rel))) {
            out.push(rel);
        }
    }
    return out;
}

function count(rel) {
    let txt;
    try { txt = fs.readFileSync(path.join(ROOT, rel), 'utf8'); } catch { return 0; }
    // не считаем комментарии-подсказки и строки-токены var(--x)
    const m = txt.match(LITERAL);
    return m ? m.length : 0;
}

const files = [];
for (const d of SCAN_DIRS) walk(path.join(ROOT, d), files);
const current = {};
for (const rel of files) {
    const n = count(rel);
    if (n > 0) current[rel.replace(/\\/g, '/')] = n;
}

const regPath = path.join(ROOT, REGISTRY);
const arg = process.argv[2];
if (arg === '--init') {
    fs.writeFileSync(regPath, JSON.stringify(current, null, 2) + '\n');
    console.log('реестр создан:', Object.keys(current).length, 'файлов,', Object.values(current).reduce((a, b) => a + b, 0), 'литералов');
    process.exit(0);
}
if (!fs.existsSync(regPath)) {
    console.log('реестр не найден; создайте: node scripts/check-theme-literals.mjs --init');
    process.exit(1);
}
const baseline = JSON.parse(fs.readFileSync(regPath, 'utf8'));
if (arg === '--prune') {
    let shrunk = 0;
    for (const k of Object.keys(baseline)) {
        const cur = current[k] || 0;
        if (cur < baseline[k]) { baseline[k] = cur; shrunk++; }
        if (cur === 0) delete baseline[k];
    }
    fs.writeFileSync(regPath, JSON.stringify(baseline, null, 2) + '\n');
    console.log('вычеркнуто сокращений:', shrunk);
    process.exit(0);
}
let grew = 0, added = 0;
for (const [k, n] of Object.entries(current)) {
    const base = baseline[k];
    if (base === undefined) { console.log('НОВЫЙ файл с literals:', k, n); added++; }
    else if (n > base) { console.log('РОСТ literals:', k, base, '->', n); grew++; }
}
const total = Object.values(current).reduce((a, b) => a + b, 0);
const baseTotal = Object.values(baseline).reduce((a, b) => a + b, 0);
console.log(`литералов: ${total} (реестр ${baseTotal}); файлов ${Object.keys(current).length}`);
if (grew || added) { console.log('храповик: literals не должны расти'); process.exit(1); }
console.log('OK: роста нет');