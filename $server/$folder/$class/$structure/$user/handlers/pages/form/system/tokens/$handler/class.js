import '/sources/modules/user-profile/user-tokens.js';
export default {
  label: 'Токены',
  title: 'Токены подключений',
  description: 'Персональные токены для расширения WORK Chrome Bridge и внешних ИИ-клиентов (MCP: OpenCode, Claude Code, Cursor).',
  icon: 'communication:vpn-key',
  order: 18,
  allowUse($context, params) {
    if (!$context?.id || $context?.DATA?.usersContainer)
      return false;
    const uid = $context?.constructor?.resolveUid?.(params) || params?.session?.uid || '';
    return Boolean(uid && $context.id === uid);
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
