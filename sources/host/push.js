import * as fs from 'node:fs';
import webPush from 'web-push';

function getPushSubscriptionsPath(uid) {
    const s = String(uid ?? '').trim();
    if (!/^[\w.-]{1,64}$/.test(s) || /^\.+$/.test(s) || s.includes('..'))
        throw new Error('push: invalid uid');
    return `./USERS/${s}/$user/#system/push_subscriptions.json`;
}

export async function loadPushSubscriptions(uid) {
    const path = getPushSubscriptionsPath(uid);
    try {
        return JSON.parse(await fs.promises.readFile(path, { encoding: 'utf-8' }));
    }
    catch {
        return [];
    }
}

export async function savePushSubscriptions(uid, subscriptions) {
    const path = getPushSubscriptionsPath(uid);
    await fs.promises.mkdir(path.split('/').slice(0, -1).join('/'), { recursive: true });
    await fs.promises.writeFile(path, JSON.stringify(subscriptions), { encoding: 'utf-8' });
}

export async function getPublicVapid(vapidKeys) {
    return vapidKeys.publicKey;
}

export async function storePushSubscription(params) {
    if (!params.session?.uid) {
        throw new Error('No user id on store_push_subscription');
    }
    const raw = params.post || {};
    const endpoint = String(raw.endpoint || '');
    const replaceEndpoint = String(raw.replaceEndpoint || '');
    const deviceId = String(raw.deviceId || '').slice(0, 128);
    const subscription = {
        endpoint,
        ...(raw.expirationTime !== undefined ? { expirationTime: raw.expirationTime } : {}),
        ...(raw.keys ? { keys: raw.keys } : {}),
        ...(deviceId ? { deviceId } : {}),
    };
    const subscriptions = await loadPushSubscriptions(params.session.uid);
    const filtered = subscriptions.filter(s => {
        if (!s?.endpoint)
            return false;
        if (s.endpoint === endpoint)
            return false;
        if (replaceEndpoint && s.endpoint === replaceEndpoint)
            return false;
        if (deviceId && s.deviceId && s.deviceId === deviceId)
            return false;
        return true;
    });
    filtered.push(subscription);
    await savePushSubscriptions(params.session.uid, filtered);
    return true;
}

export async function removePushSubscription(params) {
    const raw = params.post || {};
    const endpoint = String(raw.endpoint || '');
    const deviceId = String(raw.deviceId || '').slice(0, 128);
    const subscriptions = await loadPushSubscriptions(params.session.uid);
    const next = subscriptions.filter(s => {
        if (!s?.endpoint)
            return false;
        if (endpoint && s.endpoint === endpoint)
            return false;
        if (deviceId && s.deviceId && s.deviceId === deviceId)
            return false;
        return true;
    });
    if (next.length !== subscriptions.length) {
        await savePushSubscriptions(params.session.uid, next);
    }
    return true;
}

export async function sendPushNotification(params, removeFn) {
    let receivers = [];
    if (typeof params.receivers === 'string') {
        receivers = params.receivers.split(',').map(s => s.trim()).filter(Boolean);
    }
    else if (Array.isArray(params.receivers)) {
        receivers = params.receivers.map(r => r?.id || r).filter(Boolean);
    }
    if (!receivers.length)
        return true;
    const toRemove = [];
    const message = params.message ? JSON.stringify(params.message) : params.post;
    await Promise.all(receivers.map(async uid => {
        const subscriptions = await loadPushSubscriptions(uid);
        return Promise.all(subscriptions.map(async s => {
            try {
                const sub = {
                    endpoint: s.endpoint,
                    ...(s.expirationTime !== undefined ? { expirationTime: s.expirationTime } : {}),
                    ...(s.keys ? { keys: s.keys } : {}),
                };
                await webPush.sendNotification(sub, message);
            }
            catch (err) {
                console.warn(err);
                if ([410, 403].includes(err.statusCode)) {
                    toRemove.push({ session: { uid }, post: s });
                }
            }
        }));
    }));
    for (const o of toRemove) {
        await removeFn(o);
    }
    return true;
}
