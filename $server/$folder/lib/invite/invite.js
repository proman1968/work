/**
 * Диалог приглашения пользователя на рабочее место активной структуры ($structure) для BOSS.
 * Используется как из метод-хендлера тулбара/контекстного меню ($structure/handlers/methods/invite),
 * так и из вкладки «Система → Пользователи».
 */
function flattenRoles(roles = [], prefix = '', depth = 0, out = []) {
    for (const r of (Array.isArray(roles) ? roles : [])) {
        if (!r || !r.id)
            continue;
        const trail = prefix ? `${prefix}/${r.id}` : r.id;
        out.push({
            trail,
            label: `${'  '.repeat(depth)}${r.label || r.id}${r.external ? ' (клиент)' : ''}`,
        });
        if (Array.isArray(r.ROLES) && r.ROLES.length)
            flattenRoles(r.ROLES, trail, depth + 1, out);
    }
    return out;
}

if (typeof ODA === 'function' && !customElements.get('work-invite-dialog')) {
    ODA({
        is: 'work-invite-dialog',
        imports: 'oda//button, oda//icon',
        template: /* html */`
            <style>
                :host {
                    @apply --vertical;
                    width: min(500px, 94vw);
                    max-height: min(640px, 84vh);
                    padding: 16px 18px;
                    gap: 12px;
                    box-sizing: border-box;
                    overflow-y: auto;
                    background: var(--content-background, #ffffff);
                    color: var(--content-color, #0f172a);
                    font-size: 13.5px;
                }
                .field {
                    display: flex;
                    flex-direction: column;
                    gap: 4px;
                }
                .field label {
                    font-size: 12px;
                    font-weight: 600;
                    color: var(--muted-color, #64748b);
                }
                .field input, .field select, .field textarea {
                    padding: 8px 10px;
                    border-radius: 8px;
                    border: 1px solid var(--subtle-border, #cbd5e1);
                    background: var(--content-background, #fff);
                    color: var(--content-color, #0f172a);
                    font: inherit;
                    box-sizing: border-box;
                    width: 100%;
                }
                .tabs {
                    display: flex;
                    flex-wrap: wrap;
                    gap: 6px;
                }
                .tab-btn {
                    padding: 6px 10px;
                    border-radius: 8px;
                    border: 1px solid var(--subtle-border, #cbd5e1);
                    background: var(--subtle-background, #f8fafc);
                    color: inherit;
                    font: inherit;
                    font-size: 12.5px;
                    font-weight: 600;
                    cursor: pointer;
                }
                .tab-btn.active {
                    background: var(--accent-color, #2563eb);
                    color: #ffffff;
                    border-color: transparent;
                }
                .existing-box {
                    padding: 10px 12px;
                    border-radius: 10px;
                    border: 1px solid rgba(16, 185, 129, 0.4);
                    background: rgba(16, 185, 129, 0.08);
                    display: flex;
                    flex-direction: column;
                    gap: 8px;
                }
                .result-box {
                    padding: 10px 12px;
                    border-radius: 10px;
                    border: 1px solid var(--subtle-border, #cbd5e1);
                    background: var(--subtle-background, #f8fafc);
                    display: flex;
                    flex-direction: column;
                    gap: 8px;
                }
                .url-line {
                    word-break: break-all;
                    font-family: monospace;
                    font-size: 12px;
                    padding: 6px 8px;
                    border-radius: 6px;
                    background: var(--content-background, #fff);
                    border: 1px solid var(--subtle-border, #cbd5e1);
                }
                .row-btns {
                    display: flex;
                    align-items: center;
                    gap: 8px;
                    flex-wrap: wrap;
                }
                .inv-list {
                    display: flex;
                    flex-direction: column;
                    gap: 6px;
                    border-top: 1px solid var(--subtle-border, #e2e8f0);
                    padding-top: 10px;
                }
                .inv-item {
                    display: flex;
                    align-items: center;
                    gap: 8px;
                    padding: 6px 8px;
                    border-radius: 8px;
                    border: 1px solid var(--subtle-border, #e2e8f0);
                    font-size: 12.5px;
                }
                .warn {
                    color: #b45309;
                    font-size: 12.5px;
                }
                .err {
                    color: #dc2626;
                    font-size: 12.5px;
                }
                .ok {
                    color: #059669;
                    font-size: 12.5px;
                    font-weight: 600;
                }
            </style>

            <div class="field" ~if="!isUsersContainer">
                <label>Рабочее место в «{{$item?.DATA?.label || $item?.label || $item?.id}}»</label>
                <select ::value="trail">
                    <option ~for="placeOptions" :value="$for.item.trail">{{$for.item.label}}</option>
                </select>
            </div>

            <div class="field">
                <label>Способ приглашения</label>
                <div class="tabs">
                    <button type="button" class="tab-btn" ~class="{ active: channel === 'email' }" @tap="setChannel('email')">Email</button>
                    <button type="button" class="tab-btn" ~class="{ active: channel === 'phone' }" @tap="setChannel('phone')">Телефон</button>
                    <button type="button" class="tab-btn" ~class="{ active: channel === 'link' }" @tap="setChannel('link')">Ссылка</button>
                    <button type="button" class="tab-btn" ~class="{ active: channel === 'telegram' }" @tap="setChannel('telegram')">Telegram</button>
                    <button type="button" class="tab-btn" ~class="{ active: channel === 'max' }" @tap="setChannel('max')">MAX</button>
                </div>
            </div>

            <div class="field" ~if="channel !== 'link'">
                <label>{{recipientLabel}}</label>
                <input :type="channel === 'email' ? 'email' : (channel === 'phone' ? 'tel' : 'text')"
                    :placeholder="recipientPlaceholder"
                    ::value="recipient"
                    @input="onRecipientInput">
            </div>

            <div ~if="existingUser" class="existing-box">
                <div>
                    Пользователь уже зарегистрирован на сервере: <b>{{existingUser.label}}</b>
                    <span ~if="existingUser.enabled === false" style="color:#dc2626;"> (отключён)</span>
                </div>
                <div class="row-btns" ~if="existingUser.enabled !== false">
                    <oda-button ~if="!isUsersContainer" primary icon="icons:check" label="Назначить сразу" @tap="assignExisting" :disabled="busy || !trail"></oda-button>
                    <oda-button icon="icons:send" label="Отправить приглашение" @tap="createInvite" :disabled="busy || !trail"></oda-button>
                </div>
            </div>

            <div class="field">
                <label>Комментарий (необязательно)</label>
                <input type="text" placeholder="Например: добро пожаловать в команду" ::value="note">
            </div>

            <div class="row-btns" ~if="!existingUser">
                <oda-button primary icon="icons:person-add" label="Создать и отправить приглашение" @tap="createInvite" :disabled="busy || !trail || (channel !== 'link' && !recipient.trim())"></oda-button>
            </div>

            <div ~if="statusOk" class="ok">{{statusOk}}</div>
            <div ~if="errorMsg" class="err">{{errorMsg}}</div>

            <div ~if="createdResult" class="result-box">
                <div class="ok" ~if="createdResult.sent">Приглашение отправлено ({{createdResult.sentVia}}).</div>
                <div class="warn" ~if="createdResult.warning">{{createdResult.warning}}</div>
                <div class="url-line">{{createdResult.url}}</div>
                <div class="row-btns">
                    <oda-button icon="icons:content-copy" label="Копировать ссылку" @tap="copyUrl(createdResult.url)"></oda-button>
                    <oda-button ~if="createdResult.shareUrl" icon="icons:share" label="Поделиться в Telegram" @tap="openShare(createdResult.shareUrl)"></oda-button>
                </div>
            </div>

            <div class="inv-list" ~if="activeInvites.length">
                <label style="font-size:12px;font-weight:600;color:var(--muted-color,#64748b);">Активные приглашения ({{activeInvites.length}})</label>
                <div class="inv-item" ~for="activeInvites">
                    <div style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">
                        <b>{{$for.item.placeLabel}}</b> · {{$for.item.channel}}{{$for.item.recipient ? ': ' + $for.item.recipient : ''}}
                    </div>
                    <oda-button icon="icons:close" title="Отозвать приглашение" @tap="revokeInvite($for.item)" style="min-height:24px;"></oda-button>
                </div>
            </div>
        `,
        $item: {
            $def: null,
            set(n) {
                if (n) this.load();
            }
        },
        placeOptions: [],
        trail: '',
        channel: 'email',
        recipient: '',
        note: '',
        existingUser: null,
        createdResult: null,
        activeInvites: [],
        busy: false,
        statusOk: '',
        errorMsg: '',
        get recipientLabel() {
            if (this.channel === 'email') return 'Email получателя';
            if (this.channel === 'phone') return 'Номер телефона (+79991234567)';
            if (this.channel === 'telegram') return 'Telegram Chat ID (или @username для ссылки)';
            if (this.channel === 'max') return 'MAX Chat ID';
            return 'Получатель';
        },
        get recipientPlaceholder() {
            if (this.channel === 'email') return 'user@company.ru';
            if (this.channel === 'phone') return '+79991234567';
            if (this.channel === 'telegram') return '123456789';
            if (this.channel === 'max') return 'chat_id';
            return '';
        },
        attached() {
            if (this.$item) this.load();
        },
        setChannel(ch) {
            this.channel = ch;
            this.existingUser = null;
            this.createdResult = null;
            this.errorMsg = '';
            this.statusOk = '';
        },
        onRecipientInput() {
            this.existingUser = null;
            this.statusOk = '';
            this.errorMsg = '';
            clearTimeout(this._lookupTimer);
            if (this.channel !== 'email' && this.channel !== 'phone')
                return;
            const val = String(this.recipient || '').trim();
            if (!val)
                return;
            this._lookupTimer = setTimeout(() => this.lookupExisting(val), 350);
        },
        async lookupExisting(val) {
            if (!this.$item || (this.channel !== 'email' && this.channel !== 'phone'))
                return;
            try {
                const payload = this.channel === 'email' ? { email: val } : { phone: val };
                const res = await this.$item.fetch('invite_lookup_user', {}, payload);
                if (String(this.recipient || '').trim() !== val)
                    return;
                this.existingUser = res?.exists ? res : null;
            } catch { /* ignore */ }
        },
        get isUsersContainer() {
            return Boolean(this.$item?.DATA?.usersContainer);
        },
        async load() {
            if (!this.$item) return;
            try {
                await this.$item.init?.catch?.(() => {});
                const isUsers = Boolean(this.$item.DATA?.usersContainer);
                const isRole = this.$item.DATA?.isRole === true;
                const opts = isUsers
                    ? [{ trail: 'USERS', label: 'Пользователь системы WORK' }]
                    : (isRole
                        ? [{ trail: 'USER', label: this.$item.DATA?.label || this.$item.label || 'Пользователь роли' }]
                        : [{ trail: 'USER', label: `Ответственный (${this.$item.DATA?.label || this.$item.label || this.$item.id || 'WORK'})` }]);
                this.placeOptions = opts;
                if (!this.trail || !opts.some(o => o.trail === this.trail))
                    this.trail = opts[0]?.trail || (isUsers ? 'USERS' : 'USER');
                await this.reloadInvites();
            } catch (err) {
                this.errorMsg = err?.message || String(err);
            }
        },
        async reloadInvites() {
            if (!this.$item) return;
            try {
                const list = await this.$item.fetch('invite_list');
                this.activeInvites = (Array.isArray(list) ? list : []).filter(i => i?.status === 'active');
            } catch {
                this.activeInvites = [];
            }
        },
        async assignExisting() {
            if (!this.$item || !this.existingUser?.uid || !this.trail || this.busy)
                return;
            this.busy = true;
            this.errorMsg = '';
            this.statusOk = '';
            try {
                const res = await this.$item.fetch('invite_assign_existing', {}, {
                    uid: this.existingUser.uid,
                    trail: this.trail,
                });
                this.statusOk = `Пользователь «${this.existingUser.label}» назначен на «${res?.placeLabel || this.trail}».`;
                this.$item.reset?.();
                this.fire('assigned', res);
            } catch (err) {
                this.errorMsg = err?.message || String(err);
            } finally {
                this.busy = false;
            }
        },
        async createInvite() {
            if (!this.$item || !this.trail || this.busy)
                return;
            this.busy = true;
            this.errorMsg = '';
            this.statusOk = '';
            this.createdResult = null;
            try {
                const res = await this.$item.fetch('invite_create', {}, {
                    trail: this.trail,
                    channel: this.channel,
                    recipient: this.channel === 'link' ? '' : String(this.recipient || '').trim(),
                    note: String(this.note || '').trim(),
                    origin: location.origin,
                });
                this.createdResult = res;
                await this.reloadInvites();
            } catch (err) {
                this.errorMsg = err?.message || String(err);
            } finally {
                this.busy = false;
            }
        },
        async revokeInvite(inv) {
            if (!this.$item || !inv?.id)
                return;
            try {
                await this.$item.fetch('invite_revoke', {}, { id: inv.id });
                await this.reloadInvites();
            } catch (err) {
                this.errorMsg = err?.message || String(err);
            }
        },
        async copyUrl(url) {
            if (!url) return;
            try {
                await navigator.clipboard.writeText(url);
                this.statusOk = 'Ссылка скопирована в буфер обмена.';
            } catch {
                this.statusOk = 'Скопируйте ссылку из поля выше.';
            }
        },
        openShare(url) {
            if (url) window.open(url, '_blank', 'noopener');
        }
    });
}
