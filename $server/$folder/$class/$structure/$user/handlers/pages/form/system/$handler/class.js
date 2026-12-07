export default {
  async allowUse($context, params) {
    if (!$context?.id)
      return false;
    if ($context?.DATA?.usersContainer)
      return true;
    if (globalThis.WORK?.DEV_MODE)
      return true;
    if (await globalThis.WORK?._isWorkBoss?.(params).catch(() => false))
      return true;
    const uid = $context?.constructor?.resolveUid?.(params) || params?.session?.uid || '';
    if (uid && $context.id === uid) {
      const scope = await globalThis.WORK?.my_scope?.(params).catch(() => null);
      if (scope?.isUnassigned)
        return false;
      return true;
    }
    return false;
  },
};
