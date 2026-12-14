import '/~/lib/user-profile/user-tokens.js';
import '/~/lib/user-profile/user-token.js';
export default {
  label: 'Токены',
  title: 'Токены подключений',
  description: 'Персональные токены для расширения WORK Chrome Bridge и внешних ИИ-клиентов (MCP: OpenCode, Claude Code, Cursor).',
  icon: 'communication:vpn-key',
  order: 18,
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
  component: {
    template: /* html */`
        <style>
            :host {
                @apply --vertical;
                @apply --flex;
                overflow: hidden;
            }
        </style>
        <user-tokens :$item flex></user-tokens>
    `
  }
};
