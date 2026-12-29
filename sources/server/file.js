import * as fs from "node:fs";
import * as fsp from "node:fs/promises";
import { $item } from '../core.js';
import { DOMParser } from 'linkedom';
import { assertZipSafe } from './zip-guard.js';
import { extractOfficeOrPdfTextAsync, spreadsheetToText } from '../modules/office/index.js';
import { workspaceStackOfFile } from './class/workspace.js';
import { FS } from './index.js';
import { $folder, inheritRaw, nextInheritAncestor, warnInheritCycle } from './folder.js';
import { MERGE } from "../host/babel-merge.js";
import * as LOGS from './logs.js';
import * as REFS from './access/refs.js';
import { markUpload } from './upload-mark.js';
import { assertNotMemory } from './memory-mark.js';
import { findOwningClassForMetaChange } from './class/version.js';

const SHEET_EXTS = new Set(['xls', 'xlsx', 'xlsm', 'xlsb', 'ods', 'csv', 'tsv']);
const NO_RAW_UTF8_EXTS = new Set(['pdf', 'doc', 'docx', 'xls', 'xlsx', 'xlsm', 'xlsb', 'ods', 'ppt', 'pptx', 'zip', '7z', 'rar', 'png', 'jpg', 'jpeg', 'gif', 'webp']);

function sniffKind(buf, ext) {
    const e = String(ext || '').toLowerCase();
    if (buf.length >= 2 && buf[0] === 0x50 && buf[1] === 0x4B)
        return 'zip';
    if (buf.length >= 4 && buf[0] === 0xD0 && buf[1] === 0xCF && buf[2] === 0x11 && buf[3] === 0xE0)
        return 'ole';
    const head = buf.subarray(0, 400).toString('utf8').replace(/^\uFEFF/, '').trimStart();
    if (/^<!DOCTYPE\s+html/i.test(head) || /^<html[\s>]/i.test(head))
        return 'html';
    if (/^<\?xml/i.test(head))
        return 'xml';
    if ($file.TEXT_EXTS.has(e) || !e)
        return 'text';
    return e || 'bin';
}

function looksUtf8(buf) {
    const n = Math.min(buf.length, 4096);
    if (!n) return true;
    let nul = 0, odd = 0;
    for (let i = 0; i < n; i++) {
        if (buf[i] === 0) nul++;
        if (buf[i] < 9 || (buf[i] > 13 && buf[i] < 32)) odd++;
    }
    return nul === 0 && odd / n < 0.08;
}

function htmlToText(html) {
    try {
        const doc = new DOMParser().parseFromString(String(html), 'text/html');
        const t = doc.body?.textContent || doc.documentElement?.textContent || '';
        return t.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
    } catch {
        return String(html).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    }
}

function markupText(buf, kind) {
    const s = buf.toString('utf8');
    if (kind === 'html' || (kind === 'xml' && /<html[\s>]/i.test(s.slice(0, 2000))))
        return htmlToText(s);
    return s;
}

async function extractText(buf, ext, _path) {
    const e = String(ext || '').toLowerCase();
    const kind = sniffKind(buf, ext);
    // zip-архивы (docx/xlsx/pptx/odt) — проверить до любого распаковщика (F16)
    if (kind === 'zip')
        assertZipSafe(buf);
    // HTML / SpreadsheetML с расширением таблицы (.xls и др.) разбираем как таблицу (CSV), а не как сырой XML/текст
    if ((kind === 'html' || kind === 'xml') && SHEET_EXTS.has(e)) {
        try {
            const text = spreadsheetToText(buf, ext);
            if (text) return text;
        } catch { /* откат к markupText ниже */ }
    }
    if (kind === 'text' || kind === 'html' || kind === 'xml')
        return markupText(buf, kind);
    let lastErr;
    try {
        const text = await extractOfficeOrPdfTextAsync(buf, ext);
        if (text) return text;
    } catch (err) {
        lastErr = err;
    }
    const head = buf.subarray(0, 400).toString('utf8');
    if (kind === 'html' || /<!DOCTYPE\s+html|<html[\s>]/i.test(head))
        return htmlToText(buf.toString('utf8'));
    if (kind === 'zip' || SHEET_EXTS.has(e)) {
        try {
            const text = spreadsheetToText(buf, ext);
            if (text) return text;
        } catch (err) {
            if (!lastErr) lastErr = err;
        }
    }
    if (!NO_RAW_UTF8_EXTS.has(e) && kind !== 'ole' && kind !== 'zip' && looksUtf8(buf))
        return buf.toString('utf8');
    throw lastErr || new Error('не удалось извлечь текст');
}

export class $file extends $folder{
    static sourceUrl = import.meta.url;
    static TEXT_EXTS = new Set(['js', 'txt', 'html', 'mjs', 'css', 'xml', 'svg', 'yaml', 'py', 'ts', 'mts', 'json', 'md', 'task', 'logs', 'chat', 'skill', 'csv', 'tsv']);

    metadata = null;
    meta_file = null;
    GET = 'load';
    POST = 'save';
    form = 'file';
    static __user_labels__ = Object.create(null);

    /**
     * Разбор имени файла вида `<timestamp>.<user>.<ext>` (например, `1793110507596.USER_01.task`).
     */
    static parseDatedFileName(idOrPath) {
        if (!idOrPath) return null;
        const leaf = String(idOrPath).replace(/\\/g, '/').split('/').pop() || '';
        const m = /^(\d{10,16})\.([^./\\]+)\.([A-Za-z0-9_-]+)$/.exec(leaf);
        if (!m) return null;
        const ms = Number(m[1]);
        if (!Number.isFinite(ms) || ms <= 0) return null;
        const dt = new Date(ms);
        if (Number.isNaN(dt.getTime())) return null;
        const pad = n => String(n).padStart(2, '0');
        const dateStr = `${pad(dt.getDate())}.${pad(dt.getMonth() + 1)}.${dt.getFullYear()}`;
        const timeStr = `${pad(dt.getHours())}:${pad(dt.getMinutes())}`;
        const dateTime = `${dateStr} ${timeStr}`;
        return {
            timestamp: m[1],
            ms,
            userId: m[2],
            ext: m[3],
            dateStr,
            timeStr,
            dateTime,
        };
    }

    /**
     * Понятное имя пользователя по его UID (кэшируется в памяти из `USERS/<uid>/$user/class.js`).
     */
    static resolveUserLabel(userId) {
        const uid = String(userId || '').trim();
        if (!uid) return '';
        if (uid === 'WORK' || uid === 'system') return 'WORK';
        if ($file.__user_labels__[uid])
            return $file.__user_labels__[uid];
        try {
            const p = `./USERS/${uid}/$user/class.js`;
            if (fs.existsSync(p)) {
                const raw = fs.readFileSync(p, 'utf8');
                const lblMatch = /label\s*:\s*["'`]([^"'`]+)["'`]/.exec(raw);
                if (lblMatch?.[1])
                    return ($file.__user_labels__[uid] = lblMatch[1].trim());
                const sur = /surname\s*:\s*["'`]([^"'`]+)["'`]/.exec(raw)?.[1] || '';
                const nam = /\bname\s*:\s*["'`]([^"'`]+)["'`]/.exec(raw)?.[1] || '';
                const pat = /patronymic\s*:\s*["'`]([^"'`]+)["'`]/.exec(raw)?.[1] || '';
                const fio = [sur, nam, pat].filter(Boolean).join(' ').trim();
                if (fio)
                    return ($file.__user_labels__[uid] = fio);
            }
        }
        catch { /* ignore */ }
        return uid;
    }

    /**
     * Человекочитаемая подпись файла `date.user.ext` → `27.10.2026 17:15 · Иванов Иван Иванович`.
     */
    static formatDatedFileLabel(idOrPath) {
        const parsed = this.parseDatedFileName(idOrPath);
        if (!parsed) return '';
        const who = this.resolveUserLabel(parsed.userId);
        return who ? `${parsed.dateTime} · ${who}` : parsed.dateTime;
    }

    static parseHistoryEntryPath(path) {
        if (!path) return null;
        const parts = path.split('/');
        const id = parts.pop();
        if (!id) return null;
        const date = parts.pop() || '';
        if (parts.pop() !== 'history') return null;
        const sourceId = parts.pop() || '';
        const extDot = id.lastIndexOf('.');
        const name = extDot > 0 ? id.slice(0, extDot) : id;
        const nameParts = name.split('.');
        const timestamp = nameParts[0];
        const userId = nameParts.length > 1 ? nameParts.slice(1).join('.') : '';
        const fileName = sourceId.startsWith('.') ? sourceId.slice(1) : sourceId;
        const ms = +timestamp;
        const time = Number.isFinite(ms)
            ? new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
            : '';
        // UI: «22.07 18:12» или только время
        let dateShort = '';
        if (/^\d{4}-\d{2}-\d{2}$/.test(date)) {
            const [, m, d] = date.split('-');
            dateShort = `${d}.${m}`;
        }
        const dateTime = [dateShort, time].filter(Boolean).join(' ');
        return { timestamp, userId, fileName, time, date, dateShort, dateTime };
    }

    static historyEntryLabel(path) {
        const p = this.parseHistoryEntryPath(path);
        if (!p) return '';
        return p.fileName || p.time || '';
    }

    static historyUserLabel(path) {
        const p = this.parseHistoryEntryPath(path);
        if (!p) return '';
        return p.userId ? `${p.time} | ${p.userId}` : p.time;
    }

    /**
     * Восстановить файл из истории. Только для history-файлов.
     * @param {object} [params]
     * @returns {Promise<object>} Результат save_file целевого файла
     */
    restore_from_history(params = {}){
        if(!this.inHistory)
            throw new Error('Восстановить можно только файл из истории');
        let target_folder = this.parent.parent.parent;
        params.filename = target_folder.id.slice(1);
        // доверенный внутренний путь (снимок истории) — помечаем, как загрузку из формы (upload-mark.js)
        params.post = markUpload({ path: this.dir });
        return target_folder.parent.save_file(params);
    }
    /**
     * Добавить вложенные файлы к записи лога.
     * @param {object} [params]
     * @param {object} [params.post] Файлы для сохранения
     * @returns {Promise<object>} Обновлённая запись лога
     */
    async save_includes(params = {}){
        params.ignore_save_logs = true;
        let logs = await this.$owner.save_files(params);
        if (!Array.isArray(logs))
            logs = logs ? [logs] : [];
        const paths = logs.map(l => l?.logFullPath || l?.path).filter(Boolean);
        const row = await this.$parent.append_log_includes({ entryPath: this.path, includePaths: paths, session: params.session });
        if (!row)
            throw new Error(`Не найдена запись о файле ${this.path}`);
        this.reset();
        return row;
    }
    /**
     * Кэш собранных скриптов типизаторов по расширению.
     * У файлов нет SELF-слоя и локальной цепочки — набор class.js
     * одинаков для всех файлов одного расширения, где бы они ни лежали.
     * Сбрасывается при reset() любого class.js (см. $folder.reset).
     * null — типа нет, повторный tilde не нужен.
     */
    static __ext_scripts__ = Object.create(null);
    /**
     * Overlay `class.js` расширения: один merge на ext, все файлы того же типа.
     * Нет типизатора `$task` / `$xml` / … — null, полный init не делается.
     */
    static extOverlay(file) {
        const key = String(file.ext || file.type || '').toLowerCase();
        if (!key)
            return Promise.resolve(null);
        const cache = $file.__ext_scripts__ ||= Object.create(null);
        if (cache[key])
            return cache[key];
        if (Object.keys(cache).length >= 128)
            return Promise.resolve(null);
        return cache[key] = new AsyncPromise(async () => {
            let files = await file._collect_tilde();
            files = files.filter(f => f.id === 'class.js');
            if (!files.length)
                return null;
            const script = await $server.mergeFiles(files);
            return file.constructor.importScript(script);
        });
    }
    get init(){
        return this[R].cache.init ??= new AsyncPromise(async ()=>{
            const script = await $file.extOverlay(this);
            if (script)
                this.DATA = script;
            return this;
        })
    }
    get type_chain(){
        let type = this.ext ? '$' + String(this.ext).toLowerCase() : this.type;
        const cache = this.constructor.type_chain;
        if (cache[type])
            return cache[type];
        if (Object.keys(cache).length >= 128)
            return Promise.resolve([this.constructor.name, type]);
        return cache[type] = new AsyncPromise(async ()=>{
            let folder = await WORK.$folder.children;
            folder = folder.find(f=>f.id === '$file');
            folder = await folder.find_item(type, item => item.id?.[0] === '$');
            if(!folder)
                return [this.constructor.name, type];
            // Возвращаем путь относительно WORK.$folder: ['$file', '$prompt']
            // Полный путь /$server/$folder/$file/$prompt — отрезаем первые 3 части
            return folder.path.split('/').slice(3);
        });
    }
    /** Расширение из имени или пути (`Исходящие/Письмо.eml` → `eml`). */
    static fileExt(filename) {
        const leaf = String(filename || '').replace(/\\/g, '/').split('/').pop() || '';
        const dot = leaf.lastIndexOf('.');
        return dot > 0 ? leaf.slice(dot + 1).toLowerCase() : '';
    }
    /** DATA class.js типа `$file/$ext`. Кэш сбрасывается вместе с __ext_scripts__. */
    static typeData(ext) {
        const key = String(ext || '').replace(/^\$/, '').toLowerCase();
        if (!key)
            return Promise.resolve(null);
        return $file.__type_data__[key] ??= new AsyncPromise(async () => {
            try {
                let folder = await WORK.$folder.children;
                folder = (folder || []).find(f => f.id === '$file');
                if (!folder || typeof folder.get_item !== 'function')
                    return null;
                const baseFolder = folder;
                folder = await folder.find_item('$' + key, item => item.id?.[0] === '$');
                let cf = folder && typeof folder.get_item === 'function'
                    ? await folder.get_item('class.js').catch(() => null)
                    : null;
                if (!cf)
                    cf = await baseFolder.get_item('class.js').catch(() => null);
                if (!cf)
                    return null;
                if (typeof cf.importScript === 'function')
                    return await cf.importScript();
                const raw = typeof cf.read_text === 'function' ? String(await cf.read_text() || '') : '';
                if (!raw)
                    return null;
                return await $file.importScript(/export\s+default/.test(raw) ? raw : 'export default ' + raw);
            }
            catch {
                return null;
            }
        });
    }
    /** Каноническая папка сохранения по метаданным типа (`mediaKind` → image/video/audio, `textExtensions` → text, иначе расширение). */
    static async saveFolder(extOrName) {
        const raw = String(extOrName || '');
        const ext = /[./\\]/.test(raw)
            ? $file.fileExt(raw)
            : raw.replace(/^\$/, '').toLowerCase();
        if (!ext)
            return '';
        const td = await $file.typeData(ext).catch(() => null);
        const kind = String(td?.mediaKind || '').toLowerCase();
        if (kind === 'image' || kind === 'video' || kind === 'audio')
            return kind;
        const exts = td?.textExtensions;
        if (Array.isArray(exts) && exts.some(e => String(e || '').toLowerCase() === ext))
            return 'text';
        return ext;
    }
    /** Текстовое семейство MIME-типа ответа (без mime-types). */
    static isTextContentType(ct) {
        const type = String(ct || '').split(';')[0].trim().toLowerCase();
        if (!type)
            return false;
        return type.startsWith('text/')
            || type === 'image/svg+xml'
            || /(?:json|javascript|ecmascript|xml|x-sh|x-python|x-yaml|x-httpd-php)/.test(type);
    }
    /**
     * @deprecated Развилка save_file — `$class.is_data_type` / `data_types`.
     * Оставлено для редких вызовов вне класса.
     */
    static async isDataFile(extOrName) {
        const ext = /[./\\]/.test(String(extOrName || ''))
            ? $file.fileExt(extOrName)
            : String(extOrName || '').replace(/^\$/, '').toLowerCase();
        if (!ext)
            return false;
        const data = await $file.typeData(ext);
        return data?.isDataFile ?? false;
    }
    async delete(params = {}){
        // R2 (final 8.30): файл памяти не удаляется руками (даже админом) — только инструмент memory
        assertNotMemory(this.dir, params);
        await this.assertAccess(params, FS.$class.ACCESS_LEVEL.BOSS);
        const ownerForBump = this.parent ? findOwningClassForMetaChange(this.parent, this.dir) : null;
        const isOwnClassJs = Boolean(ownerForBump?.meta_folder?.real_dir && this.id === 'class.js' && this.parent === ownerForBump.meta_folder);
        await fsp.unlink(this.dir);
        await REFS.removeTarget(this.path).catch(() => {});
        globalThis.WORK_RAG?.invalidate?.(this.dir);
        this.parent.reset();
        this.reset();
        if (ownerForBump && !isOwnClassJs)
            await ownerForBump.bumpClassVersion?.().catch(() => {});
        return 'removed: '+ this.path;
    }
    get size(){
        return this.stat.size;
    }
    /** Записи скрытой папки файла (вложения, history и т.п.). */
    get entries(){
        return this.storage_folder.entries;
    }
    get files(){
        return this.storage_folder.files;
    }
    get items(){
        return this.entries;
    }

    get history(){
        let history = this.parent?.parent;
        if(history?.id === 'history')
            return history;
        return null;
    }
    get label(){
        return this.id;
    }
    get storage_folder(){ // папка - классе
        return FS.$folder.build(`.${this.id}`, this.parent);
    }
    async save_file(params = {}) {
        const folder = await this.storage_folder.getFolderToSaveFile(params);
        return folder.save_file(params);
    }
    get name(){
        let idx = this.id.lastIndexOf('.');
        if (idx>-1)
            return this.id.substring(0, idx);
        return this.id
    }
    get icon(){
        if(this.ext)
            return this.DATA.icon || ('files-color:s-' + this.ext);
        return this.DATA.icon || 'files:document';
    }
    /** MIME тела файла из типизатора `$ext/class.js` (fallback для нестандартных расширений). */
    get contentType(){
        return this.DATA?.contentType || '';
    }
    /** Вид медиа из метаданных типа (`$image`, `$video`, `$audio`: `mediaKind`). */
    get mediaKind(){
        return typeof this.DATA?.mediaKind === 'string' ? this.DATA.mediaKind : '';
    }
    /** Текстовый ли файл: метаданные типа `$file/class.js` (`textExtensions`) + MIME. */
    get isTextFile(){
        const ext = String(this.ext || '').toLowerCase();
        const exts = this.DATA?.textExtensions;
        if (Array.isArray(exts) && exts.some(e => String(e || '').toLowerCase() === ext))
            return true;
        return $file.isTextContentType(this.contentType);
    }
    /** Режим подсветки Ace из метаданных типа `$file/class.js` (`editorModes`). */
    get editorMode(){
        const ext = String(this.ext || '').toLowerCase();
        const modes = this.DATA?.editorModes;
        return modes && typeof modes === 'object' && typeof modes[ext] === 'string' ? modes[ext] : 'text';
    }
    async info(p = {}){
        const out = await super.info(p);
        if (out && typeof out === 'object') {
            const text = this.isTextFile;
            out.isTextFile = text;
            out.editorMode = text ? this.editorMode : '';
            if (this.mediaKind)
                out.mediaKind = this.mediaKind;
            if (this.DATA?.workspaceGroup && typeof this.DATA.workspaceGroup === 'object')
                out.workspaceGroup = this.DATA.workspaceGroup;
            const ext = $file.fileExt(this.id || this.path);
            out.workspaceStack = workspaceStackOfFile(this, ext, out);
            if (this.DATA?.opensInBottomTabs === true)
                out.opensInBottomTabs = true;
        }
        return out;
    }
    /** Есть ли у текущего пользователя право записи в этот файл. */
    async can_write(params = {}){
        try {
            await this.assertAccess(params, FS.$class.ACCESS_LEVEL.WRITE);
            return true;
        }
        catch {
            return false;
        }
    }
    get $public(){
        return {
            get label(){
                return this.id;
            },
            get lastModified(){
                return this.stat?.mtime?.getTime?.();
            },
            get size(){
                return this.stat?.size;
            }
        }
    }
    /**
     * Загрузить содержимое файла как строку или Buffer.
     * @param {object} [params]
     * @param {string} [params.encoding] Кодировка (utf-8, binary)
     * @returns {Promise<string|Buffer>} Строка (при encoding) или Buffer
     */
    async load(params = {encoding: 'utf8'}){
        const visited = new Set();
        let cur = this;
        while (cur) {
            await cur.assertAccess(params, FS.$class.ACCESS_LEVEL.READ);
            if (fs.existsSync(cur.dir))
                return fsp.readFile(cur.dir, params);
            const rawCur = inheritRaw(cur);
            if (visited.has(rawCur)) {
                warnInheritCycle('$file.load', this, cur);
                break;
            }
            visited.add(rawCur);
            cur = await nextInheritAncestor(cur);
        }
        throw new Error(`file ${this.path} not found`);
    }
    /**
     * Прочитать файл как текст: sniff байтов, utf-8 / html, локальный движок Office/PDF (`sources/modules/office/`), запасной разбор таблиц.
     * @param {object} [params]
     * @returns {Promise<string>} Извлечённый текст
     */
    async read_text(params = {}){
        const visited = new Set();
        let cur = this;
        while (cur) {
            await cur.assertAccess(params, FS.$class.ACCESS_LEVEL.READ);
            if (fs.existsSync(cur.dir)) {
                const buf = await fsp.readFile(cur.dir);
                return extractText(buf, cur.ext, cur.dir);
            }
            const rawCur = inheritRaw(cur);
            if (visited.has(rawCur)) {
                warnInheritCycle('$file.read_text', this, cur);
                break;
            }
            visited.add(rawCur);
            cur = await nextInheritAncestor(cur);
        }
        throw new Error(`file ${this.path} not found`);
    }
    async inherit() {
        return this[R].cache['_inherit'] ??= new AsyncPromise(async () => {
            const chain = [];
            const visited = new Set();
            let cur = this;
            while (cur) {
                const rawCur = inheritRaw(cur);
                if (visited.has(rawCur)) {
                    warnInheritCycle('$file.inherit', this, cur);
                    break;
                }
                visited.add(rawCur);
                chain.push(cur);
                const ancestor = await nextInheritAncestor(cur);
                if (!ancestor || ancestor.real_dir === cur.real_dir)
                    break;
                cur = ancestor;
            }
            let script = '';
            for (let i = chain.length - 1; i >= 0; i--) {
                const data = await chain[i].load();
                script = i === chain.length - 1 ? data : MERGE.mergeScripts(script, data);
            }
            return script;
        });
    }


    async importScript() {
        return this[R].cache['_import_script'] ??= new AsyncPromise(async () => {
            const script = await this.inherit();
            return this.constructor.importScript(script, this.path || this.dir);
        });
    }
    /**
     * Скачать файл как поток.
     * @param {object} [params]
     * @returns {Promise<import('node:fs').ReadStream>} ReadStream
     */
    async download(params = {}, force = false){
        const isPublicRootAsset = this.path === '/sw.js' || this.path === '/favicon.ico' || this.path === '/logo.png';
        if(!force && !isPublicRootAsset) await this.assertAccess(params, FS.$class.ACCESS_LEVEL.READ);
        const visited = new Set();
        let cur = this;
        while (cur) {
            if (fs.existsSync(cur.dir))
                return fs.createReadStream(cur.dir);
            const rawCur = inheritRaw(cur);
            if (visited.has(rawCur)) {
                warnInheritCycle('$file.download', this, cur);
                break;
            }
            visited.add(rawCur);
            cur = await nextInheritAncestor(cur);
        }
        throw new Error(`file ${this.path} not found`);
    }
    /**
     * Сохранить содержимое этого файла целиком (перезапись).
     * Для нового файла в папке — save_file({ filename, post }) у родителя.
     * @param {object} [params]
     * @param {string|Buffer} params.post Новое содержимое
     * @returns {Promise<$file>} this (сохранённый файл)
     */
    async save(params = {}){
        await this.assertAccess(params, FS.$class.ACCESS_LEVEL.WRITE);
        if(this.inHistory || this.inRAG){
            if(!fs.existsSync(this.parent.real_dir)){
                fs.mkdirSync(this.parent.real_dir, {recursive: true});
            }
            await fsp.writeFile(this.real_dir, params.post, params);
            this.reset();
            return this;
        }
        params.filename = this.id;
        return this.parent.save_file(params)
    }
    /**
     * Точечная правка содержимого файла через SEARCH/REPLACE (не полная перезапись).
     * Полная перезапись — save({ post }).
     * @param {object} [params]
     * @param {string} [params.post] Блоки SEARCH/REPLACE
     * @param {string} [params.diff] Альтернативное имя параметра
     * @returns {Promise<string>} Полный текст файла после применения правок
     */
    async edit(params = {}){
        await this.assertAccess(params, FS.$class.ACCESS_LEVEL.WRITE);
        const diff = typeof params.post === 'string' ? params.post : params.diff;
        if (!diff)
            throw new Error('edit: не указан diff (params.post или params.diff)');
        const current = await this.load({ encoding: 'utf-8' });
        const result = this.constructor.apply_diff(current, diff);
        const saveParams = Object.assign({}, params, { post: result });
        if (this.inHistory || this.inRAG) {
            if (!fs.existsSync(this.parent.real_dir))
                fs.mkdirSync(this.parent.real_dir, { recursive: true });
            await fsp.writeFile(this.real_dir, result, saveParams);
            this.reset();
            return result;
        }
        saveParams.filename = this.id;
        await this.parent.save_file(saveParams);
        return result;
    }
    /** @deprecated используй edit */
    edit_file(params) {
        return this.edit(params);
    }
    static _parse_diff(diff){
        const SEARCH_MARKER = '------- SEARCH';
        const REPLACE_MARKER = '=======';
        const END_MARKER = '+++++++ REPLACE';
        const lines = String(diff).split('\n');
        const blocks = [];
        let i = 0;
        while (i < lines.length) {
            if (lines[i].startsWith(SEARCH_MARKER)) {
                i++;
                const searchLines = [];
                while (i < lines.length && lines[i].trim() !== REPLACE_MARKER) {
                    searchLines.push(lines[i]);
                    i++;
                }
                if (i >= lines.length)
                    throw new Error('edit: не найден разделитель =======');
                i++;
                const replaceLines = [];
                while (i < lines.length && lines[i].trim() !== END_MARKER) {
                    replaceLines.push(lines[i]);
                    i++;
                }
                if (i >= lines.length)
                    throw new Error('edit: не найден завершающий +++++++ REPLACE');
                i++;
                blocks.push({
                    search: searchLines.join('\n'),
                    replace: replaceLines.join('\n'),
                });
            }
            else
                i++;
        }
        if (!blocks.length)
            throw new Error('edit: не найдено блоков SEARCH/REPLACE');
        return blocks;
    }
    static apply_diff(content, diff){
        const blocks = this._parse_diff(diff);
        let result = String(content);
        for (const block of blocks) {
            if (!result.includes(block.search))
                throw new Error('edit: фрагмент не найден в файле:\n' + block.search.slice(0, 200));
            result = result.replace(block.search, block.replace);
        }
        return result;
    }
    /**
     * Получить список import-операторов из JS/TS файла.
     * @param {object} [params]
     * @returns {Promise<string[]>} Массив строк с import-операторами
     */
    async get_imports(params = {}){
        await this.assertAccess(params, FS.$class.ACCESS_LEVEL.READ);
        const content = await this.load({ encoding: 'utf-8' });
        if (typeof content !== 'string')
            return [];
        const matches = content.match(/^\s*import\s+.*$/gmi);
        return matches ? matches.map(m => m.trim()) : [];
    }
    async create(p = {}) {
        throw new Error(
            'create есть только у $class (новый класс). Файл — save_file({ filename, post })',
        );
    }
    static async save_to_history(params){
        const actor = params.session;
        let uid = actor?.uid;
        if (!uid) {
            if (actor === globalThis.WORK)
                uid = WORK.id;
            else
                uid = actor?.$user?.id || actor?.id || 'system';
        }
        if (actor && actor !== globalThis.WORK && !actor.uid)
            params.session = { uid, $user: actor.$user || actor };
        params.time ??= Date.now();
        if (typeof params.time === 'string') {
            try { params.time = parseInt(params.time); }
            catch (e) { params.time = Date.now() }
        }
        params.dateTime = new Date(params.time);
        let date = params.dateTime.toISOTimezoneString();
        params.date ??= date.slice(0, 10).split('.').toReversed().join('-');

        // Обычный файл: снимок в storage/.history. Логи (.logs) пишутся как файл данных в meta/logs/DAY/.
        let dir, id, reserved;
        // Даже два сохранения одним автором в одну миллисекунду должны иметь разные снимки.
        // 'wx' резервирует имя атомарно и не даёт параллельной записи перезаписать снимок.
        for (;;) {
            dir = this.storage_folder.dir + '/history/' + params.date;
            fs.mkdirSync(dir, { recursive: true });
            id = params.time + '.' + uid + '.' + this.ext;
            try {
                reserved = await fsp.open(dir + '/' + id, 'wx');
                await reserved.close();
                break;
            }
            catch (e) {
                if (e.code !== 'EEXIST')
                    throw e;
                params.time++;
                params.dateTime = new Date(params.time);
                const date = params.dateTime.toISOTimezoneString();
                params.date = date.slice(0, 10).split('.').toReversed().join('-');
            }
        }
        dir += '/' + id;
        try {
            await fsp.copyFile(this.dir, dir);
        }
        catch (e) {
            await fsp.rm(dir, { force: true });
            throw e;
        }
        let history = await this.storage_folder._get_next_item('history', FS.$folder);
        let data_history = await history._get_next_item(params.date, FS.$folder);

        let file = FS.$file.build(id, data_history);

        let res =  await FS.$file.save_to_log.call(file, params);
        file.reset();
        // Папка дня могла уже закешировать children (logs/bodies) — сбросить,
        // иначе новая .logs-запись не видна до следующего reset дерева.
        data_history.reset();
        return res;
    }

    static async save_to_log(params){
        let time = params.dateTime.getTime();
        let log = {time};
        if (params.sender)
            log.sender = params.sender;
        else if (params.session?.uid)
            log.sender = params.session.uid;
        else if (params.session?.$user === globalThis.WORK)
            log.sender = WORK.id;
        // представитель узла сети: кто конкретно действовал от имени узла
        const principal = params.session?.principal;
        if (principal?.actor) {
            log.actor = principal.actor;
            if (principal.actorLabel)
                log.actorLabel = principal.actorLabel;
        }
        // Инлайн текста — только через params.message (ядро не знает имён файлов).
        if (params.message != null)
            log.content = params.message;
        log.path = this.json_model.path;
        log.type = '$file';
        if (params.filename)
            log.ext = params.filename.includes('.') ? params.filename.split('.').pop() : params.filename;
        else if (this.ext)
            log.ext = this.ext;
        const td = this.ext ? await $file.typeData(this.ext).catch(() => null) : null;
        if (td?.mediaKind)
            log.mediaKind = String(td.mediaKind).toLowerCase();
        if (typeof params.receivers === 'string')
            log.receivers = params.receivers.split(',').map(s => s.trim()).filter(Boolean);
        else if (Array.isArray(params.receivers))
            log.receivers = params.receivers.slice();

        const includes = LOGS.normalizeIncludes(params.includes);
        await LOGS.assertIncludesVisible(includes, params);
        if (includes.length)
            log.includes = includes;
        if (params.mainContext)
            log.mainContext = params.mainContext;
        // Индекс RAG: сохранённый файл (живой и снимок) — в очередь переиндексации
        globalThis.WORK_RAG?.invalidate?.(this.real_dir);
        if (params.ignore_save_logs) {
            log.logFullPath = this.json_model.path;
            return log;
        }
        const owner = this.$owner || this.$parent;
        await LOGS.appendRow(owner, log, params);
        log.logFullPath = this.json_model.path;
        log.logPath = this.short;
        params.logFullPath = this.json_model.path;
        params.logPath = this.short;
        // триггеры агента (ai/triggers/*.md точки) — фоном, сохранение не ждёт
        globalThis.WORK_AGENT_TRIGGERS?.(this, params);
        if (!params.skip_file_handler) {
            queueMicrotask(async () => {
                try {
                    const on_save = (await this._triggers)?.on_save;
                    if (on_save)
                        on_save.execute(params);
                }
                catch (e) {
                    console.warn('[file] on_save trigger', e.message);
                }
            })
        }
        return log;
    }
    async allowAccess(params) {
        if (this.path === '/sw.js' || this.path === '/favicon.ico' || this.path === '/logo.png')
            return true;
        const $item = (await this.$class) || (await this.$owner);
        if (!$item)
            return true;
        return $item.allowAccess(params);
    }
    /** Прочитать офисный документ (.xlsx/.xls/.csv, .docx/.rtf, .pptx) как структурированную модель для локального редактора. */
    async office_load(params = {}) {
        await this.assertAccess(params, FS.$class.ACCESS_LEVEL.READ);
        const { officeLoadFile } = await import('../modules/office/index.js');
        return officeLoadFile(this);
    }
    /** Сохранить офисный документ (.xlsx/.xls/.csv, .docx/.rtf, .pptx) из локального редактора в рабочую зону + history + SQL-лог. */
    async office_save(params = {}) {
        await this.assertAccess(params, FS.$class.ACCESS_LEVEL.WRITE);
        const { officeSaveFile } = await import('../modules/office/index.js');
        return officeSaveFile(this, params);
    }
}
$file.type_chain = Object.create(null);
$file.__type_data__ = Object.create(null);
/** Извлечение текста из байтов (sniff → utf-8/html → локальный движок Office/PDF → таблицы); используется read_text и RAG. */
$file.extractText = extractText;
