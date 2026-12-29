/**
 * Бесплатная выдача лицензии (подарок) фиксируется финансово:
 * заказ-подарок (номинал, скидка 100% «подарок», обязательная причина) + проводка
 * Дт platform:gifts → Кт platform:gift_revenue в едином ledger billing + отчёт «сколько подарили».
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

test('заказ-подарок: обязательная причина, номинал, скидка 100%, сводка за период', async () => {
    const { LicenseStore } = await import('../PLUGINS/licensing/$plugin/lib/store.js');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'work-gift-order-'));
    try {
        const store = new LicenseStore({ dataDir: tmp, autoRecover: false });
        assert.throws(() => store.createGiftOrder({ nominalAmountRub: 1000, reason: '' }), /причину/);
        assert.throws(() => store.createGiftOrder({ nominalAmountRub: -5, reason: 'Партнёр' }), /Некорректный номинал/);
        const order = store.createGiftOrder({
            title: 'Лицензия WORK-PAK-1',
            nominalAmountRub: 4000000,
            reason: 'Партнёрская выдача',
            ownerEmail: 'partner@example.com',
            licenseId: 'WORK-PAK-1',
            issuedBy: 'USR-BOSS',
        });
        assert.match(order.orderId, /^GFT-/);
        assert.equal(order.kind, 'gift');
        assert.equal(order.nominalAmountRub, 4000000);
        assert.equal(order.discountPercent, 100);
        assert.equal(order.discountKind, 'gift');
        assert.equal(order.amountRub, 0, 'денег за подарок не получено');
        assert.equal(order.status, 'paid');
        assert.equal(order.reason, 'Партнёрская выдача');
        assert.equal(order.ledgerPosted, false);
        const marked = store.markGiftOrderPosted(order.orderId, { entryId: 'LED-TEST' });
        assert.equal(marked.ledgerPosted, true);
        assert.equal(marked.ledgerEntryId, 'LED-TEST');
        const summary = store.getGiftOrdersSummary();
        assert.equal(summary.count, 1);
        assert.equal(summary.nominalTotalRub, 4000000);
        assert.equal(store.getGiftOrdersSummary({ from: Date.now() + 1000 }).count, 0, 'период фильтрует');
    }
    finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }
});

test('billing: проводка подарка (Дт подарки → Кт выручка по подаркам), отчёт «сколько подарили» и реестр', async () => {
    const { createBillingHub } = await import('../PLUGINS/billing/$plugin/lib/billing.js');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'work-gift-billing-'));
    try {
        const hub = createBillingHub({ dataDir: tmp });
        assert.throws(() => hub.postGiftEntry({ nominalAmountRub: 0, refId: 'GFT-1' }), /положительным/);
        const res = hub.postGiftEntry({ nominalAmountRub: 150000, refId: 'GFT-1', title: 'Подарок 1' });
        assert.equal(res.ok, true);
        assert.equal(res.entry.kind, 'gift');
        assert.equal(res.entry.debitAccount, 'platform:gifts');
        assert.equal(res.entry.creditAccount, 'platform:gift_revenue');
        assert.equal(res.entry.amount, 150000);
        hub.postGiftEntry({ nominalAmountRub: 50000, refId: 'GFT-2', title: 'Подарок 2' });
        assert.equal(hub.getGiftedTotal(), 200000);
        assert.equal(hub.getGiftedTotal({ from: Date.now() + 5000 }), 0);
        const entries = hub.listGiftEntries();
        assert.equal(entries.length, 2);
        assert.equal(entries[0].refId, 'GFT-2', 'реестр — новые сверху');
        hub.close();
    }
    finally {
        try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); } catch { /* WAL */ }
    }
});

test('_recordGiftIssue: заказ-подарок + проводка через sibling billing; без billing — заказ с пометкой', async () => {
    const { LicenseStore } = await import('../PLUGINS/licensing/$plugin/lib/store.js');
    const { createBillingHub } = await import('../PLUGINS/billing/$plugin/lib/billing.js');
    const licensing = (await import('../PLUGINS/licensing/$plugin/class.js')).default;
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'work-gift-wire-'));
    try {
        const billing = createBillingHub({ dataDir: path.join(tmp, 'billing') });
        const store = new LicenseStore({ dataDir: path.join(tmp, 'hub'), autoRecover: false });
        const billingPlugin = {
            DATA: { billingHub: true, disabled: false },
            init: async () => null,
            _billing_post_gift: async (p) => billing.postGiftEntry(p),
        };
        const fakeThis = { $parent: { children: [billingPlugin] }, _findBillingSibling: licensing._findBillingSibling };
        const hub = { store };
        const res = await licensing._recordGiftIssue.call(fakeThis, {
            hub,
            payload: { uid: 'USR-BOSS' },
            nominalAmountRub: 250000,
            title: 'Лицензия плагина mod-1',
            moduleId: 'mod-1',
            ownerAccountId: 'USR-CLIENT',
            ownerEmail: 'client@example.com',
            reason: 'Компенсация сбоя',
        });
        assert.ok(res.order.orderId.startsWith('GFT-'));
        assert.equal(res.order.discountPercent, 100);
        assert.equal(res.order.nominalAmountRub, 250000);
        assert.equal(res.order.issuedBy, 'USR-BOSS');
        assert.equal(res.ledgerError, '');
        assert.ok(res.ledger?.entryId, 'проводка проведена');
        assert.equal(store.state.orders[res.order.orderId].ledgerPosted, true);
        assert.equal(billing.getGiftedTotal(), 250000, 'billing знает, сколько подарили');
        // Без billing: заказ создаётся, но помечается «без проводки»
        const noBillingThis = { $parent: { children: [] }, _findBillingSibling: licensing._findBillingSibling };
        const res2 = await licensing._recordGiftIssue.call(noBillingThis, {
            hub,
            nominalAmountRub: 1000,
            title: 'Лицензия X',
            reason: 'Подарок',
        });
        assert.equal(res2.ledger, null);
        assert.match(res2.ledgerError, /billing/);
        assert.equal(store.state.orders[res2.order.orderId].ledgerPosted, false);
        // Причина обязательна
        await assert.rejects(() => licensing._recordGiftIssue.call(fakeThis, {
            hub, nominalAmountRub: 1000, title: 'X', reason: '',
        }), /причину/);
        billing.close();
        try { store.close?.(); } catch { /* ignore */ }
    }
    finally {
        try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); } catch { /* WAL */ }
    }
});
