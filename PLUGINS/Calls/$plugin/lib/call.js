/**
 * WebRTC-звонки, конференции и потоковая запись видеообращений.
 *
 * Архитектура:
 *  - организатор (isMain) держит звезду PeerConnector'ов: каждый участник шлёт ему камеру/микрофон,
 *    он собирает общую картину конференции на canvas (VideoRenderer) и отправляет композит всем;
 *  - композит + смикшированный звук пишутся MediaRecorder и чанками уходят в точку звонка
 *    (call_stream_write); при завершении сервер превращает поток в файл и пишет ссылку в лог
 *    точки и в ЛК получателей (call_stream_close -> receivers);
 *  - сигналинг (offer/answer/trickle ICE/состояние медиа) идёт через call_signal в точке звонка;
 *  - у каждого участника на карточке — бар с кнопками (закрепить, «Видео-ссылка», исключить).
 */
const CALL_ASSET_BASE = new URL('.', import.meta.url);
const callContextPath = (ctx) => String(ctx?.short || ctx?.path || '');
const callSignalOn = (ctx, payload, receivers = []) => {
    const list = (Array.isArray(receivers) ? receivers : [receivers]).filter(Boolean);
    return WORK.fetch(callContextPath(ctx), 'call_signal', {}, JSON.stringify({ ...(payload || {}), receivers: list }));
};
const callWriteStreamOn = (ctx, data, params = {}) => {
    const send = (body) => WORK.fetch(callContextPath(ctx), 'call_stream_write', params, body);
    if (typeof Blob !== 'undefined' && data instanceof Blob)
        return data.arrayBuffer().then(send);
    return send(data);
};
const callCloseStreamOn = (ctx, params = {}) => WORK.fetch(callContextPath(ctx), 'call_stream_close', {}, JSON.stringify(params));

export class RTCCaller extends EventTarget {
    static CALL_SOUND_PATH = new URL('./call.mp3', CALL_ASSET_BASE).href;
    static AWAIT_SOUND_PATH = new URL('./await.mp3', CALL_ASSET_BASE).href;
    static current_call = null;
    static SETTINGS_KEY = 'RTCCaller.settings';
    static RING_TIMEOUT_MS = 60_000;
    static initialization = null;
    static offerWasSeen = false;
    static broadcastChannel;
    static currentAnswerDialog = null;
    static answerDialogResult = null;
    static currentAudioSource = null;
    static #audioCtx = null;
    static #audioBuffers = Object.create(null);
    static #audioStream;
    static #videoStream;
    static #screenStream;
    static #earlyIce = [];
    static _devicePrefs = { facingMode: 'user' };

    get settings() {
        const def = { audioEnabled: true, videoEnabled: true };
        try {
            const value = localStorage.getItem(RTCCaller.SETTINGS_KEY);
            if (!value) return def;
            return { ...def, ...JSON.parse(value) };
        }
        catch {
            return { ...def };
        }
    }
    set settings(settings) {
        try { localStorage.setItem(RTCCaller.SETTINGS_KEY, JSON.stringify(settings)); } catch { /* приватный режим */ }
        this.dispatchEvent(new Event('settings-changed'));
    }
    _updateSetting(key, value) {
        const settings = this.settings;
        settings[key] = Boolean(value);
        try { localStorage.setItem(RTCCaller.SETTINGS_KEY, JSON.stringify(settings)); } catch { /* ignore */ }
    }
    get audioEnabled() {
        return this.settings?.audioEnabled !== false && Boolean(RTCCaller.audioStream);
    }
    set audioEnabled(val) {
        this.setAudioEnabled(val).catch((err) => console.warn('[call] audioEnabled', err));
    }
    get videoEnabled() {
        return this.settings?.videoEnabled !== false && Boolean(RTCCaller.videoStream);
    }
    set videoEnabled(val) {
        this.setVideoEnabled(val).catch((err) => console.warn('[call] videoEnabled', err));
    }
    get isVideoActive() {
        return Boolean(RTCCaller.screenStream) || this.videoEnabled;
    }
    /** Что видят собеседники: организатор всегда транслирует композит конференции (даже с выключенной камерой). */
    get mediaVideoActive() {
        if (this.isMain && this.mode === 'call')
            return true;
        return this.isVideoActive;
    }
    get recdMode() {
        return this.mode === 'record';
    }
    get canRecordFallback() {
        return Boolean(this.isMain && !this.everConnected && this.mode !== 'record' && this.connectors.length === 0);
    }

    /**
     * @param {object} context Точка звонка (клиентский элемент)
     * @param {Array} users Участники-собеседники
     * @param {object} selfUser Свой пользователь
     * @param {boolean} isMain Организатор
     * @param {{ mode?: string, offline?: string[], offlineUserItems?: Array }} [opts]
     */
    constructor(context, users, selfUser, isMain = false, opts = {}) {
        super();
        this.isMain = Boolean(isMain);
        this.callContext = context;
        this.user = selfUser;
        this.selfUser = selfUser;
        this.mode = this.isMain && opts.mode === 'record' ? 'record' : 'call';
        this.connectors = [];
        this.users = Array.isArray(users) ? users : [];
        this.recipientCards = [];
        this.unreachedUids = [];
        this.departedPeers = [];
        this.pinnedKey = '';
        this.statusText = '';
        this.statusKind = 'info';
        this.everConnected = false;
        this.connected = false;
        this.timerStartedAt = 0;
        this._signalingReady = false;
        this._destroyed = false;
        this.callForm = null;
        this.recorder = null;
        this.connectedPromise = new Promise((resolve) => { this._resolveConnected = resolve; });
        this.on_beforeunload = (e) => {
            if (RTCCaller.current_call) e.preventDefault();
        };
        if (this.isMain) {
            this.mainUser = this.user;
            this.renderer = new VideoRenderer(this);
            this.audioMixer = new AudioMixer();
            this.renderer.start();
            for (const u of this.users) this._createConnector(u);
            this._rebuildRecipientCards(opts.offlineUserItems || []);
        }
        else {
            this.mainUser = this.users[0] || null;
            for (const u of this.users) this._createConnector(u);
        }
        // свой псевдо-коннектор для карточки «Вы»
        this.selfConnector = {
            isSelf: true,
            user: this.selfUser || this.user,
            offline: false,
            tracks: [],
            sendLink: true,
            get videoEnabled() { return Boolean(RTCCaller.current_call?.isVideoActive); },
            get audioEnabled() { return Boolean(RTCCaller.current_call?.audioEnabled); },
        };
    }

    _createConnector(user) {
        if (!user?.id) return null;
        const connector = new PeerConnector(user, this);
        this.connectors.push(connector);
        connector.addEventListener('changed', () => {
            if (this.isMain) this._wireRemoteAudio(connector);
            this._checkConnected();
            this.dispatchEvent(new Event('changed'));
        });
        if (this.isMain) {
            connector.sendVideoTrack(this.renderer?.videoTrack);
        }
        return connector;
    }

    _rebuildRecipientCards(items = []) {
        const existing = new Map(this.recipientCards.map(c => [c.user?.id, c]));
        const next = [];
        const seen = new Set();
        for (const user of items) {
            const id = user?.id;
            if (!id || id === WORK.uid || seen.has(id)) continue;
            seen.add(id);
            const prev = existing.get(id);
            const card = prev || {
                user,
                offline: true,
                _offlineRecipient: true,
                tracks: [],
                videoEnabled: false,
                audioEnabled: false,
                sendLink: true,
            };
            card.user = user;
            next.push(card);
        }
        this.recipientCards = next;
        this._syncForm();
        this.dispatchEvent(new Event('changed'));
    }

    _addRecipientByUser(user) {
        const id = user?.id;
        if (!id || id === WORK.uid) return;
        if (this.recipientCards.some(r => r.user?.id === id)) return;
        this.recipientCards.push({
            user,
            offline: true,
            _offlineRecipient: true,
            tracks: [],
            videoEnabled: false,
            audioEnabled: false,
            sendLink: true,
        });
    }

    /** Слушатели получают ссылку на запись: все участники/адресаты с включённым тогглом «Видео-ссылка». */
    getLinkReceivers() {
        const uids = [];
        const seen = new Set();
        const add = (u) => {
            const id = String(u?.id || u || '').trim();
            if (!id || id === WORK.uid || seen.has(id)) return;
            seen.add(id);
            uids.push(id);
        };
        for (const c of this.connectors) {
            if (c.sendLink !== false) add(c.user);
        }
        for (const d of this.departedPeers) {
            if (d.sendLink !== false) add(d.user);
        }
        for (const r of this.recipientCards) {
            if (r.sendLink !== false) add(r.user);
        }
        return uids;
    }
    _addDeparted(user) {
        const id = user?.id;
        if (!id || id === WORK.uid) return;
        if (this.departedPeers.some(d => d.user?.id === id)) return;
        this.departedPeers.push({ user, sendLink: true });
    }

    async signal(payload, targets = []) {
        if (!this.callContext) return;
        const list = (Array.isArray(targets) ? targets : [targets])
            .map(t => String(t?.id || t || '').trim())
            .filter(Boolean);
        if (!list.length) return;
        const contextPath = String(this.callContext.short || this.callContext.path || '');
        const body = { ...(payload || {}), context: contextPath, receivers: list };
        // Сигналинг из чужого ЛК не засоряет ленту владельца: служебные .call-строки пишем в свой ЛК
        // (как и прежний sendMessage), а сама запись звонка остаётся в точке звонка.
        let signalContext = this.callContext;
        try {
            if (signalContext?.DATA?.isUser && WORK?.uid && signalContext.id !== WORK.uid) {
                const own = WORK.USER || await WORK.get_$user?.(WORK.uid).catch(() => null);
                if (own) signalContext = own;
            }
        }
        catch { /* оставляем исходную точку */ }
        try {
            if (signalContext)
                await callSignalOn(signalContext, body, list);
        }
        catch (err) {
            console.warn('[call] signal', payload?.type, err?.message || err);
        }
    }

    notify(text, kind = 'info') {
        this.statusText = String(text || '');
        this.statusKind = kind;
        this.dispatchEvent(new Event('changed'));
    }

    // ---------- медиа ----------

    _ensureLocalAudio() {
        const track = RTCCaller.audioStream?.getAudioTracks?.()[0];
        if (!track) return;
        if (this.isMain) {
            this.audioMixer?.addTrack(track);
            for (const c of this.connectors) c.audioMixer.addTrack(track);
        }
        else {
            for (const c of this.connectors) c.audioMixer.addTrack(track);
        }
    }

    _wireRemoteAudio(connector) {
        if (!this.isMain) return;
        for (const track of connector.tracks || []) {
            if (track.kind !== 'audio') continue;
            this.audioMixer?.addTrack(track);
            for (const other of this.connectors) {
                if (other !== connector) other.audioMixer.addTrack(track);
            }
        }
    }

    _ensureLocalVideo() {
        if (this.isMain) {
            const track = this.renderer?.videoTrack;
            if (track) {
                for (const c of this.connectors) c.sendVideoTrack(track);
            }
            return;
        }
        const track = RTCCaller.screenStream?.getVideoTracks?.()[0]
            || RTCCaller.videoStream?.getVideoTracks?.()[0]
            || null;
        for (const c of this.connectors) c.sendVideoTrack(track);
    }

    async _requestMainMedia() {
        if (this.settings?.audioEnabled !== false || !RTCCaller.audioStream) {
            await RTCCaller.requestAudioStream({ silent: true });
        }
        RTCCaller.audioStream?.getAudioTracks?.().forEach(t => { t.enabled = this.settings?.audioEnabled !== false; });
        if (this.settings?.videoEnabled !== false || !RTCCaller.videoStream) {
            await RTCCaller.requestVideoStream({ silent: true });
        }
        RTCCaller.videoStream?.getVideoTracks?.().forEach(t => { t.enabled = this.settings?.videoEnabled !== false; });
    }

    async _requestCalleeMedia() {
        if (!RTCCaller.audioStream) await RTCCaller.requestAudioStream({ silent: true });
        RTCCaller.audioStream?.getAudioTracks?.().forEach(t => { t.enabled = this.settings?.audioEnabled !== false; });
        if (!RTCCaller.screenStream && !RTCCaller.videoStream && this.settings?.videoEnabled !== false)
            await RTCCaller.requestVideoStream({ silent: true });
        RTCCaller.videoStream?.getVideoTracks?.().forEach(t => { t.enabled = this.settings?.videoEnabled !== false; });
    }

    async setTracks() {
        if (this._destroyed) return;
        if (this.isMain) {
            await this._requestMainMedia();
            this._ensureLocalAudio();
            this._ensureLocalVideo();
        }
        else {
            await this._requestCalleeMedia();
            this._ensureLocalAudio();
            this._ensureLocalVideo();
        }
        if (!this._mediaWarned) {
            this._mediaWarned = true;
            try {
                if (this.settings?.audioEnabled !== false && !RTCCaller.audioStream)
                    ODA.toast?.('Микрофон недоступен — собеседники вас не услышат', { kind: 'error' });
                if (this.settings?.videoEnabled !== false && !RTCCaller.videoStream && !RTCCaller.screenStream)
                    ODA.toast?.('Камера недоступна — собеседники вас не увидят', { kind: 'error' });
            }
            catch { /* ignore */ }
        }
        this.sendMediaState();
        this.dispatchEvent(new Event('settings-changed'));
        this.dispatchEvent(new Event('changed'));
    }

    async setAudioEnabled(val) {
        const next = Boolean(val);
        this._updateSetting('audioEnabled', next);
        if (next && !RTCCaller.audioStream) {
            await RTCCaller.requestAudioStream({ silent: false });
        }
        if (next) {
            RTCCaller.audioStream?.getAudioTracks?.().forEach(t => { t.enabled = true; });
            if (RTCCaller.audioStream) this._ensureLocalAudio();
        }
        else {
            RTCCaller.audioStream?.getAudioTracks?.().forEach(t => { t.enabled = false; });
        }
        this.sendMediaState();
        this.dispatchEvent(new Event('settings-changed'));
        this.dispatchEvent(new Event('changed'));
    }
    async toggleAudio() {
        await this.setAudioEnabled(!this.audioEnabled);
    }

    async setVideoEnabled(val) {
        const next = Boolean(val);
        this._updateSetting('videoEnabled', next);
        if (next && !RTCCaller.videoStream) {
            await RTCCaller.requestVideoStream({ silent: false });
        }
        RTCCaller.videoStream?.getVideoTracks?.().forEach(t => { t.enabled = next; });
        this._ensureLocalVideo();
        this.sendMediaState();
        this.dispatchEvent(new Event('settings-changed'));
        this.dispatchEvent(new Event('changed'));
    }
    async toggleVideo() {
        if (RTCCaller.screenStream) return;
        await this.setVideoEnabled(!this.videoEnabled);
    }

    sendMediaState() {
        const targets = this.connectors.map(c => c.user?.id).filter(Boolean);
        if (!targets.length) return;
        this.signal({
            type: 'media-state',
            audio: Boolean(this.audioEnabled),
            video: Boolean(this.mediaVideoActive),
        }, targets);
    }

    async startScreenShare() {
        if (RTCCaller.screenStream) return true;
        const stream = await RTCCaller.requestScreenStream();
        if (!stream) {
            this.notify('Не удалось начать показ экрана', 'error');
            return false;
        }
        const [track] = stream.getVideoTracks();
        track?.addEventListener('ended', () => { this.stopScreenShare(); }, { once: true });
        this._loopbackScreenTrack(track, stream);
        this._ensureLocalVideo();
        this.sendMediaState();
        this.dispatchEvent(new Event('screen-canst-changed'));
        this.dispatchEvent(new Event('changed'));
        return true;
    }
    /** Локальный предпросмотр демонстрации экрана (трек не может быть в двух MediaStream без clone). */
    _loopbackScreenTrack(track, stream) {
        try {
            if (track && typeof track.clone === 'function') {
                const clone = track.clone();
                RTCCaller._screenPreview = new MediaStream([clone]);
            }
            else RTCCaller._screenPreview = stream;
        }
        catch { RTCCaller._screenPreview = stream; }
    }
    stopScreenShare() {
        const stream = RTCCaller.screenStream;
        if (!stream) return;
        stream.getTracks().forEach(t => { try { t.enabled = false; t.stop(); } catch { /* ignore */ } });
        RTCCaller._screenPreview = null;
        RTCCaller.screenStream = null;
        this._ensureLocalVideo();
        this.sendMediaState();
        this.dispatchEvent(new Event('screen-canst-changed'));
        this.dispatchEvent(new Event('changed'));
    }

    async switchCamera() {
        const { video } = await RTCCaller.listDevices();
        if (video.length > 1) {
            const currentId = RTCCaller.videoStream?.getVideoTracks?.()[0]?.getSettings?.().deviceId || '';
            const idx = video.findIndex(d => d.deviceId === currentId);
            const next = video[(idx + 1) % video.length];
            if (next?.deviceId) {
                await RTCCaller.replaceVideoStream({ deviceId: next.deviceId });
                return;
            }
        }
        const currentFacing = RTCCaller.videoStream?.getVideoTracks?.()[0]?.getSettings?.().facingMode || RTCCaller._devicePrefs.facingMode || 'user';
        const nextFacing = currentFacing === 'environment' ? 'user' : 'environment';
        RTCCaller._devicePrefs.facingMode = nextFacing;
        await RTCCaller.replaceVideoStream({ facingMode: nextFacing });
    }

    async switchMicrophone() {
        const { audio } = await RTCCaller.listDevices();
        if (audio.length <= 1) return;
        const currentId = RTCCaller.audioStream?.getAudioTracks?.()[0]?.getSettings?.().deviceId || '';
        const idx = audio.findIndex(d => d.deviceId === currentId);
        const next = audio[(idx + 1) % audio.length];
        if (next?.deviceId) await RTCCaller.replaceAudioStream(next.deviceId);
    }

    // ---------- подключение и запись ----------

    _checkConnected() {
        if (this.everConnected || this._destroyed) return;
        const live = this.connectors.find(c => c.pc?.connectionState === 'connected');
        if (!live) return;
        this.everConnected = true;
        this.connected = true;
        this.timerStartedAt ||= Date.now();
        RTCCaller.stopSound();
        if (this.isMain) {
            this.statusText = '';
            this.statusKind = 'info';
            this._startRecording();
        }
        try { this._resolveConnected?.(true); } catch { /* ignore */ }
        this.dispatchEvent(new Event('changed'));
    }

    _startRecording() {
        if (!this.isMain || this._destroyed) return;
        if (!this.recorder) this.recorder = new Recorder(this);
        this.recorder.start();
        this.dispatchEvent(new Event('changed'));
    }

    getRecordingStream() {
        const video = this.renderer?.videoTrack || null;
        const audio = this.audioMixer?.stream?.getAudioTracks?.()[0] || null;
        const tracks = [video, audio].filter(Boolean);
        return tracks.length ? new MediaStream(tracks) : null;
    }

    getRendererTiles() {
        const tiles = [];
        const self = this.selfUser || this.user || {};
        const selfTrack = this.isVideoActive
            ? (RTCCaller.screenStream?.getVideoTracks?.()[0] || (this.videoEnabled ? RTCCaller.videoStream?.getVideoTracks?.()[0] : null) || null)
            : null;
        tiles.push({
            key: 'self',
            label: self.label || self.DATA?.label || 'Вы',
            isSelf: true,
            track: selfTrack,
            micOn: Boolean(this.audioEnabled),
        });
        for (const c of this.connectors) {
            if (!c?.user) continue;
            const vTrack = (c.tracks || []).find(t => t.kind === 'video') || null;
            tiles.push({
                key: 'user:' + c.user.id,
                label: c.user.label || c.user.DATA?.label || c.user.id,
                isSelf: false,
                track: c.videoEnabled !== false ? vTrack : null,
                micOn: c.audioEnabled !== false,
            });
        }
        return tiles;
    }

    togglePin(connector) {
        const key = RTCCaller.connectorKey(connector);
        if (!key) return;
        // закрепляем только живую плитку (себя или участника)
        if (!connector?.isSelf && !connector?.pc) return;
        this.pinnedKey = this.pinnedKey === key ? '' : key;
        this.dispatchEvent(new Event('changed'));
    }

    static connectorKey(connector) {
        if (!connector) return '';
        if (connector.isSelf) return 'self';
        return connector.user?.id ? 'user:' + connector.user.id : '';
    }

    kickParticipant(uid) {
        const id = String(uid || '');
        if (!id) return;
        const connector = this.connectors.find(c => c.user?.id === id);
        if (!connector) return;
        // исключённый не получает ссылку на запись
        connector.sendLink = false;
        this.signal({ type: 'end_call', reason: 'kicked' }, [id]);
        this.removeConnector(id);
        this.notify('Участник исключён из звонка', 'info');
    }

    removeRecipient(card) {
        if (!card) return;
        const target = this.recipientCards.find(r => r === card || (card?.user?.id && r.user?.id === card.user.id));
        if (!target) return;
        const idx = this.recipientCards.indexOf(target);
        if (idx === -1) return;
        target.sendLink = false;
        this.recipientCards.splice(idx, 1);
        if (this.pinnedKey === RTCCaller.connectorKey(target)) this.pinnedKey = '';
        this._syncForm();
        this.dispatchEvent(new Event('changed'));
    }

    /** Переход из несостоявшегося звонка в запись видеообращения (в том же окне). */
    switchToRecord() {
        if (!this.isMain || this.mode === 'record' || this._destroyed) return;
        this.mode = 'record';
        for (const c of [...this.connectors]) {
            const uid = c.user?.id;
            if (!uid) continue;
            this._addRecipientByUser(c.user);
            this.signal({ type: 'cancel' }, [uid]);
            this.removeConnector(uid);
        }
        this.unreachedUids = [];
        for (const card of this.recipientCards) {
            if (card.sendLink === undefined) card.sendLink = true;
        }
        this.timerStartedAt ||= Date.now();
        this.connected = true;
        this.notify('Идёт запись видеообращения', 'info');
        this._startRecording();
        this._syncForm();
        this.dispatchEvent(new Event('changed'));
    }

    removeConnector(uid) {
        const idx = this.connectors.findIndex(c => c.user?.id === uid);
        if (idx === -1) return null;
        const [connector] = this.connectors.splice(idx, 1);
        const audioIds = (connector.tracks || []).filter(t => t.kind === 'audio').map(t => t.id);
        for (const id of audioIds) {
            this.audioMixer?.removeTrack(id);
            for (const other of this.connectors) other.audioMixer?.removeTrack(id);
        }
        try { connector.pc?.getTransceivers?.().forEach(tr => { try { tr.stop?.(); } catch { /* ignore */ } }); } catch { /* ignore */ }
        try { connector.pc?.close?.(); } catch { /* ignore */ }
        try { connector.audioMixer?.stop?.(); } catch { /* ignore */ }
        connector.dispatchEvent?.(new Event('connectionstatechange'));
        if (this.pinnedKey === RTCCaller.connectorKey(connector)) this.pinnedKey = '';
        this._syncForm();
        this.dispatchEvent(new Event('changed'));
        return connector;
    }

    getConnector(uid) {
        return this.connectors.find(c => c.user?.id === uid) || null;
    }

    _onPeerLeft(connector, reason = 'cancel') {
        if (this._destroyed || !connector) return;
        if (!this.isMain) {
            if (!this.connectors.length) this.destroy();
            return;
        }
        if (this.everConnected) {
            // участник вышел/повесил трубку: если тоггл «Видео-ссылка» включён — ссылка на запись ему достанется
            if (connector.sendLink !== false) this._addDeparted(connector.user);
            if (!this.connectors.length) this.destroy();
            return;
        }
        this._addRecipientByUser(connector.user);
        if (!this.connectors.length) {
            const label = connector.user?.label || connector.user?.DATA?.label || connector.user?.id || '';
            this.notify(
                reason === 'busy' ? `Занято: ${label}` : (reason === 'timeout' ? `Нет ответа: ${label}` : `Звонок отклонён: ${label}`),
                'info'
            );
        }
        this._syncForm();
    }

    _onRecordingFinalized() {
        this.dispatchEvent(new Event('changed'));
    }

    // ---------- отображение ----------

    async showCallForm() {
        if (this.callForm?.isConnected) {
            this._syncForm();
            return this.callForm;
        }
        const hostWork = WORK.top?.WORK || WORK;
        if (!this.callForm) {
            const form = ODA.createElement('call-form');
            form.style.width = '100%';
            form.style.height = '100%';
            const mounted = hostWork?.ui?.setOverlay?.('calls', form);
            if (mounted) {
                this.callForm = form;
                hostWork.ui.setExplorerAction?.('calls.return', {
                    icon: 'eva:o-phone-call-outline',
                    title: 'Вернуться к звонку',
                    rainbow: true,
                    order: 1,
                    click: () => {
                        const cur = RTCCaller.current_call || this;
                        cur?.showCallForm?.();
                    },
                });
            }
            else {
                if (this._fallbackDialog)
                    return this.callForm;
                const dialog = ODA.createElement('dialog');
                dialog.style.cssText = 'padding:0;margin:0;border:none;outline:none;width:100%;height:100%;max-width:100%;max-height:100%;min-width:100%;min-height:100%;background:transparent;';
                WORK.top.document.body.appendChild(dialog);
                this._fallbackDialog = dialog;
                dialog.appendChild(form);
                dialog.oncancel = async (e) => {
                    e.preventDefault();
                    if (RTCCaller.current_call?.isMain) await RTCCaller.endCall();
                    else await RTCCaller.hang();
                    try { dialog.close(); } catch { /* ignore */ }
                };
                dialog.onclose = () => {
                    if (this.callForm === form) this.callForm = null;
                    dialog.remove();
                    this._fallbackDialog = null;
                };
                dialog.showModal();
                this.callForm = form;
            }
        }
        this._syncForm();
        return this.callForm;
    }

    _syncForm() {
        const form = this.callForm;
        if (!form) return;
        try {
            form.connectors = [...this.connectors];
            form.offlineConnectors = [...this.recipientCards];
            form.recdMode = this.mode === 'record';
            form.connected = Boolean(this.everConnected || this.mode === 'record');
            form.pinKey = this.pinnedKey || '';
            form.syncTick = (form.syncTick || 0) + 1;
            form.render?.();
            form._syncScreen?.();
            form.async?.(() => form._syncScreen?.(), 20);
        }
        catch (err) { console.warn('[call] syncForm', err?.message || err); }
    }

    // ---------- жизненный цикл ----------

    static _cachedIceServers = null;
    static _cachedIceAt = 0;
    static _cachedIcePath = '';

    static async resolveIceServers(targetPath = '/', force = false) {
        if (Array.isArray(globalThis.WORK_ICE_SERVERS) && globalThis.WORK_ICE_SERVERS.length)
            return globalThis.WORK_ICE_SERVERS;
        const cleanPath = String(targetPath || '/').trim() || '/';
        const now = Date.now();
        if (!force && this._cachedIcePath === cleanPath && Array.isArray(this._cachedIceServers) && this._cachedIceServers.length && (now - this._cachedIceAt) < 5 * 60_000)
            return this._cachedIceServers;
        try {
            if (typeof globalThis.WORK?.fetch === 'function') {
                const res = await globalThis.WORK.fetch(cleanPath, 'call_ice_servers');
                if (Array.isArray(res?.iceServers) && res.iceServers.length) {
                    this._cachedIceServers = res.iceServers;
                    this._cachedIceAt = now;
                    this._cachedIcePath = cleanPath;
                    return res.iceServers;
                }
            }
        }
        catch { /* используем резервный STUN */ }
        return [{ urls: 'stun:stun.sipnet.ru:3478' }];
    }

    static async initCall(call_info, isMain = false) {
        if (this.initialization) return this.initialization;
        this.initialization = (async () => {
            try {
                let callContext = await WORK.get_item(call_info.context);
                if (!callContext) {
                    const ctxPath = String(call_info.context || '/');
                    callContext = {
                        id: ctxPath.split('/').filter(Boolean).pop() || 'call',
                        short: ctxPath,
                        path: ctxPath,
                        label: ctxPath,
                        DATA: { label: ctxPath },
                        fetch(method, params = {}, post_data) { return WORK.fetch(ctxPath, method, params, post_data); },
                    };
                }
                const receivers = [...(call_info.receivers || [])];
                if (!isMain && call_info.user) receivers.unshift(call_info.user);
                const users = (await Promise.all(receivers.map(uid => WORK.get_$user(uid).catch(() => null)))).filter(Boolean);
                let selfUser = null;
                const selfIdx = users.findIndex(u => u?.id === WORK.uid);
                if (selfIdx > -1) selfUser = users.splice(selfIdx, 1)[0];
                else selfUser = await WORK.get_$user(WORK.uid).catch(() => null);
                if (!selfUser) selfUser = WORK.USER || { id: WORK.uid, label: 'Вы', DATA: { label: 'Вы' } };
                const offline = isMain
                    ? [...new Set((call_info.offline || []).map(x => typeof x === 'string' ? x : x?.id).filter(id => id && id !== WORK.uid))]
                    : [];
                const offlineUserItems = [];
                for (const id of offline) {
                    const u = await WORK.get_$user(id).catch(() => null);
                    offlineUserItems.push(u || { id, label: id, DATA: { label: id, isUser: true } });
                }
                await this.resolveIceServers(callContext?.short || callContext?.path || '/');
                const caller = new RTCCaller(callContext, users, selfUser, isMain, {
                    mode: call_info.mode,
                    offline,
                    offlineUserItems,
                });
                this.current_call = caller;
                WORK.top.addEventListener('beforeunload', caller.on_beforeunload);
                WORK.top.addEventListener('unload', RTCCaller.on_unload);
                return caller;
            }
            catch (err) {
                console.warn('[call] init', err);
                this.initialization = null;
                throw err;
            }
        })();
        return this.initialization;
    }

    static async startCall(context, receivers = [], opts = {}) {
        if (!context) return null;
        if (this.current_call) {
            try { await this.endCall(); } catch { /* ignore */ }
        }
        const online = [...new Set((Array.isArray(receivers) ? receivers : [receivers]).map(r => typeof r === 'string' ? r : r?.id).filter(id => id && id !== WORK.uid))];
        const offline = [...new Set((Array.isArray(opts.offline) ? opts.offline : []).map(r => typeof r === 'string' ? r : r?.id).filter(id => id && id !== WORK.uid))];
        if (!online.length) {
            return this.startRecord(context, offline);
        }
        const caller = await this.initCall({ user: WORK.uid, context: context.short || context.path, receivers: online, offline }, true);
        await caller.setTracks();
        caller.sendOffers();
        this.playSound(this.AWAIT_SOUND_PATH, true);
        await caller.showCallForm();
        return caller;
    }

    static async startRecord(context, recipients = []) {
        if (!context) return null;
        if (this.current_call) {
            try { await this.endCall(); } catch { /* ignore */ }
        }
        const uids = [...new Set((Array.isArray(recipients) ? recipients : [recipients]).map(r => typeof r === 'string' ? r : r?.id).filter(id => id && id !== WORK.uid))];
        const caller = await this.initCall({ user: WORK.uid, context: context.short || context.path, receivers: [], offline: uids, mode: 'record' }, true);
        caller.mode = 'record';
        await caller.setTracks();
        caller.timerStartedAt = Date.now();
        await caller.showCallForm();
        caller._startRecording();
        caller.notify('Идёт запись видеообращения', 'info');
        return caller;
    }

    static async endCall() {
        const call = this.current_call;
        if (!call) return;
        const liveTargets = call.connectors.map(c => c.user?.id).filter(Boolean);
        if (liveTargets.length) {
            await call.signal({ type: 'end_call', context: call.callContext?.short || '' }, liveTargets);
        }
        call.destroy();
    }

    static async hang() {
        const call = this.current_call;
        if (!call) return;
        const liveTargets = call.connectors.map(c => c.user?.id).filter(Boolean);
        if (liveTargets.length) {
            await call.signal({ type: 'hang', context: call.callContext?.short || '' }, liveTargets);
        }
        call.destroy();
    }

    async sendOffers() {
        const targets = this.connectors.map(async (connector) => {
            try {
                const offer = await connector.createOffer();
                await this.signal({
                    type: 'offer',
                    offer,
                    media: { audio: Boolean(this.audioEnabled), video: Boolean(this.mediaVideoActive) },
                }, [connector.user?.id]);
                connector.markSignalingReady();
            }
            catch (err) {
                console.warn('[call] offer', err?.message || err);
                this.notify('Не удалось инициировать звонок', 'error');
            }
        });
        await Promise.all(targets);
    }

    async sendAnswer(uid) {
        const connector = this.getConnector(uid);
        if (!connector) return;
        const answer = await connector.createAnswer();
        await this.signal({
            type: 'answer',
            answer,
            media: { audio: Boolean(this.audioEnabled), video: Boolean(this.mediaVideoActive) },
        }, [uid]);
        connector.markSignalingReady();
    }

    destroy() {
        if (this._destroyed) return;
        this._destroyed = true;
        RTCCaller.stopSound();
        WORK.top.removeEventListener('beforeunload', this.on_beforeunload);
        WORK.top.removeEventListener('unload', RTCCaller.on_unload);
        const receiversSnapshot = this.getLinkReceivers();
        const recorder = this.recorder;
        this.recorder = null;
        try { recorder?.stop?.(receiversSnapshot); } catch (err) { console.warn('[call] recorder stop', err?.message || err); }
        this.renderer?.stop?.();
        this.renderer = null;
        this.audioMixer?.stop?.();
        this.audioMixer = null;
        this.dispatchEvent(new Event('destroy'));
        try { this._resolveConnected?.(false); } catch { /* ignore */ }
        for (const c of [...this.connectors]) {
            try { c.pc?.close?.(); } catch { /* ignore */ }
            try { c.audioMixer?.stop?.(); } catch { /* ignore */ }
        }
        this.connectors = [];
        if (this.callForm) {
            try {
                this.callForm.recdMode = false;
                this.callForm.connected = false;
            } catch { /* ignore */ }
        }
        const hostWork = WORK.top?.WORK || WORK;
        if (hostWork?.ui?.clearOverlay) {
            hostWork.ui.clearOverlay('calls');
            hostWork.ui.clearExplorerAction?.('calls.return');
            this.callForm = null;
        }
        else if (this.callForm?.domParent?.close) {
            try { this.callForm.domParent.close(); } catch { /* ignore */ }
            this.callForm = null;
        }
        else if (this.callForm?.remove) {
            this.callForm.remove();
            this.callForm = null;
        }
        RTCCaller.#stopAllStreams();
        RTCCaller._earlyIce = [];
        RTCCaller.initialization = undefined;
        if (RTCCaller.current_call === this) RTCCaller.current_call = undefined;
    }

    // ---------- статические обработчики сигналинга ----------

    static on_beforeunload(e) {
        if (RTCCaller.current_call) e.preventDefault();
    }
    static on_unload() {
        if (RTCCaller.current_call) {
            try { RTCCaller.current_call.destroy(); } catch { /* ignore */ }
        }
    }

    static async busy(message) {
        const callerUid = String(message?.user || '').trim();
        const contextPath = String(message?.context || '').trim();
        if (!callerUid || !contextPath) return;
        await this.sendSignalByUid(contextPath, { type: 'busy' }, [callerUid]);
    }

    static async sendSignalByUid(contextPath, payload, uids = []) {
        const list = (Array.isArray(uids) ? uids : [uids]).map(String).filter(Boolean);
        if (!list.length) return;
        let ctx = null;
        try { ctx = await WORK.get_item(contextPath); } catch { ctx = null; }
        if (!ctx) {
            try { ctx = WORK.USER || await WORK.get_$user(WORK.uid); } catch { ctx = null; }
        }
        if (!ctx) return;
        try {
            await callSignalOn(ctx, { ...(payload || {}), context: contextPath, receivers: list }, list);
        }
        catch (err) { console.warn('[call] signal', err?.message || err); }
    }

    static async onmessage(message) {
        if (!message || typeof message !== 'object') return;
        try { await this.initialization?.catch?.(() => {}); } catch { /* ignore */ }
        const cur = RTCCaller.current_call;
        const msgContext = String(message.context || '');
        if (cur && String(cur.callContext?.short || cur.callContext?.path || '') !== msgContext) {
            if (message.type === 'offer') await this.busy(message);
            return;
        }
        try {
            switch (message.type) {
                case 'offer': await this.on_offer(message); break;
                case 'answer': await this.on_answer(message); break;
                case 'ice-candidate': this.on_ice(message); break;
                case 'renegotiate-offer': await this.on_renegotiate_offer(message); break;
                case 'renegotiate-answer': await this.on_renegotiate_answer(message); break;
                case 'media-state': this.on_media_state(message); break;
                case 'timeout':
                case 'hang':
                case 'busy':
                case 'cancel': this.on_cancel(message); break;
                case 'end_call': await this.on_end_call(message); break;
                default: break;
            }
        }
        catch (err) {
            console.warn('[call] onmessage', message.type, err?.message || err);
        }
    }

    static on_ice(message) {
        const candidates = message.candidates || (message.candidate ? [message.candidate] : []);
        if (!Array.isArray(candidates) || !candidates.length) return;
        const uid = String(message.user || '');
        const cur = RTCCaller.current_call;
        if (cur && String(cur.callContext?.short || cur.callContext?.path || '') === String(message.context || '')) {
            const connector = cur.getConnector(uid);
            if (connector) {
                connector.addRemoteCandidates(candidates);
                return;
            }
        }
        // кандидаты могут прийти раньше offer/answer — придержим и применим при создании коннектора
        const now = Date.now();
        RTCCaller._earlyIce = RTCCaller._earlyIce.filter(e => now - e.ts < 60_000);
        RTCCaller._earlyIce.push({ context: String(message.context || ''), user: uid, candidates, ts: now });
    }

    static _flushEarlyIce(call, uid) {
        if (!call || !uid) return;
        const ctxPath = String(call.callContext?.short || call.callContext?.path || '');
        const connector = call.getConnector(uid);
        if (!connector) return;
        const rest = [];
        for (const entry of RTCCaller._earlyIce) {
            if (entry.context === ctxPath && entry.user === uid) connector.addRemoteCandidates(entry.candidates);
            else rest.push(entry);
        }
        RTCCaller._earlyIce = rest;
    }

    static on_media_state(message) {
        const cur = RTCCaller.current_call;
        if (!cur) return;
        const connector = cur.getConnector(String(message.user || ''));
        if (!connector) return;
        connector.applyMediaState(message.audio, message.video);
        cur.dispatchEvent(new Event('changed'));
    }

    static async on_offer(message) {
        if (!message.offer || !message.user) return;
        const callerUid = String(message.user);
        const contextPath = String(message.context || '');
        if (RTCCaller.current_call) {
            const cur = RTCCaller.current_call;
            // уже отвечаем/поговорили с этим же звонком — дубль offer игнорируем
            if (cur.getConnector(callerUid)?.pc?.remoteDescription) return;
            await this.busy(message);
            return;
        }
        let type = message.silent ? 'answer' : 'cancel';
        if (!message.silent) {
            this.playSound(this.CALL_SOUND_PATH, true);
            type = await this.showAnswerDialog(message);
            this.stopSound();
        }
        if (type === 'timeout' || type === 'cancel') {
            await this.sendSignalByUid(contextPath, { type: type === 'timeout' ? 'timeout' : 'cancel' }, [callerUid]);
            return;
        }
        if (type !== 'answer') return;
        let caller;
        try {
            caller = await this.initCall({ context: contextPath, user: callerUid, receivers: [] }, false);
        }
        catch (err) {
            console.warn('[call] init callee', err);
            return;
        }
        const connector = caller.getConnector(callerUid);
        if (!connector) return;
        await connector.setRemote(message.offer);
        if (message.media)
            connector.applyMediaState(message.media.audio, message.media.video);
        RTCCaller._flushEarlyIce(caller, callerUid);
        await caller.setTracks();
        await caller.sendAnswer(callerUid);
        await caller.showCallForm();
    }

    static async on_answer(message) {
        const cur = RTCCaller.current_call;
        if (!cur || !message.answer) return;
        const connector = cur.getConnector(String(message.user || ''));
        if (!connector) return;
        if (connector.pc.remoteDescription) return; // ответ из второй вкладки/устройства — игнорируем
        await connector.setRemote(message.answer);
        if (message.media)
            connector.applyMediaState(message.media.audio, message.media.video);
        RTCCaller._flushEarlyIce(cur, String(message.user || ''));
        cur._checkConnected();
        cur.dispatchEvent(new Event('changed'));
    }

    static async on_renegotiate_offer(message) {
        const cur = RTCCaller.current_call;
        if (!cur) return;
        const connector = cur.getConnector(String(message.user || ''));
        if (!connector) return;
        await connector.onRenegotiateOffer(message.offer);
    }
    static async on_renegotiate_answer(message) {
        const cur = RTCCaller.current_call;
        if (!cur) return;
        const connector = cur.getConnector(String(message.user || ''));
        if (!connector) return;
        await connector.onRenegotiateAnswer(message.answer);
    }

    static on_cancel(message) {
        const cur = RTCCaller.current_call;
        if (!cur) {
            if (this.currentAnswerDialog?.domParent)
                try { this.currentAnswerDialog.domParent.close('end_call'); } catch { /* ignore */ }
            return;
        }
        const uid = String(message.user || '');
        const connector = cur.getConnector(uid);
        if (!connector) return;
        const removed = cur.removeConnector(uid);
        cur._onPeerLeft(removed || connector, message.type || 'cancel');
    }

    static async on_end_call(message) {
        const cur = RTCCaller.current_call;
        if (!cur) {
            if (this.currentAnswerDialog?.domParent)
                try { this.currentAnswerDialog.domParent.close('end_call'); } catch { /* ignore */ }
            return;
        }
        cur.destroy();
    }

    static async showAnswerDialog(message) {
        return this.answerDialogResult ??= new Promise(async (resolve) => {
            const dialog = this.currentAnswerDialog = ODA.createElement('oda-call-answer');
            try { dialog.user = await WORK.get_$user(message.user); } catch { dialog.user = null; }
            let result = 'cancel';
            try {
                result = await WORK.showDialog(dialog, {
                    iconSize: 48,
                    style: 'border-radius: 32px;',
                    OK: { icon: 'communication:call', result: 'answer', round: true, style: 'margin: 16px;', success: true },
                    CANCEL: { icon: 'communication:call-end', error: true, round: true, style: 'margin: 16px;' },
                });
            }
            catch {
                result = 'cancel';
            }
            this.currentAnswerDialog = null;
            this.answerDialogResult = null;
            try {
                this.broadcastChannel?.postMessage({ type: 'call-handled' });
            }
            catch { /* ignore */ }
            resolve(result || 'cancel');
        });
    }

    // ---------- медиа-устройства и звук ----------

    static get audioStream() {
        return this.#audioStream;
    }
    static set audioStream(val) {
        this.#audioStream = val;
    }
    static get videoStream() {
        return this.#videoStream;
    }
    static set videoStream(val) {
        this.#videoStream = val;
    }
    static get screenStream() {
        return this.#screenStream;
    }
    static set screenStream(val) {
        this.#screenStream = val;
        this.current_call?.dispatchEvent(new Event('screen-canst-changed'));
        this.current_call?.dispatchEvent(new Event('changed'));
    }
    static _notifyMediaError(text) {
        try { ODA.toast?.(text, { kind: 'error' }); } catch { /* ignore */ }
    }
    static async requestAudioStream(opts = {}) {
        const cur = this.#audioStream;
        if (cur?.getAudioTracks?.().some(t => t.readyState === 'live'))
            return cur;
        this.#audioStream = undefined;
        if (!navigator.mediaDevices?.getUserMedia) {
            this._notifyMediaError('Микрофон недоступен в этом браузере');
            return undefined;
        }
        try {
            this.#audioStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
            return this.#audioStream;
        }
        catch (err) {
            console.warn('[call] microphone', err);
            if (!opts.silent) this._notifyMediaError('Микрофон недоступен — собеседники вас не услышат');
            return undefined;
        }
    }
    static async requestVideoStream(opts = {}) {
        const cur = this.#videoStream;
        if (cur?.getVideoTracks?.().some(t => t.readyState === 'live'))
            return cur;
        this.#videoStream = undefined;
        if (!navigator.mediaDevices?.getUserMedia) {
            this._notifyMediaError('Камера недоступна в этом браузере');
            return undefined;
        }
        try {
            const constraints = { video: true, audio: false };
            if (opts.deviceId) constraints.video = { deviceId: { exact: opts.deviceId } };
            else if (opts.facingMode) constraints.video = { facingMode: { ideal: opts.facingMode } };
            else if (this._devicePrefs.facingMode) constraints.video = { facingMode: { ideal: this._devicePrefs.facingMode } };
            this.#videoStream = await navigator.mediaDevices.getUserMedia(constraints);
            const enabled = this.current_call?.settings?.videoEnabled !== false;
            this.#videoStream.getVideoTracks().forEach(t => { t.enabled = enabled; });
            return this.#videoStream;
        }
        catch (err) {
            console.warn('[call] camera', err);
            if (!opts.silent) this._notifyMediaError('Камера недоступна — собеседники вас не увидят');
            return undefined;
        }
    }
    static async replaceVideoStream(opts = {}) {
        if (!navigator.mediaDevices?.getUserMedia) return null;
        const old = this.#videoStream;
        try {
            const constraints = { video: true, audio: false };
            if (opts.deviceId) constraints.video = { deviceId: { exact: opts.deviceId } };
            else if (opts.facingMode) constraints.video = { facingMode: { ideal: opts.facingMode } };
            const stream = await navigator.mediaDevices.getUserMedia(constraints);
            const enabled = this.current_call?.settings?.videoEnabled !== false;
            stream.getVideoTracks().forEach(t => { t.enabled = enabled; });
            this.#videoStream = stream;
            old?.getTracks?.().forEach(t => { try { t.stop(); } catch { /* ignore */ } });
            const call = this.current_call;
            if (call) {
                call._ensureLocalVideo();
                call.sendMediaState();
                call.dispatchEvent(new Event('screen-canst-changed'));
                call.dispatchEvent(new Event('changed'));
            }
            return stream;
        }
        catch (err) {
            console.warn('[call] replace camera', err);
            this._notifyMediaError('Не удалось переключить камеру');
            return null;
        }
    }
    static async replaceAudioStream(deviceId) {
        if (!navigator.mediaDevices?.getUserMedia || !deviceId) return null;
        const old = this.#audioStream;
        try {
            const stream = await navigator.mediaDevices.getUserMedia({ audio: { deviceId: { exact: deviceId } }, video: false });
            const enabled = this.current_call?.settings?.audioEnabled !== false;
            stream.getAudioTracks().forEach(t => { t.enabled = enabled; });
            this.#audioStream = stream;
            old?.getTracks?.().forEach(t => { try { t.stop(); } catch { /* ignore */ } });
            const call = this.current_call;
            if (call) {
                const newTrack = stream.getAudioTracks()[0];
                for (const c of call.connectors) {
                    old?.getAudioTracks?.().forEach(t => c.audioMixer?.removeTrack(t.id));
                    if (newTrack) c.audioMixer?.addTrack(newTrack);
                }
                old?.getAudioTracks?.().forEach(t => call.audioMixer?.removeTrack(t.id));
                if (newTrack) call.audioMixer?.addTrack(newTrack);
                call.dispatchEvent(new Event('changed'));
            }
            return stream;
        }
        catch (err) {
            console.warn('[call] replace microphone', err);
            this._notifyMediaError('Не удалось переключить микрофон');
            return null;
        }
    }
    static async requestScreenStream() {
        if (this.#screenStream) return this.#screenStream;
        if (!navigator.mediaDevices?.getDisplayMedia) {
            this._notifyMediaError('Демонстрация экрана недоступна в этом браузере');
            return undefined;
        }
        try {
            this.#screenStream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
            return this.#screenStream;
        }
        catch (err) {
            console.warn('[call] screen', err);
            return undefined;
        }
    }
    static async listDevices() {
        try {
            if (!navigator.mediaDevices?.enumerateDevices) return { audio: [], video: [] };
            const all = await navigator.mediaDevices.enumerateDevices();
            return {
                audio: all.filter(d => d.kind === 'audioinput'),
                video: all.filter(d => d.kind === 'videoinput'),
            };
        }
        catch {
            return { audio: [], video: [] };
        }
    }
    static #stopAllStreams() {
        [this.#audioStream, this.#videoStream, this.#screenStream, this._screenPreview].forEach((s) => {
            s?.getTracks?.().forEach(t => {
                try { t.enabled = false; t.stop(); } catch { /* ignore */ }
            });
        });
        this.#audioStream = undefined;
        this.#videoStream = undefined;
        this.#screenStream = undefined;
        this._screenPreview = null;
    }

    static get audioCtx() {
        return this.#audioCtx ??= new (window.AudioContext || window.webkitAudioContext)();
    }
    static async getAudioBuffer(path) {
        if (this.#audioBuffers[path]) return this.#audioBuffers[path];
        const response = await fetch(path);
        const arrayBuffer = await response.arrayBuffer();
        return this.#audioBuffers[path] = this.audioCtx.decodeAudioData(arrayBuffer);
    }
    static async playSound(soundPath, loop = false) {
        try {
            if (this.currentAudioSource) await this.stopSound();
            this.currentAudioSource = new Promise(async (resolve, reject) => {
                try {
                    const source = this.audioCtx.createBufferSource();
                    source.buffer = await this.getAudioBuffer(soundPath);
                    source.connect(this.audioCtx.destination);
                    source.loop = loop;
                    if (!loop) {
                        source.onended = () => { this.stopSound(); };
                    }
                    source.start();
                    resolve(source);
                }
                catch (err) { reject(err); }
            });
            await this.currentAudioSource;
        }
        catch (err) {
            console.warn(`error on play sound "${soundPath}"\n`, err);
        }
    }
    static async stopSound() {
        const pending = this.currentAudioSource;
        this.currentAudioSource = null;
        if (!pending) return;
        try {
            const source = await pending;
            source.stop();
            source.disconnect();
        }
        catch { /* уже остановлен */ }
    }

    static async init() {
        this.registerBroadcastChannel();
        try {
            this.broadcastChannel?.postMessage({ type: 'caller-ready' });
        }
        catch { /* ignore */ }
    }
    static registerBroadcastChannel() {
        if (WORK.top !== window) return this.broadcastChannel;
        if (this.broadcastChannel) return this.broadcastChannel;
        const channel = new BroadcastChannel('RTCCaller-channel');
        channel.addEventListener('message', async (event) => {
            const data = event.data || {};
            switch (data.type) {
                case 'plugin.push': {
                    try {
                        const message = data.payload?.message || data.message;
                        if (!message?.log)
                            break;
                        const logFile = await WORK.get_item(message.log);
                        const logFileData = await logFile?.load();
                        const callInfo = JSON.parse(logFileData);
                        callInfo.silent = true;
                        this.onmessage(callInfo);
                    }
                    catch (err) { console.warn('[call] broadcast offer', err?.message || err); }
                } break;
                case 'call-handled': {
                    if (this.currentAnswerDialog?.domParent)
                        try { this.currentAnswerDialog.domParent.close('handled-in-other-tab'); } catch { /* ignore */ }
                } break;
                case 'offer-was-seen': {
                    this.offerWasSeen = true;
                } break;
                default: break;
            }
        });
        return this.broadcastChannel = channel;
    }
}

/** Одно WebRTC-соединение с конкретным участником (звезда: все подключения идут к организатору). */
class PeerConnector extends EventTarget {
    constructor(user, call) {
        super();
        this.user = user;
        this.call = call;
        this.tracks = [];
        this.videoEnabled = false;
        this.audioEnabled = false;
        this.sendLink = true;
        this.offline = false;
        this.stateKnown = false;
        this._signalingReady = false;
        this._candBatch = [];
        this._candTimer = null;
        this._remotePending = [];
        this._videoSender = null;
        this._renegotiating = false;
        this.audioMixer = new AudioMixer();
        const customIce = (Array.isArray(globalThis.WORK_ICE_SERVERS) && globalThis.WORK_ICE_SERVERS.length)
            ? globalThis.WORK_ICE_SERVERS
            : (Array.isArray(RTCCaller._cachedIceServers) && RTCCaller._cachedIceServers.length ? RTCCaller._cachedIceServers : null);
        this.pc = new RTCPeerConnection({
            iceServers: customIce || [
                { urls: 'stun:stun.sipnet.ru:3478' },
            ],
        });
        this.pc.addEventListener('connectionstatechange', () => {
            this.fireChanged();
            this.call._checkConnected?.();
        });
        this.pc.addEventListener('icecandidate', (event) => {
            if (!event.candidate) return;
            let cand = event.candidate;
            try { cand = event.candidate.toJSON ? event.candidate.toJSON() : event.candidate; } catch { /* ignore */ }
            this._queueCandidate(cand);
        });
        this.pc.addEventListener('track', (event) => {
            const track = event.track;
            const idx = this.tracks.findIndex(t => t.id === track.id);
            if (idx !== -1) this.tracks.splice(idx, 1, track);
            else this.tracks.push(track);
            if (!this.stateKnown) {
                if (track.kind === 'video') this.videoEnabled = true;
                if (track.kind === 'audio') this.audioEnabled = true;
            }
            const onTrackEvent = () => this.fireChanged();
            track.addEventListener?.('ended', onTrackEvent);
            track.addEventListener?.('mute', onTrackEvent);
            track.addEventListener?.('unmute', onTrackEvent);
            this.fireChanged();
        });
        this.pc.addEventListener('negotiationneeded', () => { this._sendRenegotiateOffer(); });
        // исходящий звук — микшер (свой микрофон + голоса остальных, кроме собеседника)
        const audioTrack = this.audioMixer.stream.getAudioTracks()[0];
        if (audioTrack) this.pc.addTrack(audioTrack, this.audioMixer.stream);
    }

    _queueCandidate(cand) {
        if (!cand) return;
        this._candBatch.push(cand);
        if (this._candTimer) return;
        this._candTimer = setTimeout(() => {
            this._candTimer = null;
            this.flushCandidates();
        }, 150);
    }
    async flushCandidates() {
        if (!this._signalingReady || !this._candBatch.length) return;
        const batch = this._candBatch.splice(0);
        await this.call.signal({ type: 'ice-candidate', candidates: batch }, [this.user?.id]);
    }
    markSignalingReady() {
        this._signalingReady = true;
        if (this._candTimer) {
            clearTimeout(this._candTimer);
            this._candTimer = null;
        }
        this.flushCandidates();
    }
    async createOffer() {
        const offer = await this.pc.createOffer({ offerToReceiveAudio: true, offerToReceiveVideo: true });
        await this.pc.setLocalDescription(offer);
        return offer;
    }
    async createAnswer() {
        const answer = await this.pc.createAnswer();
        await this.pc.setLocalDescription(answer);
        return answer;
    }
    async setRemote(desc) {
        if (!desc) return;
        await this.pc.setRemoteDescription(desc);
        await this._flushRemotePending();
    }
    addRemoteCandidates(list) {
        const arr = Array.isArray(list) ? list : [list];
        for (const cand of arr) {
            if (!cand) continue;
            if (this.pc.remoteDescription && this.pc.remoteDescription.type) {
                this.pc.addIceCandidate(cand).catch((err) => console.warn('[call] addIceCandidate', err?.message || err));
            }
            else {
                this._remotePending.push(cand);
            }
        }
    }
    async _flushRemotePending() {
        const pending = this._remotePending.splice(0);
        for (const cand of pending) {
            try { await this.pc.addIceCandidate(cand); } catch (err) { console.warn('[call] addIceCandidate', err?.message || err); }
        }
    }
    async _sendRenegotiateOffer() {
        if (!this._signalingReady || this._renegotiating) return;
        if (this.pc.connectionState !== 'connected') return;
        if (this.pc.signalingState !== 'stable') return;
        this._renegotiating = true;
        try {
            const offer = await this.createOffer();
            await this.call.signal({ type: 'renegotiate-offer', offer }, [this.user?.id]);
        }
        catch (err) {
            console.warn('[call] renegotiate-offer', err?.message || err);
        }
        finally {
            this._renegotiating = false;
        }
    }
    async onRenegotiateOffer(offer) {
        try {
            await this.setRemote(offer);
            const answer = await this.createAnswer();
            await this.call.signal({ type: 'renegotiate-answer', answer }, [this.user?.id]);
        }
        catch (err) {
            console.warn('[call] renegotiate-offer', err?.message || err);
        }
    }
    async onRenegotiateAnswer(answer) {
        try { await this.setRemote(answer); }
        catch (err) { console.warn('[call] renegotiate-answer', err?.message || err); }
    }
    sendVideoTrack(track) {
        if (!track) {
            if (this._videoSender) {
                try { this._videoSender.replaceTrack(null).catch(() => {}); } catch { /* ignore */ }
            }
            return;
        }
        if (this._videoSender) {
            if (this._videoSender.track !== track) {
                try { this._videoSender.replaceTrack(track).catch(err => console.warn('[call] replaceTrack', err?.message || err)); } catch { /* ignore */ }
            }
            return;
        }
        const existing = this.pc.getSenders().find(s => s.track?.kind === 'video');
        if (existing) {
            this._videoSender = existing;
            try { existing.replaceTrack(track).catch(() => {}); } catch { /* ignore */ }
            return;
        }
        try {
            this.pc.addTrack(track, new MediaStream([track]));
            this._videoSender = this.pc.getSenders().find(s => s.track === track) || null;
        }
        catch (err) {
            console.warn('[call] addTrack', err?.message || err);
        }
    }
    applyMediaState(audio, video) {
        this.audioEnabled = Boolean(audio);
        this.videoEnabled = Boolean(video);
        this.stateKnown = true;
        this.fireChanged();
    }
    fireChanged() {
        this.dispatchEvent(new Event('changed'));
    }
}

/** Сборка общей картины конференции на canvas (1280×720, ~24 fps) для трансляции и записи. */
class VideoRenderer {
    constructor(call, { width = 1280, height = 720, framerate = 24 } = {}) {
        this.call = call;
        this.width = width;
        this.height = height;
        this.framerate = framerate;
        this.active = false;
        this._timer = null;
        this._videos = new Map();
        this.canvas = document.createElement('canvas');
        this.canvas.width = width;
        this.canvas.height = height;
        this.ctx = this.canvas.getContext('2d');
        try {
            this.stream = typeof this.canvas.captureStream === 'function' ? this.canvas.captureStream(0) : new MediaStream();
        }
        catch { this.stream = new MediaStream(); }
        this._track = this.stream.getVideoTracks()[0] || null;
        try { this._track?.requestFrame?.(); } catch { /* ignore */ }
    }
    get videoTrack() {
        return this._track || this.stream.getVideoTracks()[0] || null;
    }
    start() {
        if (this.active) return;
        this.active = true;
        this._schedule();
    }
    stop() {
        this.active = false;
        if (this._timer) clearTimeout(this._timer);
        this._timer = null;
        for (const video of this._videos.values()) {
            try { video.srcObject = null; } catch { /* ignore */ }
        }
        this._videos.clear();
        // даём MediaRecorder дописать финальный чанк перед остановкой трека canvas
        const track = this._track;
        this._track = null;
        setTimeout(() => { try { track?.stop?.(); } catch { /* ignore */ } }, 1200);
    }
    _schedule() {
        if (!this.active) return;
        if (this._timer) clearTimeout(this._timer);
        this._timer = setTimeout(() => {
            try { this._draw(); } catch (err) { console.warn('[call] render', err?.message || err); }
            this._schedule();
        }, 1000 / this.framerate);
        this._timer?.unref?.();
    }
    _ensureVideo(key, track) {
        let video = this._videos.get(key);
        if (!video) {
            video = document.createElement('video');
            video.muted = true;
            video.playsInline = true;
            video.autoplay = true;
            this._videos.set(key, video);
        }
        const curTrack = video.srcObject?.getVideoTracks?.()[0] || null;
        if (!track) {
            if (curTrack) try { video.srcObject = null; } catch { /* ignore */ }
            return video;
        }
        if (curTrack?.id !== track.id) {
            try {
                video.srcObject = new MediaStream([track]);
                video.play().catch(() => {});
            }
            catch { /* ignore */ }
        }
        return video;
    }
    _draw() {
        const ctx = this.ctx;
        const W = this.width;
        const H = this.height;
        ctx.fillStyle = '#020617';
        ctx.fillRect(0, 0, W, H);
        const tiles = (this.call?.getRendererTiles?.() || []).filter(Boolean);
        if (!tiles.length) {
            try { this._track?.requestFrame?.(); } catch { /* ignore */ }
            return;
        }
        const pinnedKey = this.call?.pinnedKey || '';
        const pinnedIdx = tiles.length > 1 ? tiles.findIndex(t => t.key === pinnedKey) : -1;
        const gap = 6;
        const rects = [];
        if (pinnedIdx >= 0) {
            const pinned = tiles[pinnedIdx];
            const rest = tiles.filter((_, i) => i !== pinnedIdx);
            const ph = Math.round(H * 0.64);
            rects.push({ tile: pinned, x: gap, y: gap, w: W - gap * 2, h: ph - gap * 1.5 });
            const cols = rest.length <= 1 ? 1 : rest.length <= 2 ? 2 : rest.length <= 4 ? 2 : 3;
            const rows = Math.max(1, Math.ceil(rest.length / cols));
            const areaY = ph;
            const areaH = H - ph;
            const colW = (W - gap * (cols + 1)) / cols;
            const rowH = (areaH - gap * (rows + 1)) / rows;
            rest.forEach((tile, i) => {
                const col = i % cols;
                const row = Math.floor(i / cols);
                rects.push({ tile, x: gap + col * (colW + gap), y: areaY + gap + row * (rowH + gap), w: colW, h: rowH });
            });
        }
        else {
            const n = tiles.length;
            let cols = 1;
            if (n === 2) cols = 2;
            else if (n === 3) cols = W >= H ? 3 : 1;
            else if (n === 4) cols = 2;
            else if (n === 5 || n === 6) cols = W >= H ? 3 : 2;
            else if (n > 6) cols = W >= H ? 4 : 2;
            const rows = Math.max(1, Math.ceil(n / cols));
            const colW = (W - gap * (cols + 1)) / cols;
            const rowH = (H - gap * (rows + 1)) / rows;
            tiles.forEach((tile, i) => {
                const col = i % cols;
                const row = Math.floor(i / cols);
                rects.push({ tile, x: gap + col * (colW + gap), y: gap + row * (rowH + gap), w: colW, h: rowH });
            });
        }
        for (const r of rects) this._drawTile(r);
        try { this._track?.requestFrame?.(); } catch { /* ignore */ }
    }
    _drawTile({ tile, x, y, w, h }) {
        if (w <= 0 || h <= 0) return;
        const ctx = this.ctx;
        ctx.save();
        ctx.beginPath();
        if (typeof ctx.roundRect === 'function') ctx.roundRect(x, y, w, h, 12);
        else ctx.rect(x, y, w, h);
        ctx.clip();
        ctx.fillStyle = '#0f172a';
        ctx.fillRect(x, y, w, h);
        let hasVideo = false;
        if (tile.track && tile.track.readyState === 'live') {
            const video = this._ensureVideo(tile.key, tile.track);
            if (video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0) {
                const scale = Math.min(w / video.videoWidth, h / video.videoHeight);
                const dw = video.videoWidth * scale;
                const dh = video.videoHeight * scale;
                const dx = x + (w - dw) / 2;
                const dy = y + (h - dh) / 2;
                try { ctx.drawImage(video, dx, dy, dw, dh); hasVideo = true; } catch { /* ignore */ }
            }
        }
        if (!hasVideo) {
            // аватар с инициалами
            const label = String(tile.label || '').trim() || '?';
            const initials = label.split(/\s+/).slice(0, 2).map(s => s[0]).join('').toUpperCase();
            const radius = Math.min(w, h) * 0.16;
            ctx.fillStyle = '#1e293b';
            ctx.beginPath();
            ctx.arc(x + w / 2, y + h / 2, radius, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = '#cbd5e1';
            ctx.font = `600 ${Math.max(16, Math.round(radius * 0.85))}px system-ui, -apple-system, "Segoe UI", sans-serif`;
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(initials, x + w / 2, y + h / 2 + 1);
        }
        // плашка с именем
        const fontSize = Math.max(14, Math.min(22, Math.round(h * 0.075)));
        ctx.font = `600 ${fontSize}px system-ui, -apple-system, "Segoe UI", sans-serif`;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        const name = `${tile.isSelf ? 'Вы · ' : ''}${String(tile.label || '').trim()}`.slice(0, 42);
        const textW = ctx.measureText(name).width;
        const padX = 10;
        const boxH = fontSize + 12;
        const boxW = textW + padX * 2 + (tile.micOn === false ? fontSize : 0);
        const bx = x + 10;
        const by = y + h - boxH - 10;
        ctx.fillStyle = 'rgba(2, 6, 23, 0.62)';
        ctx.beginPath();
        if (typeof ctx.roundRect === 'function') ctx.roundRect(bx, by, boxW, boxH, 8);
        else ctx.rect(bx, by, boxW, boxH);
        ctx.fill();
        ctx.fillStyle = '#f8fafc';
        ctx.fillText(name, bx + padX, by + boxH / 2 + 1);
        if (tile.micOn === false) {
            ctx.fillStyle = '#f87171';
            ctx.beginPath();
            ctx.arc(bx + padX + textW + fontSize * 0.5, by + boxH / 2, fontSize * 0.22, 0, Math.PI * 2);
            ctx.fill();
        }
        ctx.restore();
        ctx.strokeStyle = 'rgba(255,255,255,0.08)';
        ctx.lineWidth = 1;
        ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
    }
}

class AudioMixer {
    constructor() {
        this.sources = new Map();
        try {
            const Ctx = window.AudioContext || window.webkitAudioContext;
            this.audioContext = new Ctx();
            this.audioContext.resume?.().catch?.(() => {});
            this.destination = this.audioContext.createMediaStreamDestination();
            const silence = this.audioContext.createConstantSource();
            silence.offset.value = 0;
            silence.connect(this.destination);
            silence.start();
        }
        catch (err) {
            console.warn('[call] AudioContext', err);
            this.audioContext = null;
            this.destination = null;
        }
    }
    get stream() {
        return this.destination?.stream || new MediaStream();
    }
    addTrack(track) {
        if (!track || !this.audioContext || this.sources.has(track.id)) return;
        try {
            const source = this.audioContext.createMediaStreamSource(new MediaStream([track]));
            source.connect(this.destination);
            this.sources.set(track.id, { source });
        }
        catch (err) {
            console.warn('[call] mixer addTrack', err?.message || err);
        }
    }
    removeTrack(id) {
        const node = this.sources.get(id);
        if (!node) return;
        try { node.source.disconnect(); } catch { /* ignore */ }
        this.sources.delete(id);
    }
    stop() {
        try { this.audioContext?.close?.(); } catch { /* ignore */ }
        this.sources.clear();
    }
}

/** Потоковая запись композита звонка в точку звонка. */
class Recorder extends EventTarget {
    static CHUNK_MS = 1000;
    constructor(call) {
        super();
        this.call = call;
        this.recording = false;
        this.stopping = false;
        this.finalized = false;
        this.pending = Promise.resolve();
        this.mimeType = Recorder.pickMimeType();
        this.ext = /mp4/i.test(this.mimeType) ? 'mp4' : 'webm';
        this.filename = `call_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}.${this.ext}`;
        this.mediaRecorder = null;
        this.finalReceivers = null;
    }
    static pickMimeType() {
        if (typeof MediaRecorder === 'undefined') return 'video/webm';
        const list = [
            'video/webm;codecs=vp8,opus',
            'video/webm;codecs=vp9,opus',
            'video/webm',
            'video/mp4;codecs=h264,aac',
            'video/mp4',
        ];
        for (const m of list) {
            try {
                if (!MediaRecorder.isTypeSupported || MediaRecorder.isTypeSupported(m)) return m;
            }
            catch { /* ignore */ }
        }
        return '';
    }
    static contentTypeOf(mime) {
        return String(mime || '').split(';')[0] || 'video/webm';
    }
    start(stream = null) {
        if (this.recording || this.stopping || this.finalized) return;
        if (typeof MediaRecorder === 'undefined') {
            this.call.notify?.('Запись не поддерживается браузером', 'error');
            return;
        }
        const source = stream || this.call.getRecordingStream();
        if (!source || !source.getTracks().some(t => t.readyState === 'live')) {
            this.call.notify?.('Запись недоступна: нет медиа-потока', 'error');
            return;
        }
        try {
            const opts = { videoBitsPerSecond: 1_500_000, audioBitsPerSecond: 128_000 };
            if (this.mimeType) opts.mimeType = this.mimeType;
            this.mediaRecorder = new MediaRecorder(source, opts);
        }
        catch (err) {
            console.warn('[call] MediaRecorder', err?.message || err);
            try { this.mediaRecorder = new MediaRecorder(source); } catch (e2) {
                this.call.notify?.('Запись не поддерживается браузером', 'error');
                return;
            }
        }
        const mr = this.mediaRecorder;
        this.recording = true;
        mr.ondataavailable = (e) => {
            if (!e.data || !e.data.size) return;
            this._queue(e.data);
        };
        mr.onerror = (e) => {
            console.warn('[call] recorder error', e?.error || e);
            this.call.notify?.('Сбой записи видео', 'error');
        };
        mr.onstop = () => { this._finalize(); };
        try {
            mr.start(Recorder.CHUNK_MS);
        }
        catch (err) {
            console.warn('[call] recorder start', err?.message || err);
            this.recording = false;
            this.call.notify?.('Не удалось начать запись', 'error');
            return;
        }
        this.call.dispatchEvent(new Event('changed'));
    }
    _queue(blob) {
        const ctx = this.call.callContext;
        if (!ctx) return;
        const filename = this.filename;
        const contentType = Recorder.contentTypeOf(this.mimeType);
        this.pending = this.pending.then(async () => {
            try {
                await callWriteStreamOn(ctx, blob, { filename, contentType });
            }
            catch (err) {
                console.warn('[call] chunk upload', err?.message || err);
            }
        });
    }
    stop(receivers = null) {
        this.finalReceivers = Array.isArray(receivers) ? [...receivers] : null;
        if (!this.mediaRecorder || !this.recording) {
            this.finalized = true;
            return;
        }
        if (this.stopping) return;
        this.stopping = true;
        try {
            if (this.mediaRecorder.state !== 'inactive') this.mediaRecorder.stop();
        }
        catch (err) {
            console.warn('[call] recorder stop', err?.message || err);
            this.recording = false;
            this.stopping = false;
            this._finalize();
        }
    }
    async _finalize() {
        if (this.finalized) return;
        this.finalized = true;
        this.recording = false;
        this.stopping = false;
        this.call.dispatchEvent(new Event('changed'));
        try { await this.pending; } catch { /* ignore */ }
        const ctx = this.call.callContext;
        const receivers = Array.isArray(this.finalReceivers) ? this.finalReceivers : (this.call.getLinkReceivers?.() || []);
        const contentType = Recorder.contentTypeOf(this.mimeType);
        let saved = null;
        try {
            if (ctx)
                saved = await callCloseStreamOn(ctx, { filename: this.filename, receivers, contentType });
        }
        catch (err) {
            console.warn('[call] close stream', err?.message || err);
            try { ODA.toast?.('Не удалось сохранить видеозапись: ' + (err?.message || err), { kind: 'error' }); } catch { /* ignore */ }
        }
        this.call._onRecordingFinalized?.(saved, receivers);
        try {
            if (saved) ODA.toast?.('Видеозапись сохранена', { kind: 'success' });
        }
        catch { /* ignore */ }
        this.dispatchEvent(new Event('changed'));
    }
}

/* ================= UI ================= */

ODA({
    is: 'call-form',
    imports: 'oda//app-layout.js, oda//toggle.js, ~/lib//tree.js, ~/lib//node, oda//icon.js',
    template: /*html*/`
        <style>
            :host {
                position: absolute;
                inset: 0;
                z-index: 20;
                display: flex;
                flex-direction: column;
                background: radial-gradient(circle at 30% 0%, #1e293b, #020617 75%);
                color: #f8fafc;
                overflow: hidden;
                animation: callIn .18s ease;
                font-family: inherit;
            }
            @keyframes callIn {
                from { opacity: 0; transform: scale(.995); }
                to { opacity: 1; transform: none; }
            }
            .top {
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 10px;
                padding: 10px clamp(10px, 2vw, 20px);
                min-height: 48px;
                box-sizing: border-box;
                background: linear-gradient(rgba(2, 6, 23, .55), transparent);
                flex-shrink: 0;
            }
            .top-info {
                display: flex;
                align-items: center;
                gap: 10px;
                min-width: 0;
            }
            .title {
                font-weight: 600;
                font-size: 14px;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
                min-width: 0;
            }
            .clock {
                font-variant-numeric: tabular-nums;
                font-weight: 600;
                font-size: 13px;
                padding: 4px 10px;
                border-radius: 999px;
                background: rgba(255, 255, 255, .1);
                flex-shrink: 0;
            }
            .rec-badge {
                display: inline-flex;
                align-items: center;
                gap: 6px;
                font-size: 11px;
                font-weight: 700;
                letter-spacing: .06em;
                padding: 4px 10px;
                border-radius: 999px;
                background: rgba(239, 68, 68, .2);
                color: #fecaca;
                flex-shrink: 0;
            }
            .rec-dot {
                width: 8px;
                height: 8px;
                border-radius: 50%;
                background: #ef4444;
                animation: recPulse 1.4s infinite;
            }
            @keyframes recPulse {
                0%, 100% { opacity: 1; }
                50% { opacity: .3; }
            }
            .participants {
                font-size: 12px;
                color: #cbd5e1;
                white-space: nowrap;
            }
            call-screen {
                flex: 1 1 auto;
                min-height: 0;
                min-width: 0;
            }
            .bottom {
                display: flex;
                flex-direction: column;
                align-items: center;
                gap: 8px;
                padding: 8px clamp(10px, 2vw, 20px) max(14px, env(safe-area-inset-bottom));
                position: relative;
                flex-shrink: 0;
            }
            .status {
                font-size: 13px;
                padding: 6px 12px;
                border-radius: 10px;
                background: rgba(255, 255, 255, .1);
                max-width: min(92vw, 560px);
                text-align: center;
            }
            .status.error { background: rgba(239, 68, 68, .22); color: #fecaca; }
            .status.success { background: rgba(16, 185, 129, .22); color: #a7f3d0; }
            .status.info { background: rgba(96, 165, 250, .18); color: #dbeafe; }
            .dock {
                display: flex;
                align-items: center;
                justify-content: center;
                gap: clamp(8px, 1.6vw, 14px);
                flex-wrap: wrap;
                padding: 8px 12px;
                border-radius: 999px;
                background: rgba(15, 23, 42, .72);
                backdrop-filter: blur(12px);
                box-shadow: 0 8px 30px rgba(0, 0, 0, .35);
                max-width: 100%;
                box-sizing: border-box;
            }
            .dock button.ctrl {
                width: 48px;
                height: 48px;
                border-radius: 50%;
                border: none;
                cursor: pointer;
                display: inline-flex;
                align-items: center;
                justify-content: center;
                gap: 8px;
                background: rgba(255, 255, 255, .12);
                color: #fff;
                transition: transform .12s ease, background-color .15s ease;
                position: relative;
                font: inherit;
                flex-shrink: 0;
            }
            .dock button.ctrl:hover { background: rgba(255, 255, 255, .22); }
            .dock button.ctrl:active { transform: scale(.94); }
            .dock button.ctrl.off { background: #ef4444; color: #fff; }
            .dock button.ctrl.active { background: #2563eb; color: #fff; }
            .dock button.ctrl.primary-stop { width: 60px; height: 60px; background: #ef4444; color: #fff; }
            .dock button.ctrl.primary-stop:hover { background: #f05252; }
            .dock button.ctrl.record-cta {
                width: auto;
                border-radius: 999px;
                padding: 0 18px;
                height: 48px;
                background: #ef4444;
                color: #fff;
                font-weight: 600;
                font-size: 13px;
                white-space: nowrap;
            }
            .devices {
                display: flex;
                flex-wrap: wrap;
                justify-content: center;
                gap: 8px;
                padding: 8px 10px;
                border-radius: 14px;
                background: rgba(15, 23, 42, .86);
                border: 1px solid rgba(255, 255, 255, .1);
                max-width: min(92vw, 560px);
            }
            .devices button.dev {
                border: none;
                border-radius: 10px;
                padding: 8px 12px;
                background: rgba(255, 255, 255, .1);
                color: #f8fafc;
                font: inherit;
                font-size: 12px;
                cursor: pointer;
                max-width: 100%;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }
            .devices button.dev:hover { background: rgba(255, 255, 255, .2); }
            .only-cards call-user-video-card {
                width: auto;
            }
            @media (max-aspect-ratio: 1/1) {
                .dock { gap: 8px; padding: 6px 8px; }
                .dock button.ctrl { width: 44px; height: 44px; }
                .dock button.ctrl.primary-stop { width: 54px; height: 54px; }
                .dock button.ctrl.record-cta { height: 44px; padding: 0 14px; }
            }
        </style>
        <div class="top">
            <div class="top-info">
                <oda-icon :icon="recdMode ? 'av:videocam' : 'communication:call'" :icon-size="22"></oda-icon>
                <div class="title">{{ headerTitle }}</div>
                <div class="clock">{{ elapsedText }}</div>
                <div class="rec-badge" ~if="recdMode || recording"><span class="rec-dot"></span>REC</div>
            </div>
            <div class="top-actions">
                <span class="participants" ~if="isMain && participantsCount > 1">{{ participantsCount }} в эфире</span>
            </div>
        </div>
        <call-screen flex :connectors="connectors" :offline-connectors="offlineConnectors" :pin-key="pinKey" :connected="connected" :recd-mode="recdMode" :sync-tick="syncTick"></call-screen>
        <div class="bottom">
            <div class="status" ~if="statusText" ~class="statusKind">{{ statusText }}</div>
            <div class="devices" ~if="showDevices">
                <button type="button" class="dev" ~if="devices.video?.length > 1" @tap.stop="switchCamera">Камера: {{ cameraLabel }}</button>
                <button type="button" class="dev" ~if="devices.audio?.length > 1" @tap.stop="switchMicrophone">Микрофон: {{ microphoneLabel }}</button>
                <button type="button" class="dev" ~if="!devices.video?.length && !devices.audio?.length" @tap.stop="loadDevices">Обновить список устройств</button>
            </div>
            <div class="dock">
                <button type="button" class="ctrl" ~class="{ 'off': !audioEnabled }" @tap.stop="toggleAudio" :title="audioEnabled ? 'Выключить микрофон' : 'Включить микрофон'">
                    <oda-icon :icon="audioEnabled ? 'carbon:microphone' : 'carbon:microphone-off'" :icon-size="24"></oda-icon>
                </button>
                <button type="button" class="ctrl" ~if="!screenCasting" ~class="{ 'off': !videoEnabled }" @tap.stop="toggleVideo" :title="videoEnabled ? 'Выключить камеру' : 'Включить камеру'">
                    <oda-icon :icon="videoEnabled ? 'carbon:video' : 'carbon:video-off'" :icon-size="24"></oda-icon>
                </button>
                <button type="button" class="ctrl" ~if="canSwitchCamera && !screenCasting" @tap.stop="switchCamera" title="Сменить камеру">
                    <oda-icon icon="image:switch-camera" :icon-size="24"></oda-icon>
                </button>
                <button type="button" class="ctrl" ~if="canScreenShare" ~class="{ 'active': screenCasting }" @tap.stop="toggleScreen" :title="screenCasting ? 'Остановить показ экрана' : 'Показать экран'">
                    <oda-icon :icon="screenCasting ? 'carbon:screen-off' : 'carbon:screen'" :icon-size="24"></oda-icon>
                </button>
                <button type="button" class="ctrl" ~if="hasMultipleDevices" @tap.stop="toggleDevices" title="Устройства">
                    <oda-icon icon="carbon:settings-adjust" :icon-size="24"></oda-icon>
                </button>
                <button type="button" class="ctrl record-cta" ~if="canRecordFallback" @tap.stop="startRecordingMode" title="Записать видеообращение">
                    <oda-icon icon="av:videocam" :icon-size="22"></oda-icon><span>Записать видео</span>
                </button>
                <button type="button" class="ctrl primary-stop" ~class="{ 'record': recdMode }" @tap.stop="endCall" :title="stopTitle">
                    <oda-icon :icon="stopIcon" :icon-size="28"></oda-icon>
                </button>
            </div>
        </div>
    `,
    connectors: [],
    offlineConnectors: [],
    recdMode: false,
    connected: false,
    pinKey: '',
    syncTick: 0,
    showDevices: false,
    devices: { audio: [], video: [] },
    _clockTick: 0,
    callVersion: 0,
    _callListenersBound: false,

    get activeCall() {
        void this.callVersion;
        return RTCCaller.current_call || null;
    },
    get isMain() {
        return Boolean(this.activeCall?.isMain);
    },
    get statusText() {
        return this.activeCall?.statusText || '';
    },
    get statusKind() {
        return this.activeCall?.statusKind || 'info';
    },
    get recording() {
        return Boolean(this.activeCall?.recorder?.recording);
    },
    get videoEnabled() {
        return Boolean(this.activeCall?.videoEnabled);
    },
    get audioEnabled() {
        return Boolean(this.activeCall?.audioEnabled);
    },
    get screenCasting() {
        return Boolean(RTCCaller.screenStream);
    },
    get canScreenShare() {
        return Boolean(!ODA.states?.mobileMode && navigator.mediaDevices?.getDisplayMedia);
    },
    get isMobile() {
        return Boolean(ODA.states?.mobileMode || (typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches));
    },
    get canSwitchCamera() {
        if (!this.activeCall) return false;
        const cams = Array.isArray(this.devices?.video) ? this.devices.video.length : 0;
        return cams > 1 || (this.isMobile && this.videoEnabled);
    },
    get hasMultipleDevices() {
        const a = Array.isArray(this.devices?.audio) ? this.devices.audio.length : 0;
        const v = Array.isArray(this.devices?.video) ? this.devices.video.length : 0;
        return a > 1 || v > 1;
    },
    get cameraLabel() {
        const cams = this.devices?.video || [];
        const curId = RTCCaller.videoStream?.getVideoTracks?.()[0]?.getSettings?.().deviceId || '';
        const cur = cams.find(d => d.deviceId === curId) || cams.find(d => d.label) || cams[0];
        return cur?.label || 'камера';
    },
    get microphoneLabel() {
        const mics = this.devices?.audio || [];
        const curId = RTCCaller.audioStream?.getAudioTracks?.()[0]?.getSettings?.().deviceId || '';
        const cur = mics.find(d => d.deviceId === curId) || mics.find(d => d.label) || mics[0];
        return cur?.label || 'микрофон';
    },
    get canRecordFallback() {
        return Boolean(this.activeCall?.canRecordFallback);
    },
    get headerTitle() {
        const call = this.activeCall;
        if (!call) return '';
        if (call.mode === 'record') return 'Запись видеообращения';
        if (!call.everConnected && !call.connectors.length) return 'Звонок не состоялся';
        return 'Звонок';
    },
    get stopTitle() {
        return this.recdMode || this.recording ? 'Остановить и сохранить запись' : 'Завершить звонок';
    },
    get stopIcon() {
        return this.recdMode || this.recording ? 'carbon:stop-filled-alt' : 'communication:call-end';
    },
    get elapsedText() {
        void this._clockTick;
        const started = this.activeCall?.timerStartedAt || 0;
        if (!started) return '00:00';
        const total = Math.max(0, Math.floor((Date.now() - started) / 1000));
        const h = Math.floor(total / 3600);
        const m = Math.floor((total % 3600) / 60);
        const s = total % 60;
        const pad = (n) => String(n).padStart(2, '0');
        return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
    },
    get participantsCount() {
        const call = this.activeCall;
        if (!call) return 0;
        return 1 + (call.connectors?.length || 0);
    },

    async attached() {
        this._onCallEvent = () => this.syncFromCall();
        this._bindCall(RTCCaller.current_call || null);
        this.callVersion = (this.callVersion || 0) + 1;
        this.syncFromCall();
        this._clockTimer = setInterval(() => {
            this._clockTick = (this._clockTick || 0) + 1;
            this.render?.();
        }, 1000);
        this._onDeviceChange = () => this.loadDevices();
        navigator.mediaDevices?.addEventListener?.('devicechange', this._onDeviceChange);
        this.loadDevices();
    },
    detached() {
        this._unbindCall();
        if (this._clockTimer) clearInterval(this._clockTimer);
        this._clockTimer = null;
        navigator.mediaDevices?.removeEventListener?.('devicechange', this._onDeviceChange);
    },
    _bindCall(current = null) {
        const call = current || RTCCaller.current_call || null;
        if (!call) return;
        call.addEventListener('changed', this._onCallEvent);
        call.addEventListener('settings-changed', this._onCallEvent);
        call.addEventListener('screen-canst-changed', this._onCallEvent);
        this._callListenersBound = true;
    },
    _unbindCall() {
        const call = RTCCaller.current_call;
        if (!call || !this._callListenersBound) return;
        call.removeEventListener('changed', this._onCallEvent);
        call.removeEventListener('settings-changed', this._onCallEvent);
        call.removeEventListener('screen-canst-changed', this._onCallEvent);
        this._callListenersBound = false;
    },
    syncFromCall() {
        const call = RTCCaller.current_call || null;
        this.callVersion = (this.callVersion || 0) + 1;
        if (!this._callListenersBound && call) this._bindCall(call);
        if (!call) {
            this.connectors = [];
            this.offlineConnectors = [];
            this.recdMode = false;
            this.connected = false;
            this.pinKey = '';
            return;
        }
        this.connectors = [...(call.connectors || [])];
        this.offlineConnectors = [...(call.recipientCards || [])];
        this.recdMode = call.mode === 'record';
        this.connected = Boolean(call.everConnected || call.mode === 'record');
        this.pinKey = call.pinnedKey || '';
        this.syncTick = (this.syncTick || 0) + 1;
        this.render?.();
        this._syncScreen();
        this.async?.(() => this._syncScreen(), 20);
    },
    _syncScreen() {
        const screen = this.$?.('call-screen');
        if (!screen) return;
        screen.connectors = [...(this.connectors || [])];
        screen.offlineConnectors = [...(this.offlineConnectors || [])];
        screen.pinKey = this.pinKey || '';
        screen.connected = Boolean(this.connected);
        screen.recdMode = Boolean(this.recdMode);
        screen.refreshFromParent?.();
    },
    async loadDevices() {
        const devices = await RTCCaller.listDevices();
        this.devices = devices;
        this.render?.();
    },
    toggleDevices() {
        this.showDevices = !this.showDevices;
        if (this.showDevices) this.loadDevices();
        this.render?.();
    },
    async toggleAudio() {
        await this.activeCall?.toggleAudio();
        this.syncFromCall();
    },
    async toggleVideo() {
        await this.activeCall?.toggleVideo();
        this.syncFromCall();
    },
    async toggleScreen() {
        const call = this.activeCall;
        if (!call) return;
        if (RTCCaller.screenStream) call.stopScreenShare();
        else await call.startScreenShare();
        this.syncFromCall();
    },
    async switchCamera() {
        await this.activeCall?.switchCamera();
        await this.loadDevices();
        this.syncFromCall();
    },
    async switchMicrophone() {
        await this.activeCall?.switchMicrophone();
        await this.loadDevices();
        this.syncFromCall();
    },
    startRecordingMode() {
        this.activeCall?.switchToRecord();
        this.syncFromCall();
    },
    endCall() {
        const call = this.activeCall;
        if (!call) return;
        if (call.isMain) RTCCaller.endCall();
        else RTCCaller.hang();
    },
});

ODA({
    is: 'call-screen',
    imports: '~/lib//node, oda//icon.js',
    template: /*html*/`
        <style>
            :host {
                display: flex;
                flex-direction: column;
                flex: 1 1 auto;
                min-height: 0;
                min-width: 0;
                padding: clamp(8px, 1.4vw, 16px);
                box-sizing: border-box;
                overflow: hidden;
                position: relative;
            }
            .stage {
                flex: 1 1 auto;
                min-height: 0;
                min-width: 0;
                display: flex;
                flex-direction: column;
                gap: clamp(6px, 1.2vw, 12px);
            }
            .pinned {
                flex: 2 1 0;
                min-height: 0;
                display: flex;
            }
            .pinned .card {
                flex: 1 1 auto;
                min-height: 0;
            }
            .grid {
                flex: 1 1 0;
                min-height: 0;
                min-width: 0;
                display: grid;
                gap: clamp(6px, 1.2vw, 12px);
                grid-auto-rows: minmax(0, 1fr);
            }
            .grid.single {
                place-items: center;
            }
            .grid.single .card {
                width: min(100%, calc((100vh - 170px) * 16 / 9));
                aspect-ratio: 16 / 9;
                height: auto;
                max-height: 100%;
            }
            .stage.has-pin .grid.single .card {
                width: 100%;
                aspect-ratio: auto;
                height: 100%;
            }
            .remote-wrap {
                flex: 1 1 auto;
                min-height: 0;
                min-width: 0;
                position: relative;
                display: flex;
                align-items: center;
                justify-content: center;
                border-radius: clamp(10px, 1.4vw, 16px);
                overflow: hidden;
                background: #000;
            }
            .remote-wrap video {
                width: 100%;
                height: 100%;
                object-fit: contain;
                background: #000;
                display: block;
            }
            .remote-placeholder {
                display: flex;
                flex-direction: column;
                align-items: center;
                gap: 10px;
                padding: 24px;
                color: #cbd5e1;
            }
            .pip {
                position: absolute;
                right: clamp(14px, 2vw, 28px);
                bottom: clamp(12px, 2vw, 22px);
                width: clamp(92px, 18vw, 230px);
                aspect-ratio: 16 / 9;
                border-radius: 12px;
                overflow: hidden;
                background: #0f172a;
                box-shadow: 0 8px 26px rgba(0, 0, 0, .5);
                border: 1px solid rgba(255, 255, 255, .16);
                pointer-events: none;
            }
            .pip video {
                width: 100%;
                height: 100%;
                object-fit: cover;
                display: block;
                background: #000;
            }
            audio {
                display: none;
            }
        </style>
        <div class="stage" ~if="isMain" ~class="{ 'has-pin': Boolean(pinnedConnector) }">
            <div class="pinned" ~if="pinnedConnector">
                <call-user-video-card class="card" :connector="pinnedConnector" :is-organizer="true"></call-user-video-card>
            </div>
            <div class="grid" ~class="{ 'single': gridConnectors.length === 1 }" :style="gridStyle">
                <call-user-video-card class="card" ~for="gridConnectors" :connector="$for.item" :is-organizer="true"></call-user-video-card>
            </div>
        </div>
        <div class="remote-wrap" ~if="!isMain">
            <video ~if="remoteHasVideo" autoplay playsinline muted></video>
            <div class="remote-placeholder" ~if="!remoteHasVideo">
                <item-icon ~if="remoteUser" :$item="remoteUser" :icon-size="72"></item-icon>
                <span>{{ remoteLabel }}</span>
            </div>
            <audio autoplay></audio>
        </div>
        <div class="pip" ~if="!isMain && selfHasVideo">
            <video autoplay playsinline muted></video>
        </div>
    `,
    connectors: {
        $def: [],
        set(n) {
            this._bindConnectorEvents(n || []);
            this.async?.(() => this._applyNonMain(), 20);
        },
    },
    offlineConnectors: [],
    pinKey: '',
    connected: false,
    recdMode: false,
    syncTick: {
        $def: 0,
        set() {
            this.callVersion = (this.callVersion || 0) + 1;
            this.async?.(() => {
                this._updateLayout();
                this._applyNonMain();
                this.render?.();
            }, 0);
        },
    },
    landscape: true,
    remoteHasVideo: false,
    selfHasVideo: false,
    _boundConnectors: null,
    callVersion: 0,

    get activeCall() {
        void this.callVersion;
        return RTCCaller.current_call || null;
    },
    get isMain() {
        return Boolean(this.activeCall?.isMain);
    },
    get selfConnector() {
        return this.activeCall?.selfConnector || null;
    },
    get allCards() {
        const call = this.activeCall;
        if (!call) return [];
        const list = [];
        if (call.selfConnector) list.push(call.selfConnector);
        for (const c of (this.connectors || [])) {
            if (c === call.selfConnector) continue;
            list.push(c);
        }
        for (const r of (this.offlineConnectors || [])) list.push(r);
        return list;
    },
    get pinnedConnector() {
        const key = this.pinKey;
        if (!key) return null;
        const cards = this.allCards;
        if (cards.length <= 1) return null;
        return cards.find(c => RTCCaller.connectorKey(c) === key) || null;
    },
    get gridConnectors() {
        const pinned = this.pinnedConnector;
        const cards = this.allCards;
        return pinned ? cards.filter(c => c !== pinned) : cards;
    },
    get cols() {
        const n = this.gridConnectors.length || 1;
        const hasPin = Boolean(this.pinnedConnector);
        const landscape = this.landscape;
        if (n === 1) return 1;
        if (hasPin) return landscape ? Math.min(n, n <= 2 ? 2 : 3) : Math.min(n, 2);
        if (n === 2) return landscape ? 2 : 1;
        if (n === 3) return landscape ? 3 : 1;
        if (n === 4) return 2;
        if (n <= 6) return landscape ? 3 : 2;
        return landscape ? 4 : 2;
    },
    get gridStyle() {
        return `grid-template-columns: repeat(${this.cols}, minmax(0, 1fr));`;
    },
    get remoteUser() {
        return this.connectors?.[0]?.user || null;
    },
    get remoteLabel() {
        const u = this.remoteUser;
        return u?.label || u?.DATA?.label || 'Ожидание собеседника…';
    },

    attached() {
        this.callVersion = (this.callVersion || 0) + 1;
        this._onCallEvt = () => this._applyNonMain();
        this._connEvtFn = () => this._applyNonMain();
        const call = RTCCaller.current_call || null;
        call?.addEventListener('changed', this._onCallEvt);
        call?.addEventListener('settings-changed', this._onCallEvt);
        call?.addEventListener('screen-canst-changed', this._onCallEvt);
        this._updateLayout();
        this._bindConnectorEvents(this.connectors);
        this._applyNonMain();
    },
    detached() {
        const call = RTCCaller.current_call || null;
        call?.removeEventListener('changed', this._onCallEvt);
        call?.removeEventListener('settings-changed', this._onCallEvt);
        call?.removeEventListener('screen-canst-changed', this._onCallEvt);
        this._bindConnectorEvents([]);
    },
    refreshFromParent() {
        this.callVersion = (this.callVersion || 0) + 1;
        this._bindConnectorEvents(this.connectors);
        this._updateLayout();
        this._applyNonMain();
        this.render?.();
    },
    _bindConnectorEvents(list) {
        if (!this._connEvtFn) this._connEvtFn = () => this._applyNonMain();
        for (const c of this._boundConnectors || []) c?.removeEventListener?.('changed', this._connEvtFn);
        this._boundConnectors = [];
        for (const c of list || []) {
            if (typeof c?.addEventListener !== 'function') continue;
            c.addEventListener('changed', this._connEvtFn);
            this._boundConnectors.push(c);
        }
    },
    _updateLayout() {
        const w = this.offsetWidth || globalThis.innerWidth || 0;
        const h = this.offsetHeight || globalThis.innerHeight || 0;
        const next = w >= h;
        if (this.landscape !== next) {
            this.landscape = next;
            this.invalidate?.('cols', 'gridStyle', 'gridConnectors', 'pinnedConnector');
            this.render?.();
        }
    },
    _applyNonMain() {
        if (this.isMain) {
            this._bindConnectorEvents(this.connectors);
            return;
        }
        this._bindConnectorEvents(this.connectors);
        const peer = this.connectors?.[0];
        const remoteVideo = this.$('.remote-wrap video');
        const remoteAudio = this.$('.remote-wrap audio');
        let hasVideo = false;
        if (peer) {
            const vTrack = (peer.tracks || []).find(t => t.kind === 'video');
            const aTrack = (peer.tracks || []).find(t => t.kind === 'audio');
            hasVideo = Boolean(vTrack && peer.videoEnabled !== false);
            if (remoteVideo) {
                if (hasVideo) {
                    const cur = remoteVideo.srcObject?.getVideoTracks?.()[0];
                    if (cur?.id !== vTrack.id) {
                        remoteVideo.srcObject = new MediaStream([vTrack]);
                        remoteVideo.addEventListener('loadedmetadata', () => remoteVideo.play().catch(() => {}), { once: true });
                        remoteVideo.play().catch(() => {});
                    }
                }
                else if (remoteVideo.srcObject) remoteVideo.srcObject = null;
            }
            if (remoteAudio) {
                const cur = remoteAudio.srcObject?.getAudioTracks?.()[0];
                if (aTrack && cur?.id !== aTrack.id) {
                    remoteAudio.srcObject = new MediaStream([aTrack]);
                    remoteAudio.play().catch(() => {});
                }
                else if (!aTrack && remoteAudio.srcObject) remoteAudio.srcObject = null;
            }
        }
        const selfTrack = RTCCaller.screenStream?.getVideoTracks?.()[0]
            || (this.activeCall?.videoEnabled ? RTCCaller.videoStream?.getVideoTracks?.()[0] : null)
            || null;
        const hasSelf = Boolean(selfTrack);
        const pip = this.$('.pip video');
        if (pip) {
            pip.style.transform = RTCCaller.screenStream ? '' : 'scaleX(-1)';
            const cur = pip.srcObject?.getVideoTracks?.()[0];
            if (hasSelf && cur?.id !== selfTrack.id) {
                pip.srcObject = new MediaStream([selfTrack]);
                pip.play().catch(() => {});
            }
            else if (!hasSelf && pip.srcObject) pip.srcObject = null;
        }
        if (this.remoteHasVideo !== hasVideo || this.selfHasVideo !== hasSelf) {
            this.remoteHasVideo = hasVideo;
            this.selfHasVideo = hasSelf;
            this.render?.();
        }
    },
    $listeners: {
        resize() {
            this.debounce?.('call-resize', () => this._updateLayout(), 80);
        },
    },
});

ODA({
    is: 'call-user-video-card',
    imports: '~/lib//node, oda//icon.js',
    template: /*html*/`
        <style>
            :host {
                position: relative;
                display: flex;
                align-items: stretch;
                justify-content: center;
                overflow: hidden;
                border-radius: clamp(8px, 1.2vw, 16px);
                background: #0f172a;
                color: #fff;
                min-height: 0;
                min-width: 0;
                width: 100%;
                height: 100%;
                box-sizing: border-box;
                animation: cardIn .18s ease;
            }
            @keyframes cardIn {
                from { opacity: 0; transform: scale(.985); }
                to { opacity: 1; transform: none; }
            }
            video {
                width: 100%;
                height: 100%;
                object-fit: cover;
                background: #000;
                display: block;
            }
            .placeholder {
                flex: 1 1 auto;
                display: flex;
                flex-direction: column;
                align-items: center;
                justify-content: center;
                gap: 8px;
                background: linear-gradient(160deg, #1e293b, #020617);
                min-width: 0;
                min-height: 0;
                padding: 10px;
            }
            .offline-note {
                font-size: 11px;
                color: #94a3b8;
                text-align: center;
                max-width: 92%;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }
            .info {
                position: absolute;
                left: 0;
                right: 0;
                bottom: 0;
                padding: 24px 10px 8px;
                display: flex;
                align-items: center;
                gap: 6px;
                background: linear-gradient(transparent, rgba(2, 6, 23, .72));
                pointer-events: none;
                min-width: 0;
            }
            .name {
                font-size: 12px;
                font-weight: 600;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
                min-width: 0;
                text-shadow: 0 1px 2px rgba(0, 0, 0, .6);
            }
            .badge-icon {
                flex-shrink: 0;
                color: #f87171;
            }
            .bar {
                position: absolute;
                top: 6px;
                right: 6px;
                display: flex;
                align-items: center;
                gap: 4px;
                padding: 3px;
                border-radius: 999px;
                background: rgba(15, 23, 42, .64);
                backdrop-filter: blur(8px);
                transition: opacity .15s ease;
                z-index: 2;
            }
            .bar button.ic {
                width: 28px;
                height: 28px;
                border-radius: 50%;
                border: none;
                background: transparent;
                color: #e2e8f0;
                display: inline-flex;
                align-items: center;
                justify-content: center;
                cursor: pointer;
                padding: 0;
            }
            .bar button.ic:hover { background: rgba(255, 255, 255, .16); }
            .bar button.ic.active { background: rgba(37, 99, 235, .85); color: #fff; }
            .bar button.ic.off { background: rgba(239, 68, 68, .8); color: #fff; }
            .bar button.ic.danger:hover { background: rgba(239, 68, 68, .85); }
            @media (hover: hover) and (pointer: fine) {
                .bar { opacity: 0; }
                :host(:hover) .bar, :host(:focus-within) .bar { opacity: 1; }
            }
            @media (max-width: 640px) {
                .bar button.ic { width: 30px; height: 30px; }
                .name { font-size: 11px; }
            }
            audio { display: none; }
        </style>
        <div class="placeholder" ~if="!showVideo">
            <item-icon ~if="connector?.user" :$item="connector.user" :icon-size="connector?.offline ? 48 : 64"></item-icon>
            <div class="offline-note" ~if="connector?.offline">{{ allowSendLink ? 'не в сети — получит ссылку' : 'не в сети — ссылка не отправляется' }}</div>
        </div>
        <video ~if="showVideo" autoplay playsinline muted></video>
        <audio autoplay></audio>
        <div class="info">
            <oda-icon class="badge-icon" ~if="!connector?.offline && !allowAudio" icon="carbon:microphone-off" :icon-size="14"></oda-icon>
            <oda-icon class="badge-icon" ~if="!connector?.offline && connector?.videoEnabled === false && !connector?.isSelf" icon="carbon:video-off" :icon-size="14" style="color:#fbbf24;"></oda-icon>
            <span class="name">{{ name }}</span>
        </div>
        <div class="bar" ~if="isOrganizer && hasBarButtons">
            <button type="button" class="ic" ~if="canPin" ~class="{ 'active': isPinned }" @tap.stop="togglePin" :title="isPinned ? 'Открепить' : 'Закрепить'">
                <oda-icon :icon="isPinned ? 'carbon:pin-filled' : 'carbon:pin'" :icon-size="16"></oda-icon>
            </button>
            <button type="button" class="ic" ~if="!connector?.isSelf" ~class="{ 'active': allowSendLink, 'off': !allowSendLink }" @tap.stop="toggleSendLink" :title="allowSendLink ? 'Видео-ссылка: включена (ссылка попадёт в ЛК)' : 'Видео-ссылка: выключена (ссылки в ЛК не будет)'">
                <oda-icon :icon="allowSendLink ? 'carbon:link' : 'carbon:unlink'" :icon-size="16"></oda-icon>
            </button>
            <button type="button" class="ic danger" ~if="connector?.offline" @tap.stop="removeRecipient" title="Убрать получателя">
                <oda-icon icon="icons:close" :icon-size="16"></oda-icon>
            </button>
            <button type="button" class="ic danger" ~if="!connector?.isSelf && !connector?.offline && connector?.pc" @tap.stop="kick" title="Исключить из звонка">
                <oda-icon icon="communication:call-end" :icon-size="16"></oda-icon>
            </button>
        </div>
    `,
    connector: {
        $def: null,
        set(n, o) {
            if (o) {
                o.removeEventListener?.('changed', this._onConnectorChanged);
            }
            if (n) {
                this._onConnectorChanged ??= () => this._refresh();
                n.addEventListener?.('changed', this._onConnectorChanged);
            }
            this._refresh(n);
            this.async?.(() => this._refreshMedia?.(), 20);
        },
    },
    isOrganizer: false,
    showVideo: false,
    allowVideo: false,
    allowAudio: false,
    allowSendLink: true,
    isPinned: false,
    canPin: false,
    hasBarButtons: false,
    name: '',
    _onConnectorChanged: null,

    _refresh(connector = this.connector) {
        const c = connector;
        const call = RTCCaller.current_call || null;
        if (!c) {
            this.showVideo = false;
            this.allowAudio = false;
            this.allowSendLink = true;
            return;
        }
        const isSelf = Boolean(c.isSelf);
        const isOffline = Boolean(c.offline || c._offlineRecipient);
        const enabled = c.isSelf ? Boolean(call?.isVideoActive) : Boolean(c.videoEnabled !== false && (c.tracks || []).some(t => t.kind === 'video'));
        this.showVideo = !isOffline && enabled && (isSelf || Boolean((c.tracks || []).some(t => t.kind === 'video')));
        this.allowVideo = this.showVideo;
        this.allowAudio = isOffline ? false : (isSelf ? Boolean(call?.audioEnabled) : c.audioEnabled !== false);
        this.allowSendLink = c.sendLink !== false;
        const key = RTCCaller.connectorKey(c);
        this.isPinned = Boolean(call?.pinnedKey && key && call.pinnedKey === key);
        this.canPin = Boolean(call?.isMain && !isOffline && key);
        this.hasBarButtons = Boolean(call?.isMain && (this.canPin || !isSelf || isOffline));
        const u = c.user;
        if (isSelf) this.name = 'Вы';
        else this.name = u?.label || u?.DATA?.label || u?.id || (isOffline ? 'Получатель' : 'Участник');
        this.toggleAttribute?.('self', isSelf);
        this.render?.();
        this.async?.(() => this._refreshMedia?.(), 20);
    },
    _refreshMedia() {
        const c = this.connector;
        if (!c) return;
        const call = RTCCaller.current_call || null;
        const video = this.$('video');
        const audio = this.$('audio');
        const isSelf = Boolean(c.isSelf);
        if (video) {
            // зеркалим только собственную камеру; демонстрацию экрана не отражаем
            video.style.transform = (isSelf && !RTCCaller.screenStream) ? 'scaleX(-1)' : '';
            let track = null;
            if (!c.offline && !c._offlineRecipient) {
                if (isSelf) {
                    track = RTCCaller.screenStream?.getVideoTracks?.()[0]
                        || (call?.videoEnabled ? RTCCaller.videoStream?.getVideoTracks?.()[0] : null)
                        || null;
                }
                else if (c.videoEnabled !== false) {
                    track = (c.tracks || []).find(t => t.kind === 'video') || null;
                }
            }
            if (this.showVideo && track) {
                const cur = video.srcObject?.getVideoTracks?.()[0];
                if (cur?.id !== track.id) {
                    video.srcObject = new MediaStream([track]);
                    video.play().catch(() => {});
                }
            }
            else if (!this.showVideo && video.srcObject) {
                video.srcObject = null;
            }
        }
        if (audio) {
            if (!isSelf && !c.offline && !c._offlineRecipient) {
                const aTrack = (c.tracks || []).find(t => t.kind === 'audio');
                const cur = audio.srcObject?.getAudioTracks?.()[0];
                if (aTrack && cur?.id !== aTrack.id) {
                    audio.srcObject = new MediaStream([aTrack]);
                    audio.play().catch(() => {});
                }
                else if (!aTrack && audio.srcObject) audio.srcObject = null;
            }
            else if (audio.srcObject) audio.srcObject = null;
        }
    },
    attached() {
        this._onConnectorChanged ??= () => this._refresh();
        this.connector?.addEventListener?.('changed', this._onConnectorChanged);
        this._refresh();
    },
    detached() {
        this.connector?.removeEventListener?.('changed', this._onConnectorChanged);
    },
    togglePin() {
        const call = RTCCaller.current_call || null;
        call?.togglePin(this.connector);
        this._refresh();
    },
    toggleSendLink() {
        const c = this.connector;
        if (!c) return;
        c.sendLink = c.sendLink === false ? true : false;
        this._refresh();
        const call = RTCCaller.current_call || null;
        if (call) {
            call._syncForm?.();
            call.dispatchEvent(new Event('changed'));
        }
    },
    kick() {
        const call = RTCCaller.current_call || null;
        call?.kickParticipant(this.connector?.user?.id);
    },
    removeRecipient() {
        const call = RTCCaller.current_call || null;
        call?.removeRecipient(this.connector);
    },
});

ODA({
    is: 'oda-call-answer',
    template: /*html*/`
        <style>
            :host{
                @apply --vertical;
                @apply --rainbow;
                @apply --flex;
                align-items: center;
                justify-content: center;
                padding: 32px;
            }
        </style>
        <call-user-card :$item="user" @click.stop></call-user-card>
    `,
    attached() {
        this.timeout = setTimeout(() => {
            this.domParent?.close('timeout');
        }, RTCCaller.RING_TIMEOUT_MS);
    },
    detached() {
        if (this.timeout) clearTimeout(this.timeout);
    },
    user: null,
});

ODA({
    is: 'call-user-card',
    imports: '~/lib//node, oda//icon.js',
    template: /*html*/`
        <style>
            :host{
                width: min-content;
                @apply --vertical;
                @apply --light;
                @apply --shadow;
                align-items: center;
                border-radius: 32px;
                padding: 8px;
            }
        </style>
        <item-icon :$item :icon-size @tap.stop style="pointer-events: none;"></item-icon>
        <div style="text-align: center;">{{$item?.label}}</div>
    `,
    $item: null,
    iconSize: 128,
});

ODA({
    is: 'call-user-node',
    imports: '~/lib//node, oda//icon.js',
    template: /*html*/`
        <style>
            :host{
                @apply --flex;
                @apply --horizontal;
                align-items: center;
                border-radius: 16px;
            }
            :host([checked]){
                @apply --selected;
            }
        </style>
        <item-node :$item icon-size="48" @tap.stop style="pointer-events: none;"></item-node>
    `,
    get $item() {
        return this.$for?.item;
    },
    checked: {
        $attr: true,
        $def: false,
        set(n) {
            if (n !== undefined) {
                if (n) this.$pdp.checkedItems.add(this.$item);
                else this.$pdp.checkedItems.remove(this.$item);
                this.$pdp.checkedItems = [...this.$pdp.checkedItems];
            }
        },
    },
    $listeners: {
        click() {
            this.checked = !this.checked;
        },
    },
});
