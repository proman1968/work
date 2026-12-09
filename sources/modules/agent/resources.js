/**
 * Данные агента из дерева (не код ядра):
 *   ai/AGENT.md         — инструкция и метаданные эксперта (слои дописываются; `replace: true` во фронтматтере — заменить)
 *   ai/config.js        — { model, fallbackModels, subagentModel, compactModel, limits, imageModel, maxTurns, hooks };
 *                          hooks слоёв складываются (см. hooks.js), остальное — ближний перекрывает
 *                          (fallbackModels — 9.1: запасные модели при сбое основной до первого токена;
 *                          subagentModel/compactModel/limits — 9.2: дешёвая модель субагентов/сжатия и дневные лимиты;
 *                          private — 9.6: режим «данные не покидают сервер», ЛИПКИЙ — включение нельзя снять ниже)
 *   ai/agents/*.md      — субагенты (фронтматтер: name, description, tools, model, maxTurns, requires)
 *   ai/skills/<id>/SKILL.md — навыки (стандарт Agent Skills: фронтматтер name, description, requires; тело — инструкция)
 *   ai/mcp.json         — конфигурация MCP-серверов ({ "mcpServers": { ... } })
 *
 * Слои: собираются штатным механизмом `~` (`~/ai/...`) от корня/типа к месту задачи.
 * Ближний слой перекрывает дальний по имени — место уточняет общее.
 */
import fsp from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseFrontmatter } from './util.js';
import { FS } from '../../server/index.js';
import { HOOK_EVENTS, emptyHooks } from './hooks.js';
import { PLUGIN_ID } from './plugins.js';

export const ENGINE_AI = '/$server/$folder/$class/ai';

async function safe(fn, fallback = null) {
    try {
        return await fn();
    }
    catch {
        return fallback;
    }
}

function targetPlace(place) {
    return (place instanceof FS.$class ? place : place?.$parent) || globalThis.WORK;
}

function scopeOfAiDir(dir) {
    const real = dir?.real_source || dir;
    if (!real)
        return '/';
    const owner = real.$owner;
    if (owner === globalThis.WORK || real.path === ENGINE_AI)
        return 'engine';
    return owner?.path || real.parent?.path || '/';
}

/** Папки ai/ по слоям ~ (от базового слоя к месту задачи, без дубликатов real_dir). */
export async function aiLayers(place) {
    const target = targetPlace(place);
    if (!target || typeof target.get_item !== 'function')
        return [];
    const raw = await safe(() => target.get_item('~/ai'), null);
    const list = Array.isArray(raw) ? raw : (raw ? [raw] : []);
    const seen = new Set();
    const out = [];
    for (const item of list) {
        const dir = item?.real_source || item;
        const key = dir?.real_dir || dir?.dir || dir?.path;
        if (!dir || !key || seen.has(key))
            continue;
        seen.add(key);
        dir.reset?.(undefined, { localOnly: true });
        out.push({ dir, scope: scopeOfAiDir(dir), owner: dir.$owner || null });
    }
    return out;
}

async function textOf(file) {
    return String(await file.load({ encoding: 'utf-8' }) ?? '');
}

/** Включённые плагины слоя ai/plugins/<id> → [{ id, dir, scope, meta }]. */
async function enabledPluginsOf(aiDir, scope) {
    if (!aiDir?.dir)
        return [];
    const base = path.join(aiDir.dir, 'plugins');
    let entries;
    try {
        entries = await fsp.readdir(base, { withFileTypes: true });
    }
    catch {
        return [];
    }
    const out = [];
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        if (!e.isDirectory() || !PLUGIN_ID.test(e.name))
            continue;
        const pDir = path.join(base, e.name);
        try {
            const meta = JSON.parse(await fsp.readFile(path.join(pDir, 'plugin.json'), 'utf-8'));
            if (meta && meta.enabled !== false)
                out.push({ id: meta.name || e.name, dir: pDir, workPath: aiDir.path + '/plugins/' + e.name, scope: scope + ':plugin:' + (meta.name || e.name), meta });
        }
        catch { /* битый манифест — пропуск */ }
    }
    return out;
}

/** Все слои документов каталога sub по ~ (включая записи с `enabled: false` для UI управления слоями). */
export async function loadDocLayers(place, sub) {
    const out = [];
    for (const { dir, scope, owner } of await aiLayers(place)) {
        const layerDir = dir?.real_dir || dir?.dir || '';
        for (const p of await enabledPluginsOf(dir, scope)) {
            const subDir = path.join(p.dir, sub);
            let entries;
            try {
                entries = await fsp.readdir(subDir, { withFileTypes: true });
            }
            catch { continue; }
            for (const ent of entries.sort((a, b) => a.name.localeCompare(b.name))) {
                if (ent.isDirectory()) {
                    if (ent.name.startsWith('.'))
                        continue;
                    const text = await safe(() => fsp.readFile(path.join(subDir, ent.name, 'SKILL.md'), 'utf-8'), '')
                        || await safe(() => fsp.readFile(path.join(subDir, ent.name, 'skill.md'), 'utf-8'), '');
                    if (!text)
                        continue;
                    const { meta, body } = parseFrontmatter(text);
                    const name = String(meta.name || ent.name);
                    out.push({
                        id: ent.name,
                        name,
                        meta,
                        body,
                        path: p.workPath + '/' + sub + '/' + ent.name + '/SKILL.md',
                        scope: p.scope,
                        owner,
                        layerDir,
                        baseDir: path.join(subDir, ent.name),
                        fromPlugin: true,
                        enabled: meta?.enabled !== false && meta?.enabled !== 'false',
                    });
                    continue;
                }
                if (sub === 'skills')
                    continue;
                const f = ent.name;
                if (!/\.md$/i.test(f) || /^readme\.md$/i.test(f))
                    continue;
                const text = await safe(() => fsp.readFile(path.join(subDir, f), 'utf-8'), '');
                const { meta, body } = parseFrontmatter(text);
                const id = f.replace(/\.md$/i, '');
                const name = String(meta.name || id);
                out.push({
                    id,
                    name,
                    meta,
                    body,
                    path: p.workPath + '/' + sub + '/' + f,
                    scope: p.scope,
                    owner,
                    layerDir,
                    fromPlugin: true,
                    enabled: meta?.enabled !== false && meta?.enabled !== 'false',
                });
            }
        }
        if (sub === 'skills' && dir?.dir) {
            const diskSub = path.join(dir.dir, sub);
            const diskEntries = await safe(() => fsp.readdir(diskSub, { withFileTypes: true }), []);
            for (const ent of (diskEntries || []).sort((a, b) => a.name.localeCompare(b.name))) {
                if (!ent.isDirectory() || ent.name.startsWith('.'))
                    continue;
                const text = await safe(() => fsp.readFile(path.join(diskSub, ent.name, 'SKILL.md'), 'utf-8'), '')
                    || await safe(() => fsp.readFile(path.join(diskSub, ent.name, 'skill.md'), 'utf-8'), '');
                if (!text)
                    continue;
                const { meta, body } = parseFrontmatter(text);
                const name = String(meta.name || ent.name);
                const workPath = (dir.path || ENGINE_AI) + '/' + sub + '/' + ent.name + '/SKILL.md';
                out.push({
                    id: ent.name,
                    name,
                    meta,
                    body,
                    path: workPath,
                    scope,
                    owner,
                    layerDir,
                    baseDir: path.join(diskSub, ent.name),
                    fromPlugin: false,
                    enabled: meta?.enabled !== false && meta?.enabled !== 'false',
                });
            }
        }
        if (sub === 'skills')
            continue;
        const folder = await safe(() => dir.get_item(sub));
        if (!folder || Array.isArray(folder) || folder.inherit_source)
            continue;
        folder.reset?.(undefined, { localOnly: true });
        const kids = folder._collect_own()
            .filter(f => f instanceof FS.$file)
            .sort((a, b) => String(a.id || '').localeCompare(String(b.id || '')));
        for (const f of kids) {
            if (!/\.md$/i.test(f?.id || '') || /^readme\.md$/i.test(f.id))
                continue;
            const text = await safe(() => textOf(f), '');
            const { meta, body } = parseFrontmatter(text);
            const id = f.id.replace(/\.md$/i, '');
            const name = String(meta.name || id);
            out.push({
                id,
                name,
                meta,
                body,
                path: f.path,
                scope,
                owner,
                layerDir,
                fromPlugin: false,
                enabled: meta?.enabled !== false && meta?.enabled !== 'false',
            });
        }
    }
    return out;
}

/** Документы каталога sub по слоям ~ (навыки — <id>/SKILL.md, субагенты/триггеры — *.md, включая ai/plugins/<id>) → Map(name → { name, meta, body, path, scope }). */
export async function loadDocs(place, sub) {
    const out = new Map();
    for (const entry of await loadDocLayers(place, sub)) {
        if (sub !== 'triggers' && !entry.enabled) {
            out.delete(entry.name);
            continue;
        }
        out.set(entry.name, entry);
    }
    return out;
}

/** Слои AGENT.md по ~ (от базового к месту задачи). */
export async function loadAgentLayers(place) {
    const target = targetPlace(place);
    if (!target || typeof target.get_item !== 'function')
        return [];
    const raw = await safe(() => target.get_item('~/ai/AGENT.md'), null);
    const list = Array.isArray(raw) ? raw : (raw ? [raw] : []);
    const seen = new Set();
    const out = [];
    const sysDir = globalThis.WORK?.meta_folder?.real_dir;
    const sysTypifierDir = sysDir ? path.resolve(sysDir, '$folder') : '';
    for (const item of list) {
        const f = item?.real_source || item;
        const key = f?.real_dir || f?.dir || f?.path;
        if (!f || !key || seen.has(key))
            continue;
        seen.add(key);
        const { meta, body } = parseFrontmatter(await safe(() => textOf(f), ''));
        const text = String(body || '').trim();
        if (!text && (!meta || !Object.keys(meta).length))
            continue;
        const filePath = String(f.path || '');
        const diskPath = f.real_dir || f.dir || f.parent?.real_dir || f.parent?.dir || '';
        const resolvedDisk = diskPath ? path.resolve(diskPath) : '';
        const isTypifier = Boolean(sysTypifierDir && resolvedDisk && (resolvedDisk === sysTypifierDir || resolvedDisk.startsWith(sysTypifierDir + path.sep)));
        out.push({
            scope: scopeOfAiDir(f.parent),
            path: filePath,
            isTypifier,
            meta: meta || {},
            text,
            body,
            replace: meta?.replace === true || meta?.replace === 'true',
        });
    }
    return out;
}

/**
 * Собрать описание эксперта/агента узла из слоёв AGENT.md:
 * - body/text дописываются друг за другом (`replace: true` сбрасывает накопленное);
 * - meta (frontmatter) сливается (ближний слой сильнее);
 * - hasOwn — true, если у узла или его ancestor вне системного типизатора есть свой AGENT.md.
 */
export async function loadAgent(place) {
    const layers = await loadAgentLayers(place);
    let text = '';
    const meta = {};
    let hasOwn = false;
    for (const layer of layers) {
        if (layer.body)
            text = !text || layer.replace ? layer.body : text + '\n\n' + layer.body;
        if (layer.meta && typeof layer.meta === 'object') {
            for (const [k, v] of Object.entries(layer.meta)) {
                if (k === 'replace')
                    continue;
                meta[k] = v;
            }
        }
        if (!layer.isTypifier)
            hasOwn = true;
    }
    if (meta.enabled === false || meta.enabled === 'false')
        hasOwn = false;
    return { text, meta, layers, hasOwn };
}

/** Быстрая проверка наличия собственного AGENT.md у модуля/класса (вне системного типизатора). */
export async function hasOwnAgentDoc(place) {
    const { hasOwn } = await loadAgent(place);
    return hasOwn;
}

/** Слои ai/mcp.json по ~ (от базового к месту задачи). */
export async function loadMcpLayers(place) {
    const target = targetPlace(place);
    if (!target || typeof target.get_item !== 'function')
        return [];
    const raw = await safe(() => target.get_item('~/ai/mcp.json'), null);
    const list = Array.isArray(raw) ? raw : (raw ? [raw] : []);
    const seen = new Set();
    const out = [];
    for (const item of list) {
        const f = item?.real_source || item;
        const key = f?.real_dir || f?.dir || f?.path;
        if (!f || !key || seen.has(key))
            continue;
        seen.add(key);
        const rawText = await safe(() => textOf(f), '');
        if (!rawText.trim())
            continue;
        let data = null;
        try {
            data = JSON.parse(rawText);
        }
        catch {
            continue;
        }
        if (data && typeof data === 'object') {
            const dir = f.parent;
            const realDir = dir?.real_source || dir;
            out.push({
                scope: scopeOfAiDir(dir),
                owner: realDir?.$owner || null,
                path: String(f.path || ''),
                data,
            });
        }
    }
    return out;
}

/**
 * Конфигурация MCP-серверов узла из слоёв ai/mcp.json ({ mcpServers: { id: cfg } }).
 * Ближний слой дополняет/перекрывает дальний; `disabled: true` или `enabled: false` отключает сервер.
 */
export async function loadMcpConfig(place) {
    const layers = await loadMcpLayers(place);
    const mcpServers = {};
    for (const { data } of layers) {
        const bag = (data.mcpServers && typeof data.mcpServers === 'object' && !Array.isArray(data.mcpServers))
            ? data.mcpServers
            : ((!data.mcpServers && (data.command || data.url)) ? { default: data } : {});
        for (const [id, srv] of Object.entries(bag)) {
            if (!srv || typeof srv !== 'object')
                continue;
            if (srv.disabled === true || srv.enabled === false) {
                delete mcpServers[id];
                continue;
            }
            mcpServers[id] = { ...(mcpServers[id] || {}), ...srv };
        }
    }
    return { mcpServers, layers };
}

/** Данные config.js каждого слоя по ~ (движок → место): [{ scope, dir, data }]. */
async function configLayers(place) {
    const target = targetPlace(place);
    if (!target || typeof target.get_item !== 'function')
        return [];
    const raw = await safe(() => target.get_item('~/ai/config.js'), null);
    const list = Array.isArray(raw) ? raw : (raw ? [raw] : []);
    const seen = new Set();
    const out = [];
    for (const item of list) {
        const f = item?.real_source || item;
        const key = f?.real_dir || f?.dir || f?.path;
        if (!f || !key || seen.has(key))
            continue;
        seen.add(key);
        const mod = await safe(() => f.importScript(), null);
        const data = mod && typeof mod === 'object' ? (mod.default && typeof mod.default === 'object' ? mod.default : mod) : null;
        if (data && typeof data === 'object') {
            const dir = f.parent?.real_source || f.parent;
            out.push({ scope: scopeOfAiDir(dir), dir, data });
        }
    }
    return out;
}

/** config.js слоями (объединение, ближний перекрывает). Ключ hooks сюда не входит — см. loadHooks (хуки складываются). */
export async function loadConfig(place) {
    const cfg = {};
    for (const { data } of await configLayers(place)) {
        const { hooks: _hooks, ...rest } = data;
        Object.assign(cfg, rest);
    }
    return cfg;
}

/**
 * 9.6: режим «данные не покидают сервер» места (`private: true` в ai/config.js слоя).
 * ЛИПКИЙ: включение на любом слое (движок → классы → место) нельзя снять ниже —
 * чувствительное место не «раззамывается» более глубокой настройкой (fail-closed).
 * @param {any} place место задачи
 * @returns {Promise<boolean>}
 */
export async function isPrivatePlace(place) {
    for (const { data } of await configLayers(place))
        if (data.private === true)
            return true;
    return false;
}

/** Модуль хука — только из папки hooks/ того же слоя ai/ (системная область: писать может лишь ADMIN). */
const HOOK_MODULE = /^hooks\/[\w.-]+\.m?js$/;

/**
 * Хуки по слоям (hooks.js): списки событий копятся от движка к месту задачи.
 * Элемент — функция или 'hooks/<имя>.js' (default-экспорт или экспорт с именем события).
 * Сбои загрузки не роняют агента: попадают в errors.
 * @returns {Promise<{pre_tool: Array, post_tool: Array, on_stop: Array, on_compact: Array, errors: Array}>}
 */
export async function loadHooks(place) {
    const hooks = emptyHooks();
    // 9.9: хуки из включённых плагинов ai/plugins/<id>/hooks/<event>.js
    for (const { dir, scope } of await aiLayers(place)) {
        for (const p of await enabledPluginsOf(dir, scope)) {
            const hDir = path.join(p.dir, 'hooks');
            for (const event of HOOK_EVENTS) {
                let hFile = path.join(hDir, event + '.mjs');
                let st = await safe(() => fsp.stat(hFile), null);
                if (!st) {
                    hFile = path.join(hDir, event + '.js');
                    st = await safe(() => fsp.stat(hFile), null);
                }
                if (!st)
                    continue;
                const mod = await safe(() => import(pathToFileURL(hFile).href + '?t=' + st.mtimeMs), null);
                const fn = typeof mod === 'function' ? mod : (typeof mod?.default === 'function' ? mod.default : (typeof mod?.[event] === 'function' ? mod[event] : null));
                if (fn)
                    hooks[event].push({ fn, name: 'plugin:' + p.id + '/' + event + '.js', scope: p.scope });
                else
                    hooks.errors.push({ scope: p.scope, event, error: 'модуль хука плагина ' + event + '.js не экспортирует функцию' });
            }
        }
    }
    for (const { scope, dir, data } of await configLayers(place)) {
        const spec = data.hooks;
        if (spec == null)
            continue;
        if (typeof spec !== 'object' || Array.isArray(spec)) {
            hooks.errors.push({ scope, error: 'hooks должен быть объектом { событие: [хуки] }' });
            continue;
        }
        for (const key of Object.keys(spec))
            if (!HOOK_EVENTS.includes(key))
                hooks.errors.push({ scope, event: key, error: 'неизвестное событие (есть: ' + HOOK_EVENTS.join(', ') + ')' });
        for (const event of HOOK_EVENTS) {
            const list = spec[event] == null ? [] : (Array.isArray(spec[event]) ? spec[event] : [spec[event]]);
            for (const [i, item] of list.entries()) {
                if (typeof item === 'function') {
                    hooks[event].push({ fn: item, name: item.name || event + '#' + i, scope });
                    continue;
                }
                if (typeof item !== 'string' || !HOOK_MODULE.test(item) || item.includes('..')) {
                    hooks.errors.push({ scope, event, error: 'хук: функция или модуль hooks/<имя>.js в папке ai/ этого слоя, получено ' + JSON.stringify(item) });
                    continue;
                }
                const hooksDir = await safe(() => dir.get_item('hooks'));
                const file = hooksDir && !Array.isArray(hooksDir) ? await safe(() => hooksDir.get_item(item.slice('hooks/'.length))) : null;
                const mod = file && !Array.isArray(file) ? await safe(() => file.importScript(), null) : null;
                // importScript отдаёт `module.default || module`: default-функция приходит сама, иначе — пространство имён экспортов
                const fn = typeof mod === 'function' ? mod : (typeof mod?.default === 'function' ? mod.default : (typeof mod?.[event] === 'function' ? mod[event] : null));
                if (fn)
                    hooks[event].push({ fn, name: item, scope });
                else
                    hooks.errors.push({ scope, event, error: 'модуль хука ' + item + ' не найден или не экспортирует функцию' });
            }
        }
    }
    return hooks;
}

/** Каталог ai/skills места задачи для записи нового навыка. */
export async function skillsFolderFor(place) {
    const meta = place?.meta_folder;
    if (!meta)
        throw new Error('у места нет метапапки для навыков');
    return meta;
}
