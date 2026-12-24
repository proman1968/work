export default {
  label: 'Поддержка WORK',
  description: 'Персональный центр поддержки WORK: обращения, аналитика и сервисы пользователя',
  icon: 'odant:logo',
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
