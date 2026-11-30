export default {
    imports: '~/lib//tree.js',
    template: /* html */`
        <style>
            :host {
                @apply --vertical;
                @apply --flex;
                overflow: hidden;
            }
        </style>
        <item-tree flex :$item="storageFolder" show-size hide-system items-selector="entries" hide-tops="1" hide-roots="1"></item-tree>
    `,
    $item: null,
    get storageFolder() {
        return this.$item?.storage_folder;
    },
};
