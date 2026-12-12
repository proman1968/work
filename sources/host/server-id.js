import { log } from '../modules/agent/log.js';
import * as fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { findRootSystemFile, rootSystemPath } from './system-dir.js';

const RE = /^[0-9a-fA-F]{15}$/;

function genServerId() {
    return randomBytes(8).toString('hex').slice(0, 15).toUpperCase();
}

export const serverId = await (async () => {
    try {
        const raw = await fs.promises.readFile(findRootSystemFile(process.cwd(), 'server.json'), { encoding: 'utf-8' });
        const id = JSON.parse(raw)?.id?.trim?.();
        if (id && RE.test(id))
            return id.toUpperCase();
    }
    catch (e) { log.debug('server-id', e); /* нет файла или битый — генерируем новый ниже */ }
    const id = genServerId();
    const dst = rootSystemPath(process.cwd(), 'server.json');
    await fs.promises.mkdir(path.dirname(dst), { recursive: true });
    const tmp = dst + '.' + process.pid + '.tmp';
    await fs.promises.writeFile(tmp, JSON.stringify({ id }));
    await fs.promises.rename(tmp, dst);
    return id;
})();
