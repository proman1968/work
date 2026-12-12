/**
 * Браузер компьютера (Chromium через CDP-помощник /opt/work/cdp.py).
 * Текстовый снимок со ссылками [ref] работает с любой моделью (vision не нужен);
 * клики/ввод — по ref, координаты резолвит помощник. refs действуют, пока страница не изменилась.
 * Пароли — только browser_fill_secret (значение из #secret, модель его не видит).
 */
import { log } from '../log.js';
import fs from 'node:fs';
import path from 'node:path';
import { getDocker } from '../../sandbox/driver.js';
import { loadSandboxConfig } from '../../sandbox/config.js';
import {
    ownerOf, computerName, ensureComputer, findComputer, cdp, ensureChromium,
    touchComputer, screenshotPng,
} from '../../sandbox/manager.js';
import { isAdmin } from '../system.js';
import { assertPageUrl } from './browse.js';
import { ctxRun } from './sandbox.js';

const SECRET_DIR = 'browser';
const SECRET_NAME = /^[a-z0-9][a-z0-9._-]{0,40}$/i;
const SECRET_ENV = 'WORK_FILL_SECRET';
/** Первое включение секрета на домен — с подтверждением (память процесса). */
const secretApprovals = new Map();

function secretFile(uid, name, sub = '#system') {
    if (!SECRET_NAME.test(String(name || '')))
        throw new Error('имя секрета: латиница, цифры, . _ - (например github)');
    const u = String(uid || '');
    if (!/^[\w-]+$/.test(u))
        throw new Error('секреты доступны после входа в систему');
    return path.join(process.cwd(), 'USERS', u, '$user', sub, SECRET_DIR, name + '.json');
}

function readSecret(uid, name) {
    let data;
    try {
        const primary = secretFile(uid, name, '#system');
        const target = fs.existsSync(primary) ? primary : secretFile(uid, name, '#secret');
        data = JSON.parse(fs.readFileSync(target, 'utf-8'));
    }
    catch {
        throw new Error('нет секрета «' + name + '» — создайте файл USERS/' + uid + '/$user/#system/browser/' + name + '.json с {"value": "..."} (вручную, не через агента)');
    }
    const value = String(data?.value ?? '');
    if (!value)
        throw new Error('в секрете «' + name + '» пустое value');
    return value;
}

export function listSecrets(uid) {
    const names = new Set();
    for (const sub of ['#system', '#secret']) {
        try {
            for (const f of fs.readdirSync(path.join(process.cwd(), 'USERS', String(uid), '$user', sub, SECRET_DIR))) {
                if (f.endsWith('.json'))
                    names.add(f.slice(0, -5));
            }
        }
        catch { /* ignore */ }
    }
    return [...names];
}

async function useBrowser(args, ctx) {
    const cfg = loadSandboxConfig();
    if (cfg.enabled === false)
        throw new Error('песочницы выключены (#system/sandbox.json enabled:false)');
    const docker = await getDocker();
    const owner = ownerOf(ctx);
    const name = computerName(args?.name);
    const pc = await ensureComputer(docker, owner, name, cfg);
    touchComputer(owner, name, pc.id);
    await ensureChromium(docker, pc.id, { timeoutSec: 90, signal: ctx?.signal });
    return { docker, owner, name, pc };
}

function fmtSnapshot(snap) {
    if (!snap || typeof snap !== 'object')
        return String(snap ?? '');
    const body = 'Страница: ' + (snap.title || '(без названия)') + ' — ' + (snap.url || '') + '\n' + (snap.text || '');
    const authHint = /(капча|captcha|я не робот|не робот|esia|госуслуг|войти по|вход в систему|авторизац|пароль|password|two-factor|2fa|код из смс)/i.test(body)
        ? '\n\n[Подсказка: обнаружена форма входа, 2FA или капча — не подбирай капчу/логин сам, передай управление человеку через computer_handoff!]'
        : '';
    return body + authHint;
}

const NAME_PROP = { name: { type: 'string', description: 'Компьютер (по умолчанию main)' } };

export const browserTools = [
    {
        name: 'browser_open',
        risk: 'write',
        untrusted: true, // снимок страницы — чужой текст (taint.js)
        description: 'Открыть страницу в браузере компьютера (Chromium). Нужен включённый интернет (computer_network). Возвращает текстовый снимок с пронумерованными элементами [ref] для browser_click/type/select.',
        parameters: {
            type: 'object',
            properties: { ...NAME_PROP, url: { type: 'string', description: 'Адрес http/https' } },
            required: ['url'],
        },
        run: ctxRun('browser_open', async (args, ctx) => {
            const href = assertPageUrl(args?.url);
            const { docker, pc } = await useBrowser(args, ctx);
            const snap = await cdp(docker, pc.id, 'open', { url: href }, { timeoutSec: 120, signal: ctx?.signal });
            noteDomain(ctx, snap?.url || href);
            const text = fmtSnapshot(snap) + '\n\nСкриншот — отдельно через computer_screenshot, если нужно увидеть страницу глазами.';
            const png = await screenshotPng(docker, pc.id, { signal: ctx?.signal }).catch(() => null);
            return png ? { text, images: [{ png, label: snap?.title || href }] } : text;
        }),
    },
    {
        name: 'browser_snapshot',
        readonly: true,
        untrusted: true,
        description: 'Текстовый снимок текущей страницы: заголовок, адрес и элементы с номерами [ref]. Для кликов и ввода (работает и без vision).',
        parameters: { type: 'object', properties: { ...NAME_PROP } },
        run: ctxRun('browser_snapshot', async (args, ctx) => {
            const { docker, pc } = await useBrowser(args, ctx);
            return fmtSnapshot(await cdp(docker, pc.id, 'snapshot', {}, { signal: ctx?.signal }));
        }),
    },
    {
        name: 'browser_click',
        risk: 'write',
        untrusted: true, // метка элемента со страницы
        description: 'Клик по элементу [ref] из browser_snapshot (кнопки, ссылки, чекбоксы). refs действуют, пока страница не изменилась.',
        parameters: {
            type: 'object',
            properties: { ...NAME_PROP, ref: { type: 'integer', description: 'Номер элемента из снимка' } },
            required: ['ref'],
        },
        run: ctxRun('browser_click', async (args, ctx) => {
            const { docker, pc } = await useBrowser(args, ctx);
            const r = await cdp(docker, pc.id, 'click', { ref: Number(args?.ref) }, { signal: ctx?.signal });
            return r.label + ' — проверьте результат новым browser_snapshot или скриншотом.';
        }),
    },
    {
        name: 'browser_type',
        risk: 'write',
        untrusted: true,
        description: 'Ввести текст в поле [ref] (латиница и кириллица — через вставку, раскладка не важна). Пароли — только browser_fill_secret, не этим инструментом. submit:true — нажать Enter после.',
        parameters: {
            type: 'object',
            properties: {
                ...NAME_PROP,
                ref: { type: 'integer' },
                text: { type: 'string', description: 'Текст (не пароль!)' },
                submit: { type: 'boolean', description: 'Нажать Enter после ввода' },
            },
            required: ['ref', 'text'],
        },
        run: ctxRun('browser_type', async (args, ctx) => {
            const { docker, pc } = await useBrowser(args, ctx);
            const r = await cdp(docker, pc.id, 'type', { ref: Number(args?.ref), text: String(args?.text ?? ''), submit: !!args?.submit }, { signal: ctx?.signal });
            return r.label + ' — проверьте результат снимком или скриншотом.';
        }),
    },
    {
        name: 'browser_select',
        risk: 'write',
        untrusted: true,
        description: 'Выбрать вариант в списке [ref] (select): value — значение или видимый текст варианта.',
        parameters: {
            type: 'object',
            properties: { ...NAME_PROP, ref: { type: 'integer' }, value: { type: 'string' } },
            required: ['ref', 'value'],
        },
        run: ctxRun('browser_select', async (args, ctx) => {
            const { docker, pc } = await useBrowser(args, ctx);
            const r = await cdp(docker, pc.id, 'select', { ref: Number(args?.ref), value: String(args?.value ?? '') }, { signal: ctx?.signal });
            return r.label + '.';
        }),
    },
    {
        name: 'browser_nav',
        risk: 'write',
        untrusted: true,
        description: 'Назад (back) или обновить (reload) текущую страницу.',
        parameters: {
            type: 'object',
            properties: { ...NAME_PROP, action: { type: 'string', enum: ['back', 'reload'] } },
            required: ['action'],
        },
        run: ctxRun('browser_nav', async (args, ctx) => {
            const { docker, pc } = await useBrowser(args, ctx);
            const snap = await cdp(docker, pc.id, 'nav', { action: args?.action }, { signal: ctx?.signal });
            noteDomain(ctx, snap?.url);
            return fmtSnapshot(snap);
        }),
    },
    {
        name: 'browser_secrets',
        readonly: true,
        description: 'Какие логины/пароли сохранены для ввода в браузер (только имена, не значения). Секрет создаёт человек файлом USERS/<uid>/$user/#secret/browser/<имя>.json с {"value": "..."}.',
        parameters: { type: 'object', properties: {} },
        run: ctxRun('browser_secrets', async (args, ctx) => {
            const names = listSecrets(ownerOf(ctx));
            return names.length ? 'Сохранённые секреты (имена для browser_fill_secret):\n' + names.map(n => '- ' + n).join('\n') : 'Секретов нет.';
        }),
    },
    {
        name: 'browser_fill_secret',
        risk: 'write',
        outbound: true, // ввод сохранённого секрета после чужого содержимого — каждый раз с подтверждением (taint.js)
        permission: (args, ctx) => {
            // первое использование секрета на этом компьютере — всегда с подтверждением
            const key = ownerOf(ctx) + '/' + computerName(args?.name) + '/' + String(args?.secret || '');
            const dom = currentDomain(ctx);
            if (dom && secretApprovals.get(key) === dom)
                return { verdict: 'allow' };
            return {
                verdict: 'ask', noAlways: true, hideArgs: true,
                reason: 'ввести сохранённый секрет «' + args?.secret + '» в поле [' + args?.ref + '] (первый раз — подтверждение, значение модель не видит)',
            };
        },
        description: 'Ввести сохранённый пароль/логин в поле [ref]. Значение берётся из #secret и никогда не показывается модели — знает только имя. Первый раз — с подтверждением человека.',
        parameters: {
            type: 'object',
            properties: { ...NAME_PROP, ref: { type: 'integer' }, secret: { type: 'string', description: 'Имя секрета (см. browser_secrets)' } },
            required: ['ref', 'secret'],
        },
        run: ctxRun('browser_fill_secret', async (args, ctx) => {
            const { docker, pc, owner, name } = await useBrowser(args, ctx);
            const value = readSecret(owner, args?.secret);
            try {
                const r = await cdp(docker, pc.id, 'type',
                    { ref: Number(args?.ref), fromEnv: SECRET_ENV, submit: false },
                    { env: [SECRET_ENV + '=' + value], signal: ctx?.signal });
                secretApprovals.set(owner + '/' + name + '/' + args?.secret, currentDomain(ctx));
                return 'Секрет «' + args?.secret + '» введён в [' + args?.ref + '] (' + r.chars + ' символов) — проверьте снимком, что форма приняла значение.';
            }
            finally {
                // значение жило только в окружении одного exec — дополнительно не чистим
            }
        }),
    },
];

/** Последний известный домен компьютера (для подтверждения секретов). */
const lastDomain = new Map();
export function currentDomain(ctx) {
    return lastDomain.get(ownerOf(ctx) + '/' + computerName(ctx?.entry?.args?.name)) || '';
}
export function noteDomain(ctx, url) {
    try {
        const host = new URL(String(url)).host;
        if (host)
            lastDomain.set(ownerOf(ctx) + '/' + computerName(ctx?.entry?.args?.name), host);
    }
    catch (e) { log.debug('browser.host', e); /* не URL */ }
}

/** Доступ к чужому компьютеру — только админу (для UI/расширений). */
export async function adminComputer(ctx, owner, name) {
    if (owner === ownerOf(ctx))
        return { owner, admin: false };
    if (!(await isAdmin(ctx?.session)))
        throw new Error('чужой компьютер — нужен ADMIN');
    const docker = await getDocker();
    const found = await findComputer(docker, owner, computerName(name));
    if (!found)
        throw new Error('компьютера нет');
    return { owner, admin: true, id: found.id, docker };
}
