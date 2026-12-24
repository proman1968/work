function isRootSectionClass(it) {
  if (!it) return false;
  const id = String(it.id || '');
  if (!id || id === 'SYSTEM' || id[0] === '$' || id[0] === '.' || id[0] === '#')
    return false;
  if (typeof globalThis.CORE?.$class === 'function' && it instanceof globalThis.CORE.$class)
    return true;
  const t = String(it.type || '');
  return t.startsWith('$') && t !== '$folder' && t !== '$file';
}

export default {
  label: 'Проводник',
  icon: 'icons:tree-structure',
  order: 10,
  component: {
    imports: '~/lib//explorer.js',
    extends: 'item-explorer',
    template: /* html */`
        <item-tree ~for="available" order="{{$for.index + 1}}" hidden slot='left-panel'
            clean-structure show-status show-users allow-focus hide-roots="1" hide-tops="1"
            :execute="mainTreeExecute"
            :title="$for.item.label || $for.item.DATA?.label || $for.item.id || ''"
            :$item="$for.item" style="height: 0"></item-tree>
        
    `,
    get available() {
      return (async () => {
        const root = this.$item || (typeof WORK !== 'undefined' ? WORK : null);
        if (!root || (root.path || '/') !== '/')
          return [];
        if (typeof WORK !== 'undefined' && !WORK.uid && !WORK.DEV_MODE)
          return [];
        let visibleItems = null;
        try { visibleItems = await root.items; } catch { visibleItems = null; }
        if (!Array.isArray(visibleItems))
          return [];
        return visibleItems.filter(isRootSectionClass);
      })();
    }
  }
};
