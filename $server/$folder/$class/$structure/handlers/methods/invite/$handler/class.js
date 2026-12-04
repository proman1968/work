/**
 * Приглашение нового или существующего пользователя на рабочее место активной структуры ($structure) для BOSS.
 */
export default {
    icon: 'icons:person-add',
    label: 'Пригласить',
    roles: ['BOSS'],
    isButton: true,
    order: 5,
    allowUse($context) {
        return Boolean($context && !$context.DATA?.isUser && !$context.DATA?.usersContainer);
    },
    async execute() {
        const target = await (this.$context || this.$item?.$context || this.$item);
        if (!target)
            return;
        await import('/$server/$folder/lib/invite/invite.js');
        const el = ODA.createComponent('work-invite-dialog', { $item: target });
        try {
            await WORK.showDialog(el, {
                allowClose: true,
                TITLE: { label: 'Пригласить пользователя', icon: 'icons:person-add' },
                CANCEL: { label: 'Закрыть', icon: 'icons:close' },
            });
        }
        catch (err) {
            if (!(err instanceof WORK.CancelError))
                console.warn('[invite]', err);
        }
    },
};
