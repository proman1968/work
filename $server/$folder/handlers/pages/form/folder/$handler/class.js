export default {
    icon: 'fontawesome:r-folder-open',
    label: 'Файлы',
    order: 10,
    default: true,
    component: {
        imports: '~/lib//tree.js',
        template: /* html */`
            <style>
                :host {
                    @apply --vertical;
                    overflow-y: hidden;
                    @apply --content;
                }
            </style>
            <item-tree flex :$item="storage" show-size hide-system items-selector="entries" hide-tops="1" hide-roots="1"></item-tree>
        `,
        get storage() {
            return this.$item?.storage_folder;
        },
    },
};
