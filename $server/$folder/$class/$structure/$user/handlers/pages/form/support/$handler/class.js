export default {
  label: 'Поддержка',
  description: 'Персональный центр поддержки: обращения, аналитика и сервисы пользователя',
  icon: 'icons:help',
  order: 90,
  layout: 'sidebar',
  async allowUse($context, params) {
    if (!$context?.id || $context?.DATA?.usersContainer)
      return false;
    const uid = $context?.constructor?.resolveUid?.(params) || params?.session?.uid || '';
    if (uid && $context.id === uid)
      return true;
    return Boolean(await globalThis.WORK?._isWorkBoss?.(params).catch(() => false));
  },
};
