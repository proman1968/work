export default {
  async allowUse($context, params) {
    if (!$context?.id)
      return false;
    if ($context?.DATA?.usersContainer)
      return true;
    const uid = $context?.constructor?.resolveUid?.(params) || params?.session?.uid || '';
    if (uid && $context.id === uid)
      return true;
    if (globalThis.WORK?.DEV_MODE)
      return true;
    return Boolean(await globalThis.WORK?._isWorkBoss?.(params).catch(() => false));
  },
};
