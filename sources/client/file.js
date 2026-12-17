import { $folder } from './folder.js';
import { hashPath } from './handler.js';

export class $file extends $folder{
    get path(){
        return this.DATA?.path;
    }
    get $public(){
        return{
            form: 'file',
        }
    }
    /** load() возвращает сырые данные файла без __bind */
    load(params = {}) {
        return this.body = new AsyncPromise(async _ => {
            return WORK.fetch(this.short || '/', 'load', {...params, version: this.__version});
        });
    }
    reset() {
        this.body = undefined;
        return super.reset();
    }
    import(){
        return this.load().then(body=>{
            body = toBase64(body);
            return import('data:text/javascript;base64,' + body).then(module => module?.default)
        })
    }
    get name(){
        let idx = this.id?.lastIndexOf('.');
        if (idx>-1)
            return this.id.substring(0, idx);
        return this.id || ''
    }
    get label(){
        const dated = this.constructor.formatDatedFileLabel(this.id || this.path, this.DATA?.label);
        if (dated)
            return dated;
        if (!this.path)
            return this.id || '';
        let parts = this.path.split('/');
        const id = parts.pop();
        parts.pop();
        if (parts.pop() === 'history')
            return this.constructor.historyEntryLabel(this.path);
        return this.id || id;
    }
    get ext(){
        return this.id?.split('.').pop() || '';
    }
    get icon(){
        return this.DATA.icon || 'files:document';
    }
    // todo: Подумать, где этому лучше находиться
    get metadata() {
        return this.fetch('METADATA');
    }
    // todo: Подумать, где этому лучше находиться
    get $fields() {
        return Promise.resolve(this.metadata).then(meta => {
            meta ??= {};
            return new CORE.$field({ id: 'FIELDS', fields: meta.FIELDS || [] }, this);
        })
    }
    // todo: Подумать, где этому лучше находиться
    get dataAccessRoot() {
        return Promise.all([this.metadata, this.$fields]).then(async([metadata, ...fieldGroups]) => {
            const body = await this.load();
            return new CORE.$class.DataAccessRoot({
                fieldRoot: metadata,
                fieldGroups,
                dataRoot: { body },
                key: 'body',
                owner: this
            });
        });
    }
    /** Ключ кэша состояния превью конкретного файла (путь + расширение). */
    static previewFileKey(n){
        return String(n?.path || n?.short || n?.id || '') + '|' + String(n?.ext || '').toLowerCase();
    }
    /** Разрешённый обработчик превью файла: метаданные, путь слоя и тег компонента. */
    static _previewHandler(n){
        const fileKey = $file.previewFileKey(n);
        if (!n?.ext || !fileKey)
            return Promise.resolve(null);
        if ($file.previewResolved[fileKey] !== undefined)
            return Promise.resolve($file.previewResolved[fileKey]);
        if ($file.previewPending[fileKey])
            return $file.previewPending[fileKey];
        return $file.previewPending[fileKey] = new AsyncPromise(async _ => {
            let rec = null;
            try{
                if (typeof n.get_item === 'function') {
                    const h = await n.get_item('/~/handlers/preview');
                    if (h) {
                        const layerPath = String(h.DATA?.layerPath || h.layerPath || '');
                        const ext = String(n.ext || 'file').toLowerCase();
                        const tag = layerPath ? ext + '-preview-' + hashPath(layerPath) : ext + '-preview';
                        rec = { meta: h.DATA || {}, layerPath, tag };
                    }
                }
                else if (n.short) {
                    const module = await import(n.short + '/~/handlers/preview/~/class.js');
                    const def = module?.default;
                    rec = { meta: def && typeof def === 'object' ? def : {}, layerPath: '', tag: String(n.ext || 'file').toLowerCase() + '-preview' };
                }
            }
            catch(e){ /* нет обработчика предпросмотра */ }
            $file.previewResolved[fileKey] = rec;
            delete $file.previewPending[fileKey];
            return rec;
        });
    }
    /** Тег компонента предпросмотра для файла (уникален для слоя-переопределения). */
    static previewTag(n){
        const key = $file.previewFileKey(n);
        const rec = key ? $file.previewResolved[key] : null;
        if (rec?.tag)
            return rec.tag;
        return String(n?.ext || 'file').toLowerCase() + '-preview';
    }
    /** Метаданные обработчика предпросмотра (chatPreview, chatWide и т. п.) из его class.js. */
    static previewMeta(n){
        if(!n?.ext)
            return Promise.resolve({});
        return $file._previewHandler(n).then(rec => rec ? rec.meta : null);
    }
    static loadPreview(n){
        if(!n?.ext)
            return false;
        const fileKey = $file.previewFileKey(n);
        if (!fileKey)
            return false;
        if ($file.previews[fileKey] !== undefined)
            return $file.previews[fileKey];
        return $file.previews[fileKey] = new AsyncPromise(async _=>{
            try{
                const rec = await $file._previewHandler(n);
                if (typeof n.get_item === 'function' && !rec) {
                    $file.previews[fileKey] = false;
                    return false;
                }
                const tag = rec?.tag || $file.previewTag(n);
                if ($file.previewLoaded.has(tag))
                    return true;
                if (!n.short) {
                    $file.previews[fileKey] = false;
                    return false;
                }
                let path = n.short + '/~/handlers/preview/~/preview.js';
                let module;
                try {
                    module = await import(path);
                } catch {
                    module = await import(n.short + '/~/handlers/preview/~/class.js');
                }
                let def = module?.default;
                if (def && typeof def === 'object') {
                    const proto = Object.defineProperties(
                        Object.create(Object.getPrototypeOf(def)),
                        Object.getOwnPropertyDescriptors(def)
                    );
                    if (Array.isArray(def.extends))
                        proto.extends = [...def.extends];
                    if (Array.isArray(def.imports))
                        proto.imports = [...def.imports];
                    proto.is = tag;
                    await WORK(proto);
                }
                else if (def) {
                    await WORK(def);
                }
                $file.previewLoaded.add(tag);
                return true;
            }
            catch(e){
                $file.previews[fileKey] = false;
                return false;
            }

        })
    }
    static clearPreviewCache(){
        $file.previews = {};
        $file.previewResolved = {};
        $file.previewPending = {};
        $file.previewLoaded = new Set();
    }
    static __user_labels__ = Object.create(null);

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

    static resolveUserLabel(userId) {
        const uid = String(userId || '').trim();
        if (!uid) return '';
        if (uid === 'WORK' || uid === 'system') return 'WORK';
        if ($file.__user_labels__[uid])
            return $file.__user_labels__[uid];
        if (globalThis.WORK?.uid === uid && globalThis.WORK?.USER) {
            const myLbl = globalThis.WORK.USER.DATA?.label || globalThis.WORK.USER.label;
            if (myLbl && typeof myLbl === 'string' && myLbl !== uid)
                return ($file.__user_labels__[uid] = myLbl);
        }
        const cachedItem = globalThis.CORE?.$item?.ITEMS?.['/USERS/' + uid]
            || globalThis.CORE?.$item?.ITEMS?.['/USERS/$folder/' + uid]
            || globalThis.WORK?.items?.['/USERS/' + uid];
        const cachedLbl = cachedItem?.DATA?.label;
        if (cachedLbl && typeof cachedLbl === 'string' && cachedLbl !== uid)
            return ($file.__user_labels__[uid] = cachedLbl);
        if (globalThis.WORK?.get_item && !$file.__user_loading__?.[uid]) {
            $file.__user_loading__ ??= Object.create(null);
            $file.__user_loading__[uid] = true;
            Promise.resolve(globalThis.WORK.get_item('/USERS/' + uid, 'info')).then(u => {
                const lbl = u?.DATA?.label || u?.label;
                if (lbl && typeof lbl === 'string')
                    $file.__user_labels__[uid] = lbl;
            }).catch(() => {});
        }
        return uid;
    }

    static formatDatedFileLabel(idOrPath, serverHint = '') {
        if (serverHint && typeof serverHint === 'string' && serverHint.includes(' · '))
            return serverHint;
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

    static async historyUserLabelAsync(path) {
        const p = this.parseHistoryEntryPath(path);
        if (!p) return '';
        if (!p.userId) return p.time;
        let who = p.userId;
        try {
            if (globalThis.WORK?.users) {
                const users = await WORK.users;
                who = users.find(u => u.id === p.userId)?.label || who;
            }
            else if (globalThis.WORK?.$users) {
                const user = await WORK.$users().then(u => u.get_item('//' + p.userId));
                who = user?.label || who;
            }
        } catch { /* uid */ }
        return `${p.time} | ${who}`;
    }

    static fixMdHistoryLinks(md) {
        if (!md || typeof md !== 'string') return md;
        return md.replace(/\[([^\]]*)\]\((.+?\/~\/[^)]+)\)/g, (match, _text, url) => {
            try {
                const path = decodeURI(url).split('/~/')[0];
                if (!path.includes('/history/')) return match;
                const label = this.historyEntryLabel(path);
                return label ? `[${label}](${url})` : match;
            } catch {
                return match;
            }
        });
    }

    /** dirname of file path, or path itself if already a directory */
    static mdBaseDir(path = '') {
        if (!path || typeof path !== 'string') return '';
        let p = path.replace(/\\/g, '/').replace(/\/+$/, '');
        const last = p.split('/').pop() || '';
        if (last.includes('.'))
            p = p.replace(/\/[^/]+$/, '') || '';
        return p;
    }

    static normalizeWorkPath(path = '') {
        const parts = [];
        for (const seg of path.replace(/\\/g, '/').split('/')) {
            if (!seg || seg === '.') continue;
            if (seg === '..') {
                parts.pop();
                continue;
            }
            parts.push(seg);
        }
        return '/' + parts.join('/');
    }

    /** Path-like work reference worth turning into a navigable WORK form URL */
    static isWorkPathLike(text) {
        if (!text || typeof text !== 'string') return false;
        if (/\s/.test(text) || text.length < 3) return false;
        if (/^(https?:|mailto:|data:)/i.test(text)) return false;
        // образцы / шаблоны в документации, не реальные пути
        if (/[<>{}]|→/.test(text)) return false;
        if (/\b(TIME|USER|YYYY|MM|DD)\b/.test(text)) return false;
        const t = text.replace(/^\//, '');
        if (t.startsWith('.') || t.startsWith('~/') || t.startsWith('~')) return false;
        if (t.startsWith('$') && t.includes('/')) return true;
        if (/^(sources|oda|docs|paas|register|tests)\//i.test(t)) return true;
        return false;
    }

    /**
     * Build `/path/~/handlers/pages/form/` or null if href must stay as-is.
     * @param {string} href
     * @param {string} baseDir dirname of current md file (short path)
     */
    static toWorkFormHref(href, baseDir = '') {
        if (!href || typeof href !== 'string') return null;
        const raw = href.trim();
        if (/^(https?:|mailto:|data:)/i.test(raw)) return null;
        if (raw.startsWith('#')) return null;
        if (raw.includes('/~/')) return null;
        // образцы / шаблоны в документации
        if (/[<>{}]|→/.test(raw)) return null;
        if (/\b(TIME|USER|YYYY|MM|DD)\b/.test(raw)) return null;
        let path = decodeURI(raw.split('?')[0].split('#')[0]).replace(/\\/g, '/');
        if (!path) return null;
        // `.progress.md/...` и т.п. — не относительный ../ и не абсолютный work-путь
        if (path.startsWith('.') && !path.startsWith('./') && !path.startsWith('../'))
            return null;
        if (path.startsWith('/.'))
            return null;
        if (!path.startsWith('/')) {
            const base = (baseDir || '').replace(/\\/g, '/').replace(/\/+$/, '');
            path = this.normalizeWorkPath((base ? base + '/' : '/') + path);
        } else {
            path = this.normalizeWorkPath(path);
        }
        if (path === '/' || path.startsWith('/.')) return null;
        return path + '/~/handlers/pages/form/';
    }

    /**
     * Rewrite md so internal work paths become WORK form links.
     * - [text](relative-or-absolute) → WORK form URL
     * - `path/like` outside fences → [`path`](WORK url) when path-like
     */
    static fixWorkMdLinks(md, basePath = '') {
        if (!md || typeof md !== 'string') return md;
        const baseDir = this.mdBaseDir(basePath);
        const parts = md.split(/(```[\s\S]*?```|~~~[\s\S]*?~~~)/);
        return parts.map((part, i) => {
            if (i % 2 === 1) return part;
            return this._fixWorkMdSegment(part, baseDir);
        }).join('');
    }

    static _fixWorkMdSegment(text, baseDir) {
        text = text.replace(/\[([^\]]*)\]\(([^)]+)\)/g, (match, label, href) => {
            const url = this.toWorkFormHref(href.trim(), baseDir);
            return url ? `[${label}](${url})` : match;
        });
        text = text.replace(/`([^`\n]+)`/g, (match, code, offset) => {
            const before = text[offset - 1];
            const after = text.slice(offset + match.length, offset + match.length + 2);
            if (before === '[' && after === '](') return match;
            if (!this.isWorkPathLike(code)) return match;
            const url = this.toWorkFormHref(code, baseDir);
            return url ? `[${code}](${url})` : match;
        });
        return text;
    }

}
$file.previews = {};
$file.previewResolved = {};
$file.previewPending = {};
$file.previewLoaded = new Set();

function toBase64(str) {
  const encoder = new TextEncoder();
  const data = encoder.encode(str);
  return btoa(String.fromCharCode(...data));
}
