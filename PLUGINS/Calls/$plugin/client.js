/**
 * Клиентский вход плагина «Звонки».
 * Загружается ядром для активного корневого плагина (`$plugin/client.js`):
 * действие шапки формы, приём сигналов `phone.call`, экран звонка в общем оверлее проводника.
 */
import { RTCCaller } from './lib/call.js';
import { registerCallUsersList } from './lib/call-users-list.js';

function isUserOnline($user) {
    return Boolean($user?.DATA?.online ?? $user?.online);
}

async function resolveCallCandidates(item) {
    if (!item)
        return [];
    const uid = WORK?.uid || '';
    if (item.DATA?.isUser || item.isUser) {
        if (item.DATA?.disabled === true || item.DATA?.enabled === false || item.DATA?.blocked === true)
            return [];
        return (uid && item.id && item.id !== uid) ? [item] : [];
    }
    try {
        const raw = typeof item.fetch === 'function' ? await item.fetch('call_candidates', {}, {}).catch(() => []) : [];
        const seen = new Set();
        const out = [];
        for (const u of (Array.isArray(raw) ? raw : [])) {
            const id = u?.id;
            if (!id || id === uid || seen.has(id))
                continue;
            seen.add(id);
            out.push(u);
        }
        out.sort((a, b) => {
            const onlineDiff = Number(isUserOnline(b)) - Number(isUserOnline(a));
            if (onlineDiff) return onlineDiff;
            return String(a?.label || a?.DATA?.label || a?.id || '').localeCompare(String(b?.label || b?.DATA?.label || b?.id || ''), 'ru');
        });
        return out;
    }
    catch {
        return [];
    }
}

/** Действие «Позвонить/Записать видео» в шапке формы (вызывается общим механизмом действий плагинов). */
export async function handleCallAction({ item: cur } = {}) {
    if (!cur)
        return;
    const rtc = RTCCaller;
    const uid = WORK?.uid || '';
    const isUser = cur.DATA?.isUser === true || cur.isUser === true;
    const isDisabled = cur.DATA?.disabled === true || cur.DATA?.enabled === false || cur.DATA?.blocked === true;
    if (isUser) {
        if (uid && cur.id === uid) {
            await rtc.startRecord(cur);
            return;
        }
        if (isDisabled) {
            ODA.toast?.('Пользователь отключён', { kind: 'info' });
            return;
        }
        if (isUserOnline(cur))
            await rtc.startCall(cur, [cur.id]);
        else
            await rtc.startRecord(cur, [cur.id]);
        return;
    }
    const candidates = await resolveCallCandidates(cur);
    if (!candidates.length) {
        // В точке никого нет — сразу записываем видеообращение в историю этой точки.
        await rtc.startRecord(cur);
        return;
    }
    const el = ODA.createComponent('call-users-list', { users: candidates });
    if (candidates.length === 1)
        el.selectedUsers = [candidates[0]];
    const updateEnable = () => {
        const selected = Array.isArray(el.selectedUsers) ? el.selectedUsers : [];
        const count = selected.length;
        const onlineCount = selected.filter(isUserOnline).length;
        const host = el.domParent;
        if (!host) return;
        if (host.OK) {
            const label = onlineCount > 0
                ? `Позвонить (${count})`
                : (count > 0 ? `Записать видео (${count})` : 'Записать видео');
            const icon = onlineCount > 0 ? 'communication:call' : 'av:videocam';
            if (host.OK.label !== label || host.OK.icon !== icon)
                host.OK = { ...host.OK, label, icon };
        }
        if (Array.isArray(host.BUTTONS) && host.BUTTONS.length) {
            const btn = host.BUTTONS[0];
            const disabled = count === 0;
            if (Boolean(btn.disabled) !== disabled)
                host.BUTTONS = [{ ...btn, disabled }, ...host.BUTTONS.slice(1)];
        }
    };
    el.addEventListener('changed', updateEnable);
    try {
        setTimeout(() => { updateEnable(); }, 50);
        const res = await WORK.showDialog(el, {
            allowClose: true,
            TITLE: { label: 'Позвонить', icon: 'communication:call' },
            OK: { label: 'Позвонить', icon: 'communication:call', result: 'ok' },
            BUTTONS: [{
                label: 'Записать видео',
                icon: 'av:videocam',
                tap: () => el.domParent?.close('record'),
            }],
            CANCEL: { label: 'Отмена', icon: 'icons:close' },
        });
        const selected = [...(el.selectedUsers || [])];
        if (res === 'record') {
            await rtc.startRecord(cur, selected.map(u => u.id));
            return;
        }
        if (res === 'ok') {
            const onlineSelected = selected.filter(isUserOnline);
            const offlineSelected = selected.filter(u => !isUserOnline(u));
            if (onlineSelected.length)
                await rtc.startCall(cur, onlineSelected.map(u => u.id), { offline: offlineSelected.map(u => u.id) });
            else
                await rtc.startRecord(cur, selected.map(u => u.id));
        }
    }
    catch (err) {
        if (!(err instanceof WORK.CancelError))
            console.log(err);
    }
    finally {
        el.removeEventListener('changed', updateEnable);
    }
}

function actionMeta({ item } = {}) {
    const cur = item || {};
    const own = (cur.DATA?.isUser === true || cur.isUser === true) && cur.id === WORK?.uid;
    return own
        ? { icon: 'av:videocam', title: 'Записать видео', label: 'Записать видео' }
        : { icon: 'communication:call', title: 'Позвонить', label: 'Позвонить' };
}

export function initCallsPlugin() {
    try {
        if (typeof WORK === 'function' && !customElements.get('call-users-list'))
            registerCallUsersList(WORK);
    }
    catch (err) { console.warn('[calls] register users list', err?.message || err); }
    if (typeof WORK === 'function') {
        WORK.registerPluginAction?.('calls.call', { run: handleCallAction, meta: actionMeta });
        WORK.plugins ??= {};
        WORK.plugins.calls = { RTCCaller, handleCallAction, actionMeta };
    }
    if (typeof window === 'undefined' || window !== WORK?.top)
        return;
    RTCCaller.init().catch?.(() => {});
    if (WORK._callsWsBound)
        return;
    WORK._callsWsBound = true;
    WORK.wsEvents?.addEventListener?.('ws:message', (e) => {
        const data = e?.detail;
        if (data?.type !== 'phone.call')
            return;
        try { RTCCaller.onmessage(JSON.parse(data.message)); }
        catch (err) { console.warn('[calls] ws message', err?.message || err); }
    });
}

initCallsPlugin();

export { RTCCaller };
