import { $item } from '../core.js';

/**
 * Эффективная роль точки: предпочитаемая, если доступна;
 * иначе ближайшая к ней по порядку, при равной удалённости — более слабая;
 * без предпочтения — сильнейшая из своих. Если ролей нет — пустая строка.
 * @param {string[]} mine Свои роли в точке
 * @param {string[]} order Порядок ролей точки
 * @param {string} preferred Предпочитаемая роль приложения
 * @returns {string}
 */
export function effectiveRole(mine = [], order = [], preferred = '') {
    mine = Array.isArray(mine) ? [...new Set(mine)] : [];
    if (!mine.length)
        return '';
    if (preferred && mine.includes(preferred))
        return preferred;
    const rank = r => {
        const i = order.indexOf(r);
        return i < 0 ? order.length : i;
    };
    if (!preferred)
        return mine.slice().sort((a, b) => rank(a) - rank(b))[0];
    const pr = rank(preferred);
    return mine.slice().sort((a, b) =>
        (Math.abs(rank(a) - pr) - Math.abs(rank(b) - pr)) || (rank(b) - rank(a)))[0];
}

export class $folder extends $item {
    __version = 0;
    increaseVersion() {
        return ++this.__version;
    }
    async update(key, value) {
        let body = await this.body;
        body[key] = value;
        this.isChanged = true;
    }
    get body() {
        return undefined;
    }
    get subIcon() {
        return this.DATA?.subIcon || '';
    }
    get subIconColor() {
        return this.DATA?.subIconColor || '';
    }
    get color() {
        return this.DATA?.color || '';
    }
    get iconFill() {
        return this.DATA?.iconFill || '';
    }
    get allowCheck() {
        return this.DATA?.allowCheck === true;
    }
    get subTitle() {
        return this.DATA?.subTitle || '';
    }
    get tools() {
        return [];
    }
    /** Схема FIELDS типизатора — из DATA.METADATA. Не кэшировать до прихода METADATA (иначе пустой root навсегда). */
    get $fields() {
        const meta = this.DATA?.METADATA;
        if (!meta) {
            this._fieldsRoot = undefined;
            this._fieldsMeta = undefined;
            return undefined;
        }
        const listFn = globalThis.CORE?.$class?.fieldsList;
        meta.FIELDS = listFn
            ? listFn(meta.FIELDS)
            : (Array.isArray(meta.FIELDS) ? meta.FIELDS : (meta.FIELDS?.fields || []));
        if (this._fieldsRoot && this._fieldsMeta === meta)
            return this._fieldsRoot;
        this._fieldsMeta = meta;
        return this._fieldsRoot = new CORE.$field({ id: 'FIELDS', fields: meta.FIELDS }, this);
    }
    get $public() {
        return {
            '@system': {
                get path() {
                    return this.DATA.path;
                },
                get isInherit() {
                    return this.DATA.isInherit;
                }
            },
            '@view': {
                form: '',
                page: 'form',
            },
            role: {
                $def: '',
            },
        }
    }
    get url() {
        return encodeURI(globalThis.location?.origin + this.short);
    }
    /**
     * Роли пользователя в точке (сервер). Кэш сбрасывается в reset().
     * @returns {Promise<string[]>} Роли без дубликатов
     */
    get myRoles() {
        return this._myRoles ??= Promise.resolve(this.fetch('roles'))
            .then(roles => Array.isArray(roles) ? [...new Set(roles)] : [])
            .catch(() => []);
    }
    /** Порядок ролей точки для выбора ближайшей (ключи declared_roles). */
    get roleOrder() {
        if (this.DATA?.declaredRoles && typeof this.DATA.declaredRoles === 'object')
            return Promise.resolve(Object.keys(this.DATA.declaredRoles));
        return this._roleOrder ??= Promise.resolve(this.fetch('declared_roles'))
            .then(d => (d && typeof d === 'object' ? Object.keys(d) : ['BOSS']))
            .catch(() => ['BOSS']);
    }
    /**
     * Роли для переключателя: доступные пользователю роли точки
     * (в режиме отладки сервера — все объявленные роли точки).
     * @returns {Promise<string[]>}
     */
    get selectableRoles() {
        if (WORK?.DEV_MODE)
            return this.roleOrder;
        return this.myRoles;
    }
    /**
     * Эффективная роль точки: предпочитаемая (если доступна здесь),
     * иначе ближайшая по порядку; без предпочтения — сильнейшая.
     */
    syncRole() {
        const syncOrder = (this.DATA?.declaredRoles && typeof this.DATA.declaredRoles === 'object')
            ? Object.keys(this.DATA.declaredRoles)
            : null;
        if (syncOrder && WORK?.DEV_MODE) {
            const next = effectiveRole(syncOrder, syncOrder, WORK.preferredRole);
            if (this.role !== next)
                this.role = next;
            return Promise.resolve(this.role);
        }
        return this._syncRolePromise ??= (async () => {
            try {
                const [order, mine] = await Promise.all([
                    syncOrder ? Promise.resolve(syncOrder) : this.roleOrder,
                    WORK?.DEV_MODE ? (syncOrder ? Promise.resolve(syncOrder) : this.roleOrder) : this.myRoles,
                ]);
                const next = effectiveRole(mine, order, WORK.preferredRole);
                if (this.role !== next)
                    this.role = next;
                return this.role;
            }
            finally {
                this._syncRolePromise = null;
            }
        })();
    }
    /** Заполнить роль, если пустая (перед запросами, зависящими от роли). */
    ensureRole() {
        if (!this.role)
            return this.syncRole();
        return Promise.resolve(this.role);
    }
    get open_url() {
        return new URL(this.url + '/~/handlers//' + this.page + '/index.html').href;
    }
    get_item(path, method, params = {}) {
        path = String(path ?? '');
        if (path && !/^[\/~?]/.test(path))
            path = '/' + path;
        path = this.short + path;
        return WORK.get_item(path, method, params);
    }
    /** Роли текущего пользователя в данном классе (через серверный метод roles). */
    get roles() {
        return Promise.resolve(this.fetch('roles')).then(roles => Array.isArray(roles) ? roles : []);
    }
    /** Проверка роли руководителя BOSS (в режиме отладки сервера — true для всех). */
    get isBoss() {
        if (WORK?.DEV_MODE)
            return Promise.resolve(true);
        return Promise.resolve(this.roles).then(roles => roles.includes('BOSS'));
    }
    get expanded() {
        return false
    }
    get checked() {
        return false
    }
    get localStorage() {
        return new ODA.LocalStorage(this.path)
    }
    get users() {
        return this.get_item('/@users');
    }
    /**
     * Родительский элемент дерева (ленивый запрос `/@parent`, кэшируется до `reset()`).
     * Для корня (`/`) возвращает `Promise.resolve(null)` без сетевого запроса.
     */
    get parent() {
        const p = String(this.path || '');
        const s = String(this.short || '');
        if ((!p || p === '/') && (!s || s === '/'))
            return Promise.resolve(null);
        const origin = globalThis.location?.origin || '';
        return this._parentPromise ??= WORK.fetch(origin + (s || p) + '/@parent')
            .then(r => (r ? WORK.__bind(r) : null))
            .catch(() => null);
    }
    /**
     * Папка хранилища элемента (ленивый запрос `/@storage_folder`, кэшируется до `reset()`):
     * у `$folder` — сама папка, у `$class` — `meta_folder`, у `$file` — `.имя_файла`.
     */
    get storage_folder() {
        if (this._storageFolderLoaded)
            return this._storageFolderVal;
        const origin = globalThis.location?.origin || '';
        const base = String(this.short || this.path || '').replace(/\/+$/, '');
        if (!this._storageFolderPromise) {
            this._storageFolderPromise = WORK.fetch(origin + base + '/@storage_folder')
                .then(r => (r ? WORK.__bind(r) : null))
                .then(res => {
                    const val = res ? Reactor.activate(res) : null;
                    this._storageFolderVal = val;
                    this._storageFolderLoaded = true;
                    Reactor.invalidate(this, 'storage_folder');
                    return val;
                })
                .catch(() => {
                    this._storageFolderVal = null;
                    this._storageFolderLoaded = true;
                    return null;
                });
        }
        return this._storageFolderPromise;
    }
    get bosses() {
        return null;
    }
    get allBosses() {
        return null;
    }
    reset() {
        this._myRoles = undefined;
        this._roleOrder = undefined;
        this._parentPromise = undefined;
        this._storageFolderPromise = undefined;
        this._storageFolderLoaded = false;
        this._storageFolderVal = undefined;
        if (this.path)
            this.fetch('reset');
        else {
            this[R].cache = {};
            this.fire('changed');
        }
        return true;
    }
    invite(view) {
        return this.fetch('invite', { view });
    }
    get script() {
        if (this.ext === 'js')
            return this.import();
    }
    async save_files(data, params = {}) {
        return this.fetch('save_files', params, data);
    }
    async save_includes(data) {
        return this.fetch('save_includes', {}, data)
    }
    async save_file(file, params = {}) {
        params.filename = params.id = file.name;
        // ошибка чтения и ошибка сервера отклоняют промис: раньше она терялась внутри onload, и вызывающий ждал вечно
        const data = await new Promise((resolve, reject) => {
            const fr = new FileReader();
            fr.onload = () => resolve(fr.result);
            fr.onerror = () => reject(fr.error || new Error('не удалось прочитать файл ' + file.name));
            fr.readAsArrayBuffer(file);
        });
        return this.fetch('save_file', params, data);
    }
    writeToStream(data, params = {}) {
        return this.fetch('write_to_stream', params, data, data.type);
    }
    closeWriteStream(params = {}) {
        return this.fetch('close_write_stream', params);
    }
    /** Потоковая запись звонка в точку звонка (бинарный чанк MediaRecorder). */
    callWriteStream(data, params = {}) {
        const send = (body) => this.fetch('call_stream_write', params, body);
        if (typeof Blob !== 'undefined' && data instanceof Blob)
            return data.arrayBuffer().then(buf => send(buf));
        return send(data);
    }
    callCloseStream(params = {}) {
        return this.fetch('call_stream_close', params);
    }
    /** Сигнал WebRTC-звонка в точку звонка (offer/answer/ice-candidate/...). */
    callSignal(payload, receivers = []) {
        const list = (Array.isArray(receivers) ? receivers : [receivers]).filter(Boolean);
        const body = JSON.stringify({ ...(payload || {}), receivers: list });
        return this.fetch('call_signal', {}, body);
    }
    async execute(...params) {
        if (window.execute) {
            window.execute(Reactor.activate(this));
        }
        else {
            let url = encodeURI(this.short + '/~/handlers//' + this.page + '/');
            window.open(url);
        }
    }
    async download() {
        const link = document.createElement('a');
        const base = encodeURI(this.short || '/').replace(/#/g, '%23');
        const rolePart = this.role ? '&role=' + encodeURIComponent(this.role) : '';
        link.setAttribute('href', `${base}?download${rolePart}`);
        link.setAttribute('download', this.id || 'file');
        link.click();
    }
    fetch(method, params, post_data) {
        if (method === 'declared_roles' && this.DATA?.declaredRoles && typeof this.DATA.declaredRoles === 'object')
            return Promise.resolve(this.DATA.declaredRoles);
        params ??= {};
        if (this.role && !params.role)
            params.role = this.role;
        const isRawLogPayload = method === 'read_log_bodies'
            || method === 'read_log_entry'
            || method === 'log_index'
            || method === 'save_message'
            || method === 'save_file'
            || method === 'save_files'
            || method === 'state'
            || method === 'delete_log_entry'
            || (typeof method === 'string' && (
                method.startsWith('sql_')
                || method.startsWith('trainer_')
                || method.startsWith('provider_')
                || method.startsWith('license_')
                || method.startsWith('support_')
                || method.startsWith('messenger_')
                || method.startsWith('distro_')
                || method.startsWith('agent_')
                || method === 'security_update'
                || method === 'structure_tree'
                || method === 'set_enabled'
                || method === 'set_disabled'
                || method === 'export_distro'
                || method === 'version_status'
                || method === 'version_update_restart'
                || method === 'restart_server'
            ))
            || (method === 'logs' && params.mode && params.mode !== 'folder' && params.mode !== 'files');
        return WORK.fetch?.(this.short || '/', method, params, post_data).then(res => {
            return isRawLogPayload ? res : WORK.__bind(res);
        })
    }
    delete() {
        return this.fetch('delete');
    }
    create(p = {}, post) {
        return this.fetch('create', p, post);
    }
    ensure_folder(p = {}) {
        return this.fetch('ensure_folder', p);
    }
    load(params = {}) {
        return this.body ??= new AsyncPromise(async _ => {
            return this.fetch('load', {...params, version: this.__version});
        })
    }
    async save(post = this.body) {
        await this.fetch('save', {}, post);
        this.isChanged = false;
    }
    async reload() {
        let data = await this.fetch('info');
        this.DATA = data;
    }
    send(params = { text: "привет", includes: [{}] }) {
    }
    get size() {
        return this.fetch('size').then(size => {
            if (size) {
                let pcs;
                if (size < 1000) {
                    pcs = ' b';
                } else if (size < 1000000) {
                    size = Math.round(size / 10) / 100;
                    pcs = ' Kb'
                } else if (size < 1000000000) {
                    size = Math.round(size / 10000) / 100;
                    pcs = ' Mb'
                } else if (size < 1000000000000) {
                    size = Math.round(size / 10000000) / 100;
                    pcs = ' Gb'
                } else if (size < 1000000000000000) {
                    size = Math.round(size / 10000000000) / 100;
                    pcs = ' Tb'
                }
                return size.toLocaleString() + pcs;
            }
            return size;
        });
    }
    get icon() {
        // Папка всегда показывает иконку папки; DATA.icon не берётся из class.js типизатора.
        // Исключение — виртуальный корневой раздел (rootSection, например SYSTEM) со своей иконкой.
        const custom = this.DATA?.icon;
        if (custom && this.DATA?.rootSection === true && !this.isType)
            return custom;
        if (this.expanded)
            return this.isType ? 'fontawesome:s-folder-open' : 'fontawesome:r-folder-open';
        return this.isType ? 'fontawesome:s-folder' : 'fontawesome:r-folder';
    }
    _onEmpty(key, params = {}) {
        if (key[0] === '#')
            return undefined;
        const lists = CORE?.$item?.LISTS || ['items', 'entries', 'files', 'folders', 'children', 'users'];
        if (!lists.includes(key))
            return undefined;
        // отладка: сколько раз какое свойство ушло на сервер (WORK.emptyHits; tests/perf/tree-load.mjs)
        if (WORK.DEV_MODE)
            (WORK.emptyHits ??= {})[key] = (WORK.emptyHits[key] || 0) + 1;
        let fn = (params = {}) => {
            if (this[R].cache[key] !== undefined) return this[R].cache[key];
            // дети — через info с глубиной 1: у каждого ребёнка приходит hasItems,
            // и дереву не нужен отдельный @items ради стрелки раскрытия
            if (key === 'items' && this.type !== '$file' && !String(this.short).includes('~'))
                return WORK.fetch(location.origin + (this.short || '/'), 'info', { ...params, deep: 1 })
                    .then(r => {
                        if (r && typeof r === 'object' && !Array.isArray(r)) {
                            const { items: _kids, ...meta } = r;
                            Object.assign(this.DATA ??= {}, meta);
                        }
                        return Array.isArray(r?.items) ? r.items : [];
                    });
            let path;
            switch (key) {
                case 'entries':
                case 'files':
                case 'folders':
                    path = this.path;
                    break
                default:
                    path = this.short;
            }
            return WORK.fetch(location.origin + path + '/@' + key, '', params);
        }
        return Promise.resolve(fn(params)).then(r => WORK.__bind(r)).then(result => {
            return this[key] = this[R].cache[key] = Reactor.activate(result);
        }).catch(e => {
            console.warn(e)
            return this[key] = null;
        })
    }
}
