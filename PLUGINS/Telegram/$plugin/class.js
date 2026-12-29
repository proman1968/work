/**
 * Telegram и MAX — отправка уведомлений и медиа в чаты/каналы, а также чтение входящих заметок и голосовых.
 *
 * Настройка (администратор):
 *  - автоматически подхватывает ботов Telegram и MAX, настроенных во вкладке «Мессенджеры»
 *    (`sources/modules/notify`), либо токен из `#secret/telegram.json` (`{ "token": "…", "maxToken": "…" }`);
 *  - адресная книга `chats` ниже: имя → chat_id, "@username" канала или `{ telegram: -100..., max: "7890" }`;
 *  - белый список `inboundChats`: chat_id (или имена из `chats`), от которых `poll_messages` принимает входящие
 *    сообщения и медиа. Если список пуст — принимаются только личные (положительные) `chat_id` из `chats`;
 *  - отправка идёт только адресатам из адресной книги: агент не пишет на произвольные внешние `chat_id`.
 * node:-импорты ленивые (внутри серверных методов): class.js грузится и в браузере (typifier ~/class.js).
 */

export default {
    excludeFromDistro: true,
    category: "Коннекторы",
    disabled: true,
    icon: 'bootstrap:telegram',
    label: 'Telegram и MAX (Уведомления и каналы)',
    description: 'Отправка сообщений и медиа в чаты/каналы Telegram и MAX, а также приём входящих голосовых/заметок',
    capabilities: ['notify', 'telegram', 'max'],
    enabled: true,

    /** Адресная книга и каналы: { "Иванов И.И.": 123456789, "Мой канал": "@my_channel" } */
    chats: {},

    /** Белый список chat_id (или ключей из chats) для входящих сообщений poll_messages. */
    inboundChats: [],

    SCHEMA: {
        send_message: {
            description: 'Отправить текстовое сообщение или пост в чат/канал Telegram или MAX из адресной книги сервиса',
            params: {
                type: 'object',
                properties: {
                    to: { type: 'string', description: 'Имя адресата или канала из адресной книги' },
                    text: { type: 'string', description: 'Текст сообщения (1–4096 символов, без секретов)' },
                    channel: { type: 'string', description: 'Канал доставки: "telegram", "max" или "auto" (по умолчанию "auto")' },
                    parseMode: { type: 'string', description: 'Форматирование Telegram: "HTML", "MarkdownV2" или "" (по умолчанию без разметки)' },
                    disableWebPagePreview: { type: 'boolean', description: 'Отключить превью ссылок (по умолчанию true)' },
                    omitSignature: { type: 'boolean', description: 'Не добавлять подпись автора в конце (для каналов включено по умолчанию)' },
                },
                required: ['to', 'text'],
            },
        },
        send_media: {
            description: 'Отправить медиафайл (фото, видео, документ, аудио, голосовое) или альбом из дерева WORK в чат/канал Telegram',
            params: {
                type: 'object',
                properties: {
                    to: { type: 'string', description: 'Имя адресата или канала из адресной книги' },
                    type: { type: 'string', description: 'Тип: "photo" (по умолчанию), "video", "document", "audio", "voice", "album"' },
                    filePath: { type: 'string', description: 'WORK-путь к файлу (для одиночного медиа)' },
                    files: {
                        type: 'array',
                        description: 'Список вложений для type="album" (2–10 элементов): [{ type, filePath, caption? }]',
                        items: {
                            type: 'object',
                            properties: {
                                type: { type: 'string', description: '"photo", "video", "document" или "audio"' },
                                filePath: { type: 'string', description: 'WORK-путь к файлу' },
                                caption: { type: 'string', description: 'Необязательная подпись элемента' },
                            },
                            required: ['filePath'],
                        },
                    },
                    caption: { type: 'string', description: 'Подпись к медиа (до 1024 символов для Telegram)' },
                    parseMode: { type: 'string', description: 'Форматирование подписи: "HTML", "MarkdownV2" или ""' },
                    disableNotification: { type: 'boolean', description: 'Тихая отправка без звука' },
                    omitSignature: { type: 'boolean', description: 'Не добавлять подпись автора (для каналов включено по умолчанию)' },
                },
                required: ['to'],
            },
        },
        poll_messages: {
            readonly: true,
            description: 'Забрать новые входящие сообщения и вложения (голосовые, аудио, фото, видео, документы) от разрешённых отправителей Telegram (getUpdates + getFile)',
            params: {
                type: 'object',
                properties: {
                    from: { type: 'string', description: 'Необязательный фильтр: имя из адресной книги или chat_id отправителя' },
                    limit: { type: 'number', description: 'Максимум обновлений за один запрос (1–50, по умолчанию 20)' },
                    saveDir: { type: 'string', description: 'WORK-путь папки для сохранения скачанных вложений (например /PROJECTS/.../files)' },
                    ack: { type: 'boolean', description: 'Подтвердить получение и сдвинуть offset (по умолчанию true)' },
                },
            },
        },
        contacts: {
            readonly: true,
            description: 'Список доступных адресатов и каналов (Telegram / MAX) из адресной книги сервиса',
            params: { type: 'object', properties: {} },
        },
        updates: {
            readonly: true,
            description: 'Последние обращения к боту (имя и chat_id) — чтобы администратор пополнил адресную книгу',
            params: { type: 'object', properties: {} },
        },
    },
    ACCESS: {
        send_message: 'call',
        send_media: 'call',
        poll_messages: 'read',
        contacts: 'read',
        updates: 'admin',
    },

    async contacts(params = {}) {
        await tgGuard(this, params, { countRate: false });
        const book = await resolveAddressBook(this);
        return Object.keys(book);
    },

    async send_message(params = {}) {
        await tgGuard(this, params);
        const to = String(params.to || '').trim();
        const text = String(params.text || '').trim();
        const channel = String(params.channel || 'auto').trim().toLowerCase();
        if (!text || text.length > 4096)
            return { error: 'text: 1–4096 символов' };
        const book = await resolveAddressBook(this);
        const key = Object.keys(book).find(k => k.toLowerCase() === to.toLowerCase());
        if (!key)
            return { error: 'адресат «' + to + '» не в адресной книге; есть: ' + (Object.keys(book).join(', ') || 'пусто') };

        const target = book[key];
        const sender = params.session?.$user?.DATA?.label || params.session?.uid || 'WORK';

        if (channel === 'max' || (typeof target === 'object' && target?.channel === 'max' && channel === 'auto')) {
            const chatId = typeof target === 'object' ? (target.max || target.chatId) : target;
            const omitSig = params.omitSignature === true;
            const fullText = omitSig ? text : (text + '\n\n— ' + sender);
            if (fullText.length > 3500)
                return { error: 'MAX: сообщение длиннее 3500 символов' };
            const res = await maxCall(this, chatId, fullText);
            return res.ok ? { ok: true, to: key, channel: 'max' } : { error: 'MAX: ' + (res.description || 'ошибка') };
        }

        const chatId = typeof target === 'object' ? (target.telegram || target.chatId) : target;
        const isBroadcast = isBroadcastTarget(chatId, target);
        const omitSig = params.omitSignature !== undefined ? Boolean(params.omitSignature) : isBroadcast;
        const fullText = omitSig ? text : (text + '\n\n— ' + sender);
        if (fullText.length > 4096)
            return { error: 'Telegram: сообщение длиннее 4096 символов' };

        const payload = {
            chat_id: chatId,
            text: fullText,
            disable_web_page_preview: params.disableWebPagePreview !== false,
        };
        const parseMode = normalizeParseMode(params.parseMode);
        if (parseMode)
            payload.parse_mode = parseMode;

        const res = await tgCall(this, 'sendMessage', payload);
        return res.ok
            ? { ok: true, to: key, channel: 'telegram', messageId: res.result?.message_id ?? null }
            : { error: 'Telegram: ' + (res.description || 'ошибка') };
    },

    async send_media(params = {}) {
        await tgGuard(this, params);
        const to = String(params.to || '').trim();
        const mediaType = String(params.type || 'photo').trim().toLowerCase();
        const validTypes = new Set(['photo', 'video', 'document', 'audio', 'voice', 'album']);
        if (!validTypes.has(mediaType))
            return { error: 'type должен быть одним из: photo, video, document, audio, voice, album' };

        const book = await resolveAddressBook(this);
        const key = Object.keys(book).find(k => k.toLowerCase() === to.toLowerCase());
        if (!key)
            return { error: 'адресат «' + to + '» не в адресной книге; есть: ' + (Object.keys(book).join(', ') || 'пусто') };

        const target = book[key];
        const chatId = typeof target === 'object' ? (target.telegram || target.chatId) : target;
        if (!chatId)
            return { error: 'для адресата «' + key + '» не задан Telegram chat_id' };

        const isBroadcast = isBroadcastTarget(chatId, target);
        const omitSig = params.omitSignature !== undefined ? Boolean(params.omitSignature) : isBroadcast;
        const sender = params.session?.$user?.DATA?.label || params.session?.uid || 'WORK';
        let caption = String(params.caption || '').trim();
        if (caption && !omitSig)
            caption = caption + '\n\n— ' + sender;
        if (caption.length > 1024)
            return { error: 'caption для медиа не может превышать 1024 символа (сейчас ' + caption.length + '); длинный текст отправляйте отдельным send_message' };
        const parseMode = normalizeParseMode(params.parseMode);

        if (mediaType === 'album') {
            const list = Array.isArray(params.files) ? params.files : [];
            if (list.length < 2 || list.length > 10)
                return { error: 'для type="album" нужно от 2 до 10 файлов в параметре files' };
            const form = new FormData();
            form.append('chat_id', String(chatId));
            if (params.disableNotification)
                form.append('disable_notification', 'true');

            const mediaItems = [];
            for (let i = 0; i < list.length; i++) {
                const entry = list[i] || {};
                const itemType = String(entry.type || 'photo').trim().toLowerCase();
                if (!['photo', 'video', 'document', 'audio'].includes(itemType))
                    return { error: `files[${i}].type должен быть photo, video, document или audio` };
                const loaded = await loadWorkBinary(entry.filePath, params.session);
                const attachName = `file${i}`;
                form.append(attachName, new Blob([loaded.buffer], { type: loaded.mimeType }), loaded.filename);
                const itemCaption = i === 0
                    ? (String(entry.caption || '').trim() || caption)
                    : String(entry.caption || '').trim();
                if (itemCaption.length > 1024)
                    return { error: `подпись элемента files[${i}] превышает 1024 символа` };
                const mediaObj = {
                    type: itemType,
                    media: `attach://${attachName}`,
                };
                if (itemCaption) {
                    mediaObj.caption = itemCaption;
                    if (parseMode)
                        mediaObj.parse_mode = parseMode;
                }
                mediaItems.push(mediaObj);
            }
            form.append('media', JSON.stringify(mediaItems));
            const res = await tgCallMultipart(this, 'sendMediaGroup', form);
            return res.ok
                ? { ok: true, to: key, channel: 'telegram', type: 'album', messageIds: (res.result || []).map(m => m.message_id) }
                : { error: 'Telegram: ' + (res.description || 'ошибка') };
        }

        const filePath = String(params.filePath || '').trim();
        if (!filePath)
            return { error: 'нужен filePath (WORK-путь к файлу)' };
        const loaded = await loadWorkBinary(filePath, params.session);

        const methodMap = {
            photo: ['sendPhoto', 'photo'],
            video: ['sendVideo', 'video'],
            document: ['sendDocument', 'document'],
            audio: ['sendAudio', 'audio'],
            voice: ['sendVoice', 'voice'],
        };
        const [tgMethod, fieldName] = methodMap[mediaType];
        const form = new FormData();
        form.append('chat_id', String(chatId));
        form.append(fieldName, new Blob([loaded.buffer], { type: loaded.mimeType }), loaded.filename);
        if (caption) {
            form.append('caption', caption);
            if (parseMode)
                form.append('parse_mode', parseMode);
        }
        if (params.disableNotification)
            form.append('disable_notification', 'true');

        const res = await tgCallMultipart(this, tgMethod, form);
        return res.ok
            ? { ok: true, to: key, channel: 'telegram', type: mediaType, messageId: res.result?.message_id ?? null }
            : { error: 'Telegram: ' + (res.description || 'ошибка') };
    },

    async poll_messages(params = {}) {
        await tgGuard(this, params, { countRate: false });
        const limit = Math.max(1, Math.min(50, Math.floor(Number(params.limit) || 20)));
        const ack = params.ack !== false;
        const saveDir = String(params.saveDir || '').trim();

        const allowedIds = await resolveInboundAllowlist(this);
        if (!allowedIds.size)
            return { error: 'нет разрешённых отправителей для входящих (настройте inboundChats или личные контакты в chats)' };

        let filterChatId = null;
        if (params.from !== undefined && params.from !== null && String(params.from).trim() !== '') {
            const rawFrom = String(params.from).trim();
            const book = await resolveAddressBook(this);
            const matchedKey = Object.keys(book).find(k => k.toLowerCase() === rawFrom.toLowerCase());
            const resolved = matchedKey
                ? (typeof book[matchedKey] === 'object' ? (book[matchedKey].telegram || book[matchedKey].chatId) : book[matchedKey])
                : rawFrom;
            filterChatId = String(resolved);
            if (!allowedIds.has(filterChatId))
                return { error: 'отправитель «' + rawFrom + '» не входит в белый список входящих (inboundChats / личные chats)' };
        }

        const state = await readPollState(this);
        const query = {
            limit,
            timeout: 0,
            allowed_updates: ['message', 'edited_message'],
        };
        if (Number.isFinite(state.lastUpdateId) && state.lastUpdateId > 0)
            query.offset = state.lastUpdateId + 1;

        const res = await tgCall(this, 'getUpdates', query);
        if (!res.ok)
            return { error: 'Telegram: ' + (res.description || 'ошибка') };

        const updates = Array.isArray(res.result) ? res.result : [];
        const messages = [];
        let maxUpdateId = state.lastUpdateId || 0;

        for (const u of updates) {
            if (typeof u.update_id === 'number' && u.update_id > maxUpdateId)
                maxUpdateId = u.update_id;
            const msg = u.message || u.edited_message;
            if (!msg || !msg.chat)
                continue;
            const chatIdStr = String(msg.chat.id);
            if (!allowedIds.has(chatIdStr))
                continue;
            if (filterChatId && chatIdStr !== filterChatId)
                continue;

            const attachment = extractAttachment(msg);
            let savedPath = '';
            let downloadError = '';
            if (attachment && saveDir) {
                try {
                    const nodePath = await import('node:path');
                    const downloaded = await downloadTelegramFile(this, attachment.fileId);
                    const ext = nodePath.extname(downloaded.telegramPath || '') || attachment.defaultExt || '';
                    const baseName = sanitizeFileName(attachment.fileName || `${attachment.kind}_${msg.message_id}_${u.update_id}${ext}`);
                    const finalName = nodePath.extname(baseName) ? baseName : (baseName + ext);
                    savedPath = await saveWorkBinary(saveDir, finalName, downloaded.buffer, params.session);
                }
                catch (e) {
                    downloadError = String(e?.message || e);
                }
            }

            messages.push({
                updateId: u.update_id,
                messageId: msg.message_id,
                date: msg.date ? new Date(msg.date * 1000).toISOString() : '',
                chatId: msg.chat.id,
                chatType: msg.chat.type || '',
                fromName: [msg.from?.first_name, msg.from?.last_name].filter(Boolean).join(' ') || msg.from?.username || msg.chat.title || chatIdStr,
                username: msg.from?.username || '',
                text: String(msg.text || msg.caption || '').trim(),
                attachment: attachment ? {
                    kind: attachment.kind,
                    fileId: attachment.fileId,
                    fileName: attachment.fileName,
                    mimeType: attachment.mimeType,
                    duration: attachment.duration || 0,
                    fileSize: attachment.fileSize || 0,
                    ...(savedPath ? { savedPath } : {}),
                    ...(downloadError ? { downloadError } : {}),
                } : null,
            });
        }

        if (ack && maxUpdateId > (state.lastUpdateId || 0))
            await writePollState(this, { lastUpdateId: maxUpdateId, updatedAt: Date.now() });

        return {
            ok: true,
            count: messages.length,
            totalUpdatesSeen: updates.length,
            lastUpdateId: ack ? maxUpdateId : (state.lastUpdateId || 0),
            messages,
        };
    },

    async updates(params = {}) {
        await this.assertAccess(params, 'ADMIN');
        const res = await tgCall(this, 'getUpdates', { limit: 50, timeout: 0 });
        if (!res.ok)
            return { error: 'Telegram: ' + (res.description || 'ошибка') };
        const seen = new Map();
        for (const u of res.result || []) {
            const c = u.message?.chat || u.my_chat_member?.chat;
            if (c)
                seen.set(c.id, { chat_id: c.id, name: c.title || [c.first_name, c.last_name].filter(Boolean).join(' ') || c.username, type: c.type });
        }
        return [...seen.values()];
    },
};

const TG_LIMIT_PER_MIN = 20;
const MAX_MEDIA_BYTES = 25 * 1024 * 1024;
const tgRate = new Map();

function isBroadcastTarget(chatId, targetObj) {
    if (typeof targetObj === 'object' && targetObj?.broadcast === true)
        return true;
    const s = String(chatId || '').trim();
    return s.startsWith('@') || s.startsWith('-100');
}

function normalizeParseMode(raw) {
    const s = String(raw || '').trim();
    if (!s)
        return '';
    if (s.toUpperCase() === 'HTML')
        return 'HTML';
    if (s === 'MarkdownV2' || s === 'Markdown')
        return s;
    return '';
}

async function resolveAddressBook(service) {
    const raw = { ...(service.DATA?.chats || service.chats || {}) };
    return raw;
}

async function resolveInboundAllowlist(service) {
    const book = await resolveAddressBook(service);
    const configured = service.DATA?.inboundChats ?? service.inboundChats;
    const allow = new Set();

    const addEntry = entry => {
        if (entry === undefined || entry === null)
            return;
        const s = String(entry).trim();
        if (!s)
            return;
        const byName = Object.keys(book).find(k => k.toLowerCase() === s.toLowerCase());
        if (byName) {
            const val = book[byName];
            const id = typeof val === 'object' ? (val.telegram || val.chatId) : val;
            if (id !== undefined && id !== null && String(id).trim())
                allow.add(String(id).trim());
            return;
        }
        allow.add(s);
    };

    if (Array.isArray(configured) && configured.length > 0) {
        for (const item of configured)
            addEntry(item);
        return allow;
    }

    // По умолчанию (если inboundChats не задан явно) разрешаем только личные положительные chat_id из chats
    for (const val of Object.values(book)) {
        const id = typeof val === 'object' ? (val.telegram || val.chatId) : val;
        if (typeof id === 'number' && id > 0)
            allow.add(String(id));
        else if (typeof id === 'string' && /^\d+$/.test(id.trim()))
            allow.add(id.trim());
    }
    return allow;
}

async function pollStatePath(service) {
    const nodePath = await import('node:path');
    const metaDir = service.meta_folder?.real_dir;
    if (metaDir)
        return nodePath.join(metaDir, '#system', 'telegram-poll-state.json');
    const rootMeta = globalThis.WORK?.meta_folder?.real_dir;
    return rootMeta
        ? nodePath.join(rootMeta, '#system', 'telegram-poll-state.json')
        : nodePath.resolve('$server', '#system', 'telegram-poll-state.json');
}

async function readPollState(service) {
    try {
        const fs = await import('node:fs');
        const p = await pollStatePath(service);
        if (fs.existsSync(p)) {
            const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
            if (parsed && typeof parsed === 'object')
                return parsed;
        }
    }
    catch { /* ignore */ }
    return { lastUpdateId: 0 };
}

async function writePollState(service, state) {
    const [fs, nodePath] = await Promise.all([import('node:fs'), import('node:path')]);
    const p = await pollStatePath(service);
    fs.mkdirSync(nodePath.dirname(p), { recursive: true });
    const tmp = `${p}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
    fs.renameSync(tmp, p);
}

function extractAttachment(msg) {
    if (msg.voice) {
        return {
            kind: 'voice',
            fileId: msg.voice.file_id,
            fileName: '',
            mimeType: msg.voice.mime_type || 'audio/ogg',
            duration: msg.voice.duration || 0,
            fileSize: msg.voice.file_size || 0,
            defaultExt: '.ogg',
        };
    }
    if (msg.audio) {
        return {
            kind: 'audio',
            fileId: msg.audio.file_id,
            fileName: msg.audio.file_name || '',
            mimeType: msg.audio.mime_type || 'audio/mpeg',
            duration: msg.audio.duration || 0,
            fileSize: msg.audio.file_size || 0,
            defaultExt: '.mp3',
        };
    }
    if (Array.isArray(msg.photo) && msg.photo.length > 0) {
        const best = msg.photo[msg.photo.length - 1];
        return {
            kind: 'photo',
            fileId: best.file_id,
            fileName: '',
            mimeType: 'image/jpeg',
            fileSize: best.file_size || 0,
            defaultExt: '.jpg',
        };
    }
    if (msg.video) {
        return {
            kind: 'video',
            fileId: msg.video.file_id,
            fileName: msg.video.file_name || '',
            mimeType: msg.video.mime_type || 'video/mp4',
            duration: msg.video.duration || 0,
            fileSize: msg.video.file_size || 0,
            defaultExt: '.mp4',
        };
    }
    if (msg.document) {
        return {
            kind: 'document',
            fileId: msg.document.file_id,
            fileName: msg.document.file_name || '',
            mimeType: msg.document.mime_type || 'application/octet-stream',
            fileSize: msg.document.file_size || 0,
            defaultExt: '',
        };
    }
    return null;
}

function sanitizeFileName(raw) {
    const base = String(raw || 'file').replace(/\\/g, '/').split('/').filter(Boolean).pop() || 'file';
    const clean = base.replace(/[^\p{L}\p{N}_.-]+/gu, '_').replace(/^_+/, '');
    return clean || 'telegram_file';
}

function inferMimeType(filename) {
    const base = String(filename || '').replace(/\\/g, '/').split('/').filter(Boolean).pop() || '';
    const dot = base.lastIndexOf('.');
    const ext = (dot > 0 ? base.slice(dot) : '').toLowerCase();
    const map = {
        '.png': 'image/png',
        '.jpg': 'image/jpeg',
        '.jpeg': 'image/jpeg',
        '.webp': 'image/webp',
        '.gif': 'image/gif',
        '.mp4': 'video/mp4',
        '.mov': 'video/quicktime',
        '.webm': 'video/webm',
        '.ogg': 'audio/ogg',
        '.oga': 'audio/ogg',
        '.mp3': 'audio/mpeg',
        '.wav': 'audio/wav',
        '.m4a': 'audio/mp4',
        '.pdf': 'application/pdf',
        '.txt': 'text/plain',
        '.md': 'text/markdown',
    };
    return map[ext] || 'application/octet-stream';
}

async function loadWorkBinary(workPath, session) {
    const p = String(workPath || '').trim();
    if (!p.startsWith('/'))
        throw new Error('нужен абсолютный WORK-путь: ' + p);
    const item = await globalThis.WORK?.get_item?.(p);
    if (!item || Array.isArray(item))
        throw new Error('файл в WORK не найден: ' + p);
    const data = await item.load({ session });
    const buffer = Buffer.isBuffer(data) ? data : Buffer.from(data ?? '');
    if (!buffer.length)
        throw new Error('файл пуст: ' + p);
    if (buffer.length > MAX_MEDIA_BYTES)
        throw new Error('файл превышает 25 МБ: ' + p);
    const filename = sanitizeFileName(item.id || p.split('/').pop() || 'file');
    return {
        buffer,
        filename,
        mimeType: inferMimeType(filename),
    };
}

async function saveWorkBinary(saveDir, filename, buffer, session) {
    const cleanDir = String(saveDir || '').trim().replace(/\/+$/, '');
    if (!cleanDir.startsWith('/'))
        throw new Error('saveDir должен быть абсолютным WORK-путём: ' + saveDir);
    let dirItem = await globalThis.WORK?.get_item?.(cleanDir).catch(() => null);
    let subFolder = '';
    if (!dirItem || Array.isArray(dirItem)) {
        // Ищем ближайшего существующего родителя и передаём хвост как folder в save_file
        const segs = cleanDir.split('/').filter(Boolean);
        const tail = [];
        while (segs.length && (!dirItem || Array.isArray(dirItem))) {
            tail.unshift(segs.pop());
            const candPath = segs.length ? '/' + segs.join('/') : '/';
            dirItem = await globalThis.WORK?.get_item?.(candPath).catch(() => null);
        }
        if (!dirItem || Array.isArray(dirItem))
            throw new Error('папка saveDir не найдена в WORK: ' + cleanDir);
        subFolder = tail.join('/');
    }
    const res = await dirItem.save_file({
        filename,
        post: buffer,
        ...(subFolder ? { folder: subFolder } : {}),
        session,
    });
    const rawSaved = res?.logFullPath || res?.path || '';
    const histMatch = String(rawSaved).match(/^(.*)\/\.([^/]+)\/history\/[^/]+\/[^/]+$/);
    if (histMatch)
        return `${histMatch[1]}/${histMatch[2]}`;
    return rawSaved || `${cleanDir}/${filename}`;
}

/** Только вошедший пользователь сервера с доступом к сервису; ограничение частоты. */
async function tgGuard(service, params, { countRate = true } = {}) {
    const s = params.session;
    if (s && s.$user !== globalThis.WORK) {
        if (!s.uid || s.principal?.kind === 'node')
            throw new Error('Доступ запрещён');
        if (!(await service.canSee(service, params)))
            throw new Error('Доступ запрещён');
        if (countRate) {
            const now = Date.now();
            const times = (tgRate.get(s.uid) || []).filter(t => now - t < 60_000);
            if (times.length >= TG_LIMIT_PER_MIN)
                throw new Error('Telegram: не больше ' + TG_LIMIT_PER_MIN + ' сообщений в минуту');
            times.push(now);
            tgRate.set(s.uid, times);
        }
    }
}

async function resolveBotTokens(service) {
    const secret = await service.read_secret({ filename: 'telegram.json' }).catch(() => null);
    let tgToken = secret?.token || '';
    let maxToken = secret?.maxToken || '';
    if (!tgToken || !maxToken) {
        try {
            const { pathToFileURL } = await import('node:url');
            const path = await import('node:path');
            const notifyMod = await import(pathToFileURL(path.resolve('sources/modules/notify/index.js')).href);
            const creds = notifyMod.readBotCredentials?.('/');
            if (!tgToken && creds?.telegram?.token)
                tgToken = creds.telegram.token;
            if (!maxToken && creds?.max?.token)
                maxToken = creds.max.token;
        }
        catch { /* ignore */ }
    }
    return { tgToken, maxToken };
}

async function resolveValidTgToken(service) {
    const { tgToken: token } = await resolveBotTokens(service);
    if (!token || !/^\d+:[\w-]{20,}$/.test(token))
        return '';
    return token;
}

async function tgCall(service, method, body) {
    const token = await resolveValidTgToken(service);
    if (!token)
        return { ok: false, description: 'нет токена бота (#secret/telegram.json {token} или вкладка «Мессенджеры»)' };
    const res = await fetch('https://api.telegram.org/bot' + token + '/' + method, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(15000),
    });
    return res.json().catch(() => ({ ok: false, description: 'HTTP ' + res.status }));
}

async function tgCallMultipart(service, method, formData) {
    const token = await resolveValidTgToken(service);
    if (!token)
        return { ok: false, description: 'нет токена бота (#secret/telegram.json {token} или вкладка «Мессенджеры»)' };
    const res = await fetch('https://api.telegram.org/bot' + token + '/' + method, {
        method: 'POST',
        body: formData,
        signal: AbortSignal.timeout(30000),
    });
    return res.json().catch(() => ({ ok: false, description: 'HTTP ' + res.status }));
}

async function downloadTelegramFile(service, fileId) {
    const token = await resolveValidTgToken(service);
    if (!token)
        throw new Error('нет токена бота Telegram');
    const info = await tgCall(service, 'getFile', { file_id: fileId });
    if (!info.ok || !info.result?.file_path)
        throw new Error('getFile: ' + (info.description || 'файл недоступен'));
    const fileUrl = `https://api.telegram.org/file/bot${token}/${info.result.file_path}`;
    const res = await fetch(fileUrl, { signal: AbortSignal.timeout(30000) });
    if (!res.ok)
        throw new Error('Telegram file download HTTP ' + res.status);
    const arr = await res.arrayBuffer();
    const buffer = Buffer.from(arr);
    if (buffer.length > MAX_MEDIA_BYTES)
        throw new Error('скачанный файл превышает 25 МБ');
    return { buffer, telegramPath: info.result.file_path };
}

async function maxCall(service, chatId, text) {
    const { maxToken: token } = await resolveBotTokens(service);
    if (!token)
        return { ok: false, description: 'нет токена бота MAX (настройте во вкладке «Мессенджеры» или в #secret/telegram.json {maxToken})' };
    const url = 'https://platform-api.max.ru/messages?chat_id=' + encodeURIComponent(String(chatId));
    const res = await fetch(url, {
        method: 'POST',
        headers: {
            Authorization: token,
            'Content-Type': 'application/json',
        },
        body: JSON.stringify({ text }),
        signal: AbortSignal.timeout(15000),
    });
    const data = await res.json().catch(() => null);
    return res.ok ? { ok: true, result: data } : { ok: false, description: data?.message || ('HTTP ' + res.status) };
}
