export default{
    imports: '/$server/$folder/lib/collapsible/collapsible.js',
    template: /* html */`
        <style>
            :host {
                @apply --vertical;
                padding: 4px 16px;
                min-width: 0;
            }
            :host([full-height]) {
                height: 100%;
                overflow: auto;
                padding: 10px 16px;
                box-sizing: border-box;
            }
            work-collapsible {
                min-width: 0;
            }
            div {
                white-space: break-spaces;
                padding-top: 4px;
                overflow: hidden;

                -webkit-user-select: text; /* Для Safari и старых Chrome/Opera */
                -moz-user-select: text;    /* Для старых версий Firefox */
                -ms-user-select: text;     /* Для старых версий Internet Explorer */
                user-select: text;         /* Стандартное свойство */
            }
            :host([full-height]) div {
                overflow: visible;
            }
        </style>
        <work-collapsible :disabled="fullHeight" :max-height="240">
            <div flex ~html="value"></div>
        </work-collapsible>
    `,
    fullHeight: { $attr: true, $def: false, $type: Boolean },
    colorMode: 'content',
    value: '',
    logContent: {
        set(n) {
            this._logContent = n;
            if (n && !this.value)
                this.value = n;
        }
    },
    set $item(n) {
        this.value = this._logContent ?? '';
        if (!n)
            return;
        n.load().then(content => {
            this.value = content != null ? String(content) : (this._logContent ?? '');
        }).catch(() => {
            if (this._logContent)
                this.value = this._logContent;
        });
    },
}
