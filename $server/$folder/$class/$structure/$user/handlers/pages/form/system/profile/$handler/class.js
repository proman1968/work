import '/sources/modules/user-profile/user-profile.js';
export default {
  label: 'Профиль и токены',
  icon: 'icons:account-circle',
  order: 15,
  component: {
    template: /* html */`
        <style>
            :host {
                @apply --vertical;
                @apply --flex;
                overflow: hidden;
            }
        </style>
        <user-profile flex></user-profile>
    `
  }
};
