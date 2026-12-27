const DEF_ICON_SIZE = 24;
const SVG_HREF_CACHE = new Map();
const SVG_BATCHES = new Map();
const SVG_BATCH_CHUNK = 80;

function flushSvgBatch(lib) {
    const batch = SVG_BATCHES.get(lib);
    if (!batch)
        return;
    SVG_BATCHES.delete(lib);
    const names = [...batch.names];
    for (let i = 0; i < names.length; i += SVG_BATCH_CHUNK) {
        const chunk = names.slice(i, i + SVG_BATCH_CHUNK);
        const chunkSet = new Set(chunk);
        const waiters = batch.waiters.filter(w => chunkSet.has(w.name));
        const url = `/oda/tools/icons/lib/svg/${encodeURIComponent(lib)}.svg?symbols=${encodeURIComponent(chunk.join(','))}`;
        fetch(url)
            .then(res => (res.ok ? res.text() : Promise.reject(new Error('HTTP ' + res.status))))
            .then(svgText => {
                if (!svgText || !svgText.includes('<svg'))
                    throw new Error('invalid svg');
                const blobUrl = URL.createObjectURL(new Blob([svgText], { type: 'image/svg+xml' }));
                for (const n of chunk)
                    SVG_HREF_CACHE.set(`${lib}:${n}`, `${blobUrl}#${n}`);
                for (const w of waiters)
                    w.resolve(`${blobUrl}#${w.name}`);
            })
            .catch(() => {
                for (const n of chunk)
                    SVG_HREF_CACHE.delete(`${lib}:${n}`);
                for (const w of waiters)
                    w.resolve(`/oda/tools/icons/lib/svg/${lib}.svg#${w.name}`);
            });
    }
}

function resolveSvgSymbolHref(lib, name) {
    if (!lib || !name)
        return '';
    const key = `${lib}:${name}`;
    const cached = SVG_HREF_CACHE.get(key);
    if (cached)
        return cached;
    if (typeof fetch !== 'function' || typeof Blob === 'undefined' || typeof URL?.createObjectURL !== 'function')
        return `/oda/tools/icons/lib/svg/${lib}.svg#${name}`;
    const pending = new Promise(resolve => {
        let batch = SVG_BATCHES.get(lib);
        if (!batch) {
            batch = { names: new Set(), waiters: [], scheduled: false };
            SVG_BATCHES.set(lib, batch);
        }
        batch.names.add(name);
        batch.waiters.push({ name, resolve });
        if (!batch.scheduled) {
            batch.scheduled = true;
            queueMicrotask(() => flushSvgBatch(lib));
        }
    });
    SVG_HREF_CACHE.set(key, pending);
    return pending;
}

ODA({is: 'oda-icon',
    template: /*html*/`
        <style>
            :host {
                @apply --horizontal;
                @apply --no-flex;
                align-items: center;
                position: relative;
                width: fit-content;
                height: fit-content;

            }
            :host > div {
                position: relative;
            }
            .subicon {
                position: absolute;
                @apply --content;
                @apply --raised;
                bottom: 0px;
                border-radius: 50% !important;
                overflow: hidden;
                box-shadow: 0 0 0 3px var(--content-background);
            }
            .subicon .icon{
                border-radius: 50%;
            }
            svg {
                pointer-events: none;
                top: 0px;
                left: 0px;
                position: absolute;
            }
            :host([bubble])::before {
                content: attr(bubble);
                position: absolute;
                top: -0px;
                right: -0px;
                width: 16px;
                height: 16px;
                text-align: center;
                font-weight: bold;
                background-color: red;
                color: white;
                border: 1px solid purple;
                border-radius: 50% !important;
                z-index: 1;
                writing-mode: initial;
                pointer-events: none;
                font-size: x-small;
                align-content: center;
            }
            span.text{
                margin: auto;
            }
            .icon{
                overflow: clip;
            }
            :host([round]), :host([round])>.icon, :host([round]) svg{
                border-radius: 50% !important;
            }
        </style>

        <div ~show="!hideIcon" class="icon no-flex vertical" ~style="_style">
            <svg ~if="_icon && _icon.lib !== '@'" :stroke :fill viewBox="{{bb2str}}" ~style="{color: fill}">
                <use dominant-baseline="middle"
                     text-anchor="middle"
                     id="use"
                     ~is="iconTag"
                     @href-changed
                     @load
                     :href="href"
                     :src="href"
                     @error
                     style="height: 100%; width: 100%">{{!_icon.lib ? _icon.name : ''}}</use>
                <defs ~if="blink">
                    <g is="style" type="text/css">
                        @keyframes blinker { 100% { opacity: 0; } }
                        g { animation: {{blink}}ms ease blinker infinite; }
                    </g>
                </defs>
            </svg>
            <span class="text" ~if="_icon && _icon.lib === '@'">{{_icon.name}}</span>
        </div>
        <oda-icon :icon-color="subIconColor"
            :title="subTitle"
            class="subicon"
            ~if="subIcon"
            :blink
            :icon="subIcon"
            :default="subDefault"
            :icon-size
            style="transform: scale(.4); transform-origin: bottom right; border-radius: 50% !important;"
        ></oda-icon>
    `,
    $public: {
        icon: {
            $def: '',
            set() {
                this._index = 0;
            }
        },
        default: {
            $def: '',
            set() {
                this._index = 0;
            }
        },
        iconsList: [],
        hideIcon: false,
        subTitle: '',
        bubble: undefined,
        rotate: 0,
        iconSize: DEF_ICON_SIZE,
        stroke: '',
        fill: '',
        iconColor: '',
        blink: 0,
        round: false,
        subIcon: '',
        subDefault: '',
        subIconColor: ''
    },
    /** одна динамическая роль темы (имя mixin'а styles.js: accent, info-invert, error, …) */
    colorMode: {
        $def: '',
        $attr: true
    },
    _index: 0,
    get _icons_list() {
        return [this.icon, ...this.iconsList,  this.default]
            .map(i => {
                if (!i) return null;
                const [lib, name, rotation] = i.split(':');
                return {
                    value: i,
                    lib: name && lib?.trim() || '',
                    name: name?.trim() || lib?.trim() || '',
                    rotation: parseFloat(rotation) || 0,
                    error: null
                }
            })
            .filter(Boolean);
    },
    get _icon() {
        return this._icons_list[this._index];
    },
    _onLoad(e) {
        this.bb = undefined;
        if (this.iconTag === 'image')
            return;
        const checkBox = () => {
            const bb = this.bb;
            if ((!bb || !bb.height || !bb.width) && !this[R]?.states?.sleep) {
                if (this._index + 1 < this._icons_list.length) {
                    this._icon.error = e;
                    this._index += 1;
                }
                else {
                    this.bb = undefined;
                }
            }
        };
        if (typeof requestAnimationFrame === 'function')
            requestAnimationFrame(checkBox);
        else
            checkBox();
    },
    _onError(e){
        this.bb = undefined;
        if (this._icon)
            this._icon.error = e;
        if (this._index + 1 < this._icons_list.length)
            this._index += 1;
    },
    // $listeners:{
    //     wake(e) {
    //         this.bb = undefined;
    //     }
    // },
    get href() {
        if (!this._icon)
            return '';
        switch(this._icon.lib){
            case '':
            case undefined:
            case null:
                let path = this._icon.name;
                if(!path.includes('.'))
                    path += '.png';
                if(!path.includes('/'))
                    path = `/oda/tools/icons/lib/png/${path}`;
                return path;
            case '@':
                return this._icon.name;
            case 'data':
                return this._icon.value;
            case 'http':
            case 'https':
                return this._icon.lib+':'+this._icon.name;
            default:
                return resolveSvgSymbolHref(this._icon.lib, this._icon.name);
        }
    },
    get bb2str(){
        const bb = this.bb;
        if (!bb || !bb.height || !bb.width) {
            return;
        }
        if (this._icon.lib === '@'){
            return `${bb.x} ${bb.y} ${bb.width} ${bb.height}`;
        }
        const max = Math.max((bb.x || 0) * 2 + (bb.width || 0), (bb.y || 0) * 2 + (bb.height || 0));
        return `0 0 ${max} ${max}`;
    },
    get bb() {
        let bb;
        if (this.iconTag === 'use') {
            bb = this.$('#use')?.getBBox?.();
            if (!bb || !bb.width || !bb.height)
                return;
        }
        else {
            bb = { x: 0, y: 0, width: this.iconSize, height: this.iconSize };
        }
        return bb;
    },
    get iconTag(){
        if (this._icon){
            switch (this._icon.lib){
                case '@':
                    return 'text';
                case 'http':
                case 'https':
                case 'data':
                case '':
                    return 'image';
            }
        }
        return 'use';
    },
    get _style() {
        const w = (this.iconSize ?? DEF_ICON_SIZE) + 'px';
        const style = {
            backgroundColor: this.iconColor,
            minWidth: w,
            minHeight: w,
            height: w,
            width: w,
            fontSize: '8px',
            transform: `rotate(${this.rotate})`
        };
        if (this._icon) {
            const fontSize = `${(this.iconSize / 2) / Math.sqrt(this._icon.name?.length || 1)}px`;
            style.fontSize = fontSize;
            style.transform = `rotate(${this.rotate + this._icon.rotation}deg)`;
            if (this._icon.lib === '@' && this.iconColor) {
                style.color = 'var(--accent-back)';
                style.fontWeight = '700';
            }
        }
        return style;
    }
});