export default {
  async allowUse($context, params) {
    if (!$context?.id || $context?.DATA?.usersContainer)
      return false;
    const uid = $context?.constructor?.resolveUid?.(params) || params?.session?.uid || '';
    if (uid && $context.id === uid)
      return true;
    if (globalThis.WORK?.DEV_MODE)
      return true;
    const roles = await globalThis.WORK?.roles?.(params).catch(() => []);
    return Array.isArray(roles) && roles.includes('BOSS');
  },
};
