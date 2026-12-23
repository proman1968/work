/**
 * Регрессия переноса IMAP-refresh из `$method` формы email в ядро `mail-calendar.js`:
 * движок доступен без старого хендлера формы, не ищет его по `~/handlers/pages/form/email` и проверяет доступ.
 */
import '../sources/reactor.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mailRefresh } from '../sources/server/class/mail-calendar.js';

test('mailRefresh: ядро без старого $method-хендлера, пустые ящики и проверка доступа', async () => {
    const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'work-mail-refresh-'));
    const calledPaths = [];
    const storage = {
        type: '$project',
        id: 'Org',
        path: '/PROJECTS/Org',
        meta_folder: { dir: emptyDir },
        constructor: { resolveUid: () => 'U1' },
        async get_item(p) {
            calledPaths.push(String(p));
            return null;
        },
    };
    try {
        const res = await mailRefresh(storage, { session: { uid: 'U1' } });
        assert.deepEqual(res, { ok: true, accounts: [] }, 'без настроенных ящиков refresh завершается пустым списком');
        assert.equal(calledPaths.some(p => p.includes('/handlers/pages/form/email')), false, 'mailRefresh не ищет старый хендлер формы email');
    }
    finally {
        fs.rmSync(emptyDir, { recursive: true, force: true });
    }

    const prevWork = globalThis.WORK;
    globalThis.WORK = { id: 'WORK' };
    try {
        const foreignCabinet = {
            type: '$user',
            id: 'U1',
            constructor: { resolveUid: () => 'U2' },
        };
        await assert.rejects(
            () => mailRefresh(foreignCabinet, { session: { uid: 'U2' } }),
            /Доступ запрещён/,
            'чужой $user не может запустить IMAP-refresh'
        );
    }
    finally {
        globalThis.WORK = prevWork;
    }
});
