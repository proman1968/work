import * as fs from 'node:fs';
import path from 'node:path';
import webPush from 'web-push';
import { findRootSystemFile, rootSystemPath } from './system-dir.js';

export const vapidKeys = await (async () => {
    const readFile = findRootSystemFile(process.cwd(), 'vapid_keys.json');
    try {
        return JSON.parse(await fs.promises.readFile(readFile, { encoding: 'utf-8' }));
    }
    catch {
        const keys = webPush.generateVAPIDKeys();
        const dst = rootSystemPath(process.cwd(), 'vapid_keys.json');
        await fs.promises.mkdir(path.dirname(dst), { recursive: true });
        await fs.promises.writeFile(dst, JSON.stringify(keys));
        return keys;
    }
})();
