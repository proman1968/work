/**
 * Серверные методы плагина «Звонки» на точке вызова.
 * Уровень доступа `call` — вошедший, который видит точку; точные проверки внутри методов.
 * node:-импорты ленивые (внутри методов): class.js грузится и в браузере (typifier ~/class.js).
 */

export default {
    ACCESS: {
        call_stream_write: 'call',
        call_stream_close: 'call',
        call_signal: 'call',
        call_candidates: 'call',
    },

    /** Точка для записи звонка: файл не является папкой — пишем в ближайшую типизированную точку-родителя. */
    _callPoint() {
        if (this.ext) {
            const p = this.$parent || this.parent;
            if (p && p !== this)
                return p;
        }
        return this;
    },

    /** uid вошедшего субъекта для методов звонка. */
    _callUid(params = {}) {
        let uid = '';
        try { uid = this.constructor?.resolveUid?.(params) || globalThis.WORK?.constructor?.resolveUid?.(params) || ''; } catch { uid = ''; }
        if (!uid && params?.session?.uid)
            uid = String(params.session.uid);
        return String(uid || '').trim();
    },

    /** Имя файла записи звонка: только безопасный уникальный шаблон call_<id>.(webm|mp4). */
    _callRecordName(name) {
        const clean = String(name || '').trim();
        return /^call_[A-Za-z0-9_-]{4,80}\.(webm|mp4)$/.test(clean) ? clean : '';
    },

    _cleanCallReceivers(list) {
        let arr = list;
        if (typeof arr === 'string')
            arr = arr.split(',');
        if (!Array.isArray(arr))
            return [];
        const out = [];
        const seen = new Set();
        for (const raw of arr) {
            const uid = String(raw?.id || raw || '').trim();
            if (!uid || uid === '.' || uid === '..' || uid.length > 64 || !/^[\w.-]+$/.test(uid) || uid.includes('..'))
                continue;
            if (seen.has(uid))
                continue;
            seen.add(uid);
            out.push(uid);
            if (out.length >= 500)
                break;
        }
        return out;
    },

    /** Потоковая запись звонка в точку звонка: доступна вошедшему, который видит точку (право звонка). */
    async call_stream_write(params = {}) {
        const uid = this._callUid(params);
        if (!uid)
            throw new Error('Требуется вход');
        const filename = this._callRecordName(params.filename);
        if (!filename)
            throw new Error('call_stream_write: недопустимое имя записи');
        const point = this._callPoint();
        if (point !== this)
            return point.call_stream_write({ ...params, filename });
        params.filename = filename;
        await this._appendWriteStream(params, { ownerUid: uid });
        const obj = this.write_streams?.[filename];
        if (obj && !obj.contentType && params.contentType)
            obj.contentType = String(params.contentType);
        return true;
    },

    /** Финализация потоковой записи звонка: поток превращается в файл, ссылка пишется в лог точки и получателям. */
    async call_stream_close(params = {}) {
        const uid = this._callUid(params);
        if (!uid)
            throw new Error('Требуется вход');
        const filename = this._callRecordName(params.filename);
        if (!filename)
            throw new Error('call_stream_close: недопустимое имя записи');
        const point = this._callPoint();
        if (point !== this)
            return point.call_stream_close({ ...params, filename });
        const obj = this.write_streams?.[filename];
        if (!obj)
            return false;
        if (obj.ownerUid && obj.ownerUid !== uid)
            throw new Error('Доступ запрещён');
        const receivers = this._cleanCallReceivers(params.receivers).filter(r => r !== uid);
        const session = params.session?.uid ? params.session : { uid };
        return this._finishWriteStream({
            ...params,
            filename,
            receivers,
            session,
            post: params.post ?? '',
            contentType: params.contentType || obj.contentType || 'video/webm',
        });
    },

    /** Сигналинг звонка (.call-файл в точке звонка): право — видимость точки, без общего WRITE. */
    async call_signal(params = {}) {
        const uid = this._callUid(params);
        if (!uid)
            throw new Error('Требуется вход');
        const rawIn = params.post;
        const raw = typeof rawIn === 'string'
            ? rawIn
            : Buffer.isBuffer(rawIn)
                ? rawIn.toString('utf-8')
                : JSON.stringify(rawIn ?? {});
        if (!raw || raw.length > 256 * 1024)
            throw new Error('call_signal: недопустимый сигнал');
        let data;
        try { data = JSON.parse(raw); }
        catch { throw new Error('call_signal: некорректный JSON'); }
        const allowedTypes = new Set([
            'offer', 'answer', 'ice-candidate', 'renegotiate-offer', 'renegotiate-answer',
            'media-state', 'hang', 'busy', 'cancel', 'end_call', 'timeout',
        ]);
        if (!data || typeof data !== 'object' || !allowedTypes.has(data.type))
            throw new Error('call_signal: недопустимый тип сигнала');
        data.user = uid;
        const receivers = this._cleanCallReceivers(data.receivers ?? params.receivers);
        data.receivers = receivers;
        const point = this._callPoint();
        if (point !== this)
            return point.call_signal({ ...params, post: JSON.stringify(data) });
        const rawOut = JSON.stringify(data);
        // Сигналы одной точки могут идти параллельно (offer/ICE/медиа-состояние) — пишем строго по очереди,
        // иначе общий phone.call перезапишется до снятия истории.
        const job = () => (async () => {
            const fs = await import('node:fs');
            if (!fs.existsSync(this.dir))
                fs.mkdirSync(this.dir, { recursive: true });
            const target = this.dir + '/phone.call';
            await fs.promises.writeFile(target, rawOut, 'utf-8');
            let fileItem = null;
            try { fileItem = await this.get_item('phone.call'); } catch { fileItem = null; }
            fileItem?.reset?.();
            const saveParams = {
                ...params,
                session: params.session?.uid ? params.session : { uid },
                filename: 'phone.call',
                post: rawOut,
                receivers,
            };
            let fileLog = null;
            if (fileItem)
                fileLog = await this._save_file_history(fileItem, saveParams);
            return { ok: true, time: fileLog?.time || 0 };
        })();
        const chain = (this._callSignalChain || Promise.resolve()).catch(() => {}).then(job);
        this._callSignalChain = chain.catch(() => {});
        return chain;
    },

    /** Получатели звонка для точки: все назначенные от неё и ниже + ближайший вышестоящий руководитель (без себя). */
    async call_candidates(params = {}) {
        if (this.ext) {
            const point = this._callPoint();
            if (point && point !== this)
                return point.call_candidates(params);
        }
        const selfUid = this._callUid(params);
        const out = [];
        const seen = new Set();
        const isValidUid = (s) => /^[\w.-]{1,64}$/.test(s) && !/^\.+$/.test(s) && !s.includes('..');
        const addUid = async (rawId) => {
            const id = String(rawId || '').trim();
            if (!id || id === selfUid || seen.has(id) || !isValidUid(id))
                return;
            seen.add(id);
            let user = null;
            try {
                const usersRoot = await globalThis.WORK?.$users;
                user = await usersRoot?.get_item?.('//' + id);
            }
            catch { user = null; }
            if (!user) {
                seen.delete(id);
                return;
            }
            const d = user.DATA || {};
            const enabled = typeof user._ownUserEnabledSync === 'function'
                ? user._ownUserEnabledSync()
                : (d.disabled !== true && d.enabled !== false && d.blocked !== true);
            if (!enabled) {
                seen.delete(id);
                return;
            }
            out.push(user);
        };
        const collectLocal = async (node) => {
            if (!node || typeof node._localRole !== 'function' || typeof node._declaredRolesSync !== 'function')
                return;
            let declared = {};
            try { declared = node._declaredRolesSync() || {}; } catch { declared = {}; }
            const roles = new Set(['USER', 'BOSS', ...Object.keys(declared)]);
            for (const roleId of roles) {
                let list = [];
                try { list = await node._localRole(roleId) || []; } catch { list = []; }
                for (const u of list)
                    await addUid(u?.id);
            }
            // $role может ссылаться на $structure или наследовать USER выше (эффективный владелец)
            if (typeof node.effectiveOwner === 'function') {
                try {
                    const owner = await node.effectiveOwner();
                    if (owner?.uid)
                        await addUid(owner.uid);
                }
                catch { /* нет эффективного владельца */ }
            }
        };
        // Ближайший вышестоящий руководитель (USER ближайшей родительской структуры/проекта/роли).
        for (let p = this.parent; p; p = p.parent) {
            const d = p.DATA || {};
            if (!(p === globalThis.WORK || d.isStructure === true || d.isProject === true || d.isRole === true))
                continue;
            let bossUid = '';
            try {
                if (typeof p.effectiveOwner === 'function') {
                    const owner = await p.effectiveOwner();
                    bossUid = owner?.uid || '';
                }
            }
            catch { bossUid = ''; }
            if (!bossUid && typeof p._localRole === 'function') {
                try {
                    const list = await p._localRole('USER') || [];
                    bossUid = list[0]?.id || '';
                }
                catch { bossUid = ''; }
            }
            if (!bossUid)
                bossUid = String(d.roleUser?.uid || '').trim();
            if (bossUid) {
                await addUid(bossUid);
                break;
            }
        }
        const queue = [{ node: this, depth: 0 }];
        const visited = new Set();
        let visitedCount = 0;
        const isStructureLike = (d) => d && (d.isStructure === true || d.isProject === true || d.isRole === true || d.isDepartment === true);
        while (queue.length && visitedCount < 400) {
            const { node, depth } = queue.shift();
            if (!node || depth > 10)
                continue;
            const key = String(node.path || node.short || node.id || '');
            if (key) {
                if (visited.has(key))
                    continue;
                visited.add(key);
            }
            visitedCount++;
            try { await node.init; } catch { /* узел без инициализации */ }
            await collectLocal(node);
            const d = node.DATA || {};
            if (d.usersContainer === true || d.modulesContainer === true || d.modelsContainer === true || d.isNodesContainer === true || d.isRegistry === true)
                continue;
            if (depth > 0 && !(isStructureLike(d) || d.container === true || d.rootSection === true))
                continue;
            let kids = [];
            try { kids = await Promise.resolve(node.items) || []; } catch { kids = []; }
            for (const kid of kids) {
                if (!kid) continue;
                try { await kid.init; } catch { /* узел без инициализации */ }
                const id = String(kid.id || '');
                if (!id || id[0] === '$' || id[0] === '#' || id[0] === '.' || kid.ext)
                    continue;
                const kd = kid.DATA || {};
                if (kd.usersContainer === true || kd.modulesContainer === true || kd.modelsContainer === true || kd.isNodesContainer === true || kd.isRegistry === true)
                    continue;
                if (!(isStructureLike(kd) || kd.container === true || kd.rootSection === true))
                    continue;
                queue.push({ node: kid, depth: depth + 1 });
            }
        }
        return out;
    },
};
