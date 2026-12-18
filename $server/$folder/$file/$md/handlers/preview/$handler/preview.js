let workLinks, openTab;
try {
    [workLinks, openTab] = await Promise.all([
        import('/~/lib/work-links.js'),
        import('/~/lib/open-tab.js'),
    ]);
}
catch {
    [workLinks, openTab] = await Promise.all([
        import('../../../../../lib/work-links.js'),
        import('../../../../../lib/open-tab.js'),
    ]);
}
const { fixWorkMdLinks, fixMdHistoryLinks, enhanceWorkLinks, parseWorkLinkHref } = workLinks;
const { openInExplorerTab } = openTab;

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
        <work-collapsible :disabled="fullHeight" :max-height="120">
            <oda-markdown-viewer :value class="flex" @md-link="_onMdLink($event)"></oda-markdown-viewer>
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
                let s = String(text ?? '');
                try {
                    s = fixWorkMdLinks(s, base);
                    s = fixMdHistoryLinks(s);
                }
                catch { /* оставляем исходный текст */ }
                this.value = s;
                this.async(() => enhanceWorkLinks(this.$('oda-markdown-viewer')), 0);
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
    async _onMdLink(e) {
        const { href, ctrl } = e?.detail || {};
        if (ctrl)
            return;
        const target = parseWorkLinkHref(href);
        if (!target)
            return;
        e.preventDefault();
        let item = await WORK.get_item(target.path).catch(() => null);
        if (Array.isArray(item))
            item = item.at(-1) || null;
        if (!item)
            return;
        if (typeof CORE?.$file === 'function' && item instanceof CORE.$file) {
            await openInExplorerTab(item, target.nav || undefined);
            return;
        }
        const exec = window.top?.execute || window.execute;
        if (typeof exec === 'function')
            await exec(item, target.nav || undefined);
        else
            await openInExplorerTab(item, target.nav || undefined);
    },

}
