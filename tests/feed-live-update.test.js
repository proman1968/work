/**
 * Живая лента кабинета: запись в ленту рассылает адресное WS-событие feed:appended,
 * клиент пробрасывает его в chatEvents, чат кабинета обновляет ленту без перезагрузки.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();

test('save_message рассылает feed:appended адресным сокетам получателей/автора/руководителя', async () => {
    const { createDemoWorkRoot } = await import('./helpers/demo-org.js');
    await import('../sources/reactor.js');
    const { $server } = await import('../sources/server/server.js');
    const tmpRoot = createDemoWorkRoot(['Маслоторг']);
    const prevCwd = process.cwd();
    const prevWork = globalThis.WORK;
    process.chdir(tmpRoot);
    globalThis.WORK = new $server();
    const sent = [];
    const session = globalThis.$server.get_session();
    session.uid = 'U1';
    session.$user = { id: 'U1', path: '/USERS/U1', type: '$user' };
    session.sockets = { s1: { ws: { readyState: 1, send: raw => sent.push(JSON.parse(raw)) } } };
    try {
        const row = await globalThis.WORK.save_message({ message: 'живая лента', sender: 'U1', kind: 'remind' });
        assert.ok(row.time, 'запись создана');
        const ev = sent.find(m => m.type === 'feed:appended');
        assert.ok(ev, 'WS-событие feed:appended отправлено');
        assert.equal(ev.nodePath, '/');
        assert.equal(ev.kind, 'remind');
        assert.equal(ev.sender, 'U1');
        assert.ok(ev.id.includes(':'), 'id записи в событии');
    }
    finally {
        delete globalThis.$server.sessions[session.ssid];
        globalThis.WORK = prevWork;
        process.chdir(prevCwd);
        const { closeIndexDb } = await import('../sources/host/index-db.js');
        closeIndexDb();
        try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* занято на Windows */ }
    }
});

test('клиент и чат кабинета подписаны на feed:appended и обновляют ленту', () => {
    const clientSrc = fs.readFileSync(path.join(ROOT, 'sources/client.js'), 'utf-8');
    assert.ok(clientSrc.includes("case 'feed:appended':"), 'client.js пробрасывает feed:appended в chatEvents');
    const chatSrc = fs.readFileSync(path.join(ROOT, '$server/$folder/$class/$structure/handlers/pages/form/chat/$handler/class.js'), 'utf-8');
    assert.ok(chatSrc.includes("addEventListener('feed:appended'"), 'чат подписан на feed:appended');
    assert.ok(chatSrc.includes("removeEventListener('feed:appended'"), 'подписка снимается при detach');
    assert.ok(chatSrc.includes("'feed-appended'") && chatSrc.includes('refreshFeed'), 'обновление ленты дебаунсом');
    const logsSrc = fs.readFileSync(path.join(ROOT, 'sources/server/logs.js'), 'utf-8');
    assert.ok(logsSrc.includes("type: 'feed:appended'"), 'appendRow рассылает событие ленты');
});
