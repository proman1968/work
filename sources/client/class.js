import { $folder } from './folder.js';

export class $class extends $folder{
    get $class(){
        return this;
    }
    get objects(){
        return Boolean(this.DATA?.objects);
    }
    get $public(){
        return {
            icon:{
                get(){
                    if (this.DATA?.icon)
                        return this.DATA.icon;
                    if (this.type === '$plugin' || this.type === '$module')
                        return 'odant:module';
                    if (this.DATA?.modulesContainer)
                        return 'odant:folder';
                    if (this.type === '$structure' || this.DATA?.isRole)
                        return 'odant:structure';
                    return 'bootstrap:database';
                },
                set(n){
                    this.update('icon', n);
                }
            },
            set label(n){
                this.update('label', n);
            },
        }
    }
    get subIcon(){
        if (this.type === '$virtual')
            return 'carbon:filter';
        return '';
    }
    logs(params = {}){
        if (typeof params === 'string')
            params = { day: params };
        params = {...params};
        if (!params.day && !params.from && !params.days?.length && !params.mode)
            params.day = new Date().toLocalDay();
        return this.fetch('logs', params);
    }
    read_log_bodies(params = {}){
        if (typeof params === 'string')
            params = { day: params };
        return this.logs({ ...params, mode: 'bodies' });
    }
    log_index(params = {}){
        return this.logs({ ...params, mode: 'index' });
    }
    log_files(day){
        day ??= new Date().toLocalDay();
        return this.logs({ day, mode: 'files' });
    }
    /**
     * Пользователи роли: сервер кладёт uid ролей в данные элемента (`roleIds`), поэтому строка дерева
     * не ходит за `?users`/`?bosses` — берёт готовых пользователей из общего списка /USERS.
     * Нет `roleIds` (старый ответ) — прежний запрос.
     */
    _roleUsers(role, method) {
        const ids = this.DATA?.roleIds?.[role];
        if (!Array.isArray(ids))
            return this.fetch(method);
        return Promise.resolve(WORK.usersByIds(ids));
    }
    get bosses(){
        return this._roleUsers('BOSS', 'bosses');
    }
    get allBosses(){
        return this.fetch('allBosses');
    }
    get users(){
        const roleIds = this.DATA?.roleIds;
        if (!roleIds || typeof roleIds !== 'object')
            return this.fetch('users');
        const seen = new Set();
        const ids = [];
        for (const [k, list] of Object.entries(roleIds)) {
            if (k === 'BOSS' || !Array.isArray(list))
                continue;
            for (const id of list) {
                if (id && !seen.has(id)) {
                    seen.add(id);
                    ids.push(id);
                }
            }
        }
        return Promise.resolve(WORK.usersByIds(ids));
    }
    import(){
        const url = (this.short || '/') + '?load' + `&version=${this.__version}`;
        return import(url).then(module => module?.default ?? {}).catch(err => {
            console.warn('[WORK] class ?load:', url, err?.message || err);
            return { METADATA: { FIELDS: [], STATIC: [] } };
        });
    }
    get body(){
        return this.import();
    }
    async save(body, params = {}){
        body ??= await this.body;
        body = this.constructor.toScript(body);
        const result = await this.fetch('save', params, body);
        this.isChanged = false;
        return result;
    }
    get metadata() {
        return Promise.resolve(this.body).then(body => {
            body ??= {};
            if (!body.METADATA)
                body.METADATA = {};
            return body.METADATA;
        })
    }
    /** METADATA.STATIC — свойства класса; fallback FIELDS для файлов до миграции. */
    static fieldsList(fields) {
        if (Array.isArray(fields))
            return fields;
        if (Array.isArray(fields?.fields))
            return fields.fields;
        return [];
    }
    /** Свойства класса — только METADATA.STATIC. Без фолбэка на FIELDS: иначе дерево CLASS делит массив с OBJECT. */
    static staticList(meta) {
        return this.fieldsList(meta?.STATIC);
    }
    get $fields(){
        return Promise.resolve(this.metadata).then(meta => {
            meta ??= {};
            const list = this.constructor.staticList(meta);
            return new CORE.$field({ id: 'STATIC', fields: list }, this);
        })
    }
    async execute(...params){
        let $item = Reactor.activate(this);
        let module = await import($item.short + '/~/class.js');
        if (module.default.execute) {
            module.default.execute.call($item, ...params);
            return;
        }
        else if (window.execute) {
            window.execute($item);
        }
        else {
            let url = encodeURI(this.short + '/~/handlers//' + this.page + '/');
            window.open(url);
        }
    }
    get dataAccessRoot() {
        return Promise.all([this.metadata, this.$fields]).then(([metadata, ...fieldGroups]) => {
            return new this.constructor.DataAccessRoot({
                fieldRoot: metadata,
                fieldGroups,
                dataRoot: this,
                key: 'body'
            });
        });
    }
    static validateVarName(name) {
        const commonReservedWords = ['break','case','catch','continue','debugger','default','delete','do','else','finally','for','function','if','in','instanceof','new','return','switch','this','throw','try','typeof','var','void','while','with','class','const','export','extends','import','super','implements','interface','let','package','private','protected','public','static','yield','null','true','false','NaN','Infinity','undefined'];
        if (commonReservedWords.includes(name))
            return false;

        const allowedCharacters = new RegExp('^[\\p{L}_$][\\p{L}\\p{N}_$]*$', 'u');
        return allowedCharacters.test(name);
    }

    static _isNativeFunction(fn) {
        return typeof fn === 'function' && /\{\s*\[native code\]\s*\}\s*$/.test(fn.toString());
    }

    static _scriptSwitchValue(value, deep = 0, key){
        switch (value?.constructor?.name) {
            case 'AsyncFunction':
            case 'Function': {
                const space = '    ';
                const tab = space.repeat(deep);
                const src = value.toString().replaceAll('\n  ', '\n')
                                            .replaceAll('\n', '\n' + tab);
                const isMethodShorthand = key
                    && !/^\s*(?:async\s+)?function\b/.test(src)
                    && /^\s*(?:async\s+)?(?:\*\s*)?[\p{L}_$][\p{L}\p{N}_$]*\s*\(/u.test(src)
                    && !/^\s*(?:async\s+)?[\p{L}_$][\p{L}\p{N}_$]*\s*=>/u.test(src);
                if (isMethodShorthand)
                    return src;
                value = src;
            } break;
            case 'Object': {
                value = this.toScript(value, deep + 1);
            } break;
            case 'String': {
                if (key === 'template')
                    value = '`' + value + '`';
                else
                    value = JSON.stringify(value);
            } break;
            case 'Array': {
                value = '[' + value.map(val => this._scriptSwitchValue(val, deep)) + ']';
            } break;
        }
        if (key){
           if(!this.validateVarName(key)){
                key = '"'+key+'"'
           }
           value = key + ': ' + value;
        }

        return value;
    }

    static toScript(json, deep = 1){
        if (!json || typeof json !== 'object')
            return String(json);
        const props = Object.getOwnPropertyDescriptors(json);
        const script = [];
        const space = '    ';
        const tab   = space.repeat(deep);
        const tab_1 = space.repeat(deep - 1);
        for (let key in props) {
            const prop = props[key];
            if (prop.get || prop.set) {
                if (prop.get && !this._isNativeFunction(prop.get)) {
                    const get = prop.get.toString().replaceAll('\n  ', '\n')
                                                   .replaceAll('  ', space)
                                                   .replaceAll('\n', '\n' + tab);
                    script.push(tab + get);
                }
                if (prop.set && !this._isNativeFunction(prop.set)) {
                    const set = prop.set.toString().replaceAll('\n  ', '\n')
                                                   .replaceAll('  ', space)
                                                   .replaceAll('\n', '\n' + tab);
                    script.push(tab + set);
                }
            }
            else {
                // Значения данных читаем через сам объект (то же, что видит прокси Reactor),
                // а не из дескриптора: дескриптор может хранить устаревшую копию.
                // Функции берём из дескриптора: прокси отдаёт их как bind-обёртку, её текст не код.
                const isFn = 'value' in prop && typeof prop.value === 'function';
                if (isFn && this._isNativeFunction(prop.value))
                    continue;
                const val = this._scriptSwitchValue(isFn ? prop.value : json[key], deep, key);
                script.push(tab + val)
            }
        }
        return '{\n' + script.join(',\n') + '\n' + tab_1 + '}';
    }
}

$class.DataAccessNode = class {
    static valueKey = '@';
    #key;
    /** @param {{field: $field, parent?: $class.DataAccessNode, key?: string}} */
    constructor({field, parent, key}) {
        this.field = field;
        this.parent = parent;
        this.#key = key;
    }
    get key() {
        if (this.#key) return this.#key;
        return this.field?.id;
    }
    get label() {
        return this.field.label;
    }
    get id() {
        return this.field.id;
    }
    get children() {
        if (this.field.fields) {
            return this.field.fields.map(f => {
                const node = new $class.DataAccessNode({field: f, parent: this});
                if (this._rootAccess)
                    node._directValue = true;
                return node;
            });
        }
    }
    async getDataRoot() {
        if (this._rootAccess)
            return this.parent?.getDataRoot();
        const dr = await this.parent?.getDataRoot();
        return dr?.[this.key];
    }
    async setDataRoot(value) {
        if (!this.parent) throw new Error('no parent');
        let dr = await this.parent?.getDataRoot();
        if (!dr) {
            dr = await this.parent.setDataRoot({});
        }
        dr[this.key] = value;
        return this.getDataRoot();
    }
    async getValue() {
        const dr = await this.getDataRoot();
        if (this._directValue)
            return dr;
        return dr?.[this.constructor.valueKey];
    }
    async setValue(value) {
        if (this._directValue) {
            const dr = await this.parent?.getDataRoot();
            if (dr)
                dr[this.key] = value;
            this.riseChange();
            return;
        }
        let dr = await this.getDataRoot();
        if (!dr) {
            dr = await this.setDataRoot({});
        }
        dr[this.constructor.valueKey] = value;
        this.riseChange();
    }
    riseChange() {
        this.parent?.riseChange();
    }
};

$class.LISTS = [...$folder.LISTS, 'body', 'metadata'];

$class.DataAccessRoot = class extends $class.DataAccessNode {
    #dataRoot;
    #fieldGroups;
    #owner;
    /** @param {{fieldRoot: $field, dataRoot: Record<string, any>, key: string, fieldGroups: $field[], owner?: {isChanged: boolean}}} */
    constructor({ dataRoot, key, fieldRoot, fieldGroups, owner }) {
        super({field: fieldRoot, key});
        this.#dataRoot = dataRoot;
        this.#fieldGroups = fieldGroups;
        this.#owner = owner;
    }
    get children() {
        return this.#fieldGroups.map(fg => {
            const node = new $class.DataAccessNode({field: fg, parent: this});
            node._rootAccess = true;
            return node;
        });
    }
    async getDataRoot() {
        return this.#dataRoot[this.key];
    }
    async setDataRoot(value) {
        this.#dataRoot[this.key] = value;
        return this.getDataRoot();
    }
    riseChange() {
        (this.#owner ?? this.#dataRoot).isChanged = true;
    }
};