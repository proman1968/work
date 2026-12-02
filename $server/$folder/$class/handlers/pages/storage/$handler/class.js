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
    cleanStructure: false,
    itemsSelector: 'entries',
    _resolvedStorageFolder: null,
    async ready() {
      await this._switchToStorageFolder();
    },
    async attached() {
      await this._switchToStorageFolder();
    },
    $observers: {
      async _itemChanged($item) {
        if ($item && $item !== this._resolvedStorageFolder) {
          await this._switchToStorageFolder();
        }
      }
    },
    async _switchToStorageFolder() {
      const src = this.$item;
      if (!src || src === this._resolvedStorageFolder) return;
      this.$context = src;
      const sf = await src.storage_folder;
      if (sf && this.$item === src) {
        this._resolvedStorageFolder = sf;
        this.$item = sf;
      }
    },
    $public: {
      get allowUse() {
        return this.$item?.constructor?.name !== '$file';
      }
    }
  }
};
