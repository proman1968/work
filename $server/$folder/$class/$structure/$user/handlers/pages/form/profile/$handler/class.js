import '/sources/modules/user-profile/user-profile.js';
export default {
  label: 'Профиль',
  description: 'Личные данные и контактная информация пользователя',
  icon: 'icons:account-circle',
  order: 15,
  async allowUse($context, params) {
    if (!$context?.id || $context?.DATA?.usersContainer)
      return false;
    const uid = $context?.constructor?.resolveUid?.(params) || params?.session?.uid || '';
    if (!uid || $context.id === uid)
      return false;
    if (globalThis.WORK?.DEV_MODE)
      return false;
    const isBoss = await globalThis.WORK?._isWorkBoss?.(params).catch(() => false);
    return !isBoss;
  },
  component: {
    template: /* html */`
        <style>
            :host {
                @apply --vertical;
                @apply --flex;
                overflow: hidden;
            }
        </style>
        <user-profile :$item flex></user-profile>
    `
  }
};
