/**
 * Публичный URL сервера через «Шлюз туннелей WORK» (плагин tunnel_hub).
 *
 * Правила (согласовано): у каждого сервера один URL вида https://<slug>.<tunnelBaseDomain>;
 * имя резервируется сразу (в том числе без подписки — запись в статусе suspended, проброса нет);
 * при активной подписке (активированная база или любой активный addon) — статус active;
 * при истечении подписки — снова suspended, slug за сервером сохраняется.
 * Код плагина tunnel_hub не меняется — используются только его публичные методы
 * (listTunnels, reserveOrSwitchSlug, setTunnelStatus, getPublicConfig).
 */
import crypto from 'node:crypto';

const TRANSLIT = {
    а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y',
    к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f',
    х: 'h', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
    і: 'i', ї: 'yi', є: 'ye', ґ: 'g',
};

/** Транслит имени в допустимый шлюзом slug (a-z, 0-9, дефис внутри). */
export function slugifyServerName(name = '') {
    return String(name || '')
        .toLowerCase()
        .replace(/[а-яёіїєґ]/g, ch => TRANSLIT[ch] || '')
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/-+/g, '-')
        .replace(/^-+|-+$/g, '');
}

/** Детерминированный slug из имени сервера + короткий суффикс от licenseId (3–32 символа, SLUG_RE шлюза). */
export function buildServerSlug(serverName = '', licenseId = '') {
    const hash = crypto.createHash('sha256').update(String(licenseId || serverName || 'server')).digest('hex').slice(0, 4);
    let base = slugifyServerName(serverName);
    if (base.length < 2)
        base = 'server';
    const maxBase = 32 - 1 - hash.length;
    base = base.slice(0, maxBase).replace(/-+$/g, '') || 'server';
    let slug = `${base}-${hash}`;
    if (slug.length < 3)
        slug = `srv-${slug}`.slice(0, 32);
    return slug;
}

/** Активна ли подписка сервера: активированная база или любой активный дополнительный пакет мест. */
export function isSubscriptionActive(summary) {
    if (!summary || summary.revoked === true)
        return false;
    return summary.baseActivated === true || Number(summary.addonSeats || 0) > 0;
}

function publicBaseDomain(tunnelHub) {
    try {
        const cfg = tunnelHub?.getPublicConfig?.();
        return String(cfg?.tunnelBaseDomain || cfg?.config?.tunnelBaseDomain || '').trim();
    }
    catch {
        return '';
    }
}

/**
 * Обеспечить серверу запись туннеля (резерв slug / статус active|suspended по подписке).
 * Возвращает { ok, slug, publicUrl, status, active } или null (нет шлюза/владельца/лицензии).
 */
export async function ensureServerTunnelUrl({ tunnelHub, store, license, summary = null, requestedSlug = '' } = {}) {
    if (!tunnelHub || !store || !license?.licenseId)
        return null;
    const lic = store.state?.licenses?.[license.licenseId] || license;
    const sum = summary || store.getLicenseSummary?.(lic.licenseId) || null;
    if (!sum)
        return null;
    const ownerAccountId = String(lic.ownerAccountId || sum.ownerAccountId || '').trim();
    if (!ownerAccountId)
        return null;
    const serverId = String(lic.network?.serverId || lic.licenseId).trim().toUpperCase();
    if (!serverId)
        return null;
    const active = isSubscriptionActive(sum);
    const prevSlug = String(lic.network?.tunnelSlug || '').trim();
    const prevApplied = String(lic.network?.tunnelStatus || '').trim();
    const own = r => Boolean(r) && String(r.ownerAccountId || r.accountId || '') === ownerAccountId;

    let rows = [];
    try { rows = Array.isArray(tunnelHub.listTunnels({})) ? tunnelHub.listTunnels({}) : []; }
    catch { rows = []; }
    let row = rows.find(r => own(r) && String(r.serverId || '').toUpperCase() === serverId) || null;
    if (!row && prevSlug)
        row = rows.find(r => own(r) && r.slug === prevSlug) || null;

    let slug = String(row?.slug || prevSlug || '').trim();
    const wantSlug = String(requestedSlug || '').trim().toLowerCase();
    if (!slug)
        slug = buildServerSlug(lic.serverName || sum.serverName || '', lic.licenseId);

    const reserve = async (candidate) => tunnelHub.reserveOrSwitchSlug({
        ownerAccountId,
        serverId,
        requestedSlug: candidate,
        label: String(lic.serverName || sum.serverName || candidate),
        nodePublicKey: String(lic.network?.nodePublicKey || ''),
        nodeFingerprint: String(lic.network?.nodeFingerprint || ''),
        // Срок в записи не задаём: истечение и статус ведёт licensing по подписке (sweep не удаляет запись).
        licenseExpiresAt: null,
    });

    const needsReserve = !row || (wantSlug && wantSlug !== slug);
    if (needsReserve) {
        const candidate = wantSlug || slug;
        try {
            const saved = await reserve(candidate);
            row = saved || row;
            slug = String(saved?.slug || saved?.tunnel?.slug || candidate);
        }
        catch (err) {
            const code = String(err?.code || '');
            if (code === 'TUNNEL_SUSPENDED') {
                // Собственная запись в статусе suspended — slug не меняем, статусом управляем ниже.
                slug = candidate;
                try { rows = tunnelHub.listTunnels({}); } catch { /* ignore */ }
                row = rows.find(r => own(r) && r.slug === candidate) || row;
            }
            else if (code === 'SLUG_TAKEN' || code === 'SLUG_IN_QUARANTINE') {
                const alt = buildServerSlug(lic.serverName || sum.serverName || '', `${lic.licenseId}:${Date.now()}`);
                const saved = await reserve(alt);
                row = saved || row;
                slug = String(saved?.slug || saved?.tunnel?.slug || alt);
            }
            else {
                throw err;
            }
        }
        if (!row?.publicUrl) {
            try { rows = tunnelHub.listTunnels({}); } catch { /* ignore */ }
            row = rows.find(r => own(r) && (r.slug === slug || String(r.serverId || '').toUpperCase() === serverId)) || row;
        }
    }

    const desired = active ? 'active' : 'suspended';
    const currentStatus = String(row?.status || '');
    // Операторскую блокировку не перебиваем: явный признак записи (operatorBlocked) либо, для legacy-записей
    // без признака, память о ранее применённом нами active.
    const operatorBlocked = Boolean(row?.operatorBlocked)
        || (currentStatus === 'suspended' && prevApplied === 'active' && desired === 'active');
    if (slug && !operatorBlocked && currentStatus !== desired) {
        try {
            await tunnelHub.setTunnelStatus({ slug, status: desired });
            row = { ...(row || {}), status: desired };
        }
        catch { /* статус применится при следующей синхронизации */ }
    }
    const appliedStatus = operatorBlocked ? currentStatus : desired;

    const target = store.state?.licenses?.[lic.licenseId];
    if (target && (String(target.network?.tunnelSlug || '') !== slug || String(target.network?.tunnelStatus || '') !== appliedStatus)) {
        target.network = target.network || {};
        target.network.tunnelSlug = slug;
        target.network.tunnelStatus = appliedStatus;
        try { store._save(); } catch { /* ignore */ }
    }

    const base = publicBaseDomain(tunnelHub);
    const publicUrl = String(row?.publicUrl || (slug && base ? `https://${slug}.${base}` : '') || '');
    return { ok: true, slug, publicUrl, status: appliedStatus, active: appliedStatus === 'active' };
}
