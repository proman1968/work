import { $folder } from './folder.js';
import { hashPath } from './handler.js';
import * as workLinks from './work-links.js';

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
        return this.id || '';
    }
    get ext(){
        return (this.id?.split('.').pop() || '').toLowerCase();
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
            }).catch(() => {}).finally(() => {
                // сбрасываем флаг загрузки: при ошибке/пустом ответе имя можно запросить повторно,
                // иначе uid навсегда остаётся без гидратации (флаг не сбрасывался).
                if ($file.__user_loading__)
                    delete $file.__user_loading__[uid];
            });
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

    /** Чистый вариант для горячих реактивных геттеров (лейбл каждого узла дерева): только уже
     *  закэшированные имена, без fetch и реактивных чтений — иначе на реальном дереве лавина
     *  get_item/инвалидаций вешает поток. Нет имени в кэше — uid. Имена гидратируются отдельно. */
    static formatDatedFileLabelCached(idOrPath, serverHint = '') {
        if (serverHint && typeof serverHint === 'string' && serverHint.includes(' · '))
            return serverHint;
        const parsed = this.parseDatedFileName(idOrPath);
        if (!parsed) return '';
        const who = this.__user_labels__[parsed.userId] || parsed.userId;
        return `${parsed.dateTime} · ${who}`;
    }

    /** Разово кэширует имя текущего пользователя (вне реактивных геттеров), чтобы свои файлы
     *  показывали имя, а не uid. Вызывается при инициализации клиента. */
    static primeCurrentUserLabel() {
        const uid = globalThis.WORK?.uid;
        const user = globalThis.WORK?.USER;
        if (!uid || !user || this.__user_labels__[uid])
            return;
        const lbl = user.DATA?.label || user.label;
        if (lbl && typeof lbl === 'string' && lbl !== uid)
            this.__user_labels__[uid] = lbl;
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
        return workLinks.fixMdHistoryLinks(md, path => this.historyEntryLabel(path));
    }

    /** dirname of file path, or path itself if already a directory */
    static mdBaseDir(path = '') {
        return workLinks.mdBaseDir(path);
    }

    static normalizeWorkPath(path = '') {
        return workLinks.normalizeWorkPath(path);
    }

    /** Path-like work reference worth turning into a navigable WORK form URL */
    static isWorkPathLike(text) {
        return workLinks.isWorkPathLike(text);
    }

    /**
     * Build `/path/~/handlers/pages/form/` or null if href must stay as-is.
     * @param {string} href
     * @param {string} baseDir dirname of current md file (short path)
     */
    static toWorkFormHref(href, baseDir = '') {
        return workLinks.toWorkFormHref(href, baseDir);
    }

    /**
     * Rewrite md so internal work paths become WORK form links.
     * - [text](relative-or-absolute) → WORK form URL
     * - `path/like` outside fences → [`path`](WORK url) when path-like
     */
    static fixWorkMdLinks(md, basePath = '') {
        return workLinks.fixWorkMdLinks(md, basePath);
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
