import '/sources/modules/user-profile/user-tokens.js';
export default {
  label: 'Токены',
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
