/**
 * Подраздел админки хаба поддержки «Почта и SMS» (внутренняя форма WORK).
 * Настройки SMTP и СМС-провайдера хаба + тестовая отправка.
 * Секреты (пароль SMTP, ключ провайдера) сервер не возвращает — только признаки
 * passSet/keySet; пустой пароль/ключ при сохранении не затирает сохранённый секрет.
 */
export default {
    label: 'Почта и SMS',
    description: 'Настройки SMTP и СМС-провайдера хаба поддержки: тестовое письмо и тестовая СМС',
    icon: 'carbon:email',
    order: 20,
    roles: ['BOSS'],
    allowSave: false,
    allowExternal: false,
    component: {
        imports: 'oda//icon',
        template: /* html */`
            <style>
                :host {
                    @apply --vertical;
                    @apply --flex;
                    overflow: auto;
                    background: var(--content-background, #fff);
                    color: var(--content-color, #0f172a);
                    padding: 16px;
                    gap: 12px;
                    box-sizing: border-box;
                    font-family: system-ui, -apple-system, sans-serif;
                    font-size: 13px;
                }
                .bar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; justify-content: space-between; }
                .h { font-size: 14.5px; font-weight: 700; display: flex; align-items: center; gap: 8px; }
                .sections { display: flex; flex-direction: column; gap: 12px; }
                .section {
                    border: 1px solid var(--subtle-border, #e2e8f0);
                    border-radius: 12px;
                    background: var(--subtle-background, #f8fafc);
                    padding: 14px 16px;
                    display: flex;
                    flex-direction: column;
                    gap: 10px;
                }
                .fields { display: grid; grid-template-columns: 1fr; gap: 10px; }
                .field { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
                .muted { font-size: 12px; opacity: .72; }
                .inp, .sel {
                    padding: 6px 10px;
                    border-radius: 8px;
                    border: 1px solid var(--subtle-border, #cbd5e1);
                    background: var(--content-background, #fff);
                    color: inherit;
                    font: inherit;
                    font-size: 12.5px;
                    box-sizing: border-box;
                    width: 100%;
                }
                .check { display: flex; align-items: center; gap: 6px; }
                .btn {
                    border: 1px solid var(--subtle-border, #cbd5e1);
                    background: var(--content-background, #fff);
                    color: inherit;
                    border-radius: 8px;
                    padding: 6px 11px;
                    font: inherit;
                    font-size: 12.5px;
                    font-weight: 600;
                    cursor: pointer;
                }
                .btn.primary { background: var(--accent-color, #4f46e5); border-color: var(--accent-color, #4f46e5); color: #fff; }
                .btn:disabled { opacity: .55; cursor: default; }
                .actions { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
                .test-row {
                    display: flex; flex-wrap: wrap; gap: 8px; align-items: center;
                    border-top: 1px dashed var(--subtle-border, #e2e8f0);
                    padding-top: 10px;
                }
                .hint {
                    padding: 8px 11px;
                    border-radius: 8px;
                    background: #fef3c7;
                    color: #b45309;
                    font-size: 12.5px;
                }
                .msg-error { color: #dc2626; }
                .msg-ok { color: #16a34a; }
                @media (min-width: 900px) {
                    .sections { flex-direction: row; align-items: flex-start; }
                    .section { flex: 1 1 0; min-width: 0; }
                    .fields { grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); }
                }
            </style>

            <div class="bar">
                <div class="h"><oda-icon icon="carbon:email" :size="18"></oda-icon><span>Почта и SMS хаба поддержки</span></div>
                <button type="button" class="btn" :disabled="loading" @tap="load()">↻ Обновить</button>
            </div>

            <div ~if="error" class="msg-error">{{error}}</div>
            <div ~if="notice" class="msg-ok">{{notice}}</div>

            <div class="sections">
                <div class="section" id="smtpSection">
                    <div class="h"><oda-icon icon="carbon:email" :size="16"></oda-icon><span>Почта (SMTP)</span></div>
                    <div class="fields">
                        <div class="field">
                            <label class="muted" for="smtpHost">SMTP-сервер</label>
                            <input type="text" id="smtpHost" class="inp" ::value="smtp.host" placeholder="smtp.example.org">
                        </div>
                        <div class="field">
                            <label class="muted" for="smtpPort">Порт</label>
                            <input type="number" id="smtpPort" class="inp" min="1" max="65535" ::value="smtp.port" placeholder="465">
                        </div>
                        <div class="field">
                            <label class="muted" for="smtpUser">Логин</label>
                            <input type="text" id="smtpUser" class="inp" ::value="smtp.user" placeholder="user@example.org" autocomplete="off">
                        </div>
                        <div class="field">
                            <label class="muted" for="smtpPass">Пароль</label>
                            <input type="password" id="smtpPass" class="inp" ::value="smtp.pass" :placeholder="passSet ? 'не менять' : 'пароль SMTP'" autocomplete="new-password">
                        </div>
                    </div>
                    <label class="check"><input type="checkbox" id="smtpSecure" ::checked="smtp.secure"> TLS/SSL (secure)</label>
                    <div class="actions">
                        <button type="button" class="btn primary" :disabled="savingSmtp" @tap="saveSmtp()">Сохранить</button>
                        <span ~if="passSet" class="muted">Пароль сохранён</span>
                    </div>
                    <div class="test-row">
                        <input type="email" id="testEmailTo" class="inp" style="flex:1 1 200px;width:auto" ::value="testEmailTo" placeholder="Адрес для тестового письма" @keydown.enter="sendTestEmail()">
                        <button type="button" class="btn" :disabled="testingEmail" @tap="sendTestEmail()">Тестовое письмо</button>
                    </div>
                </div>

                <div class="section" id="smsSection">
                    <div class="h"><oda-icon icon="carbon:phone" :size="16"></oda-icon><span>SMS</span></div>
                    <div ~if="smsDisabled" class="hint">СМС-шлюз не настроен</div>
                    <div class="fields">
                        <div class="field">
                            <label class="muted" for="smsProvider">Провайдер</label>
                            <select id="smsProvider" class="sel" ::value="sms.provider" @change="onProviderChange()">
                                <option value="none">Не настроен</option>
                                <option value="smsru">SMS.ru</option>
                                <option value="smsc">SMSC.ru</option>
                                <option value="webhook">HTTP Webhook</option>
                                <option value="exolve">Exolve</option>
                            </select>
                        </div>
                        <div class="field">
                            <label class="muted" for="smsMode">Режим</label>
                            <select id="smsMode" class="sel" ::value="sms.mode" :disabled="smsDisabled">
                                <option value="sms">SMS</option>
                                <option ~if="flashcallAvailable" value="flashcall">Flash-call</option>
                            </select>
                        </div>
                        <div class="field">
                            <label class="muted" for="smsSender">Имя отправителя</label>
                            <input type="text" id="smsSender" class="inp" ::value="sms.sender" placeholder="ODANT">
                        </div>
                        <div class="field">
                            <label class="muted" for="smsKey">API-ключ</label>
                            <input type="password" id="smsKey" class="inp" ::value="sms.apiKey" :placeholder="keySet ? 'не менять' : 'ключ провайдера'" autocomplete="new-password">
                        </div>
                    </div>
                    <div class="actions">
                        <button type="button" class="btn primary" :disabled="savingSms" @tap="saveSms()">Сохранить</button>
                        <span ~if="keySet" class="muted">Ключ сохранён</span>
                    </div>
                    <div class="test-row">
                        <input type="tel" id="testSmsTo" class="inp" style="flex:1 1 200px;width:auto" ::value="testSmsTo" placeholder="+7 900 000-00-00" @keydown.enter="sendTestSms()">
                        <button type="button" class="btn" :disabled="testingSms || smsDisabled" @tap="sendTestSms()">Тестовая SMS</button>
                    </div>
                </div>
            </div>
        `,
        $item: { $def: null, set(n) { /* загрузка в attached() */ } },
        pluginSource: { $def: null, set(n) { /* значение кэширует Reactor.set */ } },
        smtp: { host: '', port: 465, secure: true, user: '', pass: '' },
        passSet: false,
        sms: { provider: 'none', mode: 'sms', sender: '', apiKey: '' },
        keySet: false,
        testEmailTo: '',
        testSmsTo: '',
        loading: false,
        savingSmtp: false,
        savingSms: false,
        testingEmail: false,
        testingSms: false,
        error: '',
        notice: '',
        /** Flash-call доступен только у SMS.ru и SMSC.ru. */
        get flashcallAvailable() {
            return ['smsru', 'smsc'].includes(this.sms?.provider);
        },
        get smsDisabled() {
            return (this.sms?.provider || 'none') === 'none';
        },
        attached() {
            this.load();
        },
        async load() {
            const api = this.pluginSource || this.$item;
            if (!api?.fetch || this.loading) return;
            this.loading = true;
            this.error = '';
            try {
                const res = await api.fetch('support_mail_settings_get');
                if (res?.ok === false)
                    throw new Error(res.error || 'Не удалось получить настройки почты и SMS');
                const smtp = res?.smtp || {};
                const sms = res?.sms || {};
                this.smtp = {
                    host: String(smtp.host || ''),
                    port: Number(smtp.port) || 465,
                    secure: smtp.secure !== false,
                    user: String(smtp.user || ''),
                    pass: '',
                };
                this.passSet = Boolean(smtp.passSet);
                this.sms = {
                    provider: String(sms.provider || 'none'),
                    mode: String(sms.mode || 'sms'),
                    sender: String(sms.sender || ''),
                    apiKey: '',
                };
                this.keySet = Boolean(sms.keySet);
            }
            catch (err) {
                this.error = String(err?.message || err);
            }
            finally {
                this.loading = false;
            }
        },
        async saveSmtp() {
            const api = this.pluginSource || this.$item;
            if (!api?.fetch || this.savingSmtp) return;
            this.savingSmtp = true;
            this.error = '';
            this.notice = '';
            try {
                const pass = String(this.smtp.pass || '');
                const payload = {
                    smtp: {
                        host: String(this.smtp.host || '').trim(),
                        port: Number(this.smtp.port) || 465,
                        secure: Boolean(this.smtp.secure),
                        user: String(this.smtp.user || '').trim(),
                        ...(pass ? { pass } : {}),
                    },
                };
                const res = await api.fetch('support_mail_settings_save', {}, JSON.stringify(payload));
                if (res?.ok === false)
                    throw new Error(res.error || 'Не удалось сохранить настройки SMTP');
                this.notice = 'Настройки SMTP сохранены.';
                await this.load();
            }
            catch (err) {
                this.error = String(err?.message || err);
            }
            finally {
                this.savingSmtp = false;
            }
        },
        async saveSms() {
            const api = this.pluginSource || this.$item;
            if (!api?.fetch || this.savingSms) return;
            this.savingSms = true;
            this.error = '';
            this.notice = '';
            try {
                const apiKey = String(this.sms.apiKey || '');
                const payload = {
                    sms: {
                        provider: String(this.sms.provider || 'none'),
                        mode: String(this.sms.mode || 'sms'),
                        sender: String(this.sms.sender || '').trim(),
                        ...(apiKey ? { apiKey } : {}),
                    },
                };
                const res = await api.fetch('support_mail_settings_save', {}, JSON.stringify(payload));
                if (res?.ok === false)
                    throw new Error(res.error || 'Не удалось сохранить настройки SMS');
                this.notice = 'Настройки SMS сохранены.';
                await this.load();
            }
            catch (err) {
                this.error = String(err?.message || err);
            }
            finally {
                this.savingSms = false;
            }
        },
        /** При смене провайдера без flash-call режим возвращается к обычной SMS. */
        onProviderChange() {
            if (!this.flashcallAvailable && this.sms.mode === 'flashcall')
                this.sms = { ...this.sms, mode: 'sms' };
        },
        async sendTestEmail() {
            const api = this.pluginSource || this.$item;
            const to = String(this.testEmailTo || '').trim();
            if (!api?.fetch || this.testingEmail) return;
            if (!to) {
                this.error = 'Укажите адрес для тестового письма.';
                return;
            }
            this.testingEmail = true;
            this.error = '';
            this.notice = '';
            try {
                const res = await api.fetch('support_test_email', {}, JSON.stringify({ to }));
                if (res?.ok === false)
                    throw new Error(res.error || 'Не удалось отправить тестовое письмо');
                this.notice = String(res?.message || `Тестовое письмо отправлено на ${to}.`);
            }
            catch (err) {
                this.error = String(err?.message || err);
            }
            finally {
                this.testingEmail = false;
            }
        },
        async sendTestSms() {
            const api = this.pluginSource || this.$item;
            const to = String(this.testSmsTo || '').trim();
            if (!api?.fetch || this.testingSms) return;
            if (!to) {
                this.error = 'Укажите номер для тестовой SMS.';
                return;
            }
            this.testingSms = true;
            this.error = '';
            this.notice = '';
            try {
                const res = await api.fetch('support_test_sms', {}, JSON.stringify({ to }));
                if (res?.ok === false)
                    throw new Error(res.error || 'Не удалось отправить тестовую SMS');
                this.notice = String(res?.message || `Тестовая SMS отправлена на ${to}.`);
            }
            catch (err) {
                this.error = String(err?.message || err);
            }
            finally {
                this.testingSms = false;
            }
        },
    },
};
