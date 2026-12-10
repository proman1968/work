/**
 * Закрепление/открепление пользователя в персональном списке контактов текущего пользователя.
 */
async function resolveSelfPinnedSet(handler, params) {
    const selfUid = handler?.constructor?.resolveUid?.(params) || params?.session?.uid || '';
    if (!selfUid)
        return { selfUid: '', pinnedSet: new Set() };
    let selfItem = await globalThis.WORK?._resolveSelfUserItem?.({ ...params, uid: '', post: undefined }).catch(() => null);
    if (!selfItem) {
        const sUser = params?.session?.$user;
        if (sUser && sUser !== globalThis.WORK && sUser.id === selfUid)
            selfItem = sUser;
    }
    if (!selfItem)
        return { selfUid, pinnedSet: new Set() };
    await selfItem.init?.catch?.(() => {});
    const raw = selfItem.DATA?.settings?.pinnedUsers;
    return {
        selfUid,
        pinnedSet: new Set(Array.isArray(raw) ? raw.map(String).filter(Boolean) : []),
    };
}

export default {
    icon: async function ($context, params) {
        const targetId = String($context?.id || '');
        if (!targetId)
            return 'carbon:pin';
        const { selfUid, pinnedSet } = await resolveSelfPinnedSet(this, params);
        return (selfUid && selfUid !== targetId && pinnedSet.has(targetId))
            ? 'carbon:pin-filled'
            : 'carbon:pin';
    },
    label: async function ($context, params) {
        const targetId = String($context?.id || '');
        if (!targetId)
            return 'Закрепить';
        const { selfUid, pinnedSet } = await resolveSelfPinnedSet(this, params);
        return (selfUid && selfUid !== targetId && pinnedSet.has(targetId))
            ? 'Открепить'
            : 'Закрепить';
    },
    description: 'Закрепить или открепить пользователя вверху списка',
    isMenu: true,
    order: 10,
    allowUse($context, params) {
        if (!$context || $context.DATA?.usersContainer === true || $context.DATA?.isUser !== true)
            return false;
        const selfUid = this.constructor?.resolveUid?.(params) || params?.session?.uid || '';
        if (!selfUid)
            return false;
        return String($context.id || '') !== String(selfUid);
    },
    async execute() {
        const target = await (this.$context || this.$item?.$context || this.$item);
        const targetId = String(target?.id || '');
        if (!targetId || !globalThis.WORK?.uid || targetId === globalThis.WORK.uid)
            return;
        if (!globalThis.WORK._userSettingsLoaded && typeof globalThis.WORK.loadUserSettings === 'function')
            await globalThis.WORK.loadUserSettings().catch(() => {});
        const cur = Array.isArray(globalThis.WORK.userSettings?.pinnedUsers)
            ? globalThis.WORK.userSettings.pinnedUsers.map(String).filter(Boolean)
            : [];
        const isPinned = cur.includes(targetId);
        const nextPinned = isPinned
            ? cur.filter(id => id !== targetId)
            : [...cur, targetId];
        await globalThis.WORK.saveUserSettings({ pinnedUsers: nextPinned });
    },
};
