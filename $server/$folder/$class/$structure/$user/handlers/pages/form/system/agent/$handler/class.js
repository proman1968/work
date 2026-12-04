export default {
  async allowUse($context, params) {
    if (!$context?.id || $context?.DATA?.usersContainer)
      return false;
    const uid = $context?.constructor?.resolveUid?.(params) || params?.session?.uid || '';
    if (globalThis.WORK?.DEV_MODE)
      return true;
    if (uid && $context.id === uid) {
      const scope = await globalThis.WORK?.my_scope?.(params).catch(() => null);
      return Boolean(scope?.hasAnyRole || scope?.isWorkBoss);
    }
    return Boolean(await globalThis.WORK?._isWorkBoss?.(params).catch(() => false));
  },
};
