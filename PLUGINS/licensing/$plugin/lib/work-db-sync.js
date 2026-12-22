/**
 * Миграция боевого хранилища legacy `license-server` (`store.json` + `authority-key.json`)
 * в `#system/` плагина `work-support` и синхронизация сущностей в штатные классы данных WORK.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

/**
 * Проверить целостность пары ключей Ed25519 (`authority-key.json`).
 */
export function verifyAuthorityKeyPair(keyObj) {
    if (!keyObj?.privateKey || !keyObj?.publicKey)
        return { ok: false, error: 'Отсутствует privateKey или publicKey' };
    try {
        const priv = crypto.createPrivateKey({
            key: Buffer.from(keyObj.privateKey, 'base64'),
            format: 'der',
            type: 'pkcs8',
        });
        const pub = crypto.createPublicKey({
            key: Buffer.from(keyObj.publicKey, 'base64'),
            format: 'der',
            type: 'spki',
        });
        const probe = Buffer.from('work-support-key-verify', 'utf-8');
        const sig = crypto.sign(null, probe, priv);
        const valid = crypto.verify(null, probe, pub, sig);
        return { ok: valid, error: valid ? '' : 'Подпись не совпала с публичным ключом' };
    }
    catch (err) {
        return { ok: false, error: String(err?.message || err) };
    }
}

/**
 * Одноразовая миграция данных и ключа ЦС из директории legacy `license-server` в `#system/` плагина `work-support`.
 */
export function migrateLegacyLicenseStore({
    legacyDir,
    targetDataDir,
    overwrite = false,
} = {}) {
    if (!legacyDir || !fs.existsSync(legacyDir))
        throw new Error(`Директория исходного хранилища не найдена: ${legacyDir}`);
    const absLegacy = path.resolve(legacyDir);
    const absTarget = path.resolve(targetDataDir);
    fs.mkdirSync(absTarget, { recursive: true });

    const srcStore = path.join(absLegacy, 'store.json');
    const dstStore = path.join(absTarget, 'store.json');
    const srcKey = path.join(absLegacy, 'authority-key.json');
    const dstKey = path.join(absTarget, 'authority-key.json');
    const srcMail = path.join(absLegacy, 'mail.json');
    const dstMail = path.join(absTarget, 'mail.json');

    const report = {
        ok: true,
        migratedStore: false,
        migratedAuthorityKey: false,
        migratedMail: false,
        authorityKeyVerified: false,
        counts: { accounts: 0, licenses: 0, orders: 0, tickets: 0, partners: 0, servers: 0 },
    };

    if (fs.existsSync(srcStore)) {
        if (fs.existsSync(dstStore) && !overwrite)
            throw new Error(`В целевой папке уже существует store.json (${dstStore}). Передайте overwrite: true для замены.`);
        const parsed = JSON.parse(fs.readFileSync(srcStore, 'utf-8'));
        // Валидируем и подсчитываем сущности перед копированием
        report.counts.accounts = Object.keys(parsed?.accounts || parsed?.users || {}).length;
        report.counts.licenses = Object.keys(parsed?.licenses || {}).length;
        report.counts.orders = Object.keys(parsed?.orders || {}).length;
        report.counts.tickets = Object.keys(parsed?.tickets || {}).length;
        report.counts.partners = Object.keys(parsed?.partners || {}).length;
        report.counts.servers = buildServerRecords(parsed).length;
        fs.copyFileSync(srcStore, dstStore);
        report.migratedStore = true;
    }

    if (fs.existsSync(srcKey)) {
        const keyObj = JSON.parse(fs.readFileSync(srcKey, 'utf-8'));
        const check = verifyAuthorityKeyPair(keyObj);
        if (!check.ok)
            throw new Error(`Некорректный authority-key.json: ${check.error}`);
        if (!fs.existsSync(dstKey) || overwrite) {
            fs.copyFileSync(srcKey, dstKey);
            report.migratedAuthorityKey = true;
        }
        report.authorityKeyVerified = true;
    }

    if (fs.existsSync(srcMail) && (!fs.existsSync(dstMail) || overwrite)) {
        fs.copyFileSync(srcMail, dstMail);
        report.migratedMail = true;
    }

    return report;
}

/** Серверы сети WORK: явные записи каталога сети + серверы из лицензий (каждый сервер — лицензия с serverName). */
export function buildServerRecords(storeState = {}) {
    const out = new Map();
    for (const s of Object.values(storeState.networkServers || storeState.servers || {})) {
        if (!s || typeof s !== 'object')
            continue;
        const id = String(s.serverId || s.id || s.nodeFingerprint || s.licenseId || '');
        if (!id || out.has(id))
            continue;
        out.set(id, {
            id, serverId: id,
            label: String(s.label || s.title || s.serverName || id),
            accountId: String(s.accountId || s.ownerAccountId || ''),
            publicOrigin: String(s.publicOrigin || s.origin || ''),
            nodeFingerprint: String(s.nodeFingerprint || s.fingerprint || ''),
            hwid: String(s.hwid || ''),
            status: String(s.status || 'active'),
            lastSeenAt: String(s.lastSeenAt || s.updatedAt || ''),
        });
    }
    for (const l of Object.values(storeState.licenses || {})) {
        if (!l || typeof l !== 'object')
            continue;
        const id = String(l.serverId || l.licenseId || '');
        if (!id || out.has(id))
            continue;
        out.set(id, {
            id, serverId: id,
            label: String(l.serverName || l.label || id),
            accountId: String(l.ownerAccountId || l.accountId || ''),
            publicOrigin: String(l.network?.publicOrigin || l.publicOrigin || l.hubUrl || ''),
            nodeFingerprint: String(l.nodeFingerprint || ''),
            hwid: String(l.hwid || ''),
            status: String(l.status || 'active'),
            lastSeenAt: String(l.lastSeenAt || l.updatedAt || l.issuedAt || ''),
        });
    }
    return [...out.values()];
}

/**
 * Сформировать плоскую проекцию сущностей `LicenseStore` для 6 штатных каталогов WORK.
 */
export function buildCatalogRecordsFromStore(storeState = {}) {
    const accounts = Object.values(storeState.accounts || storeState.users || {}).map(a => ({
        id: String(a.accountId || a.id || a.email || ''),
        accountId: String(a.accountId || a.id || ''),
        email: String(a.email || ''),
        phone: String(a.phone || ''),
        organization: String(a.organization || a.companyName || ''),
        inn: String(a.inn || ''),
        contactName: String(a.contactName || a.name || ''),
        ofertaAccepted: Boolean(a.ofertaAcceptedAt || a.ofertaAccepted),
        createdAt: String(a.createdAt || ''),
    })).filter(r => r.id);

    const servers = buildServerRecords(storeState);

    const licenses = Object.values(storeState.licenses || {}).map(l => ({
        id: String(l.licenseId || l.id || ''),
        licenseId: String(l.licenseId || l.id || ''),
        accountId: String(l.ownerAccountId || l.accountId || ''),
        sku: String(l.sku || l.plan || ''),
        kind: String(l.kind || (l.perpetual ? 'base' : 'addon')),
        seats: Number(l.seats || l.totalSeats || 0),
        perpetual: Boolean(l.perpetual),
        status: String(l.status || 'active'),
        expiresAt: String(l.expiresAt || ''),
    })).filter(r => r.id);

    const orders = Object.values(storeState.orders || {}).map(o => ({
        id: String(o.orderId || o.id || ''),
        orderId: String(o.orderId || o.id || ''),
        accountId: String(o.accountId || ''),
        kind: String(o.kind || o.orderType || 'license'),
        amount: Number(o.totalAmount ?? o.amount ?? 0),
        paymentMethod: String(o.paymentMethod || 'yookassa'),
        paymentId: String(o.paymentId || ''),
        invoiceNumber: String(o.invoiceNumber || ''),
        status: String(o.status || 'pending'),
        createdAt: String(o.createdAt || ''),
    })).filter(r => r.id);

    const partners = Object.values(storeState.partners || {}).map(p => ({
        id: String(p.partnerId || p.id || ''),
        partnerId: String(p.partnerId || p.id || ''),
        accountId: String(p.accountId || ''),
        company: String(p.company || p.organization || ''),
        region: String(p.regionName || p.region || ''),
        status: String(p.status || 'active'),
        discountPct: Number(p.discountPct || 0),
        createdAt: String(p.createdAt || ''),
    })).filter(r => r.id);

    const tickets = Object.values(storeState.tickets || {}).map(t => ({
        id: String(t.ticketId || t.id || ''),
        ticketId: String(t.ticketId || t.id || ''),
        accountId: String(t.accountId || ''),
        channel: String(t.channel || 'work'),
        subject: String(t.subject || t.title || ''),
        slaTier: String(t.slaTier || t.sla || 'Start'),
        status: String(t.status || 'open'),
        engineerName: String(t.engineerName || ''),
        createdAt: String(t.createdAt || ''),
    })).filter(r => r.id);

    return {
        'Клиенты': accounts,
        'Серверы': servers,
        'Лицензии': licenses,
        'Заказы': orders,
        'Партнёры': partners,
        'Обращения': tickets,
    };
}
