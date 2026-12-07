export default {
  icon: 'icons:tree-structure',
  component: {
    imports: '~/lib//explorer.js',
    extends: 'item-explorer',
    template: /* html */`
        <item-tree ~for="available" order="{{$for.index + 1}}" hidden slot='left-panel' show-status allow-focus hide-roots="1" hide-tops="0" :$item="$for.item" style="height: 0"></item-tree>
        
    `,
    list: ['/NODES'],
    get available() {
      return (async () => {
        let visibleItems = null;
        const root = this.$item || (typeof WORK !== 'undefined' ? WORK : null);
        if (root) {
          try { visibleItems = await root.items; } catch { visibleItems = null; }
        }
        const list = Array.isArray(this.list) ? this.list : [];
        const resolved = await Promise.all(list.map(async (path) => {
          if (CORE.$item?.ITEMS?.[path]) return CORE.$item.ITEMS[path];
          if (Array.isArray(visibleItems)) {
            const hit = visibleItems.find(it => it && (it.short === path || it.path === path));
            return hit || null;
          }
          return WORK.get_item(path).catch(() => null);
        }));
        return resolved.filter(Boolean);
      })();
    }
  }
};
