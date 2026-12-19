import '/~/lib/user-profile/user-tokens.js';
export default {
  label: 'Доступ (MCP)',
  title: 'Доступ (MCP)',
  description: 'Токены для подключения внешних ИИ-клиентов (OpenCode, Claude Code, Cursor) к этому узлу по протоколу MCP',
  icon: 'communication:vpn-key',
  order: 25,
  allowSave: false,
  component: {
    template: /* html */`
        <style>
            :host {
                @apply --vertical;
                @apply --flex;
                overflow: hidden;
            }
        </style>
        <user-tokens :$item="$item || $context" flex></user-tokens>
    `
  }
};
