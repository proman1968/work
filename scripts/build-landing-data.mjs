/**
 * Генератор начального снимка данных витрины (page-data.js) из каталога плагина licensing.
 *
 * Запуск: node scripts/build-landing-data.mjs
 *
 * Канонический владелец атомарных цен — ядро `sources/modules/license/index.js` (LICENSE_PRICING, SUPPORT_TIERS,
 * PAK_HARDWARE_SPEC, PACK_SEAT_LOTS); витринные метаданные, паки, услуги, франшиза и оферта — `PLUGINS/licensing/.../catalog.js`.
 * `page-data.js` — только сгенерированный снимок для первого рендера; лендинг обновляет коммерческие данные из
 * `/api/catalog` при загрузке (applyCatalog). Статические разделы (regions, districts, ai, vendor, icons) переносятся из
 * текущего файла без изменений. Синхронность снимка проверяет `tests/landing-pricing-sync.test.js`.
 */
import fs from 'node:fs';
import * as catalog from '../PLUGINS/licensing/$plugin/lib/catalog.js';

const pageDataPath = 'PLUGINS/landing/$plugin/$folder/$class/$structure/$server/handlers/pages/landing/$handler/page-data.js';
const src = fs.readFileSync(pageDataPath, 'utf8');
const json = src.replace(/^export default\s+/, '').replace(/;\s*$/, '');
const D = JSON.parse(json);

const clone = (v) => JSON.parse(JSON.stringify(v));

D.product = clone(catalog.PAK_PRODUCT);
D.tiers = clone(Object.values(catalog.SLA_TIERS));
D.discounts = clone(catalog.SEAT_VOLUME_DISCOUNTS);
D.franchise = clone(catalog.FRANCHISE_PROGRAM);
D.oferta = clone(catalog.PUBLIC_OFERTA);
D.packs = catalog.WORK_PACKS.map(p => ({
    ...clone(p),
    priceFromRub: catalog.calculatePackPrice(p.id, { withHardware: true }).totalRub,
    licenseOnlyPriceRub: catalog.calculatePackPrice(p.id, { withHardware: false }).totalRub,
}));
D.pricing = clone(catalog.PRICING);
D.soloMode = clone(catalog.SOLO_MODE);
D.additionalProducts = clone(catalog.ADDITIONAL_PRODUCTS);
D.hubSubscriptions = clone(catalog.HUB_SUBSCRIPTIONS);
D.modelApiTariffs = clone(catalog.MODEL_API_TARIFFS);

fs.writeFileSync(pageDataPath, 'export default ' + JSON.stringify(D) + ';\n', 'utf8');
console.log('page-data.js обновлён из каталога:', pageDataPath);
