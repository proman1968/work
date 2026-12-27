/**
 * Единый системный компонент настройки ботов мессенджеров (Telegram / MAX)
 * и привязки личных/групповых чатов к точкам оргмодели (`$structure`, `$project`, `$server`, `$user`).
 *
 * Используется единообразно:
 *  - в представлении «Роли и места» (`form/staff`) для привязки бота к точке и контроля участников подразделения;
 *  - в диалоге настроек чата (`form/chat` → `showSettings`) для быстрой привязки личного Telegram / MAX любым пользователем.
 */

export const MESSENGER_SETTINGS_DEF = {
    is: 'oda-messenger-settings',
    imports: typeof WORK === 'function' ? 'oda//icon, oda//button, ~/lib//node' : 'oda//icon, oda//button',
    template: /*html*/`
        <style>
            :host {
                @apply --vertical;
                gap: 12px;
                box-sizing: border-box;
                color: var(--content-color);
                font-size: 13px;
            }
            .card {
                @apply --vertical;
                gap: 10px;
                padding: 14px 16px;
                border: 1px solid var(--subtle-border, var(--border-color));
                border-radius: 8px;
                background: var(--subtle-background);
            }
            .subcard {
                @apply --vertical;
                gap: 8px;
                padding: 10px 12px;
                border: 1px solid var(--subtle-border, var(--border-color));
                border-radius: 8px;
                background: var(--content-background);
            }
            .card-header {
                @apply --horizontal;
                align-items: center;
                justify-content: space-between;
                flex-wrap: wrap;
                gap: 8px;
                font-weight: 700;
                font-size: 15px;
            }
            .header-left {
                @apply --horizontal;
                align-items: center;
                gap: 8px;
            }
            .row {
                @apply --horizontal;
                align-items: center;
                flex-wrap: wrap;
                gap: 8px;
            }
            .field-label {
                font-size: 12px;
                font-weight: 600;
                color: var(--muted-color);
                min-width: min(120px, 100%);
            }
            .badge {
                display: inline-flex;
                align-items: center;
                gap: 4px;
                padding: 2px 8px;
                border-radius: 12px;
                font-size: 12px;
                font-weight: 600;
                background: var(--accent-soft);
                color: var(--accent-color);
            }
            .badge.inherited {
                background: var(--light-background);
                color: var(--content-color);
                border: 1px solid var(--border-color);
            }
            .badge.warn {
                background: var(--warning-soft);
                color: var(--warning-color);
            }
            .chip {
                @apply --horizontal;
                align-items: center;
                gap: 6px;
                padding: 3px 9px;
                border-radius: 14px;
                background: var(--accent-soft);
                color: var(--content-color);
                font-size: 12px;
            }
            .chip.unlinked {
                background: var(--light-background);
                color: var(--muted-color);
            }
            select, input[type="text"], input[type="password"] {
                padding: 5px 8px;
                border: 1px solid var(--control-border-color, var(--border-color));
                border-radius: 6px;
                font: inherit;
                font-size: 13px;
                background: var(--control-background, var(--content-background));
                color: var(--control-color, var(--content-color));
            }
            .code-box {
                @apply --horizontal;
                align-items: center;
                flex-wrap: wrap;
                gap: 10px;
                padding: 8px 12px;
                border: 1px dashed var(--accent-color);
                border-radius: 6px;
                background: var(--accent-soft);
            }
            .code-mono {
                font-family: monospace;
                font-weight: 700;
                font-size: 14px;
                padding: 2px 8px;
                border-radius: 4px;
                background: var(--content-background);
                border: 1px solid var(--border-color);
                user-select: all;
            }
            .muted {
                color: var(--muted-color);
                font-size: 12px;
            }
            .msg-ok {
                color: var(--success-color);
                font-size: 12px;
                font-weight: 600;
            }
            .msg-err {
                color: var(--error-color);
                font-size: 12px;
                font-weight: 600;
            }
            a.deep-link {
                color: var(--accent-color);
                font-weight: 600;
                text-decoration: underline;
            }
        </style>

        <div class="card">
            <div class="card-header">
                <div class="header-left">
                    <oda-icon icon="communication:phonelink-ring" icon-size="22"></oda-icon>
                    <span>Мессенджеры и доставка уведомлений (Telegram / MAX)</span>
                </div>
                <div class="row">
                    <span ~if="effectiveBot && !effectiveBot.inherited" class="badge">
                        Собственный бот: {{effectiveBot.label}} ({{effectiveBot.kind === 'max' ? 'MAX' : 'Telegram'}})
                    </span>
                    <span ~if="effectiveBot && effectiveBot.inherited" class="badge inherited">
                        Наследуется от «{{effectiveBot.sourceLabel || effectiveBot.sourcePath}}»: {{effectiveBot.label}} ({{effectiveBot.kind === 'max' ? 'MAX' : 'Telegram'}})
                    </span>
                    <span ~if="!effectiveBot" class="badge warn">
                        Бот не задан (работает браузерный Web-Push)
                    </span>
                </div>
            </div>

            <div ~if="notice" class="msg-ok">{{notice}}</div>
            <div ~if="error" class="msg-err">{{error}}</div>

            <!-- Личная привязка текущего пользователя -->
            <div class="subcard">
                <div class="row" style="justify-content: space-between;">
                    <span style="font-weight: 600;">Ваши личные уведомления и напоминания задач</span>
                    <div class="row">
                        <oda-button icon="av:vpn-key" label="Получить код привязки" @tap="requestLinkCode('user')"></oda-button>
                        <oda-button ~if="hasPersonalLink" icon="communication:chat" label="Проверить доставку" @tap="testDelivery('personal')"></oda-button>
                    </div>
                </div>

                <div class="row">
                    <span class="field-label">Telegram:</span>
                    <div ~if="currentUser?.telegram" class="chip">
                        <span>Привязан: {{currentUser.telegram.username ? '@' + currentUser.telegram.username : currentUser.telegram.chatId}}</span>
                        <span style="cursor:pointer; font-weight:bold;" title="Отвязать Telegram" @tap="unbind('user', 'telegram')">×</span>
                    </div>
                    <span ~if="!currentUser?.telegram" class="muted">не привязан</span>

                    <span class="field-label" style="min-width: 70px;">MAX:</span>
                    <div ~if="currentUser?.max" class="chip">
                        <span>Привязан: {{currentUser.max.username || currentUser.max.firstName || currentUser.max.chatId}}</span>
                        <span style="cursor:pointer; font-weight:bold;" title="Отвязать MAX" @tap="unbind('user', 'max')">×</span>
                    </div>
                    <span ~if="!currentUser?.max" class="muted">не привязан</span>
                </div>

                <div ~if="linkCodeInfo && linkCodeInfo.target === 'user'" class="code-box">
                    <span>Отправьте боту {{linkCodeInfo.bot?.username ? '@' + linkCodeInfo.bot.username : (linkCodeInfo.bot?.label || 'мессенджера')}} команду (привязка определится автоматически):</span>
                    <span class="code-mono">{{linkCodeInfo.command}}</span>
                    <a ~if="linkCodeInfo.deepLink" class="deep-link" :href="linkCodeInfo.deepLink" target="_blank" rel="noopener">Открыть бота</a>
                </div>
            </div>

            <!-- Привязка бота к точке $structure / $project / $server (для ADMIN) -->
            <div class="subcard" ~if="canEdit">
                <div class="row" style="justify-content: space-between;">
                    <span style="font-weight: 600;">Бот точки «{{pointLabel}}» (наследуется дочерними подразделениями)</span>
                    <div class="row">
                        <oda-button ~if="!editOwnBot && !ownBot" icon="icons:add" label="Привязать своего бота к точке" @tap="startEditOwnBot()"></oda-button>
                        <oda-button ~if="ownBot" icon="icons:delete" label="Сбросить своего бота (наследовать вышестоящего)" @tap="clearOwnBot()"></oda-button>
                    </div>
                </div>

                <div ~if="!ownBot && !editOwnBot" class="muted">
                    <span ~if="effectiveBot">Точка использует вышестоящего бота «{{effectiveBot.label}}» от «{{effectiveBot.sourceLabel || effectiveBot.sourcePath}}».</span>
                    <span ~if="!effectiveBot">У этой и вышестоящих точек бот ещё не настроен. Привяжите бота Telegram (@BotFather) или MAX.</span>
                </div>

                <div ~if="ownBot || editOwnBot" class=" vertical" style="display:flex; flex-direction:column; gap:8px;">
                    <div class="row">
                        <span class="field-label">Платформа:</span>
                        <select :value="draftBotKind" @change="draftBotKind = $event.target.value">
                            <option value="telegram">Telegram Bot API</option>
                            <option value="max">MAX Bot API</option>
                        </select>
                        <span class="field-label" style="min-width: 110px;">Название бота:</span>
                        <input type="text" placeholder="Например: Бот Маслоторг" :value="draftBotLabel" @input="draftBotLabel = $event.target.value" style="min-width: 140px; flex: 1 1 160px; max-width: 100%; box-sizing: border-box;">
                    </div>
                    <div class="row">
                        <span class="field-label">Токен бота:</span>
                        <input type="password" :placeholder="ownBot?.tokenMask ? 'Сохранён (' + ownBot.tokenMask + ') — введите новый для замены' : 'Токен от @BotFather или MAX'" :value="draftBotToken" @input="draftBotToken = $event.target.value" style="min-width: 160px; flex: 1 1 200px; max-width: 100%; box-sizing: border-box;">
                        <span class="field-label" style="min-width: 90px;">@username:</span>
                        <input type="text" placeholder="авто или имя_бота" :value="draftBotUsername" @input="draftBotUsername = $event.target.value" style="width: 150px;">
                    </div>
                </div>

                <!-- Общий чат подразделения и рассылка участникам -->
                <div class="row" style="padding-top: 6px; border-top: 1px dashed var(--subtle-border, var(--border-color));">
                    <span class="field-label">Общий чат точки:</span>
                    <input type="text" placeholder="chat_id группы (необязательно)" :value="draftGroupChatId" @input="draftGroupChatId = $event.target.value" style="width: 170px;">
                    <input type="text" placeholder="Название группы" :value="draftGroupTitle" @input="draftGroupTitle = $event.target.value" style="width: 170px;">
                    <oda-button icon="av:vpn-key" label="Код привязки группы" title="Сгенерировать код и отправить в групповой чат с ботом" @tap="requestLinkCode('group')"></oda-button>
                    <oda-button ~if="draftGroupChatId" icon="icons:close" title="Отвязать группу" @tap="unbind('group')"></oda-button>
                </div>

                <div ~if="linkCodeInfo && linkCodeInfo.target === 'group'" class="code-box">
                    <span>Добавьте бота в групповой чат подразделения и отправьте туда (привязка определится автоматически):</span>
                    <span class="code-mono">{{linkCodeInfo.command}}</span>
                </div>

                <div class="row">
                    <label class="row" style="cursor: pointer;">
                        <input type="checkbox" :checked="draftBroadcastToMembers" @change="draftBroadcastToMembers = $event.target.checked">
                        <span>Доставлять общие сообщения подразделения лично всем привязанным участникам точки (если не задан общий чат)</span>
                    </label>
                </div>

                <div class="row" style="justify-content: flex-end; gap: 8px;">
                    <oda-button ~if="effectiveBot" icon="communication:Send" label="Проверить общую рассылку точки" @tap="testDelivery('department')"></oda-button>
                    <oda-button icon="icons:save" :disabled="!isChanged" label="Сохранить настройки точки" @tap="saveConfig()"></oda-button>
                </div>
            </div>

            <!-- Участники подразделения и их статус привязки -->
            <div class="subcard" ~if="members && members.length">
                <span style="font-weight: 600;">Получатели сообщений подразделения (по настройкам безопасности точки):</span>
                <div class="row">
                    <div ~for="members" ~class="($for.item.telegram || $for.item.max) ? 'chip' : 'chip unlinked'">
                        <item-node ~if="userItemMap[$for.item.uid]" compact :interactive="false" :$item="userItemMap[$for.item.uid]" :icon-size="16"></item-node>
                        <span ~if="!userItemMap[$for.item.uid]">{{memberLabel($for.item.uid)}}</span>
                        <span ~if="$for.item.telegram">[TG]</span>
                        <span ~if="$for.item.max">[MAX]</span>
                        <span ~if="!$for.item.telegram && !$for.item.max">[Web-Push]</span>
                    </div>
                </div>
            </div>
        </div>
    `,
    $item: {
        $def: null,
        set(n, o) {
            if (o && this._onChanged) o.unlisten?.('changed', this._onChanged);
            if (n) {
                this._onChanged ??= () => this.debounce?.('ms-reload', () => this.reload(), 200) ?? this.reload();
                n.listen?.('changed', this._onChanged);
                this.reload();
            }
        },
    },
    canEdit: false,
    userMap: {},
    _savedSnap: '',
    pointLabel: '',
    ownBot: null,
    effectiveBot: null,
    members: [],
    currentUser: null,
    editOwnBot: false,
    draftBotKind: 'telegram',
    draftBotLabel: '',
    draftBotToken: '',
    draftBotUsername: '',
    draftGroupChatId: '',
    draftGroupTitle: '',
    draftBroadcastToMembers: true,
    linkCodeInfo: null,
    notice: '',
    error: '',
    _currentSnap() {
        return JSON.stringify({
            k: this.draftBotKind || 'telegram',
            l: this.draftBotLabel || '',
            t: this.draftBotToken || '',
            u: this.draftBotUsername || '',
            g: this.draftGroupChatId || '',
            gt: this.draftGroupTitle || '',
            b: Boolean(this.draftBroadcastToMembers),
        });
    },
    get isChanged() {
        if (!this._savedSnap) return false;
        return this._currentSnap() !== this._savedSnap;
    },
    attached() {
        if (this.$item)
            this.reload();
    },
    detached() {
        this._stopLinkPolling();
        if (this.$item && this._onChanged) this.$item.unlisten?.('changed', this._onChanged);
    },
    _startLinkPolling() {
        this._stopLinkPolling();
        this._pollTimer = setInterval(() => {
            if (!this.isConnected || !this.linkCodeInfo) {
                this._stopLinkPolling();
                return;
            }
            this.pollAndReload(true);
        }, 3000);
    },
    _stopLinkPolling() {
        if (this._pollTimer) {
            clearInterval(this._pollTimer);
            this._pollTimer = null;
        }
    },
    get hasPersonalLink() {
        return Boolean(this.currentUser?.telegram || this.currentUser?.max);
    },
    memberLabel(uid) {
        return this.userMap?.[uid] ? `${this.userMap[uid]} (${uid})` : uid;
    },
    userItemMap: {},
    applyStatus(st = {}) {
        this.pointLabel = st.pointLabel || this.$item?.label || this.$item?.id || 'WORK';
        this.ownBot = st.ownBot || null;
        this.effectiveBot = st.effectiveBot || null;
        this.members = Array.isArray(st.members) ? st.members : [];
        if (this.members.length && typeof WORK?.usersByIds === 'function') {
            const ids = this.members.map(m => m?.uid).filter(Boolean);
            WORK.usersByIds(ids).then(list => {
                const map = { ...(this.userItemMap || {}) };
                for (const u of Array.isArray(list) ? list : [])
                    if (u?.id) map[u.id] = u;
                this.userItemMap = map;
            }).catch(() => {});
        }
        this.currentUser = st.currentUser || null;
        if (this.ownBot) {
            this.draftBotKind = this.ownBot.kind || 'telegram';
            this.draftBotLabel = this.ownBot.label || '';
            this.draftBotUsername = this.ownBot.username || '';
            this.draftBotToken = '';
        }
        this.draftGroupChatId = st.groupChatId || '';
        this.draftGroupTitle = st.groupTitle || '';
        this.draftBroadcastToMembers = st.broadcastToMembers !== false;
        this._savedSnap = this._currentSnap();
    },
    async reload() {
        this.error = '';
        if (!this.$item?.fetch)
            return;
        try {
            if (!this.canEdit && (WORK?.DEV_MODE || await this.$item.isBoss))
                this.canEdit = true;
            const st = await this.$item.fetch('messenger_status');
            if (st)
                this.applyStatus(st);
        }
        catch (e) {
            this.error = String(e?.message || e);
        }
    },
    startEditOwnBot() {
        this.editOwnBot = true;
        if (!this.draftBotLabel)
            this.draftBotLabel = `Бот ${this.pointLabel || ''}`.trim();
    },
    async clearOwnBot() {
        this.error = '';
        this.notice = '';
        try {
            const st = await this.$item.fetch('messenger_save_config', {
                post: { bot: null, botId: '' },
            });
            this.editOwnBot = false;
            this.draftBotToken = '';
            this.applyStatus(st);
            this.notice = 'Собственный бот точки сброшен (используется наследование)';
        }
        catch (e) {
            this.error = String(e?.message || e);
        }
    },
    async saveConfig() {
        this.error = '';
        this.notice = '';
        try {
            const payload = {
                groupChatId: String(this.draftGroupChatId || '').trim(),
                groupTitle: String(this.draftGroupTitle || '').trim(),
                broadcastToMembers: Boolean(this.draftBroadcastToMembers),
            };
            if (this.ownBot || this.editOwnBot || this.draftBotToken) {
                payload.bot = {
                    id: this.ownBot?.id || '',
                    kind: this.draftBotKind || 'telegram',
                    label: String(this.draftBotLabel || '').trim(),
                    token: String(this.draftBotToken || '').trim(),
                    username: String(this.draftBotUsername || '').replace(/^@/, '').trim(),
                    enabled: true,
                };
            }
            const st = await this.$item.fetch('messenger_save_config', { post: payload });
            this.draftBotToken = '';
            this.applyStatus(st);
            this.notice = 'Настройки мессенджеров точки сохранены';
        }
        catch (e) {
            this.error = String(e?.message || e);
        }
    },
    async requestLinkCode(target = 'user') {
        this.error = '';
        this.notice = '';
        try {
            const info = await this.$item.fetch('messenger_link_code', {
                post: { target, channel: this.effectiveBot?.kind || this.draftBotKind || 'telegram' },
            });
            this.linkCodeInfo = info;
            if (info)
                this._startLinkPolling();
        }
        catch (e) {
            this.error = String(e?.message || e);
        }
    },
    async pollAndReload(silent = false) {
        if (!silent) {
            this.error = '';
            this.notice = '';
        }
        try {
            const st = await this.$item.fetch('messenger_poll');
            this.applyStatus(st);
            if (Array.isArray(st?.matched) && st.matched.length) {
                this.linkCodeInfo = null;
                this._stopLinkPolling();
                this.notice = `Привязка выполнена (${st.matched.map(m => m.type === 'group' ? 'группа ' + m.chatTitle : 'пользователь ' + m.uid).join(', ')})`;
            }
            else if (!silent) {
                this.notice = 'Статус обновлён';
            }
        }
        catch (e) {
            if (!silent)
                this.error = String(e?.message || e);
        }
    },
    async unbind(target = 'user', channel = '') {
        this.error = '';
        this.notice = '';
        try {
            const st = await this.$item.fetch('messenger_unbind', {
                post: { target, channel },
            });
            this.applyStatus(st);
            this.notice = target === 'group' ? 'Групповой чат отвязан' : `Личный чат ${channel || ''} отвязан`;
        }
        catch (e) {
            this.error = String(e?.message || e);
        }
    },
    async testDelivery(scope = 'personal') {
        this.error = '';
        this.notice = '';
        try {
            const res = await this.$item.fetch('messenger_test', {
                post: { scope },
            });
            if (scope === 'department') {
                if (res?.delivered)
                    this.notice = `Тестовое сообщение отправлено подразделению (группа: ${res.groupDelivered ? 'да' : 'нет'}, лично участникам: ${res.membersDelivered?.length || 0})`;
                else
                    this.error = `Не удалось доставить в мессенджер (участников: ${res?.memberCount || 0})`;
            }
            else {
                if (res?.delivered)
                    this.notice = `Тестовое сообщение доставлено в ${res.channel} (бот «${res.botLabel || res.botId}»)`;
                else
                    this.error = res?.error || res?.reason || 'Не удалось доставить сообщение';
            }
        }
        catch (e) {
            this.error = String(e?.message || e);
        }
    },
};

const _regMessengerSettings = typeof WORK === 'function' ? WORK : (typeof ODA === 'function' ? ODA : null);
if (_regMessengerSettings && !customElements?.get?.('oda-messenger-settings')) {
    _regMessengerSettings(MESSENGER_SETTINGS_DEF);
}

export async function openMessengerSettingsDialog($item) {
    const targetItem = $item?.$context || $item;
    if (!targetItem)
        return null;
    if (_regMessengerSettings && !customElements?.get?.('oda-messenger-settings'))
        _regMessengerSettings(MESSENGER_SETTINGS_DEF);
    const canEdit = Boolean(globalThis.WORK?.DEV_MODE || await targetItem.isBoss);
    const el = ODA.createElement('oda-messenger-settings', {
        $item: targetItem,
        canEdit,
    });
    try {
        await globalThis.WORK.showDialog(el, {
            TITLE: { label: 'Мессенджеры и уведомления (Telegram / MAX)', icon: 'communication:phonelink-ring' },
            OK: { label: 'Закрыть', icon: 'icons:check' },
        });
    }
    catch { /* закрыто */ }
    return el;
}

export default MESSENGER_SETTINGS_DEF;
