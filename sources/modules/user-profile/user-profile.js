const emailRegex = /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/;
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
        input {
            border: 1px solid gray;
            padding: 8px;
            border-radius: 8px;
            font-size: large;
            width: 100%;
            box-sizing: border-box;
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
        .settings-card {
            gap: 10px;
            border: 1px solid var(--border-color, #cbd5e1);
            border-radius: 10px;
            padding: 12px 14px;
            background: var(--content-background, #fff);
            box-sizing: border-box;
        }
        .settings-title {
            font-weight: 600;
            font-size: 15px;
        }
        .settings-field {
            gap: 4px;
            font-size: 14px;
        }
        .settings-field select {
            border: 1px solid gray;
            padding: 8px;
            border-radius: 8px;
            font-size: 14px;
            width: 100%;
            box-sizing: border-box;
            background: inherit;
            color: inherit;
        }
        .settings-toggle {
            gap: 8px;
            align-items: center;
            font-size: 14px;
            cursor: pointer;
        }
        .settings-toggle input {
            width: 18px;
            height: 18px;
            margin: 0;
            flex-shrink: 0;
            cursor: pointer;
        }
        .settings-hint {
            font-size: 12px;
            color: #10b981;
        }
    </style>
    <div no-flex vertical class="profile-wrap">
        <div ~if="pendingInvite?.valid" style="padding:10px 12px;border-radius:8px;border:1px solid #10b981;background:rgba(16,185,129,0.1);font-size:small;line-height:1.4;text-align:center;">
            <b>Приглашение:</b> {{pendingInvite.pointLabel}} → <b>{{pendingInvite.placeLabel}}</b>
        </div>
        <div vertical style="gap: 16px; align-items: center;">
            <div class="photo" vertical style="padding: 16px; border-radius: 50%;">
                <oda-icon :icon="photoIcon" round @tap="!isOtherUser && loadPhoto()" style="border-radius: 50%; fill: white; color: white;" icon-size="180"></oda-icon>
            </div>
            <input id="name" :disabled="isOtherUser" placeholder="Имя" ::value="params.name" name="name">
            <input id="surname" :disabled="isOtherUser" placeholder="Фамилия" ::value="params.surname" name="surname">
            <input id="patronymic" :disabled="isOtherUser" placeholder="Отчество" ::value="params.patronymic" name="patronymic">
            <input id="email" :disabled="isOtherUser || isLogin || showCode" placeholder="Email" ::value="params.email" type="email" name="email" :error="!correctEmail" :success="correctEmail">
            <oda-otp-input ~if="!isOtherUser && showCode" center @complete="_onCode"></oda-otp-input>
            <button ~if="!isOtherUser && state.label && !showCode" center horizontal :disabled="!correctEmail" flex raised :class="state.class" @tap.stop.prevent="register_start" style="gap: 8px;align-items: center;">
                <span>{{state.label}}</span>
                <oda-icon ~if="state.icon" :icon="state.icon"></oda-icon>
            </button>
    </div>
        <div flex style="text-align: center;" ~html="state.legend"></div>
        <div flex style="text-align: center;" :error="!!error" @tap="fill_code">{{text}}</div>
        <div class="settings-card" vertical ~if="!isOtherUser && isLogin">
            <div class="settings-title">Личные настройки</div>
            <label class="settings-field" vertical>
                <span>Главная модель ИИ</span>
                <select :value="settingModel" @change="_onSettingModelChange($event)">
                    <option value="">По умолчанию системы</option>
                    <option ~for="m in chatModels" :value="m.path" :selected="m.path === settingModel">{{m.label}}</option>
                </select>
            </label>
            <label class="settings-toggle" horizontal>
                <input type="checkbox" :checked="settingChatSound" @change="_onSettingChatSoundChange($event)">
                <span>Звуковой щелчок по завершении ответа в открытом чате</span>
            </label>
            <div class="settings-hint" ~if="settingsStatus">{{settingsStatus}}</div>
        </div>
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
    chatModels: [],
    settingModel: '',
    settingChatSound: true,
    settingsStatus: '',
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
        const keyRejected = /user not registered|need publickey|login failed|challenge issued for another user/i.test(errMsg);
        if(!this.isRegistered || !this.hasKey || keyRejected)
            return {
                name: 'unregistered',
                label: 'Register KEY',
                legend: 'Для входа в систему необходимо зарегистрировать ключ безопасности. <p>Ключ будет создан на Вашем устройстве, и привязан к адресу электронной почты.',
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
        for(let key in this.params){
            if(this.credentials?.[key] !== this.params[key])
                return true;
        }
        return false;
    },

    attached() {
        this._syncFromItem(this.$item);
        this._loadPendingInvite();
        this._loadSettingsAndModels();
        this._onAuthState = () => {
            if (this.isOtherUser)
                return;
            this.isLoggingIn = Boolean(WORK._loginInProgress);
            if (WORK._loginError) {
                this.error = WORK._loginError;
                this.text = WORK._loginError?.message || String(WORK._loginError);
            }
            else if (this.isLogin) {
                this.error = null;
                this.text = '';
                this._loadSettingsAndModels();
            }
            this.isLogin = undefined;
            this.render?.();
        };
        this._onUserSettings = () => {
            if (this.isOtherUser)
                return;
            this._applyLocalUserSettings();
        };
        WORK.authEvents?.addEventListener?.('auth', this._onAuthState);
        WORK.authEvents?.addEventListener?.('login-state', this._onAuthState);
        WORK.authEvents?.addEventListener?.('user-settings', this._onUserSettings);
    },
    detached() {
        if (this._onAuthState) {
            WORK.authEvents?.removeEventListener?.('auth', this._onAuthState);
            WORK.authEvents?.removeEventListener?.('login-state', this._onAuthState);
        }
        if (this._onUserSettings) {
            WORK.authEvents?.removeEventListener?.('user-settings', this._onUserSettings);
        }
    },
    _applyLocalUserSettings() {
        const s = WORK.userSettings || this.$item?.DATA?.settings || {};
        this.settingModel = typeof s.aiModel === 'string' ? s.aiModel : '';
        this.settingChatSound = s.chatSound !== false;
    },
    async _loadSettingsAndModels() {
        if (this.isOtherUser || !this.isLogin)
            return;
        this._applyLocalUserSettings();
        try {
            if (typeof WORK.loadUserSettings === 'function') {
                await WORK.loadUserSettings();
                this._applyLocalUserSettings();
            }
            if (typeof WORK.fetch === 'function') {
                const list = await WORK.fetch('/', 'agent_chat_models').catch(() => []);
                if (Array.isArray(list))
                    this.chatModels = list;
            }
        }
        catch { /* ignore */ }
    },
    async _saveProfileSetting(patch) {
        this.settingsStatus = '';
        try {
            if (typeof WORK.saveUserSettings === 'function')
                await WORK.saveUserSettings(patch);
            if (patch && 'aiModel' in patch && patch.aiModel && typeof BroadcastChannel !== 'undefined') {
                try { new BroadcastChannel('work-user-ai-model').postMessage({ model: patch.aiModel }); } catch {}
            }
            this._applyLocalUserSettings();
            this.settingsStatus = 'Сохранено';
            clearTimeout(this._settingsTimer);
            this._settingsTimer = setTimeout(() => { this.settingsStatus = ''; }, 2000);
        }
        catch (err) {
            this.settingsStatus = err?.message || 'Ошибка сохранения';
        }
    },
    _onSettingModelChange(e) {
        const val = String(e?.target?.value || '');
        this.settingModel = val;
        if (!val && typeof localStorage !== 'undefined') {
            try {
                const uid = WORK.uid || this.$item?.id || 'default';
                localStorage.removeItem(`work.user.ai:${uid}:model`);
                localStorage.removeItem('work.user.ai:default:model');
            } catch {}
        }
        this._saveProfileSetting({ aiModel: val });
    },
    _onSettingChatSoundChange(e) {
        const checked = Boolean(e?.target?.checked);
        this.settingChatSound = checked;
        this._saveProfileSetting({ chatSound: checked });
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
                icon: item.icon || d.icon || '',
            };
            this.error = null;
            this.text = '';
            this.showCode = false;
            return;
        }
        this.credentials = this.workSecure.getItem('credentials');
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
                if (info.channel === 'email' && info.recipient && !this.params.email)
                    this.params.email = info.recipient;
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
    params: {
        name: '',
        surname: '',
        patronymic: '',
        email: '',
        icon: '',
        get label(){
            return ((this.surname || '') + ' ' + (this.name || '') + ' ' + (this.patronymic || '')).trim() || this.email;
        }
    },
    get uid() {
        return crypto.subtle.digest('SHA-256', new TextEncoder().encode(this.params.email)).then(hashBuffer => {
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
                try {
                    const registrationId = globalThis.crypto?.randomUUID?.() || WORK.genGUID?.() || (Date.now().toString(36) + Math.random().toString(36).slice(2));
                    const regPayload = { ...this.params, registrationId, ...(this.pendingInviteToken ? { inviteToken: this.pendingInviteToken } : {}) };
                    const res = await WORK.fetch("/", 'user_register_start', {}, regPayload);
                    this._registrationId = registrationId;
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
            this.isLogin = undefined;
        }
        catch (e) {
            if (/неверный проверочный код/i.test(e?.message || ''))
                this.showCode = true;
            this.text = e.message;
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
