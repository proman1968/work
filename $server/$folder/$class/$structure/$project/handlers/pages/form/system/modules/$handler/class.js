const PICKER_TAG = 'system-modules-dropdown-list';
if (typeof ODA === 'function' && !customElements.get(PICKER_TAG)) {
  ODA({
    is: PICKER_TAG,
    imports: 'oda//icon',
    template: /*html*/`
            <style>
                :host { @apply --vertical; padding: 6px; min-width: 260px; max-width: 380px; max-height: 360px; overflow-y: auto; font-size: 13px; }
                .row { @apply --horizontal; align-items: center; gap: 8px; padding: 7px 10px; border-radius: 6px; cursor: pointer; }
                .row:hover { background: var(--accent-soft, rgba(37, 99, 235, 0.1)); }
                .row[disabled] { opacity: .5; cursor: default; }
                .hint { margin-left: auto; font-size: 11px; color: var(--muted-color); }
            </style>
            <div class="row" ~for="items" :disabled="$for.item.installed" @tap="pick($for.item)">
                <oda-icon :icon="$for.item.icon || 'odant:module'" :fill="$for.item.iconFill || ''" icon-size="18"></oda-icon>
                <span>{{$for.item.label}}</span>
                <span class="hint" ~if="$for.item.installed">подключён</span>
                <span class="hint" ~if="!$for.item.installed && $for.item.group">{{$for.item.group}}</span>
            </div>
        `,
    items: [],
    pick(item) {
      if (item?.installed) return;
      this.parentElement?.close?.(item);
    }
  });
}
async function findTypeNode(folder, targetId) {
  if (!folder) return null;
  const kids = (await Promise.resolve(folder.children || folder.items).catch(() => [])) || [];
  for (const k of kids) {
    if (k.id === targetId) return k;
    if (k.id?.[0] === '$') {
      const sub = await findTypeNode(k, targetId);
      if (sub) return sub;
    }
  }
  return null;
}
export default {
  label: 'Классы и модули',
  description: 'Подключённые модули, классы данных и настройка дерева структуры',
  icon: 'odant:module',
  order: 30,
  component: {
    imports: 'oda//icon, oda//button, ~/lib//tree.js',
    template: /*html*/`
        <style>
            :host {
                @apply --vertical;
                @apply --flex;
                overflow: hidden;
                background: var(--content-background);
                color: var(--content-color);
            }
            .tree-wrap {
                @apply --vertical;
                @apply --flex;
                min-height: 0;
                padding: 6px 10px;
                overflow: hidden;
            }
            .muted {
                color: var(--muted-color);
                font-size: 13px;
                padding: 20px;
            }
        </style>

        <div ~if="error" style="padding:8px 16px;color:var(--error-color, #dc2626);font-size:12.5px;">{{error}}</div>

        <div class="tree-wrap">
            <item-tree ~if="modulesRoot" id="modTree" flex :$item="modulesRoot" hide-roots="1" hide-tops="1" show-status allow-focus :execute="openTreeClass"></item-tree>
            <div ~if="!modulesRoot && !loading" class="muted">{{emptyText}}</div>
        </div>
    `,
    $handler: null,
    $item: {
      $def: null,
      set(n, o) {
        if (o && this._onChanged) o.unlisten?.('changed', this._onChanged);
        if (n) {
          this._onChanged ??= () => this.debounce?.('mod-reload', () => this.reload(), 200) ?? this.reload();
          n.listen?.('changed', this._onChanged);
          this.reload();
        } else {
          this.modulesRoot = null;
        }
      }
    },
    modulesRoot: {
      $def: null,
      set(n, o) {
        if (o && o !== this.$item && this._onRootChanged) o.unlisten?.('changed', this._onRootChanged);
        if (n && n !== this.$item) {
          this._onRootChanged ??= () => this.debounce?.('mod-root-reload', () => this.reload(), 200) ?? this.reload();
          n.listen?.('changed', this._onRootChanged);
        }
      }
    },
    systemModules: [],
    modRootPath: '',
    loading: false,
    error: '',
    get isModuleItem() {
      return Boolean(this.$handler?.isModuleSelf ?? this.$handler?.DATA?.isModuleSelf);
    },
    get isModuleEnabled() {
      this.$item?.__version;
      return this.$item?.DATA?.disabled !== true && this.$item?.DATA?.enabled !== false && this.$item?.DATA?.blocked !== true && this.$item?.DATA?.systemBlocked !== true && this.$item?.DATA?.parentDisabled !== true;
    },
    get headerTitle() {
      return this.isModuleItem ? 'Классы модуля' : 'Классы и модули';
    },
    get headerDescription() {
      const name = this.$item?.DATA?.label || this.$item?.label || this.$item?.id || '';
      return this.isModuleItem
        ? `Классы данных и обработчики модуля «${name}»`
        : `Подключённые модули и классы структуры «${name}»`;
    },
    get headerActions() {
      const acts = [];
      if (this.isModuleItem) {
        acts.push({
          id: 'toggle',
          icon: this.isModuleEnabled ? 'icons:check-box' : 'icons:check-box-outline-blank',
          label: this.isModuleEnabled ? 'Модуль активен' : 'Модуль заблокирован',
          active: this.isModuleEnabled,
          onClick: () => this.toggleModuleEnabled(),
        });
      } else {
        acts.push({
          id: 'install',
          icon: 'icons:add',
          label: 'Подключить модуль',
          onClick: (e) => this.openInstallModule(e),
        });
      }
      acts.push({
        id: 'create',
        icon: 'icons:create-new-folder',
        label: 'Создать класс',
        onClick: (e) => this.openCreateClass(e),
      });
      return acts;
    },
    get emptyText() {
      return this.isModuleItem ? 'В модуле пока нет классов. Нажмите «Создать класс».' : 'Раздел модулей ещё не создан. Нажмите «Подключить модуль».';
    },
    async attached() {
      if (this.$item) await this.reload();
    },
    detached() {
      if (this.$item && this._onChanged) this.$item.unlisten?.('changed', this._onChanged);
      if (this.modulesRoot && this.modulesRoot !== this.$item && this._onRootChanged) this.modulesRoot.unlisten?.('changed', this._onRootChanged);
    },
    openTreeClass(item) {
      if (item && typeof window?.execute === 'function') window.execute(item);
    },
    async toggleModuleEnabled() {
      if (!this.isModuleItem || !this.$item?.fetch) return;
      this.error = '';
      try {
        await this.$item.fetch('set_enabled', {
          enabled: !this.isModuleEnabled,
          disabled: this.isModuleEnabled,
        });
        this.$item.reset?.();
        await this.reload();
      } catch (e) {
        this.error = String(e?.message || e);
      }
    },
    async reload() {
      this.error = '';
      const item = this.$item;
      if (!item?.path) {
        this.modulesRoot = null;
        return;
      }
      const seq = (this._reloadSeq = (this._reloadSeq || 0) + 1);
      this.loading = true;
      try {
        if (this.isModuleItem) {
          this.systemModules = [];
          this.modRootPath = item.path.replace(/\/+$/, '');
          this.modulesRoot = item;
          return;
        }
        const ctx = item.fetch ? await item.fetch('agent_staff_context').catch(() => null) : null;
        if (seq !== this._reloadSeq || this.$item !== item) return;
        this.systemModules = Array.isArray(ctx?.systemModules) ? ctx.systemModules : [];
        const base = item.path.replace(/\/+$/, '');
        const ownModsPath = `${base}/MODULES`;
        const ownRoot = await WORK.get_item(ownModsPath).catch(() => null);
        if (seq !== this._reloadSeq || this.$item !== item) return;
        const fallbackPath = ctx?.modRootPath || ownModsPath;
        const root = ownRoot || (fallbackPath !== ownModsPath ? await WORK.get_item(fallbackPath).catch(() => null) : null);
        if (seq !== this._reloadSeq || this.$item !== item) return;
        this.modRootPath = root?.path?.replace(/\/+$/, '') || fallbackPath;
        this.modulesRoot = root || null;
      } catch (e) {
        if (seq === this._reloadSeq) this.error = String(e?.message || e);
      } finally {
        if (seq === this._reloadSeq) this.loading = false;
      }
    },
    async openInstallModule(e) {
      this.error = '';
      const anchor = e?.currentTarget?.closest?.('button') || e?.currentTarget || e?.target?.closest?.('button') || e?.target || this;
      const mods = this.systemModules || [];
      if (!mods.length) {
        this.error = 'В каталоге модулей нет доступных модулей для подключения.';
        return;
      }
      let picked = null;
      try {
        const el = ODA.createComponent(PICKER_TAG, {
          items: mods
        });
        picked = await WORK.showDropdown(el, {
          TITLE: {
            label: 'Подключить модуль'
          },
          placement: 'bottom'
        }, anchor);
      } catch (err) {
        if (err instanceof WORK.CancelError) return;
        this.error = String(err?.message || err);
        return;
      }
      if (!picked?.id) return;
      try {
        const res = await this.$item.fetch('agent_base_module_install', {}, JSON.stringify({
          moduleId: picked.id
        }));
        this.modulesRoot?.reset?.();
        await this.reload();
        if (res?.path) {
          const installed = await WORK.get_item(res.path).catch(() => null);
          const treeEl = this.$('#modTree');
          if (treeEl && installed) {
            treeEl.focusedItem = installed;
            treeEl.revealPath?.(installed.path);
          }
        }
      } catch (err) {
        this.error = String(err?.message || err);
      }
    },
    async openCreateClass(e) {
      this.error = '';
      const anchor = e?.currentTarget?.closest?.('button') || e?.currentTarget || e?.target?.closest?.('button') || e?.target || this;
      const treeEl = this.$('#modTree');
      const focused = treeEl?.focusedItem;
      const parentPath = focused?.path && focused.path.startsWith(this.modRootPath) ? focused.path : this.modRootPath;
      const isModsRoot = !this.isModuleItem && parentPath === this.modRootPath;
      let items = [];
      let parentItem = null;
      try {
        parentItem = await WORK.get_item(parentPath).catch(() => null);
        const allowedRaw = parentItem?.fetch ? await parentItem.fetch('allowed_child_types').catch(() => []) : [];
        let allowed = Array.isArray(allowedRaw) ? allowedRaw : [];
        if (isModsRoot && !allowed.length && Array.isArray(this.systemModules)) {
          allowed = [...new Set(this.systemModules.map(m => m.type).filter(Boolean))];
        }
        const typesRoot = await WORK.get_item('/$server/$folder/$class').catch(() => null);
        for (const typeId of allowed) {
          if (!typeId) continue;
          const meta = await findTypeNode(typesRoot, typeId);
          if (meta && !meta.DATA?.label && typeof meta.fetch === 'function') {
            const info = await meta.fetch('info').catch(() => null);
            if (info && typeof info === 'object')
              meta.DATA = { ...(meta.DATA || {}), ...info };
          }
          if (isModsRoot && meta?.DATA?.container === true) continue;
          const title = meta?.DATA?.label || meta?.label || typeId;
          items.push({
            id: typeId,
            label: title === typeId ? typeId : `${title} (${typeId})`,
            icon: meta?.DATA?.icon || meta?.icon || 'odant:class',
            iconFill: meta?.DATA?.iconFill || meta?.iconFill || '',
          });
        }
      } catch {/* ignore */}
      if (!items.length) {
        this.error = 'Для выбранного контейнера не объявлены допустимые типы классов.';
        return;
      }
      let pickedType = null;
      try {
        const el = ODA.createComponent(PICKER_TAG, {
          items
        });
        pickedType = await WORK.showDropdown(el, {
          TITLE: {
            label: 'Тип нового класса'
          },
          placement: 'bottom'
        }, anchor);
      } catch (err) {
        if (err instanceof WORK.CancelError) return;
        this.error = String(err?.message || err);
        return;
      }
      if (!pickedType?.id) return;

      const wrap = document.createElement('div');
      wrap.style.cssText = 'display:flex;flex-direction:column;gap:10px;padding:16px 20px;min-width:min(360px,80vw);box-sizing:border-box;';
      const placeHint = document.createElement('div');
      placeHint.style.cssText = 'font-size:12px;opacity:0.75;word-break:break-word;';
      placeHint.textContent = `Родитель: ${parentPath} • Тип: ${pickedType.label}`;
      const input = document.createElement('input');
      input.type = 'text';
      input.placeholder = isModsRoot ? 'Например: Мой коннектор' : 'Например: Контрагенты';
      input.style.cssText = 'width:100%;box-sizing:border-box;padding:8px 10px;font:inherit;font-size:14px;border:1px solid var(--border-color,rgba(128,128,128,0.35));border-radius:8px;background:var(--content-background,#fff);color:inherit;';
      wrap.append(placeHint, input);
      setTimeout(() => input.focus(), 40);
      try {
        await WORK.showDialog(wrap, {
          allowClose: true,
          TITLE: { label: 'Создать класс', icon: pickedType.icon || 'odant:class' },
          OK: { label: 'Создать', icon: 'icons:check', colorMode: 'info-invert' },
          CANCEL: { label: 'Отмена', icon: 'icons:close', colorMode: 'info' },
        });
      } catch (err) {
        if (err instanceof WORK.CancelError) return;
        this.error = String(err?.message || err);
        return;
      }
      const clean = String(input.value || '').trim();
      if (!clean) return;
      try {
        const res = await this.$item.fetch('agent_base_class_create', {}, JSON.stringify({
          parentPath,
          id: clean,
          label: clean,
          type: pickedType.id
        }));
        parentItem?.reset?.();
        this.modulesRoot?.reset?.();
        await this.reload();
        if (res?.path) {
          const created = await WORK.get_item(res.path).catch(() => null);
          const curTree = this.$('#modTree');
          if (curTree && created) {
            curTree.focusedItem = created;
            curTree.revealPath?.(created.path);
          }
          if (created && typeof window?.execute === 'function')
            window.execute(created);
        }
      } catch (err) {
        this.error = String(err?.message || err);
      }
    }
  }
};
