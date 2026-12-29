import test from 'node:test';
import assert from 'node:assert/strict';
import * as catalog from '../PLUGINS/licensing/$plugin/lib/catalog.js';
import * as core from '../sources/modules/license/index.js';
import pageData from '../PLUGINS/landing/$plugin/$folder/$class/$structure/$server/handlers/pages/landing/$handler/page-data.js';

const clone = (v) => JSON.parse(JSON.stringify(v));

test('Атомарные цены: единственный владелец — ядро LICENSE_PRICING/SUPPORT_TIERS, каталог наследует значения', () => {
    // Каталог не дублирует числа: его атомы совпадают со значениями ядра.
    assert.equal(catalog.PRICING.annualLicensePerSeatRub, core.LICENSE_PRICING.annualLicensePerSeatRub);
    assert.equal(catalog.PRICING.perpetualSeatRub, core.LICENSE_PRICING.perpetualSeatRub);
    assert.equal(catalog.PRICING.installationRub, core.LICENSE_PRICING.installationRub);
    assert.equal(catalog.PRICING.perpetualMultiplierYears, core.LICENSE_PRICING.perpetualMultiplierYears);
    for (const id of ['start', 'business', 'enterprise']) {
        assert.equal(catalog.SLA_TIERS[id].supportPricePerUserYearRub, core.SUPPORT_TIERS[id].supportPricePerUserYearRub);
        assert.equal(catalog.SLA_TIERS[id].pricePerUserYearRub, core.SUPPORT_TIERS[id].pricePerUserYearRub);
        assert.equal(catalog.SLA_TIERS[id].licensePricePerUserYearRub, core.SUPPORT_TIERS[id].licensePricePerUserYearRub);
    }
    assert.equal(catalog.getPackById('business').hardwarePriceRub, core.PAK_HARDWARE_SPEC.hardwarePriceRub);
    assert.equal(core.PAK_HARDWARE_SPEC.basePriceRub, core.PAK_HARDWARE_SPEC.hardwarePriceRub + core.LICENSE_PRICING.installationRub + core.PAK_HARDWARE_SPEC.baseSeats * core.LICENSE_PRICING.perpetualSeatRub);

    // Производные каталога наследуют ядро (без ручных дублей).
    assert.equal(catalog.PAK_PRODUCT.basePriceRub, core.PAK_HARDWARE_SPEC.basePriceRub);
    assert.equal(catalog.PAK_PRODUCT.baseLicensePriceRub, core.PAK_HARDWARE_SPEC.baseLicensePriceRub);
    assert.equal(catalog.PAK_PRODUCT.baseSeats, core.PAK_HARDWARE_SPEC.baseSeats);
    assert.equal(catalog.BASE_LICENSE_PRODUCT.priceRub, core.PACK_SEAT_LOTS.business * core.LICENSE_PRICING.perpetualSeatRub);
    assert.equal(catalog.BASE_LICENSE_PRODUCT.baseSeats, core.PACK_SEAT_LOTS.business);
    const installProd = catalog.ADDITIONAL_PRODUCTS.find(p => p.id === 'installation-service');
    assert.equal(installProd.priceRub, catalog.PRICING.installationRub);
    for (const id of ['start', 'business', 'corporate']) {
        assert.equal(catalog.getPackById(id).hardwarePriceRub, core.PACK_HARDWARE_PRICES[id]);
        assert.equal(catalog.getPackById(id).seats, core.PACK_SEAT_LOTS[id]);
    }

    // Котировки ядра для всех паков: with_hardware = платформа + инсталляция + лот вечных мест.
    assert.equal(core.calculateLicenseQuote({ packId: 'start', baseMode: 'with_hardware', addonSeats: 0 }).totalRub, 1_700_000);
    assert.equal(core.calculateLicenseQuote({ packId: 'business', baseMode: 'with_hardware', addonSeats: 0 }).totalRub, 4_700_000);
    assert.equal(core.calculateLicenseQuote({ packId: 'corporate', baseMode: 'with_hardware', addonSeats: 0 }).totalRub, 11_850_000);
    assert.equal(core.calculateLicenseQuote({ packId: 'start', baseMode: 'license_only', addonSeats: 0 }).totalRub, 1_200_000);
});

test('page-data.js — снимок каталога (генерируется scripts/build-landing-data.mjs, без ручных расхождений)', () => {
    assert.deepEqual(pageData.pricing, clone(catalog.PRICING));
    assert.deepEqual(pageData.tiers, clone(Object.values(catalog.SLA_TIERS)));
    assert.deepEqual(pageData.discounts, clone(catalog.SEAT_VOLUME_DISCOUNTS));
    assert.deepEqual(pageData.franchise, clone(catalog.FRANCHISE_PROGRAM));
    assert.deepEqual(pageData.oferta, clone(catalog.PUBLIC_OFERTA));
    assert.deepEqual(pageData.soloMode, clone(catalog.SOLO_MODE));
    assert.deepEqual(pageData.additionalProducts, clone(catalog.ADDITIONAL_PRODUCTS));
    assert.deepEqual(pageData.hubSubscriptions, clone(catalog.HUB_SUBSCRIPTIONS));
    assert.deepEqual(pageData.modelApiTariffs, clone(catalog.MODEL_API_TARIFFS));
    assert.deepEqual(pageData.product, clone(catalog.PAK_PRODUCT));
    assert.deepEqual(
        pageData.packs.map(p => ({ id: p.id, seats: p.seats, priceFromRub: p.priceFromRub, licenseOnlyPriceRub: p.licenseOnlyPriceRub })),
        catalog.WORK_PACKS.map(p => ({
            id: p.id,
            seats: p.seats,
            priceFromRub: catalog.calculatePackPrice(p.id, { withHardware: true }).totalRub,
            licenseOnlyPriceRub: catalog.calculatePackPrice(p.id, { withHardware: false }).totalRub,
        })),
    );
    // Паки: «Старт» от 1,7 млн (без железа 1,2 млн), «Бизнес» от 4,7 млн (4 млн), «Корпорация» 11,85 млн (8 млн).
    const byId = Object.fromEntries(pageData.packs.map(p => [p.id, p]));
    assert.equal(byId.start.priceFromRub, 1_700_000);
    assert.equal(byId.start.licenseOnlyPriceRub, 1_200_000);
    assert.equal(byId.business.priceFromRub, 4_700_000);
    assert.equal(byId.business.licenseOnlyPriceRub, 4_000_000);
    assert.equal(byId.corporate.priceFromRub, 11_850_000);
    assert.equal(byId.corporate.licenseOnlyPriceRub, 8_000_000);
});

test('evaluateLicenseState симметричен хабу: без активной поддержки уровень SLA = start, с активной — тариф лицензии', () => {
    const now = Date.now();
    const expired = core.evaluateLicenseState({
        licenseId: 'TEST-EXPIRED', issuedAt: now - 400 * 86400000, baseActivated: true, baseSeats: 10,
        support: { tier: 'enterprise', includedUntil: now - 1000 },
        addonSubscriptions: [],
    }, now);
    assert.equal(expired.support.active, false);
    assert.equal(expired.support.tier, 'start');
    const active = core.evaluateLicenseState({
        licenseId: 'TEST-ACTIVE', issuedAt: now, baseActivated: true, baseSeats: 10,
        support: { tier: 'enterprise', includedUntil: now + 86400000 },
        addonSubscriptions: [],
    }, now);
    assert.equal(active.support.active, true);
    assert.equal(active.support.tier, 'enterprise');
});

test('База партнёрской скидки — только лицензии на места (без железа, инсталляции, поддержки и услуг)', () => {
    const q = catalog.calculateOrderQuote({ includeBasePak: true, tier: 'business', addonSeats: 3, years: 1 });
    assert.equal(q.licenseAmountRub, 4_000_000 + 3 * 16_000, '10 вечных мест + 3 годовые лицензии; поддержка и железо не входят');
    assert.equal(q.addonsSupportAmountRub, 3 * 10_000);
    assert.equal(q.addonsLicenseAmountRub, 3 * 16_000);

    const qSupport = catalog.calculateOrderQuote({ supportRenewalSeats: 10, supportTier: 'enterprise', supportYears: 2, extraProductIds: ['ai-finetune-pack'] });
    assert.equal(qSupport.licenseAmountRub, 0, 'Продление поддержки и услуги не входят в базу скидки партнёра');

    const qOnlyAddons = catalog.calculateOrderQuote({ tier: 'business', addonSeats: 10, years: 1 });
    assert.equal(qOnlyAddons.addonsLicenseAmountRub, 144_000, '10 × 16 000 со скидкой −10%');
    assert.equal(qOnlyAddons.addonsSupportAmountRub, 90_000, '10 × 10 000 со скидкой −10%');
    assert.equal(qOnlyAddons.licenseAmountRub, 144_000);
});
