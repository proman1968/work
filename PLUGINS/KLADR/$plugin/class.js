async function loadKladrLib(item) {
    const pathMod = await import('node:path');
    const { pathToFileURL } = await import('node:url');
    const raw = await item.get_item('~/lib/kladr.js');
    const f = Array.isArray(raw) ? raw.at(-1) : raw;
    if (!f?.real_dir)
        throw new Error('Файл ~/lib/kladr.js не найден');
    // $file.real_dir — путь к самому файлу, а не к папке: join с id задваивал имя (kladr.js/kladr.js).
    const abs = pathMod.resolve(String(f.real_dir));
    const filePath = pathMod.extname(abs) ? abs : pathMod.join(abs, f.id || 'kladr.js');
    return import(pathToFileURL(filePath).href);
}

export default {
    excludeFromDistro: true,
    category: 'Данные',
    disabled: true,
    label: 'КЛАДР и МВД',
    icon: 'carbon:map-boundary',
    ACCESS: {
        kladr_search: 'read',
        kladr_seed_base: 'write',
        kladr_import_rows: 'write',
    },
    async kladr_search(params = {}) {
        const { searchOfflineKladr } = await loadKladrLib(this);
        const kind = String(params.kind || params.post?.kind || 'region');
        const query = String(params.query || params.post?.query || '');
        const limit = Number(params.limit || params.post?.limit || 30);
        const offline = searchOfflineKladr({ kind, query, limit });
        return { ok: true, kind, items: offline };
    },
    async kladr_seed_base(params = {}) {
        await this.assertAccess(params, this.constructor.ACCESS_LEVEL.BOSS);
        const { seedKladrToDb } = await loadKladrLib(this);
        return seedKladrToDb({ pointPath: this.path });
    },
    async kladr_import_rows(params = {}) {
        await this.assertAccess(params, this.constructor.ACCESS_LEVEL.BOSS);
        const { importKladrRows } = await loadKladrLib(this);
        const post = params.post || params;
        return importKladrRows({ pointPath: this.path, kind: post.kind || 'mvd', rows: post.rows || [] });
    },
};
