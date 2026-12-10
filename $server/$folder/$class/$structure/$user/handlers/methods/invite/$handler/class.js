/**
 * Приглашение нового пользователя на сервер WORK (доступно в контейнере /USERS).
 */
export default {
    icon: 'social:person-add',
    label: 'Пригласить пользователя',
    description: 'Отправить одноразовую ссылку или приглашение по email, телефону или мессенджеру',
    isAction: true,
    roles: ['BOSS'],
    order: 5,
    allowUse($context) {
        return Boolean($context?.DATA?.usersContainer);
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
                TITLE: { label: 'Пригласить пользователя', icon: 'social:person-add' },
                CANCEL: { label: 'Закрыть', icon: 'icons:close' },
            });
        }
        catch (err) {
            if (!(err instanceof WORK.CancelError))
                console.warn('[invite]', err);
        }
    },
};
