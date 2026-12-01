export default {
  icon: 'bootstrap:database-fill-gear',
  /** Хранилище — только роль BOSS. */
  roles: ['BOSS'],
  component: {
    imports: '~/lib//explorer.js',
    extends: 'item-explorer',
    hideTops: 0,
    hideRoots: 1,
    showSize: true,
    itemsSelector: 'entries',
    async ready() {
      if (this.$item) {
        this.$context = this.$item;
        this.$item = undefined;
        this.$item = await this.$context.storage_folder;
      }
    },
    $public: {
      get allowUse() {
        return this.$item?.constructor?.name !== '$file';
      }
    }
  }
};
