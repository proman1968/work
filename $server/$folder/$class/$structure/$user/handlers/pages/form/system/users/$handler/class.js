export default {
  label: 'Пользователи',
  description: 'Учётные записи пользователей системы, статусы активности и быстрый вход в профиль',
  icon: 'social:people',
  order: 15,
  allowUse($context) {
    return Boolean($context?.DATA?.usersContainer);
  },
  component: {
    imports: 'oda//icon, oda//button, ~/lib//node',
    template: /* html */`
      <style>
        :host {
          @apply --vertical;
          @apply --flex;
          overflow: auto;
          padding: 16px;
          gap: 12px;
          box-sizing: border-box;
          background: var(--content-background);
          color: var(--content-color);
        }
        .header {
          @apply --horizontal-center;
          gap: 10px;
          flex-wrap: wrap;
        }
        .search {
          flex: 1 1 220px;
          min-width: 180px;
          padding: 7px 10px;
          border-radius: 8px;
          border: 1px solid var(--subtle-border);
          background: var(--content-background);
          color: var(--content-color);
          font-size: 13.5px;
          box-sizing: border-box;
        }
        .count {
          font-size: 12.5px;
          opacity: 0.72;
        }
        .list {
          @apply --vertical;
          gap: 8px;
        }
        .row {
          @apply --horizontal-center;
          gap: 10px;
          padding: 8px 12px;
          border-radius: 10px;
          border: 1px solid var(--subtle-border);
          cursor: pointer;
          transition: border-color .12s ease, background .12s ease;
        }
        .row:hover {
          border-color: var(--accent-color);
          background: color-mix(in oklch, var(--accent-back) 6%, transparent);
        }
        .row[disabled-user] {
          opacity: 0.58;
        }
        .meta {
          @apply --vertical;
          flex: 1;
          min-width: 0;
          gap: 2px;
        }
        .title {
          font-size: 14px;
          font-weight: 600;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
        .sub {
          font-size: 12px;
          opacity: 0.72;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
        .badge {
          font-size: 11.5px;
          padding: 2px 8px;
          border-radius: 999px;
          border: 1px solid var(--subtle-border);
        }
        .badge.off {
          color: var(--error-color);
          border-color: color-mix(in srgb, var(--error-color) 45%, transparent);
        }
        .toggle-btn {
          padding: 4px 10px;
          border-radius: 6px;
          border: 1px solid var(--subtle-border);
          background: transparent;
          color: inherit;
          cursor: pointer;
          font-size: 12px;
        }
        .toggle-btn:hover {
          border-color: var(--accent-color);
        }
        .invite-btn {
          @apply --horizontal-center;
          gap: 6px;
          padding: 6px 12px;
          border-radius: 8px;
          border: 1px solid color-mix(in srgb, var(--accent-color) 45%, var(--subtle-border));
          background: color-mix(in srgb, var(--accent-color) 10%, var(--content-background));
          color: var(--accent-color);
          font-size: 12.5px;
          font-weight: 600;
          cursor: pointer;
          flex: none;
        }
        .invite-btn:hover {
          background: color-mix(in srgb, var(--accent-color) 18%, var(--content-background));
        }
      </style>
      <div class="header">
        <input class="search" placeholder="Поиск по имени, email или uid…" ::value="query">
        <span class="count">Всего: {{filtered.length}}</span>
        <button ~if="canToggle" type="button" class="invite-btn" @tap="openInvite">
          <oda-icon icon="social:person-add" icon-size="16"></oda-icon>Пригласить
        </button>
      </div>
      <div ~if="loading" class="count"><oda-icon icon="spinners:3-dots-bounce" :icon-size="16"></oda-icon> Загрузка пользователей…</div>
      <div ~if="!loading && !filtered.length" class="count">Пользователи не найдены</div>
      <div ~if="!loading && filtered.length" class="list">
        <div ~for="filtered" class="row" :disabled-user="!$for.item.enabled" @tap="openUser($for.item)">
          <item-node compact :interactive="false" :$item="$for.item.item" :icon-size="32" :subtitle="($for.item.email ? ($for.item.email + ' · ') : '') + $for.item.id" flex style="min-width:0;"></item-node>
          <span ~if="!$for.item.enabled" class="badge off">Отключён</span>
          <span ~if="$for.item.enabled" class="badge">Активен</span>
          <button ~if="canToggle && $for.item.id !== selfUid" type="button" class="toggle-btn" @tap.stop="toggleEnabled($for.item)">
            {{$for.item.enabled ? 'Отключить' : 'Включить'}}
          </button>
        </div>
      </div>
    `,
    $item: {
      $def: null,
      set(n, o) {
        if (o && this._onChanged)
          o.unlisten?.('changed', this._onChanged);
        if (n) {
          this._onChanged ??= () => this.debounce?.('users-reload', () => this.reload(), 200) ?? this.reload();
          n.listen?.('changed', this._onChanged);
          this.reload();
        }
      }
    },
    users: [],
    loading: false,
    canToggle: false,
    query: '',
    get selfUid() {
      return WORK?.uid || '';
    },
    get filtered() {
      const q = String(this.query || '').trim().toLowerCase();
      if (!q)
        return this.users || [];
      return (this.users || []).filter(u =>
        String(u.label || '').toLowerCase().includes(q)
        || String(u.email || '').toLowerCase().includes(q)
        || String(u.id || '').toLowerCase().includes(q)
      );
    },
    async reload() {
      if (!this.$item)
        return;
      this.loading = true;
      try {
        this.canToggle = Boolean(WORK?.DEV_MODE || await Promise.resolve(globalThis.WORK?.isBoss).catch(() => false));
        const raw = (await this.$item.items) || [];
        const list = [];
        for (const u of raw) {
          if (!u || !u.id || u.id.startsWith('$'))
            continue;
          try { await u.init; } catch {}
          const d = u.DATA || {};
          // Реестр пользователей — только учётные записи людей (метаданные isUser, как в главном дереве
          // под /USERS): классы и плагины контейнера /USERS управляются в «Системе → Структура».
          if (d.usersContainer === true || d.isUser !== true)
            continue;
          list.push({
            id: u.id,
            label: u.label || d.label || d.email || u.id,
            email: d.email || '',
            icon: u.icon || d.icon || '',
            iconColor: u.iconColor || '',
            enabled: d.disabled !== true && d.enabled !== false && d.blocked !== true,
            item: u,
          });
        }
        list.sort((a, b) => String(a.label).localeCompare(String(b.label), 'ru'));
        this.users = list;
      }
      catch {
        this.users = [];
      }
      finally {
        this.loading = false;
      }
    },
    openUser(entry) {
      if (!entry?.item)
        return;
      const exec = top?.execute || window.execute;
      exec?.(entry.item, { view: 'system/profile' });
    },
    async openInvite() {
      if (!this.$item || !this.canToggle)
        return;
      await import('/$server/$folder/lib/invite/invite.js');
      const el = ODA.createComponent('work-invite-dialog', { $item: this.$item });
      try {
        await WORK.showDialog(el, {
          allowClose: true,
          TITLE: { label: 'Пригласить пользователя', icon: 'social:person-add' },
          CANCEL: { label: 'Закрыть', icon: 'icons:close' },
        });
        await this.reload();
      }
      catch (err) {
        if (!(err instanceof WORK.CancelError))
          console.warn('[users.invite]', err);
      }
    },
    async toggleEnabled(entry) {
      if (!entry?.item || !this.canToggle)
        return;
      const next = !entry.enabled;
      try {
        const res = await entry.item.fetch('set_enabled', { enabled: next, disabled: !next });
        entry.enabled = res?.disabled !== true && res?.enabled !== false;
        this.users = [...this.users];
      }
      catch (e) {
        console.warn('[users] set_enabled:', e?.message || e);
      }
    },
    detached() {
      if (this.$item && this._onChanged)
        this.$item.unlisten?.('changed', this._onChanged);
    }
  }
};
