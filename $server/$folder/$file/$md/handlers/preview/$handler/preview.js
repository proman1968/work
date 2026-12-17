export default {
    imports: '/oda//markdown-viewer/markdown-viewer.js, /$server/$folder/lib/collapsible/collapsible.js',
    template: /* html */`
        <style>
            :host{
                @apply --vertical;
                min-width: 0;
            }
            :host([full-height]) {
                height: 100%;
                padding: 8px 14px;
                box-sizing: border-box;
                overflow: auto;
            }
            work-collapsible{
                min-width: 0;
            }
            oda-markdown-viewer{
                max-width: 100%;
                overflow-x: auto;
            }
        </style>
        <work-collapsible :disabled="fullHeight" :max-height="240">
            <oda-markdown-viewer :value class="flex"></oda-markdown-viewer>
        </work-collapsible>
    `,
    fullHeight: { $attr: true, $def: false, $type: Boolean },
    attached(){
        this.async(()=>{
            this.$pdp.colorMode = 'content';
        }) 
    },
    set $item(n){
        const seq = (this._mdSeq = (this._mdSeq || 0) + 1);
        if (!n) {
            this.value = '';
            return;
        }
        n.load().then(content=>{
            if (seq !== this._mdSeq) return;
            const apply = text => {
                if (seq !== this._mdSeq) return;
                const base = n.short || n.path || '';
                const File = CORE.$file || n.constructor;
                let s = String(text ?? '');
                if (typeof File.fixWorkMdLinks === 'function')
                    s = File.fixWorkMdLinks(s, base);
                if (typeof File.fixMdHistoryLinks === 'function')
                    s = File.fixMdHistoryLinks(s);
                this.value = s;
            };
            if (content?.DATA instanceof Blob) {
                content.DATA.text().then(apply);
            } else {
                apply(content);
            }
        }).catch(() => {
            if (seq === this._mdSeq)
                this.value = '';
        });
    },
    value: '',

}
