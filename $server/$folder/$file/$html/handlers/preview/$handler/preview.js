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
const { parseWorkLinkHref } = workLinks;
const { openInExplorerTab } = openTab;

export default {
    template: /*html*/ `
        <style>
            :host {
                @apply --vertical;
            }
            iframe {
                width: 100%;
                /* в карточке чата высота обрезается work-collapsible (120px), при раскрытии — 420px */
                height: 420px;
                border: none;
                border-radius: 0;
                background: white;
                display: block;
            }
            :host([full-height]) {
                height: 100%;
            }
            :host([full-height]) iframe {
                flex: 1;
                height: 100%;
            }
        </style>
        <!-- sandbox: скрипты работают в изолированном источнике без доступа
             к родителю; топ-навигация и формы запрещены -->
        <iframe :src sandbox="allow-scripts" loading="lazy"></iframe>
    `,
    get src() {
        const u = this.$item?.url;
        if (!u)
            return '';
        try {
            return new URL(u, globalThis.location?.origin || 'http://localhost').href;
        }
        catch {
            return u;
        }
    },
    attached() {
        this._workLinkMsgBound ??= e => this._onWorkLinkMessage(e);
        globalThis.addEventListener('message', this._workLinkMsgBound);
    },
    detached() {
        if (this._workLinkMsgBound)
            globalThis.removeEventListener('message', this._workLinkMsgBound);
    },
    async _onWorkLinkMessage(e) {
        const frame = this.$?.('iframe');
        if (!frame || e?.source !== frame.contentWindow)
            return;
        const d = e.data;
        if (!d || d.type !== 'work:open-link')
            return;
        const target = parseWorkLinkHref(d.href || d.path);
        if (!target || !target.path)
            return;
        let item = await (globalThis.WORK || globalThis.top?.WORK)?.get_item?.(target.path, 'info').catch(() => null);
        if (Array.isArray(item))
            item = item.at(-1) || null;
        if (!item)
            return;
        const rawView = String(d.view || '').trim().replace(/^\/+|\/+$/g, '');
        const safeView = rawView && !rawView.includes('..') && !/[<>{}]/.test(rawView) ? rawView : '';
        const nav = target.nav || (safeView ? { view: safeView } : undefined);
        await openInExplorerTab(item, nav || undefined);
    }
}
