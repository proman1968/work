// ===== Константы =====
const RESERVED_WORDS = ['is', 'extends', 'imports', 'template', 'constructor', '$listeners', '$observers', '$keys', '$attributes'];
const PROPERTY_ATTRIBUTES = ['$public', '$category', '$cat', '$def', '$type', '$attr', '$attribute', '$save', '$list', '$values', 'get', 'set'];

// ===== Вспомогательные функции =====
function toDate(v) { return new Date(v); }
function toString(v) { return v?.toString() || ''; }
function toNumber(v) { return (v !== undefined) ? Number(v) : undefined; }
function toBigInt(v) {
    if (typeof v === 'bigint') return v;
    if (typeof v === 'string') {
        const val = /^[\-\+]?[0-9]+/.exec(v);
        return val === null ? undefined : BigInt(val[0]);
    }
    const val = Math.round(Number(v));
    return isFinite(val) ? BigInt(val) : undefined;
}
function toBool(v, def = false) {
    if (v === undefined || v === null) return def;
    switch (typeof v) {
        case 'object': return true;
        case 'string': return v.toLowerCase() === 'true';
        case 'boolean': return v;
        case 'number': return v !== 0;
        case 'bigint': return v !== 0n;
    }
    return false;
}

function getTypeConverter(type) {
    switch (type) {
        case Boolean: return toBool;
        case Number: return toNumber;
        case String: return toString;
        case Date: return toDate;
        case BigInt: return toBigInt;
    }
    return (val) => val;
}

// ===== Расширение String =====
String: {
    const kebabGlossary = Object.create(null);
    function toKebab(str) {
        return kebabGlossary[str] ??= str.replace(/\B([A-Z])/g, '-$1').toLowerCase();
    }
    if (!String.toKebabCase) {
        Object.defineProperty(String.prototype, 'toKebabCase', {
            enumerable: false, value: function () {
                return toKebab(this.toString());
            }
        });
    }

    const camelGlossary = Object.create(null);
    function toCamel(str) {
        return camelGlossary[str] ??= str.replace(/-(\w)/g, function (_, c) { return c ? c.toUpperCase() : '' })
    }
    if (!String.toCamelCase) {
        Object.defineProperty(String.prototype, 'toCamelCase', {
            enumerable: false, value: function () {
                return toCamel(this.toString());
            }
        });
    }

    const capitalGlossary = Object.create(null);
    function toCapital(str) {
        if (!str) return '';
        return capitalGlossary[str] ??= str[0].toUpperCase() + str.slice(1);
    }
    if (!String.toCapitalCase) {
        Object.defineProperty(String.prototype, 'toCapitalCase', {
            enumerable: false, value: function () {
                return toCapital(this.toString());
            }
        });
    }

    if (!String.toQName) {
        Object.defineProperty(String.prototype, 'toQName', {
            enumerable: false, value: function () {
                return this.toLowerCase().split(' ')
                    .map((s, i) => {
                        if (i === 0) return (s === 'the') ? '' : s;
                        return s;
                    })
                    .join('-')
                    .replace(/-{2,}/g, '-')
                    .replace(/(^\d)/, '_$1')
                    .replace(/\./g, '');
            }
        })
    }
}

// ===== Расширение EventTarget =====
globalThis.R = Symbol.for('R');
if (!('fire' in EventTarget.prototype)) {
    Object.defineProperties(EventTarget.prototype, {
        listen: {
            configurable: false,
            enumerable: true,
            writable: false,
            value: function (event, handler, props = { target: this, once: false, useCapture: false }) {
                if (typeof handler === 'string') {
                    const name = handler;
                    const fn = this[name];
                    if (typeof fn !== 'function') return;
                    const map = this.__boundHandlers__ ??= Object.create(null);
                    handler = map[name] ??= fn.bind(this);
                }
                if (typeof handler === 'function')
                    (props.target || this).addEventListener?.(event, handler, props);
            }
        },
        unlisten: {
            configurable: false,
            enumerable: true,
            writable: false,
            value: function (event, handler, props = { target: this, once: false, useCapture: false }) {
                if (typeof handler === 'string')
                    handler = this.__boundHandlers__?.[handler] ?? this[handler]?.bind(this);
                if (typeof handler === 'function')
                    (props.target || this).removeEventListener?.(event, handler, props);
            }
        },
        fire: {
            configurable: false,
            enumerable: true,
            writable: false,
            value: function (event, detail, options = {}) {
                event = new CustomEvent(event, { bubbles: true, detail: { value: detail }, composed: true, ...options });
                this.dispatchEvent(event);
            }
        },
        async: {
            configurable: false,
            enumerable: true,
            writable: false,
            value: function (handler, delay = 0) {
                if (typeof handler === 'string')
                    handler = this[handler].bind(this);
                // globalThis: на сервере requestAnimationFrame нет — голый идентификатор бросил бы ReferenceError
                const fn = (delay ? setTimeout : (globalThis.requestAnimationFrame ?? queueMicrotask));
                fn(handler, delay);
            }
        },
        throttle: {
            configurable: false,
            enumerable: true,
            writable: false,
            value: function (key, handler, delay = 0) {
                key += '.' + delay;
                this.__throttles__ ??= {};
                if (!this.__throttles__[key]) {
                    this.__throttles__[key] = handler;
                    const fn = (delay ? setTimeout : queueMicrotask);
                    const _key = key;
                    const self = this;
                    fn(async () => {
                        try {
                            await self.__throttles__[_key]?.();
                        } catch (e) {
                            console.warn('Throttle handler error:', e);
                        } finally {
                            self.__throttles__[_key] = undefined;
                        }
                    }, delay);
                } else {
                    this.__throttles__[key] = handler;
                }
            }
        },
        debounce: {
            configurable: false,
            enumerable: true,
            writable: false,
            value: function (key, handler, delay = 0) {
                this.__debounces__ ??= {};
                if (typeof handler === 'string')
                    handler = this[handler].bind(this);
                key += '.' + delay;
                let db = this.__debounces__[key];
                if (db) {
                    const clr = /* cancelAnimationFrame ||  */clearTimeout;
                    clr(db);
                }
                const fn = /* requestAnimationFrame ||  */setTimeout;
                const t = fn(() => {
                    delete this.__debounces__[key]
                    handler();
                }, delay);
                this.__debounces__[key] = t
            }
        },
        /** Сбросить вычисленные значения (геттеры) и перерисовать зависимых: this.invalidate('logs', 'items'); без ключей — все. */
        invalidate: {
            configurable: false,
            enumerable: false,
            writable: false,
            value: function (...keys) {
                Reactor.invalidate(this, ...keys);
            }
        },
        init_reactive_services: {
            configurable: false,
            enumerable: false,
            writable: false,
            value: function init_reactive_services(replacement = {}) {
                if (this.$listeners) {
                    let props = Object.getOwnPropertyDescriptors(this.$listeners);
                    for (let p in props) {
                        let prop = props[p];
                        if (typeof prop.value === 'string') {
                            prop.value = this[prop.value];
                        }
                        p = replacement[p] || p
                        if (typeof p === 'string')
                            this.addEventListener(p, prop.value.bind(this));
                        else if (typeof p === 'function')
                            p(this, prop.value.bind(this));
                    }
                }

            }
        },
        [R]: {
            configurable: true,
            enumerable: false,
            get() {
                return this['#R'] ??= (() => {
                    if (this === this.constructor.prototype)
                        return null;
                    return Reactor.createReactiveContext(this, this.constructor?.[R]?.props || {});
                })()
            },
            set(n) {
                this['#R'] ??= n;
            }
        }
    })
}

// ===== Класс Reactor =====
export class Reactor extends EventTarget {
    constructor() {
        super();
        this.init_reactive_services();
    }

    toJSON() {
        const publics = this[R].publics;
        return publics.reduce((res, prop) => {
            res[prop] = this[prop];
            return res;
        }, {});
    }

    toString() {
        return JSON.stringify(this);
    }

    set DATA(data) {
        if (!data) return;
        let props = Reactor.proto2props(data);
        this[R].props = Reactor.join_props(this[R].props, props);
        Object.defineProperties(this, props);
        data = Object.getOwnPropertyDescriptors(data);
        delete data[R];
        this[R].__data__ ??= {};
        Object.defineProperties(this[R].__data__, data);
        this.data = undefined;
    }

    get DATA() {
        return this[R].__data__ ??= {};
    }

    static createReactiveContext(target, props = {}) {
        const context = {
            active: true,
            target: target,
            hosts: [],
            cache: {},
            states: {},
            deps: {},
            props: props,
            get publics() {
                return Object.values(this.props).filter(p => p?.$public).map(p => p.name);
            }
        };

        if (target.constructor.ignore_activation) {
            context.proxy = target;
        } else {
            context.proxy = new Proxy(target, {
                get(target, key) {
                    if (key === '__proto__' || key in Promise.prototype || key === 'constructor' || key.constructor === Symbol)
                        return target[key];
                    if (key in target) {
                        return Reactor.get(target, key);
                    }
                    else if (target._onEmpty) {
                        Reactor.collect_deps(target, key, target[R]);
                        return target._onEmpty(key);
                    }
                    // Отсутствующий ключ — тоже чтение: без collect_deps его появление
                    // никого не будит (поле формы читает data[field.id] до заполнения).
                    Reactor.collect_deps(target, key, target[R]);
                },
                set(target, key, value) {
                    return Reactor.set(target, key, value);
                }
            });
        }

        return context;
    }

    static _protoCache = new WeakMap();

    static activate(target, host) {
        if (target?.[R]?.active) {
            if (host && !(target instanceof Reactor) && !target[R].hosts.includes(host))
                target[R].hosts.push(host);
            return target[R].proxy;
        }

        if (target === null || target === undefined)
            return target;

        if (!Object.isExtensible(target) || target instanceof Promise)
            return target;

        if (target.constructor !== Object && target.constructor !== Array && !(target instanceof Reactor))
            return target;

        if (target.constructor.ignore_activation)
            return target;

        let props = {}
        if (target.constructor !== Array) {
            // Кэшируем proto2props по самому объекту — активация вызывается один раз,
            // но при массовом создании похожих объектов это снижает накладные расходы
            props = Reactor._protoCache.get(target);
            if (!props) {
                props = Reactor.proto2props(target);
                props = Reactor.join_props(target.constructor?.[R]?.props || {}, props);
                Reactor._protoCache.set(target, props);
            }
        }

        const context = Reactor.createReactiveContext(target, props);
        Object.defineProperty(target, R, {
            enumerable: false,
            configurable: false,
            writable: false,
            value: context
        });

        if (host && !(target instanceof Reactor)) {
            context.hosts.push(host);
        }

        return context.proxy;
    }

    /**
     * Зависимость: читатель (Reactor._collectorTarget, вычисляемый геттер _collectorKey) прочитал target[key].
     *   target[R].deps[key]  : Map(reader → Set(readerKey))   — кого сбросить при изменении key;
     *   reader[R].sources     : Map(source → Set(sourceKey))  — обратный индекс, чтобы отписаться при отключении;
     *   reader[R].srcKeys     : Map(source → Map(sourceKey → Set(readerKey))) — тот же индекс в разрезе геттеров
     *                           (refcount для быстрого _unlinkSources без перебора всех srcLinks читателя);
     *   reader[R].external    : Set(readerKey)                — геттеры читателя, зависящие от чужих данных.
     */
    static collect_deps(target, key, actor) {
        const reader = Reactor._collectorTarget;
        if (!reader)
            return;
        if (reader === target && Reactor._collectorKey === key)
            return;
        if (!actor)
            return;
        const deps = actor.deps;
        let keys = deps[key] ??= new Map();
        let values = keys.get(reader);
        if (!values) {
            values = new Set();
            keys.set(reader, values);
        }
        values.add(Reactor._collectorKey);
        if (reader !== target) {
            const ra = reader[R];
            if (ra) {
                ra.sources ??= new Map();
                let set = ra.sources.get(target);
                if (!set)
                    ra.sources.set(target, set = new Set());
                set.add(key);
                (ra.external ??= new Set()).add(Reactor._collectorKey);
                // Пер-ключевой учёт связей «читатель → источник», чтобы при пересчёте геттера
                // снять ПРЕЖНИЕ связи и не удерживать старые объекты (data/streams) вечно (OOM).
                const links = (ra.srcLinks ??= new Map());
                let bySource = links.get(Reactor._collectorKey);
                if (!bySource)
                    links.set(Reactor._collectorKey, bySource = new Map());
                let ks = bySource.get(target);
                if (!ks)
                    bySource.set(target, ks = new Set());
                ks.add(key);
                // Обратный учёт «какие геттеры читателя держат (источник, ключ)»: без него
                // _unlinkSources на каждый ключ перебирал все геттеры читателя (O(геттеры × ключи)).
                const srcKeys = (ra.srcKeys ??= new Map());
                let bySrc = srcKeys.get(target);
                if (!bySrc)
                    srcKeys.set(target, bySrc = new Map());
                let holders = bySrc.get(key);
                if (!holders)
                    bySrc.set(key, holders = new Set());
                holders.add(Reactor._collectorKey);
            }
        }
    }

    /**
     * Снять прежние внешние связи конкретного геттера читателя перед его пересчётом.
     * Без этого каждый пересчёт добавлял новые источники (новый data/streams), а старые
     * оставались в sources навсегда → линейный/квадратичный рост памяти (OOM).
     */
    static _unlinkSources(target, key) {
        const ra = target?.[R];
        const bySource = ra?.srcLinks?.get(key);
        if (!bySource)
            return;
        for (const [source, keys] of bySource) {
            const sa = source?.[R];
            if (sa?.deps) {
                for (const k of keys) {
                    const map = sa.deps[k];
                    const set = map?.get(target);
                    if (set) {
                        // снимаем только пересчитываемый геттер, не всего читателя:
                        // sibling-геттеры на том же ключе источника сохраняют подписку.
                        set.delete(key);
                        if (!set.size)
                            map.delete(target);
                        if (!map.size)
                            delete sa.deps[k];
                    }
                }
            }
            const set = ra.sources?.get(source);
            const bySrc = ra.srcKeys?.get(source);
            if (set) {
                for (const k of keys) {
                    const holders = bySrc?.get(k);
                    if (holders) {
                        holders.delete(key);
                        if (!holders.size) {
                            bySrc.delete(k);
                            // ключ источника убираем из sources, только если ни один другой геттер
                            // читателя больше не ссылается на него (иначе портим индекс cleanupDeps).
                            set.delete(k);
                        }
                    }
                    else if (!bySrc) {
                        // запись без srcKeys (неполный учёт) — консервативно перебираем srcLinks
                        let still = false;
                        for (const [otherKey, otherMap] of ra.srcLinks) {
                            if (otherKey === key)
                                continue;
                            if (otherMap.get(source)?.has(k)) { still = true; break; }
                        }
                        if (!still)
                            set.delete(k);
                    }
                }
                if (!set.size)
                    ra.sources.delete(source);
            }
            if (bySrc && !bySrc.size)
                ra.srcKeys.delete(source);
        }
        ra.srcLinks.delete(key);
        ra.external?.delete(key);
    }

    /**
     * Отключение читателя (элемент ушёл из DOM): отписаться от чужих данных и убрать себя из hosts
     * значений, которые держит. Собственные зависимости (геттер ← свои свойства) сохраняются:
     * элемент, вернувшийся в DOM (~if/~is/слот), продолжает обновляться. Геттеры, читавшие чужие
     * данные, сбрасываются — при возврате пересчитаются и подпишутся заново (Reactor.reattach).
     */
    static cleanupDeps(target) {
        const actor = target?.[R];
        if (!actor)
            return;
        if (actor.sources) {
            for (const [source, keys] of actor.sources) {
                const sa = source?.[R];
                if (!sa?.deps)
                    continue;
                for (const key of keys) {
                    const map = sa.deps[key];
                    if (!map)
                        continue;
                    map.delete(target);
                    if (!map.size)
                        delete sa.deps[key];
                }
            }
            actor.sources.clear();
        }
        actor.srcLinks?.clear();
        actor.srcKeys?.clear();
        for (const value of Object.values(actor.cache)) {
            const hosts = value?.[R]?.hosts;
            if (hosts) {
                const i = hosts.indexOf(target);
                if (i >= 0)
                    hosts.splice(i, 1);
            }
        }
        if (actor.external) {
            for (const key of actor.external)
                Reactor._dropCache(target, key);
            actor.external.clear();
        }
        actor.detached = true;
    }

    /**
     * Полное освобождение УНИЧТОЖАЕМОГО узла (resetSubtree удаляет его из __items__ и пересоздаёт):
     * снять target из deps всех его источников (Map reader→Set в чужих акторах) и из hosts значений
     * его кэша, очистить его собственные кэш/зависимости. Без этого старые узлы навсегда удерживались
     * долгоживущими предками и общими значениями — линейный рост heap на каждый resetSubtree.
     * Для живых узлов используйте reset()/cleanupDeps(), не dispose().
     */
    static dispose(target) {
        const actor = target?.[R];
        if (!actor)
            return;
        const raw = actor.target && actor.target !== target ? actor.target : target;
        // 1. Снять raw-читателя из deps его источников (Map reader→Set в чужих акторах).
        const dropFromSource = (source, key) => {
            const sa = source?.[R];
            const map = sa?.deps?.[key];
            if (!map)
                return;
            map.delete(raw);
            if (!map.size)
                delete sa.deps[key];
        };
        if (actor.sources) {
            for (const [source, keys] of actor.sources) {
                for (const key of keys)
                    dropFromSource(source, key);
            }
        }
        // Страховка: связи из srcLinks, если индекс sources разошёлся.
        if (actor.srcLinks) {
            for (const [, bySource] of actor.srcLinks) {
                for (const [source, keys] of bySource) {
                    for (const key of keys)
                        dropFromSource(source, key);
                }
            }
        }
        // 2. Снять raw как ИСТОЧНИК из обратных индексов живых читателей (у них в deps[ key ][raw]):
        // иначе живой читатель продолжает удерживать удалённый узел.
        if (actor.deps) {
            for (const [key, map] of Object.entries(actor.deps)) {
                if (!(map instanceof Map))
                    continue;
                for (const [reader, readerKeys] of map) {
                    if (reader === raw)
                        continue;
                    const ra = reader?.[R];
                    if (!ra)
                        continue;
                    for (const rk of (readerKeys instanceof Set ? [...readerKeys] : [])) {
                        const bySource = ra.srcLinks?.get(rk);
                        if (bySource) {
                            const ks = bySource.get(raw);
                            if (ks) {
                                ks.delete(key);
                                if (!ks.size)
                                    bySource.delete(raw);
                            }
                            if (!bySource.size)
                                ra.srcLinks.delete(rk);
                        }
                        const byKey = ra.srcKeys?.get(raw);
                        const holders = byKey?.get(key);
                        if (holders) {
                            holders.delete(rk);
                            if (!holders.size) {
                                byKey.delete(key);
                                ra.sources?.get(raw)?.delete(key);
                            }
                        }
                        if (byKey && !byKey.size)
                            ra.srcKeys.delete(raw);
                        const srcSet = ra.sources?.get(raw);
                        if (srcSet && !srcSet.size)
                            ra.sources.delete(raw);
                        if (!ra.srcLinks?.has(rk))
                            ra.external?.delete(rk);
                    }
                }
            }
        }
        // 3. Снять raw из hosts значений его кэша (до очистки cache) — включая shared-значения.
        for (const value of Object.values(actor.cache || {})) {
            const hosts = value?.[R]?.hosts;
            if (!hosts || !hosts.length)
                continue;
            for (let i = hosts.length - 1; i >= 0; i--)
                if (hosts[i] === raw || hosts[i] === target)
                    hosts.splice(i, 1);
        }
        actor.cache = {};
        actor.deps = {};
        actor.sources = null;
        actor.srcLinks?.clear();
        actor.srcKeys?.clear();
        actor.external?.clear();
        actor.hosts = [];
        actor.__disposed = true;
    }

    /** Возврат в DOM: снова стать host у своих значений (их внутренние изменения будят элемент). */
    static reattach(target) {
        const actor = target?.[R];
        if (!actor?.detached)
            return false;
        actor.detached = false;
        for (const value of Object.values(actor.cache)) {
            if (value instanceof Reactor)
                continue;
            const hosts = value?.[R]?.hosts;
            if (hosts && !hosts.includes(target))
                hosts.push(target);
        }
        return true;
    }

    /** Убрать target из hosts старого значения, если оно больше не хранится в actor.cache. */
    static _detachStaleHost(target, actor, old) {
        const hosts = old?.[R]?.hosts;
        if (!hosts || !hosts.length)
            return;
        for (const v of Object.values(actor.cache)) {
            if (v === old)
                return;
        }
        const i = hosts.indexOf(target);
        if (i >= 0)
            hosts.splice(i, 1);
    }

    /** Сброс кэша геттера и зависящих от него геттеров того же объекта — без уведомлений. */
    static _dropCache(target, key, seen = new Set()) {
        const actor = target[R];
        if (!actor || seen.has(key))
            return;
        seen.add(key);
        if (!actor.props[key]?.get?.getter)
            return;
        const old = actor.cache[key];
        actor.cache[key] = undefined;
        Reactor._detachStaleHost(target, actor, old);
        Reactor._unlinkSources(target, key);
        const readers = actor.deps[key]?.get(target);
        if (readers)
            for (const k of readers)
                Reactor._dropCache(target, k, seen);
    }

    /**
     * Публичный сброс вычисленного значения: геттер key пересчитается при следующем чтении,
     * зависящие геттеры (свои и чужие) сбрасываются, владелец и hosts уведомляются.
     * Замена прямой правки target[R].cache в приложениях.
     */
    static invalidate(target, ...keys) {
        const actor = target?.[R];
        if (!actor)
            return;
        if (!keys.length)
            keys = Object.keys(actor.cache);
        for (const key of keys) {
            if (actor.cache[key] === undefined && !actor.deps[key])
                continue;
            const old = actor.cache[key];
            actor.cache[key] = undefined;
            Reactor._detachStaleHost(target, actor, old);
            Reactor.reset_deps(target, key);
        }
    }

    static _notifyTarget(target, prop, value) {
        if (!target)
            return;
        const raw = target[R]?.target || target;
        if ('notify' in raw && typeof raw.notify === 'function') {
            if (prop !== undefined)
                raw.notify(prop, value);
            else
                raw.notify();
        }
    }

    static reset_deps = function (target, key = '', keep_notify = false) {
        const actor = target[R];
        if (!actor) return;

        if (key) {
            let deps = actor.deps[key];
            if (deps) {
                for (let dep of deps) {
                    let host = dep[0];
                    for (let k of dep[1]) {
                        // Защита от циклов: если кэш уже сброшен — пропускаем
                        if (host[R].cache[k] === undefined)
                            continue;
                        host[R].cache[k] = undefined;
                        this.reset_deps(host, k);
                    }
                }
            }
        }
        else {
            let deps = actor.deps
            if (deps) {
                for (let key in deps) {
                    this.reset_deps(target, key);
                }
            }
        }

        // Уведомление: notify компонента троттлит рендер (один за кадр)
        this._notifyTarget(target);
        let hosts = actor.hosts;
        if (!hosts) return;
        for (let h of hosts)
            this._notifyTarget(h);
    }

    static get [R]() {
        return this['#' + this.name] ??= (() => {
            let parent = Object.getPrototypeOf(this)[R] || { props: {} }
            let props = Reactor.proto2props(this.prototype);
            props = Reactor.join_props(parent.props, props);
            Object.defineProperties(this.prototype, props);
            return {
                target: this,
                props
            }
        })()
    }

    static get(target, key) {
        const actor = target[R];
        if (!actor) {
            let value = target[key];
            if (typeof value === 'function')
                return value.bind(target);
            return value;
        }
        Reactor.collect_deps(target, key, actor);
        let value = actor.cache[key];
        if (value === undefined) {
            const prop = actor.props[key];
            if (!prop?.get) {
                let value = target[key];
                if (typeof value === 'function')
                    return value.bind(target);
                return value;
            }
            if (prop?.$save) {
                value = target.loadFromLocalStorage?.(key);
            }
            if (value === undefined && prop.get.getter) {
                const beforeTarget = Reactor._collectorTarget;
                const beforeKey = Reactor._collectorKey;
                Reactor._collectorTarget = target;
                Reactor._collectorKey = key;
                // снять прежние внешние связи: пересчёт подпишется на актуальные источники,
                // старые (data/streams прошлых перечитов) не удерживаются (фикс OOM).
                Reactor._unlinkSources(target, key);
                try {
                    value = prop.get.getter.call(target);
                }
                finally {
                    Reactor._collectorTarget = beforeTarget;
                    Reactor._collectorKey = beforeKey;
                }
            }
            if (value === undefined && '$def' in prop) {
                value = typeof prop.$def === 'function' ? prop.$def() : prop.$def;
            }
            if (value !== undefined) {
                if (typeof value?.then === 'function') {
                    // Разворачивание Promise: при разрешении обновляем кэш и уведомляем
                    const pending = value;
                    pending.then(res => {
                        // Защита от гонки: если кэш уже обновлён другим путём — не перезаписываем
                        if (actor.cache[key] !== pending)
                            return;
                        // Применяем конвертер типа и активируем результат — как для синхронного значения
                        res = getTypeConverter(prop?.$type)(res);
                        res = actor.cache[key] = Reactor.activate(res, target);
                        Reactor._detachStaleHost(target, actor, pending);
                        Reactor.reset_deps(target, key);
                        Reactor._notifyTarget(target, prop, res);
                    }).catch(err => {
                        // При ошибке очищаем кэш без уведомления — избегаем цикла повторных вызовов
                        if (actor.cache[key] === pending) {
                            actor.cache[key] = undefined;
                            Reactor._detachStaleHost(target, actor, pending);
                            console.warn(`Асинхронный геттер '${key}' отклонён:`, err);
                        }
                    });
                    value = actor.cache[key] = Reactor.activate(value, target);
                }
                else {
                    value = getTypeConverter(prop?.$type)(value);
                    value = actor.cache[key] = Reactor.activate(value, target);
                    Reactor.reset_deps(target, key);
                    Reactor._notifyTarget(target, prop, value);
                }
            }

        }
        return value;
    }

    static set(target, key, value) {
        const actor = target[R];
        const old = actor.cache[key];
        if (!Reactor.equal(old, value)) {
            const beforeTarget = Reactor._collectorTarget;
            const beforeKey = Reactor._collectorKey;
            if (beforeTarget && beforeKey && actor.deps[key]) {
                const selfSet = actor.deps[key].get(beforeTarget);
                if (selfSet) {
                    selfSet.delete(beforeKey);
                    if (!selfSet.size)
                        actor.deps[key].delete(beforeTarget);
                }
            }
            Reactor._collectorTarget = null;
            Reactor._collectorKey = null;
            try {
                const prop = actor.props[key];
                if (value !== undefined) {
                    value = getTypeConverter(prop?.$type)(value);
                }
                value = Reactor.activate(value, target);
                value = actor.cache[key] = value;
                Reactor._detachStaleHost(target, actor, old);
                if (prop?.set?.setter) {
                    prop?.set?.setter?.call(target, value, old);
                    if (actor.cache[key] === undefined && value !== undefined)
                        actor.cache[key] = value;
                }
                else
                    Reflect.set(target, key, value)
                Reactor.reset_deps(target, key);
                if (beforeTarget !== target || actor.deps[key]?.size)
                    Reactor._notifyTarget(target, prop, value);
            }
            finally {
                Reactor._collectorTarget = beforeTarget;
                Reactor._collectorKey = beforeKey;
            }
        }
        return true;
    }

    static proto2props(proto = {}, extention = '') {
        const descrs = Object.getOwnPropertyDescriptors(proto);
        let prop, extentions, props = {};
        for (let key in descrs) {
            if (RESERVED_WORDS.includes(key)) {
                props[key] = descrs[key];
                continue;
            }
            if (key.constructor === Symbol)
                continue;

            prop = Object.assign({}, descrs[key]);
            prop.$freeze = true;
            if (!prop.configurable)
                continue;

            // $pdp-блок ({...}) раскрывается как $public: каждый вложенный ключ
            // становится пропсом с флагом $pdp (видимость вниз по host-цепочке).
            // Одиночный флаг $pdp: true идёт обычным путём (безвредные метаданные).
            if (key[0] === '@' || key === '$public' || (key === '$pdp' && prop.value?.constructor === Object)) {
                prop = proto[key];
                extentions = this.proto2props(prop, extention + '/' + key);
                props = Reactor.join_props(props, extentions);
                delete descrs[key];
                continue;
            }
            prop.name = key;
            prop.attr_name = key.toKebabCase();
            if (extention) {
                for (let ext of extention.split('/')) {
                    if (!ext.trim()) continue;
                    if (ext[0] === '@')
                        if (!prop.$cat)
                            prop.$cat = ext.slice(1);
                        else
                            prop.$cat += '/' + ext.slice(1);
                    else
                        prop[ext] = true;
                }

            }

            if ('value' in prop) {
                const value = prop.value;
                if (value?.constructor === Object && !value.$freeze && Object.keys(value).some(a => PROPERTY_ATTRIBUTES.includes(a))) {
                    Object.assign(prop, value);
                    if (prop.$def !== undefined) {
                        prop.$type = prop.$def?.constructor;
                        let val = prop.$def;
                        prop.$def = function () {
                            return val;
                        }
                    }

                }
                else if (typeof value === 'function') {
                    props[key] = prop;
                    prop.$type = value?.constructor
                    switch (value) {
                        case Object:
                        case Array:
                        case String:
                        case Boolean:
                        case Number:
                        case Date: {

                        } break;
                        default: {
                            continue;
                        }
                    }
                }
                else if (Array.isArray(value)) {
                    prop.$type = Array;
                    prop.$def = function () {
                        return [...value]
                    }
                }
                else if (typeof value === 'object') {
                    prop.$type = Object;
                    if (value) {
                        prop.$def = function () {
                            return Object.assign({}, value);
                        }
                    }
                    else {
                        prop.$def = function () {
                            return null;
                        }
                    }
                }
                else {
                    if (value !== undefined) {
                        prop.$type = value.constructor;
                        prop.$def = function () {
                            return value;
                        }
                    }
                }
                delete prop.value;
            }

            let getter = prop.get || prop.getter;
            prop.get = function () { return Reactor.get(this, key) }
            prop.get.getter = getter;

            let setter = prop.set || prop.setter;
            prop.set = function (value) { Reactor.set(this, key, value) }
            prop.set.setter = setter;

            prop.enumerable = true;
            prop.configurable = true;
            delete prop.writable;

            props[key] = Object.assign(props[key] || {}, prop);
        }
        return props;
    }
}

// ===== Статические методы и утилиты =====
/**
 * Равенство для set(): примитивы — по значению; Date — по времени; функции — по тексту;
 * объекты/массивы — поэлементно на глубину recurse (по умолчанию 1: сравниваются ключи верхнего
 * уровня, вложенные объекты — по ссылке/Date/тексту функции). Прокси одного объекта равны.
 * Циклы безопасны (visited). Замена прежнего глобального флага реентерабельности.
 */
Object.equal = Reactor.equal = function equal(a, b, recurse = 1, seen) {
    if (a === b) return true;
    if (a == null || b == null) return false;
    const ta = typeof a;
    if (ta !== typeof b) return false;
    if (ta === 'function')
        return a.constructor === b.constructor && a.toString() === b.toString();
    if (ta !== 'object') return Number.isNaN(a) && Number.isNaN(b);
    if (a[R] && a[R]?.target === b[R]?.target)
        return true;
    if (a instanceof Date || b instanceof Date)
        return a instanceof Date && b instanceof Date && a.valueOf() === b.valueOf();
    // Сущности (Reactor, DOM, классы) равны только себе: их ключи — геттеры с побочными эффектами
    const pa = Object.getPrototypeOf(a), pb = Object.getPrototypeOf(b);
    const plain = p => p === Object.prototype || p === Array.prototype || p === null;
    if (!plain(pa) || !plain(pb)) return false;
    if (recurse <= 0) return false;
    if (Array.isArray(a) !== Array.isArray(b)) return false;
    // Реентерабельность (геттер внутри сравнения снова зовёт equal) — по ссылке, как прежде
    if (equal.busy && !seen) return false;
    seen ??= new Set();
    if (seen.has(a)) return true;
    seen.add(a);
    const top = !equal.busy;
    equal.busy = true;
    try {
        // отсутствующий ключ ≡ undefined (как прежде): {a:1} равно {a:1, b:undefined}
        for (const key of new Set([...Object.keys(a), ...Object.keys(b)]))
            if (!equal(a[key], b[key], recurse - 1, seen))
                return false;
        return true;
    }
    finally {
        if (top)
            equal.busy = false;
    }
}

Reactor.join_props = function (parent, child) {
    const result = {};
    const keys = new Set([...Object.keys(parent), ...Object.keys(child)]);

    for (let key of keys) {
        const p = parent[key] || {};
        const c = child[key] || {};
        const res = Object.assign({}, p, c);
        if ('value' in c) {
            delete res.get;
            delete res.set;
        }
        else if ('get' in c || 'set' in c) {
            delete res.value;
            delete res.writable;
        }

        if (res.get) {
            res.get.getter = c?.get?.getter || p?.get?.getter;
        }
        if (res.set) {
            res.set.setter = c?.set?.setter || p?.set?.setter;
        }
        if (res.value && typeof res.value === 'object') {
            Object.assign(res.value, p.value);
        }
        result[key] = res;
    }
    return result;
}

// ===== Глобальные объекты =====
globalThis.getTypeConverter = getTypeConverter;

globalThis.AsyncPromise = class AsyncPromise {
    constructor(handler) {
        return new Promise((resolve, reject) => {
            queueMicrotask(async () => {
                try {
                    resolve(await handler());
                }
                catch (e) {
                    console.warn(e)
                    reject(e);
                }
            })
        })
    }
}

// ===== Расширение Array =====
Array: {
    const push = Array.prototype.push;
    Array.prototype.push = function (...item) {
        if (!this[R])
            return push.call(this, ...item);
        const res = push.call(this, ...item);
        Reactor.reset_deps(this);
        return res;
    }
    const unshift = Array.prototype.unshift;
    Array.prototype.unshift = function (...item) {
        if (!this[R])
            return unshift.call(this, ...item);
        const res = unshift.call(this, ...item);
        Reactor.reset_deps(this);
        return res;
    }
    const splice = Array.prototype.splice;
    Array.prototype.splice = function (...item) {
        if (!this[R])
            return splice.call(this, ...item);
        const res = splice.call(this, ...item);
        Reactor.reset_deps(this);
        return res;
    }
    const pop = Array.prototype.pop;
    Array.prototype.pop = function () {
        if (!this[R])
            return pop.call(this);
        const res = pop.call(this);
        Reactor.reset_deps(this);
        return res;
    }
    const shift = Array.prototype.shift;
    Array.prototype.shift = function () {
        if (!this[R])
            return shift.call(this);
        const res = shift.call(this);
        Reactor.reset_deps(this);
        return res;
    }
    const sort = Array.prototype.sort;
    Array.prototype.sort = function (...args) {
        if (!this[R])
            return sort.call(this, ...args);
        const res = sort.call(this, ...args);
        Reactor.reset_deps(this);
        return res;
    }
    const reverse = Array.prototype.reverse;
    Array.prototype.reverse = function () {
        if (!this[R])
            return reverse.call(this);
        const res = reverse.call(this);
        Reactor.reset_deps(this);
        return res;
    }
    const fill = Array.prototype.fill;
    Array.prototype.fill = function (...args) {
        if (!this[R])
            return fill.call(this, ...args);
        const res = fill.call(this, ...args);
        Reactor.reset_deps(this);
        return res;
    }
    const copyWithin = Array.prototype.copyWithin;
    Array.prototype.copyWithin = function (...args) {
        if (!this[R])
            return copyWithin.call(this, ...args);
        const res = copyWithin.call(this, ...args);
        Reactor.reset_deps(this);
        return res;
    }

    Object.defineProperty(Array.prototype, 'has', {
        enumerable: false, configurable: true, value(...val) {
            return val.some(i => this.includes(i));
        }
    });
    Object.defineProperty(Array.prototype, 'clear', {
        enumerable: false, configurable: true, value: function () {
            this.splice(0);
        }
    });
    Object.defineProperty(Array.prototype, 'last', {
        enumerable: false, configurable: true, get() {
            return this[this.length - 1];
        }
    });
    Object.defineProperty(Array.prototype, 'first', {
        enumerable: false, configurable: true, get() {
            return this[0];
        }
    });
    Object.defineProperty(Array.prototype, 'add', {
        enumerable: false, configurable: true, value: function (...item) {
            let index = -1;
            for (let i of item) {
                index = this.findIndex(f => Reactor.equal(f, i));
                if (index > -1) continue;
                index = this.push(i);
                index--;
            }
            return index;
        }
    });
    Object.defineProperty(Array.prototype, 'remove', {
        enumerable: false, configurable: true, value: function (...items) {
            for (const item of items) {
                let idx = this.indexOf(item);
                if (~idx)
                    this.splice(idx, 1);
            }
        }
    });
    Object.defineProperty(Array.prototype, 'swap', {
        enumerable: false, configurable: true,
        value: function (i1, i2) {
            const tmp = this[i1];
            this[i1] = this[i2];
            this[i2] = tmp;
            Reactor.reset_deps(this);
            return [this[i1], this[i2]];
        }
    });
    Object.defineProperty(Array.prototype, 'sum', {
        enumerable: false, configurable: true,
        value: function () {
            return this.reduce((r, v) => r + (v || 0), 0);
        }
    });
    Object.defineProperty(Array.prototype, 'mul', {
        enumerable: false, configurable: true,
        value: function () {
            return !this.length ? 0 : this.reduce((r, v) => r * (v || 0), 1);
        }
    });
    Object.defineProperty(Array.prototype, 'avg', {
        enumerable: false, configurable: true,
        value: function () {
            return this.reduce((r, v) => r + (v || 0), 0) / (this.length || 1);
        }
    });
    Object.defineProperty(Array.prototype, 'rms', {
        enumerable: false, configurable: true,
        value: function () {
            return this.reduce((r, v) => r + (v || 0) ** 2, 0) / (this.length || 1);
        }
    });
    Object.defineProperty(Array.prototype, 'mean', {
        enumerable: false, configurable: true,
        value: function () {
            return this.reduce((r, v) => r + (v || 0), 0) / (this.length || 1);
        }
    });
    Object.defineProperty(Array.prototype, 'unique', {
        enumerable: false, configurable: true,
        value: function () {
            return this.filter((v, i, items) => items.indexOf(v) === i);
        }
    });
    Object.defineProperty(Array.prototype, 'uniqueObject', {
        enumerable: false, configurable: true,
        value: function () {
            return this.filter((v, i, items) => items.indexOf(v) === i || typeof v !== 'object');
        }
    });
}

// ===== Расширение Date =====
Date: {
    /** День YYYY-MM-DD по местному времени (как папки журнала/истории на сервере), не по UTC. */
    Object.defineProperty(Date.prototype, 'toLocalDay', {
        enumerable: false, configurable: true,
        value: function () {
            return this.toISOTimezoneString().slice(0, 10);
        }
    });
    Object.defineProperty(Date.prototype, 'toISOTimezoneString', {
        enumerable: false, configurable: true,
        value: function () {
            const pad = n => String(n).padStart(2, '0');
            const d = this;
            if (isNaN(d))
                return '';
            const offMin = -d.getTimezoneOffset();
            const sign = offMin >= 0 ? '+' : '-';
            const abs = Math.abs(offMin);
            return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
                + `T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
                + `${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
        }
    });
}

globalThis.Reactor = Reactor;