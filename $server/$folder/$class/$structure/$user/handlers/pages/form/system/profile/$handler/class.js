import '/sources/modules/user-profile/user-profile.js';
export default {
  label: 'Профиль',
  icon: 'icons:account-circle',
  order: 15,
  allowUse($context) {
    return !$context?.DATA?.usersContainer;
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
        <user-profile :$item flex></user-profile>
    `
  }
};
