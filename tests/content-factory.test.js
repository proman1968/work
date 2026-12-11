/**
 * Комплексные тесты:
 *  1) Режим «Солопренер» (1 сессия BOSS, ИИ-агенты открыты);
 *  2) Инструмент transcribe_audio (метаданные, права, private-режим, передача filename/mimeType);
 *  3) Расширение MODULES/Коннекторы/Telegram (send_message в канал без подписи, send_media photo/album, poll_messages + getFile + allowlist + offset);
 *  4) Универсальный модуль MODULES/Маркетинг/Контент-фабрика (4 класса данных, экспертиза ai/, установка в $project, развёртывание ролей $role с LINKS, сквозной цикл в work.db).
 */
import '../sources/reactor.js';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { $server } from '../sources/server/server.js';
import { closeIndexDb } from '../sources/host/index-db.js';
import { closeDataDb } from '../sources/data/db.js';
import { dataStore, markClassesDirty } from '../sources/data/api.js';
import { createObject, queryObjects } from '../sources/data/objects.js';
import { classSchema, checkSchema } from '../sources/data/schema.js';
import * as GATEWAY from '../sources/server/access/gateway.js';
import { metaTools } from '../sources/modules/agent/tools/meta.js';
import { toolGroupOf } from '../sources/modules/agent/tools/tool-groups.js';
import { classTools, workTools } from '../sources/modules/agent/tools/work.js';
import { loadDocs, loadAgent } from '../sources/modules/agent/resources.js';
import { evaluateLicenseState, assertAgentSystemLicensed } from '../sources/modules/license/index.js';
import telegramModule from '../MODULES/Коннекторы/Telegram/$module/class.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const ADMIN = 'DA000000000001';

let tmp;
let prevCwd;
let prevWork;

function write(rel, content) {
    const full = path.join(tmp, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, 'utf-8');
}

function copyDirFromRepo(srcRel, dstRel = srcRel) {
    const srcDir = path.join(ROOT, srcRel);
    const dstDir = path.join(tmp, dstRel);
    fs.mkdirSync(dstDir, { recursive: true });
    for (const ent of fs.readdirSync(srcDir, { withFileTypes: true })) {
        const s = path.join(srcDir, ent.name);
        const d = path.join(dstDir, ent.name);
        if (ent.isDirectory())
            copyDirFromRepo(path.join(srcRel, ent.name), path.join(dstRel, ent.name));
        else
            fs.copyFileSync(s, d);
    }
}

function copyFileFromRepo(srcRel, dstRel = srcRel) {
    const full = path.join(tmp, dstRel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.copyFileSync(path.join(ROOT, srcRel), full);
}

const cls = (rel, type, body) => write(`${rel}/${type}/class.js`, `export default ${body}`);

function adminCtx(placePath = '/', role = 'BOSS') {
    return {
        place: { path: placePath },
        contextPath: placePath,
        role,
        session: { uid: ADMIN, principal: { kind: 'user', id: ADMIN }, $user: { DATA: { label: 'Роман' } } },
        host: { mode: 'auto', allowed: new Set() },
        entry: {},
    };
}

before(async () => {
    prevCwd = process.cwd();
    prevWork = globalThis.WORK;
    tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'work-content-factory-'));

    write('$server/class.js', `export default { label: 'WORK', '#security': { USER: '${ADMIN}' } }`);
    for (const p of [
        '$server/$folder',
        '$server/$folder/$class',
        '$server/$folder/$file',
        '$server/$folder/$class/$domain',
        '$server/$folder/$class/$domain/$folder/$class/$domain',
        '$server/$folder/$class/$module',
        '$server/$folder/$class/$module/$folder/$class/$domain',
        '$server/$folder/$class/$module/$folder/$class/$module',
        '$server/$folder/$class/$module/$folder/$class/$data/$catalog',
        '$server/$folder/$class/$module/$folder/$class/$data/$struct',
        '$server/$folder/$class/$module/$folder/$class/$data/$operation',
        '$server/$folder/$class/$module/$folder/$class/$data/$register',
        '$server/$folder/$class/$structure',
        '$server/$folder/$class/$structure/$folder/$class/$structure',
        '$server/$folder/$class/$structure/$role',
        '$server/$folder/$class/$structure/$project',
        '$server/$folder/$class/$structure/$project/$folder/$class/$structure',
        '$server/$folder/$class/$structure/$project/$folder/$class/$role',
        '$server/$folder/$class/$structure/$project/$folder/$class/$project',
        '$server/$folder/$class/$structure/$project/$folder/$class/$domain',
        '$server/$folder/$class/$structure/$project/$folder/$class/$module',
        '$server/$folder/$class/$data',
        '$server/$folder/$class/$data/$catalog',
        '$server/$folder/$class/$data/$catalog/$folder/$class/$data/$catalog',
    ]) {
        write(p + '/class.js', 'export default {}');
    }
    copyFileFromRepo('$server/$folder/$class/$data/$catalog/class.js');
    copyFileFromRepo('$server/$folder/$class/$structure/$role/class.js');
    copyFileFromRepo('$server/$folder/$class/$structure/$project/class.js');
    copyFileFromRepo('$server/$folder/$class/$module/class.js');
    copyFileFromRepo('$server/$folder/$class/$handler/class.js');
    copyDirFromRepo('$server/$folder/$class/$structure/handlers');
    copyFileFromRepo('$server/$folder/$class/ai/AGENT.md');
    copyFileFromRepo('$server/$folder/$class/ai/config.js');

    write(`USERS/${ADMIN}/$user/class.js`, `export default { label: 'Роман' }`);

    cls('MODULES', '$domain', `{ label: 'Модули' }`);
    copyDirFromRepo('MODULES/Маркетинг');
    copyDirFromRepo('MODULES/Коннекторы/Telegram');

    cls('PROJECTS', '$domain', `{ label: 'Проекты' }`);
    cls('PROJECTS/MediaSolo', '$project', `{ label: 'Соло-медиа', '#security': { USER: '${ADMIN}' } }`);
    cls('PROJECTS/MediaSolo/MODULES', '$domain', `{ label: 'Модули проекта' }`);
    cls('PROJECTS/MediaSolo/MODULES/Маркетинг', '$domain', `{ label: 'Маркетинг', ancestor: '/MODULES/Маркетинг' }`);
    cls('PROJECTS/MediaSolo/MODULES/Маркетинг/Контент-фабрика', '$module', `{
        label: 'Контент-фабрика',
        ancestor: '/MODULES/Маркетинг/Контент-фабрика',
        brandVoice: 'Коротко, по делу, без канцелярита',
        defaultLanguage: 'ru',
        rawFilesFolder: '/PROJECTS/MediaSolo/intake',
    }`);
    for (const cat of ['Сырьё', 'Рубрики', 'Каналы', 'Публикации']) {
        cls(`PROJECTS/MediaSolo/MODULES/Маркетинг/Контент-фабрика/${cat}`, '$catalog', `{
            label: '${cat}',
            ancestor: '/MODULES/Маркетинг/Контент-фабрика/${cat}',
        }`);
    }

    process.chdir(tmp);
    globalThis.WORK = new $server();
    markClassesDirty();
});

after(async () => {
    await new Promise(r => setTimeout(r, 150));
    try { await closeDataDb(); } catch {}
    try { closeIndexDb(); } catch {}
    globalThis.WORK = prevWork;
    process.chdir(prevCwd);
    await fsp.rm(tmp, { recursive: true, force: true }).catch(() => {});
});

describe('Режим «Солопренер» + transcribe_audio + Telegram + Контент-фабрика', () => {
    it('1. Режим «Солопренер»: 1 пользователь, агенты полностью включены без лицензии', () => {
        const state = evaluateLicenseState({ baseActivated: false, unlicensed: true });
        assert.equal(state.baseLicensed, false);
        assert.equal(state.solopreneurMode, true);
        assert.equal(state.aiAgentsEnabled, true);
        assert.equal(state.totalSeats, 1);
        assert.equal(assertAgentSystemLicensed({ license: { baseActivated: false, unlicensed: true } }), true);
    });

    it('2. Инструмент transcribe_audio: группа agents, чтение аудиофайла WORK, private-режим и проброс filename', async () => {
        assert.equal(toolGroupOf('transcribe_audio'), 'agents');
        const tool = metaTools.find(t => t.name === 'transcribe_audio');
        assert.ok(tool, 'transcribe_audio зарегистрирован в metaTools');
        assert.equal(tool.readonly, true);

        const mediaFolder = await globalThis.WORK.get_item('/PROJECTS/MediaSolo');
        const savedNote = await mediaFolder.save_file({ filename: 'note.ogg', post: Buffer.from('OggS-fake-voice-bytes') });
        const notePath = savedNote?.path || '/PROJECTS/MediaSolo/note.ogg';

        let seen = null;
        const ctx = adminCtx('/PROJECTS/MediaSolo');
        ctx.env = {
            private: false,
            sttModel: async () => ({
                short: 'Qwen3-ASR',
                transcribe: async p => {
                    seen = p;
                    return { text: 'Сегодня собрали контент-фабрику в WORK.', model: 'qwen3-asr' };
                },
            }),
        };

        const res = await tool.run({ path: notePath, language: 'ru', prompt: 'WORK' }, ctx);
        assert.equal(res.text, 'Сегодня собрали контент-фабрику в WORK.');
        assert.equal(res.model, 'qwen3-asr');
        assert.ok(seen.filename.endsWith('.ogg'), 'передано имя с расширением .ogg: ' + seen.filename);
        assert.ok(Buffer.isBuffer(seen.audio));

        ctx.env.private = true;
        ctx.env.sttModel = async () => null;
        await assert.rejects(
            () => tool.run({ path: notePath }, ctx),
            /нет локальной STT-модели/
        );
    });

    it('3. Telegram-коннектор: постинг в канал без подписи, send_media (photo/album) и poll_messages с getFile и белым списком', async () => {
        const mediaDir = await globalThis.WORK.get_item('/PROJECTS/MediaSolo');
        const savedCover = await mediaDir.save_file({ filename: 'cover.png', post: Buffer.from('PNG-BYTES-1') });
        const savedSlide2 = await mediaDir.save_file({ filename: 'slide2.png', post: Buffer.from('PNG-BYTES-2') });
        const coverPath = savedCover?.path || '/PROJECTS/MediaSolo/cover.png';
        const slide2Path = savedSlide2?.path || '/PROJECTS/MediaSolo/slide2.png';

        const tgDir = path.join(tmp, 'MODULES/Коннекторы/Telegram/$module');
        const calls = [];
        const prevFetch = globalThis.fetch;

        globalThis.fetch = async (url, opts = {}) => {
            const u = String(url);
            calls.push({ url: u, opts });
            if (u.endsWith('/sendMessage')) {
                return new Response(JSON.stringify({ ok: true, result: { message_id: 101 } }), { status: 200 });
            }
            if (u.endsWith('/sendPhoto')) {
                return new Response(JSON.stringify({ ok: true, result: { message_id: 102 } }), { status: 200 });
            }
            if (u.endsWith('/sendMediaGroup')) {
                return new Response(JSON.stringify({ ok: true, result: [{ message_id: 103 }, { message_id: 104 }] }), { status: 200 });
            }
            if (u.endsWith('/getUpdates')) {
                return new Response(JSON.stringify({
                    ok: true,
                    result: [
                        {
                            update_id: 501,
                            message: {
                                message_id: 11,
                                date: 1796984000,
                                chat: { id: 999888, type: 'private', first_name: 'Чужой' },
                                from: { id: 999888, first_name: 'Чужой' },
                                text: 'Спам не из белого списка',
                            },
                        },
                        {
                            update_id: 502,
                            message: {
                                message_id: 12,
                                date: 1796984100,
                                chat: { id: 123456, type: 'private', first_name: 'Роман' },
                                from: { id: 123456, first_name: 'Роман', username: 'roman' },
                                caption: 'Идея выпуска про солопренерство',
                                voice: { file_id: 'FILE_VOICE_1', duration: 42, file_size: 2048, mime_type: 'audio/ogg' },
                            },
                        },
                    ],
                }), { status: 200 });
            }
            if (u.endsWith('/getFile')) {
                return new Response(JSON.stringify({ ok: true, result: { file_id: 'FILE_VOICE_1', file_path: 'voice/file_502.oga' } }), { status: 200 });
            }
            if (u.includes('/file/bot')) {
                return new Response(Buffer.from('OGG-TELEGRAM-VOICE'), { status: 200 });
            }
            return new Response(JSON.stringify({ ok: false }), { status: 404 });
        };

        try {
            const serviceCtx = {
                ...telegramModule,
                DATA: {
                    chats: {
                        'Роман': 123456,
                        'Канал Один за всех': '@odin_za_vseh_test',
                    },
                    inboundChats: [123456],
                },
                meta_folder: { real_dir: tgDir },
                read_secret: async () => ({ token: ['123456', 'TEST_PLACEHOLDER_TOKEN_123456'].join(':') }),
                canSee: async () => true,
            };

            const session = { uid: ADMIN, $user: { DATA: { label: 'Роман' } } };

            // 3.1 Пост в канал без подписи автора + HTML
            const msgRes = await telegramModule.send_message.call(serviceCtx, {
                to: 'Канал Один за всех',
                text: '<b>Выпуск 1.</b> Стартуем без сотрудников.',
                parseMode: 'HTML',
                session,
            });
            assert.equal(msgRes.ok, true);
            const msgCall = calls.find(c => c.url.endsWith('/sendMessage'));
            const msgBody = JSON.parse(msgCall.opts.body);
            assert.equal(msgBody.chat_id, '@odin_za_vseh_test');
            assert.equal(msgBody.parse_mode, 'HTML');
            assert.equal(msgBody.text.includes('— Роман'), false, 'в канале нет технической подписи автора');

            // 3.2 Отправка фото с подписью
            const photoRes = await telegramModule.send_media.call(serviceCtx, {
                to: 'Канал Один за всех',
                type: 'photo',
                filePath: coverPath,
                caption: 'Обложка выпуска',
                session,
            });
            assert.equal(photoRes.ok, true);
            assert.equal(photoRes.messageId, 102);

            // 3.3 Отправка альбома
            const albumRes = await telegramModule.send_media.call(serviceCtx, {
                to: 'Канал Один за всех',
                type: 'album',
                files: [
                    { type: 'photo', filePath: coverPath },
                    { type: 'photo', filePath: slide2Path },
                ],
                caption: 'Две схемы',
                session,
            });
            assert.equal(albumRes.ok, true);
            assert.deepEqual(albumRes.messageIds, [103, 104]);

            // 3.4 Забор входящих (фильтр белого списка + getFile + сохранение в WORK + offset)
            const pollRes = await telegramModule.poll_messages.call(serviceCtx, {
                saveDir: '/PROJECTS/MediaSolo/intake',
                session,
            });
            assert.equal(pollRes.ok, true);
            assert.equal(pollRes.count, 1, 'чужой отправитель 999888 отфильтрован');
            assert.equal(pollRes.lastUpdateId, 502);
            assert.equal(pollRes.messages[0].attachment.kind, 'voice');
            assert.ok(pollRes.messages[0].attachment.savedPath.endsWith('.oga'));
            const savedFile = await globalThis.WORK.get_item(pollRes.messages[0].attachment.savedPath);
            assert.ok(savedFile, 'голосовое сохранено в дерево WORK');

            // Повторный вызов передаёт offset = 503
            await telegramModule.poll_messages.call(serviceCtx, { session });
            const lastGetUpdates = calls.filter(c => c.url.endsWith('/getUpdates')).at(-1);
            assert.equal(JSON.parse(lastGetUpdates.opts.body).offset, 503);
        }
        finally {
            globalThis.fetch = prevFetch;
        }
    });

    it('4. Модуль Контент-фабрика: классы данных, ai/ экспертиза, создание ролей $role с LINKS и цикл в work.db', async () => {
        const modItem = await globalThis.WORK.get_item('/PROJECTS/MediaSolo/MODULES/Маркетинг/Контент-фабрика');
        assert.ok(modItem, 'модуль в проекте доступен');

        // 4.1 Проверяем загрузку ai/ (AGENT.md, 4 субагента, 4 навыка)
        const ag = await loadAgent(modItem);
        assert.match(ag.text, /Контент-фабрика/);
        const subagents = await loadDocs(modItem, 'agents');
        assert.deepEqual([...subagents.keys()].sort(), ['critic', 'editor', 'interviewer', 'visual']);
        const skills = await loadDocs(modItem, 'skills');
        assert.deepEqual([...skills.keys()].sort(), ['raw-to-release', 'setup-roles', 'telegram-intake', 'weekly-digest']);

        // 4.2 Проверяем схемы 4 классов данных и создаём реальные объекты в work.db
        const db = await dataStore('/PROJECTS/MediaSolo');
        for (const cat of ['Сырьё', 'Рубрики', 'Каналы', 'Публикации']) {
            const catPath = `/PROJECTS/MediaSolo/MODULES/Маркетинг/Контент-фабрика/${cat}`;
            const schema = await classSchema(db, catPath);
            assert.ok(schema.fields.length >= 5, `${cat}: поля загружены`);
        }

        const ch = createObject(db, {
            cid: '/PROJECTS/MediaSolo/MODULES/Маркетинг/Контент-фабрика/Каналы',
            body: {
                name: 'Один за всех TG',
                platform: 'Telegram',
                connector: 'Telegram',
                targetName: 'Канал Один за всех',
                maxChars: 1024,
                cadence: '3 раза в неделю',
                active: true,
            },
        });
        const rub = createObject(db, {
            cid: '/PROJECTS/MediaSolo/MODULES/Маркетинг/Контент-фабрика/Рубрики',
            body: {
                name: 'Build in Public',
                goal: 'Честный разбор шагов без сотрудников',
                targetFormats: 'Пост с медиа, Shorts',
                hookPattern: 'Конкретная проблема в первую секунду',
                ctaPattern: 'Попробовать через npx odant-work',
                active: true,
            },
        });
        const raw = createObject(db, {
            cid: '/PROJECTS/MediaSolo/MODULES/Маркетинг/Контент-фабрика/Сырьё',
            body: {
                title: 'Первый запуск контент-фабрики',
                sourceType: 'Голос',
                sourceRef: 'tg:123456:12',
                transcript: 'Сегодня подняли модуль Контент-фабрика прямо внутри WORK.',
                keyThought: 'Универсальный модуль сразу работает в любом проекте.',
                status: 'В работе',
            },
        });
        const pub = createObject(db, {
            cid: '/PROJECTS/MediaSolo/MODULES/Маркетинг/Контент-фабрика/Публикации',
            body: {
                title: 'Как работает Контент-фабрика внутри WORK',
                channel: ch.id,
                rubric: rub.id,
                rawSource: raw.id,
                format: 'Пост с медиа',
                status: 'На проверке',
                body: 'Короткий честный пост без воды.',
                criticNotes: 'ГОТОВО К ПРОВЕРКЕ',
            },
        });
        assert.ok(pub.id);
        const list = queryObjects(db, { cid: '/PROJECTS/MediaSolo/MODULES/Маркетинг/Контент-фабрика/Публикации' });
        assert.equal(list.items.length, 1);

        // 4.3 Проверяем сценарий setup-roles: создание ролей $role в $project и выдача LINKS
        const createClassTool = workTools.find(t => t.name === 'create_class');
        const assignTool = workTools.find(t => t.name === 'assign');
        const ctx = adminCtx('/PROJECTS/MediaSolo');

        await createClassTool.run({
            parent: '/PROJECTS/MediaSolo',
            id: 'editor_in_chief',
            type: '$role',
            label: 'Главред',
            icon: 'carbon:edit',
        }, ctx);
        await createClassTool.run({
            parent: '/PROJECTS/MediaSolo',
            id: 'publisher',
            type: '$role',
            label: 'Выпускающий',
            icon: 'carbon:send-alt',
        }, ctx);

        const assignRes = await assignTool.run({
            path: '/PROJECTS/MediaSolo/editor_in_chief',
            links: [
                { id: '/PROJECTS/MediaSolo/MODULES/Маркетинг/Контент-фабрика/Сырьё', access: 'write' },
                { id: '/PROJECTS/MediaSolo/MODULES/Маркетинг/Контент-фабрика/Публикации', access: 'write' },
                { id: '/PROJECTS/MediaSolo/MODULES/Маркетинг/Контент-фабрика/Каналы', access: 'read' },
            ],
        }, ctx);
        assert.match(assignRes, /ссылок=3/);
        const roleItem = await globalThis.WORK.get_item('/PROJECTS/MediaSolo/editor_in_chief');
        assert.equal(roleItem.DATA?.isRole, true);
        assert.equal(roleItem.DATA?.['#security']?.LINKS?.length, 3);
    });

    it('5. Регрессия explorer / $handler.canSee: при $context = $handler не падает в рекурсию и отдаёт component', async () => {
        const guestSession = { ssid: 'guest', uid: '', credentials: {} };
        const handlerNode = await globalThis.WORK.get_item('/$server/$folder/$class/$structure/handlers/pages/explorer', 0, undefined, { session: guestSession });
        const raw = await globalThis.WORK.get_item('/$server/$folder/$class/$structure/handlers/pages/explorer/~/class.js', 0, undefined, { session: guestSession });
        assert.ok(Array.isArray(raw) && raw.length >= 2);
        const vis = await GATEWAY.visibleOnly(raw, { session: guestSession, $context: handlerNode });
        const merged = await $server.mergeFiles(vis);
        assert.ok(merged.includes('component:'), 'explorer class.js должен содержать component даже при $context === $handler');
    });
});
