import '/~/lib/user-profile/user-profile.js';
export default {
  label: 'Профиль',
  description: 'Личные данные, фотография и контактный e-mail учётной записи',
  icon: 'icons:account-circle',
  order: 15,
  default: true,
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
