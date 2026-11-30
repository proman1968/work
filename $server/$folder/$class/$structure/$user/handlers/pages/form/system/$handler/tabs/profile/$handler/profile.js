import '/sources/modules/user-profile/user-profile.js';

export default {
    template: /* html */`
        <style>
            :host {
                @apply --vertical;
                @apply --flex;
                overflow: hidden;
            }
        </style>
        <user-profile flex></user-profile>
    `,
};
