const emailRegex = /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/;
function normalizePhoneClient(raw = '') {
    let s = String(raw || '').trim().replace(/[\s().-]+/g, '');
    if (!s) return '';
    if (s.startsWith('00')) s = '+' + s.slice(2);
    if (!s.startsWith('+')) {
        if (/^8\d{10}$/.test(s)) s = '+7' + s.slice(1);
        else if (/^7\d{10}$/.test(s)) s = '+' + s;
        else return '';
    }
    return /^\+[1-9]\d{6,14}$/.test(s) ? s : '';
}
ODA({ is: 'user-profile', imports: 'oda//otp.js',
    template:/* html */`
    <style>
        :host {
            overflow: auto;
            @apply --light;
            @apply --vertical;
            @apply --flex;
            padding: max(8px, var(--safe-top, 0px)) max(12px, var(--safe-right, 0px)) max(16px, var(--safe-bottom, 0px)) max(12px, var(--safe-left, 0px));
            box-sizing: border-box;
        }
        input, textarea {
            border: 1px solid gray;
            padding: 8px;
            border-radius: 8px;
            font-size: large;
            width: 100%;
            box-sizing: border-box;
            font-family: inherit;
        }
        button {
            min-height: 44px;
            padding: 8px 14px;
            border-radius: 8px;
            font-size: medium;
            cursor: pointer;
            max-width: 100%;
            box-sizing: border-box;
        }
        legend {
            font-size: large;
        }
        .photo {
            background-color: {{photoColor}};
        }
        .profile-wrap {
            gap: 14px;
            width: min(360px, 100%);
            align-self: center;
            margin: 0 auto auto auto;
            box-sizing: border-box;
        }
        .token-row {
            gap: 8px;
            align-items: center;
            justify-content: space-between;
            flex-wrap: wrap;
            border: 1px solid gray;
            border-radius: 8px;
            padding: 6px 8px;
        }
        .mode-switch {
            display: flex;
            width: 100%;
            gap: 6px;
            background: var(--active-background);
            padding: 4px;
            border-radius: 10px;
            box-sizing: border-box;
        }
        .mode-switch button {
            flex: 1 1 0;
            min-height: 34px;
            padding: 6px 10px;
            font-size: 13px;
            font-weight: 600;
            border: none;
            border-radius: 8px;
            background: transparent;
            color: inherit;
        }
        .mode-switch button.active {
            background: var(--content-background);
            box-shadow: 0 1px 3px var(--shadow-color);
        }
        .disabled-box {
            display: flex;
            flex-direction: column;
            gap: 10px;
            width: 100%;
            padding: 14px;
            border-radius: 12px;
            border: 1px solid color-mix(in oklch, var(--error-color) 35%, transparent);
            background: var(--error-soft);
            box-sizing: border-box;
            text-align: center;
        }
        .support-card {
            padding: 8px 10px;
            border-radius: 8px;
            background: color-mix(in oklch, var(--content-background) 70%, transparent);
            border: 1px solid var(--subtle-border);
            font-size: 13px;
            line-height: 1.45;
            text-align: left;
        }
        .phone-bind-row {
            display: flex;
            gap: 8px;
            width: 100%;
            align-items: center;
        }
        .phone-bind-row input {
            flex: 1 1 auto;
            font-size: medium;
        }
        .phone-bind-row button {
            min-height: 38px;
            padding: 6px 12px;
            font-size: 13px;
            white-space: nowrap;
        }
    </style>
    <div no-flex vertical class="profile-wrap">
        <div ~if="pendingInvite?.valid" style="padding:10px 12px;border-radius:8px;border:1px solid var(--success-color);background:color-mix(in srgb, var(--success-color) 10%, var(--content-background));font-size:small;line-height:1.4;text-align:center;">
            <b>Приглашение:</b> {{pendingInvite.pointLabel}} → <b>{{pendingInvite.placeLabel}}</b>
        </div>
        <div vertical style="gap: 14px; align-items: center;">
            <div class="photo" vertical style="padding: 16px; border-radius: 50%;">
                <oda-icon :icon="photoIcon" round @tap="!isOtherUser && loadPhoto()" style="border-radius: 50%; fill: white; color: white;" icon-size="180"></oda-icon>
            </div>
            <input id="name" :disabled="isOtherUser || state.name === 'disabled'" placeholder="Имя" ::value="params.name" name="name">
            <input id="surname" :disabled="isOtherUser || state.name === 'disabled'" placeholder="Фамилия" ::value="params.surname" name="surname">
            <input id="patronymic" :disabled="isOtherUser || state.name === 'disabled'" placeholder="Отчество" ::value="params.patronymic" name="patronymic">

            <div ~if="!isOtherUser && !isLogin && !showCode && state.name !== 'disabled'" class="mode-switch">
                <button type="button" ~class="contactMode === 'email' ? 'active' : ''" @tap="contactMode = 'email'">Email</button>
                <button type="button" ~class="contactMode === 'phone' ? 'active' : ''" @tap="contactMode = 'phone'">Телефон</button>
            </div>

            <input ~if="contactMode === 'email' || isOtherUser || isLogin" id="email" :disabled="isOtherUser || isLogin || showCode || state.name === 'disabled'" placeholder="Email" ::value="params.email" type="email" name="email" :error="contactMode === 'email' && !correctEmail && !!params.email" :success="correctEmail">
            <input ~if="!isOtherUser && !isLogin && contactMode === 'phone'" id="phone" :disabled="showCode || state.name === 'disabled'" placeholder="Телефон (+79991234567)" ::value="params.phone" type="tel" name="tel" :error="!!params.phone && !correctPhone" :success="correctPhone">

            <div ~if="!isOtherUser && isLogin" vertical style="width:100%;gap:8px;">
                <div class="phone-bind-row">
                    <input id="profilePhone" :disabled="showBindPhoneCode" placeholder="Телефон (+79991234567)" ::value="bindPhoneInput" type="tel">
                    <button type="button" class="info-invert" :disabled="!correctBindPhone || showBindPhoneCode" @tap.stop.prevent="bindPhoneStart">{{params.phone ? 'Сменить' : 'Привязать'}}</button>
                </div>
                <div ~if="params.phone" style="font-size:12px;color:var(--success-color);">Подтверждённый телефон для входа: <b>{{params.phone}}</b></div>
                <oda-otp-input ~if="showBindPhoneCode" center @complete="_onBindPhoneCode"></oda-otp-input>
                <div ~if="bindPhoneText" style="font-size:12.5px;text-align:center;" :error="!!bindPhoneError">{{bindPhoneText}}</div>
            </div>

            <oda-otp-input ~if="!isOtherUser && showCode" center @complete="_onCode"></oda-otp-input>
            <button ~if="!isOtherUser && state.label && !showCode && state.name !== 'disabled'" center horizontal :disabled="!correctContact" flex raised ~class="state.class" @tap.stop.prevent="register_start" style="gap: 8px;align-items: center;">
                <span>{{state.label}}</span>
                <oda-icon ~if="state.icon" :icon="state.icon"></oda-icon>
            </button>

            <div ~if="!isOtherUser && state.name === 'disabled'" class="disabled-box">
                <div style="font-weight:700;color:var(--error-color);">Учётная запись отключена администратором</div>
                <div style="font-size:13.5px;line-height:1.45;">Обратитесь к администратору или войдите с другой учётной записью.</div>
                <div ~if="supportContact" class="support-card">
                    <div ~if="supportContact.label"><b>Контакт:</b> {{supportContact.label}}</div>
                    <div ~if="supportContact.email"><b>Email:</b> {{supportContact.email}}</div>
                    <div ~if="supportContact.phone"><b>Телефон:</b> {{supportContact.phone}}</div>
                    <div ~if="supportContact.note">{{supportContact.note}}</div>
                </div>
                <div style="display:flex;flex-direction:column;gap:8px;margin-top:4px;">
                    <button type="button" class="info-invert" @tap.stop.prevent="switchAccount">Войти с другим аккаунтом</button>
                    <button type="button" @tap.stop.prevent="openAppealForm" ~if="!showAppeal && !appealSent">Написать администратору</button>
                    <div ~if="showAppeal && !appealSent" style="display:flex;flex-direction:column;gap:8px;text-align:left;">
                        <textarea rows="3" placeholder="Краткое сообщение администратору…" ::value="appealMessage" style="font-size:14px;"></textarea>
                        <div style="display:flex;gap:8px;">
                            <button type="button" class="success-invert" style="flex:1;" :disabled="appealBusy || !appealMessage?.trim()" @tap.stop.prevent="sendAppeal">{{appealBusy ? 'Отправка…' : 'Отправить'}}</button>
                            <button type="button" @tap.stop.prevent="showAppeal = false">Отмена</button>
                        </div>
                    </div>
                    <div ~if="appealSent" style="font-size:13px;color:var(--success-color);font-weight:600;">{{appealStatusText}}</div>
                    <div ~if="appealError" style="font-size:12.5px;color:var(--error-color);">{{appealError}}</div>
                    <button type="button" style="min-height:34px;font-size:13px;background:transparent;border:1px solid var(--border-color);" @tap.stop.prevent="check(true)">Проверить снова</button>
                </div>
            </div>
    </div>
        <div ~if="state.name !== 'disabled'" flex style="text-align: center;" ~html="state.legend"></div>
        <div ~if="state.name !== 'disabled'" flex style="text-align: center;" :error="!!error" @tap="fill_code">{{text}}</div>
    </div>
    `,
    $item: {
        $def: null,
        set(n) {
            this._syncFromItem(n);
        }
    },
    error: null,
    text: '',
    isLoggingIn: false,
    contactMode: 'email',
    supportContact: null,
    showAppeal: false,
    appealMessage: '',
    appealBusy: false,
    appealSent: false,
    appealStatusText: '',
    appealError: '',
    bindPhoneInput: '',
    showBindPhoneCode: false,
    bindPhoneText: '',
    bindPhoneError: false,
    get isOtherUser() {
        return Boolean(this.$item?.id && WORK?.uid && this.$item.id !== WORK.uid);
    },
    get hasKey() {
        return Boolean(this.credentials?.uid && this.workSecure.getItem('KEY'));
    },
    get state(){
        if (this.isOtherUser) {
            const targetUid = this.$item?.id || this.params?.uid || '';
            const enabled = this.$item?.DATA?.enabled !== false;
            return {
                name: 'other',
                label: '',
                legend: (targetUid ? ('uid: ' + targetUid) : '') + (enabled ? '' : ' · <b>Отключён</b>'),
                class: 'info-invert'
            };
        }
        const errMsg = String(this.error?.message || this.error || '');
        const isDisabledAccount = /отключена администратором|account_disabled/i.test(errMsg) || Boolean(WORK?._accountDisabled);
        const keyRejected = !isDisabledAccount && /user not registered|need publickey|login failed|challenge issued for another user/i.test(errMsg);
        if (isDisabledAccount && !this.isLogin)
            return {
                name: 'disabled',
                label: '',
                legend: 'Учётная запись отключена администратором. Обратитесь к администратору или войдите с другой учётной записью.',
                class: 'error-invert'
            };
        if(!this.isRegistered || !this.hasKey || keyRejected)
            return {
                name: 'unregistered',
                label: 'Register KEY',
                legend: this.contactMode === 'phone'
                    ? 'Для входа в систему необходимо зарегистрировать ключ безопасности. <p>Ключ будет создан на Вашем устройстве и привязан к номеру телефона.'
                    : 'Для входа в систему необходимо зарегистрировать ключ безопасности. <p>Ключ будет создан на Вашем устройстве, и привязан к адресу электронной почты.',
                class: 'success-invert'
            }
        if(!this.isLogin) {
            if (this.isLoggingIn)
                return {
                    name: 'logging-in',
                    label: '',
                    legend: 'Выполняется вход в систему…',
                    class: 'info-invert'
                }
            return {
                name: 'need-login',
                label: 'Войти',
                legend: 'Для входа в систему нажмите «Войти».',
                class: 'success-invert'
            }
        }
        if(this.isChanged)
            return {
                name: 'changed',
                label: 'Update KEY',
                legend: 'Профиль изменен, требуется обновление ключа.',
                class: 'info-invert'
            }
        return {
            name: 'ok',
            label: 'logout',
            legend: 'Ваш uid: ' + WORK.uid,
            class: 'info-invert',
            icon: 'games:exit-door'
        }
    },
    get user_label() {
        return ((this.params.surname || '') + ' ' + (this.params.name || '') + ' ' + (this.params.patronymic || '')).trim() || this.params.email;
    },
    get photoIcon() {
        if (this.params.icon)
            return this.params.icon;
        if (!this.user_label)
            return 'image:photo-camera';
        let label = this.user_label.split(' ');
        label = label.map(s => s[0].toUpperCase()).join('')
        return '@:' + label;
    },
    get photoColor() {
        return Promise.resolve(this.uid).then(id => {
            let hash = 0;
            for (let i = 0; i < id.length; i++) {
                hash = id.charCodeAt(i) + ((hash << 5) - hash);
            }
            // Преобразуем хэш в HEX цвет
            let color = '#';
            for (let i = 0; i < 3; i++) {
                const value = (hash >> (i * 8)) & 0xFF;
                color += value.toString(16).padStart(2, '0');
            }
            return (this.photoColor = color);
        })
    },
    async loadPhoto(e) {
        const el = ODA.createElement('crop-image')
        const cameraClickButton = {
            icon: 'bootstrap:camera-fill',
        };
        cameraClickButton.tap = (e) => {
            if (el.cropMode) {
                e.currentTarget.icon = e.currentTarget.host.BUTTONS[0].icon = 'bootstrap:camera-fill';
                el.startTracking();
            }
            else {
                e.currentTarget.icon = e.currentTarget.host.BUTTONS[0].icon = 'bootstrap:camera-reels-fill';
                el.stopTracking();
            }
        }
        const result = await WORK.showDialog(el, { TITLE: { label: 'Crop photo' }, BUTTONS: [cameraClickButton] });
        if (result) {
            this.params.icon = el.croppedBase64;
        }
    },
    fill_code() {
        const otp = this.$('oda-otp-input');
        if (otp && this.text.length === otp.length)
            otp.value = this.text;
    },
    get isRegistered() {
        return !!this.credentials?.uid;
    },
    get isLogin(){
        return !!WORK.uid && this.credentials?.uid === WORK.uid;
    },
    get isChanged() {
        for (const key of ['name', 'surname', 'patronymic', 'email', 'icon']) {
            if ((this.credentials?.[key] || '') !== (this.params[key] || ''))
                return true;
        }
        return false;
    },

    attached() {
        this._syncFromItem(this.$item);
        this._loadPendingInvite();
        this._loadSupportContact();
        this._onAuthState = () => {
            if (this.isOtherUser)
                return;
            this.isLoggingIn = Boolean(WORK._loginInProgress);
            if (WORK._loginError) {
                this.error = WORK._loginError;
                this.text = WORK._loginError?.message || String(WORK._loginError);
                this._loadSupportContact();
            }
            else if (this.isLogin) {
                this.error = null;
                this.text = '';
            }
            this.isLogin = undefined;
            this.render?.();
        };
        WORK.authEvents?.addEventListener?.('auth', this._onAuthState);
        WORK.authEvents?.addEventListener?.('login-state', this._onAuthState);
    },
    async _loadSupportContact() {
        if (this._supportContactLoaded)
            return;
        this._supportContactLoaded = true;
        try {
            const res = await WORK.fetch('/', 'support_contact_info', {});
            this.supportContact = res?.contact || null;
        }
        catch { /* ignore */ }
    },
    detached() {
        if (this._onAuthState) {
            WORK.authEvents?.removeEventListener?.('auth', this._onAuthState);
            WORK.authEvents?.removeEventListener?.('login-state', this._onAuthState);
        }
    },
    async _syncFromItem(item) {
        if (item?.id && WORK?.uid && item.id !== WORK.uid) {
            try { await item.init; } catch {}
            const d = item.DATA || {};
            this.credentials = null;
            this.params = {
                ...this.params,
                uid: item.id,
                name: d.name || '',
                surname: d.surname || '',
                patronymic: d.patronymic || '',
                email: d.email || '',
                phone: d.phone || '',
                icon: item.icon || d.icon || '',
            };
            this.error = null;
            this.text = '';
            this.showCode = false;
            return;
        }
        this.credentials = this.workSecure.getItem('credentials');
        if (this.credentials?.phone && !this.bindPhoneInput)
            this.bindPhoneInput = this.credentials.phone;
        if (WORK.USER?.DATA?.phone && !this.params.phone) {
            this.params.phone = WORK.USER.DATA.phone;
            if (!this.bindPhoneInput)
                this.bindPhoneInput = WORK.USER.DATA.phone;
        }
        if (this.credentials && !this.credentials.email && this.credentials.phone)
            this.contactMode = 'phone';
        this.isLoggingIn = Boolean(WORK._loginInProgress);
        if (WORK._loginError) {
            this.error = WORK._loginError;
            this.text = WORK._loginError?.message || String(WORK._loginError);
        }
    },
    pendingInvite: null,
    pendingInviteToken: '',
    async _loadPendingInvite() {
        try {
            const urlTok = new URLSearchParams(window.location.search || '').get('invite') || '';
            const tok = urlTok || sessionStorage.getItem('work.pendingInviteToken') || '';
            if (!tok)
                return;
            if (urlTok)
                sessionStorage.setItem('work.pendingInviteToken', urlTok);
            this.pendingInviteToken = tok;
            const info = await WORK.fetch('/', 'invite_info', {}, { token: tok });
            if (info?.valid) {
                this.pendingInvite = info;
                if (info.channel === 'email' && info.recipient && !this.params.email) {
                    this.contactMode = 'email';
                    this.params.email = info.recipient;
                }
                else if (info.channel === 'phone' && info.recipient && !this.params.phone) {
                    this.contactMode = 'phone';
                    this.params.phone = info.recipient;
                }
            }
        }
        catch { /* ignore */ }
    },
    credentials: {
        $def: null,
        set(n) {
            if (n) {
                this.params = Object.assign(this.params, n);
            }
        }
    },
    get correctEmail() {
        this.uid = undefined;
        this.photoColor = undefined;
        let email = this.params.email;
        if (!email || typeof email !== 'string') return false;
        const trimmed = email.trim().toLowerCase();
        // Базовая проверка длины и наличия @
        if (trimmed.length > 254 || !trimmed.includes('@')) return false;
        return emailRegex.test(trimmed);
    },
    get correctPhone() {
        this.uid = undefined;
        this.photoColor = undefined;
        return Boolean(normalizePhoneClient(this.params.phone || ''));
    },
    get correctContact() {
        return this.contactMode === 'phone' ? this.correctPhone : this.correctEmail;
    },
    get correctBindPhone() {
        return Boolean(normalizePhoneClient(this.bindPhoneInput || ''));
    },
    params: {
        name: '',
        surname: '',
        patronymic: '',
        email: '',
        phone: '',
        icon: '',
        get label(){
            return ((this.surname || '') + ' ' + (this.name || '') + ' ' + (this.patronymic || '')).trim() || this.email || this.phone;
        }
    },
    get uid() {
        if (this._resolvedRegUid)
            return Promise.resolve(this._resolvedRegUid);
        if (this.contactMode === 'phone') {
            const norm = normalizePhoneClient(this.params.phone || '');
            if (!norm)
                return Promise.resolve('');
            return crypto.subtle.digest('SHA-256', new TextEncoder().encode('tel:' + norm)).then(hashBuffer => {
                const hashArray = Array.from(new Uint8Array(hashBuffer));
                return hashArray.map(b => b.toString(16).padStart(2, '0')).join('').slice(0, 16).toUpperCase();
            });
        }
        return crypto.subtle.digest('SHA-256', new TextEncoder().encode(this.params.email || '')).then(hashBuffer => {
            const hashArray = Array.from(new Uint8Array(hashBuffer));
            const hashHex = hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
            const userId = hashHex.slice(0, 16);
            return userId.toUpperCase();
        })
    },
    reg: null,
    showCode: false,
    get workSecure() {
        return ODA.LocalStorage.create('work-secure');
    },
    async register_start(e) {
        if (this.isOtherUser)
            return false;
        this.params.uid = await this.uid;
        switch (this.state?.name) {
            case 'ok': {
                await WORK.showConfirm('Выйти из учётной записи?');
                await WORK.removeCurrentPushSubscription?.();
                await WORK.fetch("/", 'user_exit', {}, this.params);
                this.params.uid = undefined;
                WORK.uid = '';
                WORK.USER = undefined;
                WORK.credentials = this.workSecure.setItem('credentials', this.params);
                this.workSecure.setItem('KEY', null);
                this.workSecure.flush?.();

                location.reload();
            } break;
            case 'need-login': {
                await this.check(true);
            } break;
            case 'changed':
            case 'unregistered': {
                this.error = null;
                this._resolvedRegUid = '';
                try {
                    const registrationId = globalThis.crypto?.randomUUID?.() || WORK.genGUID?.() || (Date.now().toString(36) + Math.random().toString(36).slice(2));
                    const regPayload = {
                        ...this.params,
                        contactType: this.contactMode,
                        ...(this.contactMode === 'phone' ? { phone: normalizePhoneClient(this.params.phone || ''), email: '' } : { phone: '' }),
                        registrationId,
                        ...(this.pendingInviteToken ? { inviteToken: this.pendingInviteToken } : {}),
                    };
                    const res = await WORK.fetch("/", 'user_register_start', {}, regPayload);
                    this._registrationId = registrationId;
                    if (res && typeof res === 'object' && res.uid) {
                        this._resolvedRegUid = res.uid;
                        this.params.uid = res.uid;
                    }
                    if (res && typeof res === 'object' && res.autoCode) {
                        this.text = res.message || 'Идет процесс регистрации ключа безопасности...';
                        await this._onCode({ detail: { value: res.autoCode } });
                        break;
                    }
                    this.text = typeof res === 'string' ? res : (res?.message || '');
                    this.showCode = true;
                }
                catch (e) {
                    this.text = e.message;
                }
            } break;
        }
        return true;
    },
    async _onCode(e) {
        try {
            this.text = "Идет процесс регистрации ключа безопасности...";
            this.showCode = false;
            let code = await e.detail.value;
            const regQuery = { code, ...(this._registrationId ? { registrationId: this._registrationId } : {}) };

            // 1. Проверяем код и получаем challenge
            let options = await WORK.fetch("/", 'user_register_process', regQuery, this.params);
            if (options?.uid)
                this.params.uid = this._resolvedRegUid = options.uid;
            if (options?.email && !this.params.email)
                this.params.email = options.email;
            if (options?.phone && !this.params.phone)
                this.params.phone = options.phone;

            // 2. Создаем ключи
            const keyPair = await window.crypto.subtle.generateKey({
                name: "RSASSA-PKCS1-v1_5", // Для подписи
                modulusLength: 2048,
                publicExponent: new Uint8Array([1, 0, 1]),
                hash: "SHA-256"
            },
                true, // можно экспортировать
                ["sign", "verify"] // использование
            )
            let publicKey = await window.crypto.subtle.exportKey("spki", keyPair.publicKey);
            this.params.publicKey = WORK.arrayBufferToBase64(publicKey);
            this.workSecure.clientId ??= Date.now();
            this.params.time ??= this.workSecure.clientId;
            // 3. Подписываем challenge
            let signature = await crypto.subtle.sign({ name: "RSASSA-PKCS1-v1_5" }, keyPair.privateKey, new TextEncoder().encode(options.challenge));
            signature = WORK.arrayBufferToBase64(signature);
            const finishPayload = {
                signature,
                credentials: this.params,
                ...(this._registrationId ? { registrationId: this._registrationId } : {}),
                ...(this.pendingInviteToken ? { inviteToken: this.pendingInviteToken } : {}),
            };
            const resp = await WORK.fetch("/", 'user_register_finish', {}, finishPayload);
            this._registrationId = '';
            this._resolvedRegUid = '';
            if (this.pendingInviteToken) {
                try { sessionStorage.removeItem('work.pendingInviteToken'); } catch { /* ignore */ }
                this.pendingInviteToken = '';
                this.pendingInvite = null;
                try {
                    const u = new URL(window.location.href);
                    if (u.searchParams.has('invite')) {
                        u.searchParams.delete('invite');
                        history.replaceState(null, '', u.pathname + u.search + u.hash);
                    }
                } catch { /* ignore */ }
            }
            this.workSecure.setItem('credentials', this.params);
            let privateKey = await window.crypto.subtle.exportKey("pkcs8", keyPair.privateKey);
            privateKey = WORK.arrayBufferToBase64(privateKey);
            this.workSecure.setItem('KEY', privateKey);
            this.workSecure.flush?.();
            await this.check(true);
            this.credentials = this.params;
            if (this.params.phone)
                this.bindPhoneInput = this.params.phone;
            this.isLogin = undefined;
        }
        catch (e) {
            if (/неверный проверочный код/i.test(e?.message || ''))
                this.showCode = true;
            this.text = e.message;
        }
    },
    async switchAccount() {
        const msg = 'Текущие локальные данные и ключ входа на этом устройстве будут очищены для входа в другой аккаунт. Продолжить?';
        try {
            if (typeof WORK?.showConfirm === 'function')
                await WORK.showConfirm(msg);
            else if (!window.confirm(msg))
                return;
        }
        catch {
            return;
        }
        this.workSecure.setItem('credentials', null);
        this.workSecure.setItem('KEY', null);
        this.workSecure.flush?.();
        WORK._accountDisabled = false;
        WORK._disabledUid = '';
        WORK._loginError = null;
        WORK.uid = '';
        WORK.USER = undefined;
        this.credentials = null;
        this.error = null;
        this.text = '';
        this.showCode = false;
        this.showAppeal = false;
        this.appealSent = false;
        this.appealError = '';
        this._resolvedRegUid = '';
        this.params = { ...this.params, uid: undefined, email: '', phone: '', name: '', surname: '', patronymic: '', icon: '' };
        this.isLogin = undefined;
    },
    openAppealForm() {
        this.showAppeal = true;
        this.appealError = '';
    },
    async sendAppeal() {
        const msg = String(this.appealMessage || '').trim();
        if (!msg || this.appealBusy)
            return;
        this.appealBusy = true;
        this.appealError = '';
        try {
            const creds = this.workSecure.getItem('credentials');
            const rawKey = this.workSecure.getItem('KEY');
            const uid = creds?.uid;
            if (!uid || !rawKey)
                throw new Error('Локальный ключ подписи не найден');
            const challengeId = globalThis.crypto?.randomUUID?.() || (Date.now().toString(36) + Math.random().toString(36).slice(2));
            const challenge = await WORK.fetch('/', 'user_login_appeal_challenge', { uid, challengeId });
            const keyBytes = Uint8Array.from(atob(rawKey), c => c.charCodeAt(0));
            const privateKey = await crypto.subtle.importKey('pkcs8', keyBytes, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, true, ['sign']);
            const sigBuf = await crypto.subtle.sign({ name: 'RSASSA-PKCS1-v1_5' }, privateKey, new TextEncoder().encode(challenge));
            const signature = WORK.arrayBufferToBase64(sigBuf);
            const res = await WORK.fetch('/', 'user_appeal_disabled', {}, {
                uid,
                time: creds.time,
                challengeId,
                signature,
                message: msg,
            });
            this.appealSent = true;
            this.showAppeal = false;
            this.appealStatusText = res?.message || 'Обращение отправлено администратору.';
        }
        catch (err) {
            this.appealError = err?.message || String(err || 'Не удалось отправить обращение');
        }
        finally {
            this.appealBusy = false;
        }
    },
    async bindPhoneStart() {
        const norm = normalizePhoneClient(this.bindPhoneInput || '');
        if (!norm)
            return;
        this.bindPhoneError = false;
        this.bindPhoneText = 'Отправка кода…';
        try {
            const res = await WORK.fetch('/', 'user_bind_phone_start', {}, { phone: norm });
            this.showBindPhoneCode = true;
            this.bindPhoneText = res?.message || 'Введите код подтверждения';
        }
        catch (err) {
            this.bindPhoneError = true;
            this.bindPhoneText = err?.message || String(err || 'Ошибка отправки кода');
        }
    },
    async _onBindPhoneCode(e) {
        try {
            const code = await e.detail.value;
            const res = await WORK.fetch('/', 'user_bind_phone_finish', {}, { code });
            this.showBindPhoneCode = false;
            this.bindPhoneError = false;
            this.bindPhoneText = 'Телефон успешно подтверждён: ' + (res?.phone || this.bindPhoneInput);
            if (res?.phone) {
                this.params.phone = res.phone;
                this.bindPhoneInput = res.phone;
                const curCreds = this.workSecure.getItem('credentials');
                if (curCreds) {
                    curCreds.phone = res.phone;
                    this.workSecure.setItem('credentials', curCreds);
                    this.workSecure.flush?.();
                }
            }
        }
        catch (err) {
            this.bindPhoneError = true;
            this.bindPhoneText = err?.message || String(err || 'Неверный код');
            if (/неверный проверочный код/i.test(this.bindPhoneText))
                this.showBindPhoneCode = true;
            else
                this.showBindPhoneCode = false;
        }
    },
    async check(force = false) {
        this.isLoggingIn = true;
        this.error = null;
        this.text = 'Выполняется вход в систему…';
        try {
            const res = await WORK.login(force);
            this.error = null;
            this.text = res || '';
            return res;
        }
        catch (e) {
            this.error = e;
            this.text = e?.message || String(e || '');
            return null;
        }
        finally {
            this.isLoggingIn = Boolean(WORK._loginInProgress);
        }
    }
})

ODA({is: 'crop-image',
    template:/* html */`
        <style>
            :host {
                @apply --vertical;
                @apply --dark;
            }
            .frame {
                position: absolute;
                cursor: grab;
                border: {{frameBorder}}px solid var(--error-color);
                display: {{frameDisplay}};
                left: {{frameX}}px;
                top: {{frameY}}px;
                width: {{frameSize}}px;
                height: {{frameSize}}px;
            }{}
        </style>
        <video ~if="!cropMode" @loadedmetadata="_onloadedmetadata" style="width: 300px;"></video>
        <div ~if="cropMode && src" class="vertical">
            <div class="vertical" style="position: relative;">
                <img width="300" :src @load="_onload" @error="_onerror"/>
                <div class="frame" @pointerdown="_dragPointerDown"></div>
            </div>
            <div horizontal>
                <input flex type="range" id="size" name="size" :min="minFrameSize" :max="maxFrameSize" :value="frameSize" step="2" style="margin: 8px;" @input="_onInput"/>
            </div>
        </div>
    `,
    cropMode: false,
    src: '',
    frameDisplay: 'none',
    frameBorder: 2,
    frameX: 0,
    frameY: 0,
    frameSize: 0,
    minX: 0,
    minY: 0,
    minFrameSize: 32,
    maxFrameSize: 0,
    maxW: 0,
    maxH: 0,
    userStream: null,
    croppedBase64: '',
    videoTrack: null,
    imageCapture: null,
    get imageElement() {
        return this.$('img');
    },
    attached() {
        this.startTracking();
    },
    detached() {
        if (this.userStream)
            this.userStream.getTracks().forEach(track => track.stop());
    },
    startTracking() {
        navigator.mediaDevices.getUserMedia({ video: true })
            .then(async stream => {
                this.cropMode = false;
                this.userStream = stream;
                const track = stream.getVideoTracks()[0];
                this.async(() => {
                    this.$('video').srcObject = new MediaStream([track]);
                }, 100);
                this.videoTrack = track;
                this.imageCapture = new ImageCapture(track);
                this.src = '';
            })
            .catch(err => console.error('Ошибка камеры:', err))
    },
    stopTracking() {
        this.imageCapture.takePhoto()
            .then(async blob => {
                this.cropMode = true;
                this.src = await blobToBase64(blob);
            })
            .catch(err => console.error('Ошибка фото:', err))
            .finally(e => {
                this.userStream.getTracks().forEach(track => track.stop());
            });
    },
    _onloadedmetadata(e) {
        e.target.play();
    },
    _onload(e) {
        const imgEl = e.currentTarget;
        this.maxFrameSize = Math.min(imgEl.offsetWidth, imgEl.offsetHeight);

        this.frameSize = Math.floor(this.maxFrameSize * 0.9);
        this.frameX = Math.floor((imgEl.offsetWidth  - this.frameSize) / 2);
        this.frameY = Math.floor((imgEl.offsetHeight - this.frameSize) / 2);
        this.frameDisplay = 'block';

        this.maxW = imgEl.offsetWidth  - this.frameSize - this.frameBorder * 2;
        this.maxH = imgEl.offsetHeight - this.frameSize - this.frameBorder * 2;

        this.cropImage();
    },
    _onerror(e) {
        console.error('An error occurred while loading the image.', e);
    },
    _onInput(e) {
        const d = (this.frameSize - +e.currentTarget.value) / 2;
        if (!!d) {
            this.frameX += d;
            this.frameY += d;
            this.frameSize -= 2 * d;

            const imgEl = this.imageElement;
            this.maxW = imgEl.offsetWidth  - this.frameSize - this.frameBorder * 2;
            this.maxH = imgEl.offsetHeight - this.frameSize - this.frameBorder * 2;
            this.cropImage();
        }
    },
    _dragPointerDown(e) {
        e.preventDefault();

        let clientX = e.clientX;
        let clientY = e.clientY;

        const move = (e) => {
            e.preventDefault();
            const newX = this.frameX - (clientX - e.clientX);
            const newY = this.frameY - (clientY - e.clientY);

            if ((newX >= this.minX) && (newX <= this.maxW)) {
                this.frameX = newX;
                clientX = e.clientX;
            }
            if ((newY >= this.minY) && (newY <= this.maxH)) {
                this.frameY = newY;
                clientY = e.clientY;
            }
        }

        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', () => {
            this.cropImage();
            window.removeEventListener('pointermove', move, { once: true });
        }, { once: true });
    },
    cropImage() {
        const imgEl = this.imageElement;

        const naturalSize = Math.min(imgEl.naturalWidth, imgEl.naturalHeight);
        const koef = naturalSize / this.maxFrameSize;

        const canvas = document.createElement('canvas'); // Get the canvas element
        canvas.width = this.frameSize;
        canvas.height = this.frameSize;

        const ctx = canvas.getContext('2d');

        ctx.drawImage(
            imgEl,
            this.frameX * koef, this.frameY * koef, this.frameSize * koef, this.frameSize * koef, // Source clipping
            0, 0, this.frameSize, this.frameSize          // Destination placement
        );

        // Get the new Base64 data URL from the canvas
        this.croppedBase64 = canvas.toDataURL('image/png'); // Can specify 'image/jpeg' for smaller size
    }
})
function blobToBase64(blob) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = reject;
        reader.onload = () => {
            // Extract the Base64 part from the data URL (e.g., data:image/png;base64,...)
            const base64String = reader.result
            resolve(base64String);
        };
        // Reads the Blob and returns a data URL
        reader.readAsDataURL(blob);
    });
}
