/**
 * Единый встроенный веб-браузер WORK (правая панель задачи в прокси-iframe + DOM-мост).
 *
 * Инструменты:
 *   browser_open     — открыть http/https страницу в правой панели «Браузер» (или серверный DOM-fallback в фоне);
 *   browser_snapshot — текстовый снимок страницы с пронумерованными элементами [ref];
 *   browser_click    — клик по элементу [ref] (с разовым одобрением домена на задачу);
 *   browser_type     — ввод текста или сохранённого секрета secret:<id>#<field> в поле [ref] (пароль вводит сервер, без раскрытия модели);
 *   browser_select   — выбор значения в списке <select> [ref];
 *   browser_nav      — навигация назад / вперёд / обновить;
 *   browser_handoff  — передать управление человеку в правой панели (логин, 2FA, капча, подтверждение).
 *
 * Безопасность:
 *   - прокси работает через net-guard (только публичные http/https);
 *   - iframe изолирован sandbox="allow-scripts allow-forms allow-popups" (без allow-same-origin);
 *   - весь контент и действия помечены untrusted: true (taint.js);
 *   - при private: true все browser_* вырезаются (egressToolName).
 */
import { askScoped } from '../system.js';
import { urlCarriesData } from '../taint.js';
import * as USER_SECRETS from '../user-secrets.js';
import {
    assertPublicPageUrl,
    assertProxyUrlBudget,
    pageHost,
    ensureProxySession,
    proxyUrlOf,
    dispatchBrowserRpc,
    fetchDomFallback,
    getTaskBrowserState,
    updateTaskBrowserState,
} from '../../web-proxy/index.js';

function uidOf(ctx) {
    return String(ctx?.session?.uid || 'anon');
}

function taskPathOf(ctx) {
    return String(ctx?.task?.path || ctx?.entry?.taskPath || '/');
}

function currentHost(ctx) {
    const tp = taskPathOf(ctx);
    const st = getTaskBrowserState(uidOf(ctx), tp);
    const u = st?.url || ctx?.entry?.url || '';
    return u ? pageHost(u) : '';
}

function pageScope(_args, ctx) {
    const host = currentHost(ctx);
    return {
        key: host ? 'browser:page:' + host : 'browser:page',
        kind: 'scope',
        resource: host || '',
        label: host
            ? 'клики и ввод на сайте «' + host + '»'
            : 'клики и ввод в открытом браузере',
        buttonLabel: 'Разрешить всегда для меня',
        persistent: true,
    };
}

function fmtSnapshot(snap) {
    if (!snap || typeof snap !== 'object')
        return String(snap ?? '');
    const status = Number(snap.status) || 0;
    const statusNote = status >= 400 ? ' (HTTP ' + status + ')' : '';
    const body = 'Страница: ' + (snap.title || '(без названия)') + ' — ' + (snap.url || '') + statusNote + '\n' + (snap.text || '');
    const authHint = /(капча|captcha|я не робот|не робот|esia|госуслуг|войти по|вход в систему|авторизац|пароль|password|two-factor|2fa|код из смс)/i.test(body)
        ? '\n\n[Подсказка: обнаружена форма входа, 2FA или капча — не подбирай капчу/логин сам, передай управление человеку через browser_handoff!]'
        : '';
    return body + authHint;
}

export const browserTools = [
    {
        name: 'browser_open',
        readonly: true,
        untrusted: true,
        outbound: urlCarriesData,
        description: 'Открыть веб-страницу (http/https) во встроенном браузере правой панели (человек видит её в реальном времени и может вмешаться). Возвращает текстовый снимок с пронумерованными элементами [ref].',
        parameters: {
            type: 'object',
            properties: {
                url: { type: 'string', description: 'Адрес http:// или https://' },
            },
            required: ['url'],
        },
        async run(args, ctx) {
            const href = assertProxyUrlBudget(assertPublicPageUrl(args?.url));
            const uid = uidOf(ctx);
            const tp = taskPathOf(ctx);
            const sess = ensureProxySession({ uid, taskPath: tp });
            const pUrl = proxyUrlOf(sess.token, href);
            updateTaskBrowserState(uid, tp, {
                url: href,
                proxyUrl: pUrl,
                token: sess.token,
                bridgeSecret: sess.bridgeSecret,
            });
            if (ctx?.entry) {
                ctx.entry.url = href;
                ctx.entry.browserUrl = href;
            }
            ctx?.host?.emit?.({
                field: 'browser_state',
                url: href,
                proxyUrl: pUrl,
                token: sess.token,
                bridgeSecret: sess.bridgeSecret,
            });
            // Ошибку UI-браузера (5xx/прокси/таймаут) не глотаем: иначе агент соврал бы «Открыл сайт ✓».
            // Таймаут без живого UI приходит как { handledByUi: false } и уходит в DOM-fallback ниже.
            // Даём UI время на автосабмит/редиректы и отрисовку SPA (React) до снятия снимка.
            const rpc = await dispatchBrowserRpc(ctx, 'open', { url: href }, { timeoutMs: 16000 });
            if (rpc.handledByUi) {
                const snap = rpc.result || {};
                updateTaskBrowserState(uid, tp, { url: snap.url || href, title: snap.title || '' });
                return fmtSnapshot(snap);
            }
            const snap = await fetchDomFallback(uid, href, { signal: ctx?.signal });
            updateTaskBrowserState(uid, tp, { url: snap.url || href, title: snap.title || '' });
            return fmtSnapshot(snap);
        },
    },
    {
        name: 'browser_snapshot',
        readonly: true,
        untrusted: true,
        description: 'Текстовый снимок текущей страницы во встроенном браузере: заголовок, адрес и элементы с номерами [ref].',
        parameters: { type: 'object', properties: {} },
        async run(_args, ctx) {
            const uid = uidOf(ctx);
            const tp = taskPathOf(ctx);
            const rpc = await dispatchBrowserRpc(ctx, 'snapshot', {}, { timeoutMs: 5000 }).catch(() => ({ handledByUi: false }));
            if (rpc.handledByUi && rpc.result)
                return fmtSnapshot(rpc.result);
            const st = getTaskBrowserState(uid, tp);
            if (!st?.url)
                throw new Error('Страница ещё не открыта — сначала вызови browser_open');
            return fmtSnapshot(await fetchDomFallback(uid, st.url, { signal: ctx?.signal }));
        },
    },
    {
        name: 'browser_click',
        risk: 'write',
        untrusted: true,
        description: 'Клик по элементу [ref] из browser_snapshot (кнопки, ссылки, чекбоксы).',
        parameters: {
            type: 'object',
            properties: {
                ref: { type: 'integer', description: 'Номер элемента [ref] из снимка' },
                reason: { type: 'string', description: 'Что и зачем нажимаем' },
            },
            required: ['ref'],
        },
        permission: askScoped(args => (args?.reason ? args.reason + ' — ' : '') + 'клик по элементу [' + args?.ref + '] в браузере'),
        approvalScope: pageScope,
        async run(args, ctx) {
            const rpc = await dispatchBrowserRpc(ctx, 'click', { ref: Number(args?.ref) }, { timeoutMs: 8000 });
            if (!rpc.handledByUi)
                throw new Error('Живой браузер в правой панели сейчас не открыт (откройте задачу целиком или попросите пользователя через browser_handoff)');
            return (rpc.result?.label || 'клик выполнен') + ' — проверь результат через browser_snapshot.';
        },
    },
    {
        name: 'browser_type',
        risk: 'write',
        untrusted: true,
        description: 'Ввести текст в поле [ref]. Для сохранённого секрета (пароль, токен) передай ссылку secret:<id>#<field> — значение подставит сервер (в том числе в поле пароля), в модель и ленту оно не попадёт. Открытых паролей не присылай; если секрет не сохранён — browser_handoff.',
        parameters: {
            type: 'object',
            properties: {
                ref: { type: 'integer', description: 'Номер поля [ref] из снимка' },
                text: { type: 'string', description: 'Текст для ввода или ссылка на сохранённый секрет secret:<id>#<field>' },
                submit: { type: 'boolean', description: 'Нажать Enter / отправить форму после ввода' },
                reason: { type: 'string', description: 'Зачем вводим текст' },
            },
            required: ['ref', 'text'],
        },
        permission: askScoped(args => (args?.reason ? args.reason + ' — ' : '') + 'ввод текста в поле [' + args?.ref + '] в браузере'),
        approvalScope: pageScope,
        async run(args, ctx) {
            const rawText = String(args?.text ?? '');
            const ref = USER_SECRETS.parseSecretRef(rawText.trim());
            let textToType = rawText;
            let secretFill = false;
            if (ref) {
                const uid = uidOf(ctx);
                const host = currentHost(ctx);
                const resolved = await USER_SECRETS.resolveSecret(uid, ref, { host });
                if (!resolved)
                    throw new Error('сохранённый секрет не найден: secret:' + ref.id + '#' + ref.field);
                if (resolved.error)
                    throw new Error(resolved.error);
                textToType = resolved.value;
                secretFill = true;
                if (host)
                    await USER_SECRETS.bindSecretDomain(uid, ref.id, host).catch(() => {});
            }
            const rpc = await dispatchBrowserRpc(ctx, 'type', {
                ref: Number(args?.ref),
                text: textToType,
                submit: Boolean(args?.submit),
                secretFill,
            }, { timeoutMs: 8000 });
            if (!rpc.handledByUi)
                throw new Error('Живой браузер в правой панели сейчас не открыт (откройте задачу целиком или попросите пользователя через browser_handoff)');
            return (rpc.result?.label || 'текст введён') + ' — проверь результат через browser_snapshot.';
        },
    },
    {
        name: 'browser_select',
        risk: 'write',
        untrusted: true,
        description: 'Выбрать вариант в выпадающем списке [ref] (select).',
        parameters: {
            type: 'object',
            properties: {
                ref: { type: 'integer', description: 'Номер списка [ref]' },
                value: { type: 'string', description: 'Значение или видимый текст варианта' },
            },
            required: ['ref', 'value'],
        },
        permission: askScoped(args => 'выбор «' + String(args?.value ?? '') + '» в списке [' + args?.ref + '] в браузере'),
        approvalScope: pageScope,
        async run(args, ctx) {
            const rpc = await dispatchBrowserRpc(ctx, 'select', {
                ref: Number(args?.ref),
                value: String(args?.value ?? ''),
            }, { timeoutMs: 8000 });
            if (!rpc.handledByUi)
                throw new Error('Живой браузер в правой панели сейчас не открыт');
            return rpc.result?.label || 'значение выбрано.';
        },
    },
    {
        name: 'browser_nav',
        readonly: true,
        untrusted: true,
        description: 'Навигация в браузере: назад (back), вперёд (forward) или обновить (reload).',
        parameters: {
            type: 'object',
            properties: {
                action: { type: 'string', enum: ['back', 'forward', 'reload'] },
            },
            required: ['action'],
        },
        async run(args, ctx) {
            const action = String(args?.action || 'reload');
            const rpc = await dispatchBrowserRpc(ctx, 'nav', { action }, { timeoutMs: 8000 }).catch(() => ({ handledByUi: false }));
            if (rpc.handledByUi) {
                await new Promise(r => setTimeout(r, 400));
                const snap = await dispatchBrowserRpc(ctx, 'snapshot', {}, { timeoutMs: 5000 }).catch(() => ({ handledByUi: false }));
                if (snap.handledByUi && snap.result)
                    return fmtSnapshot(snap.result);
                return 'Навигация (' + action + ') выполнена.';
            }
            const st = getTaskBrowserState(uidOf(ctx), taskPathOf(ctx));
            if (action === 'reload' && st?.url)
                return fmtSnapshot(await fetchDomFallback(uidOf(ctx), st.url, { signal: ctx?.signal }));
            throw new Error('Навигация «' + action + '» доступна только при открытом браузере в правой панели');
        },
    },
    {
        name: 'browser_handoff',
        risk: 'write',
        untrusted: true,
        description: 'Передать управление встроенным браузером человеку (ввод пароля, 2FA, капча, подтверждение входа). Открывает вкладку «Браузер» справа и ждёт, пока человек нажмёт «Готово, продолжить».',
        parameters: {
            type: 'object',
            properties: {
                reason: { type: 'string', description: 'Что именно нужно сделать человеку (увидит в баннере)' },
            },
            required: ['reason'],
        },
        async run(args, ctx) {
            const { host, entry, turn } = ctx;
            const reason = String(args?.reason || 'нужно ваше вмешательство в браузере');
            const st = getTaskBrowserState(uidOf(ctx), taskPathOf(ctx));
            if (entry && st?.url)
                entry.browserUrl = st.url;
            if (typeof host?.wait !== 'function')
                return 'Человек недоступен (автономный запуск): вмешательство в браузер (' + reason + ') невозможно.';
            host.emit?.({ field: 'browser_handoff', reason, url: st?.url || '', call: entry.id });
            entry.status = 'waiting';
            await host.save();
            const res = await host.wait({
                kind: 'question',
                item: turn.id,
                call: entry.id,
                question: 'Браузер ждёт вас: ' + reason + ' (выполните действие во вкладке «Браузер» справа и нажмите «Готово, продолжить»)',
            }) || {};
            entry.status = 'running';
            const answer = String(res.content ?? res.answer ?? '').trim();
            if (answer)
                entry.answer = answer;
            const snapRpc = await dispatchBrowserRpc(ctx, 'snapshot', {}, { timeoutMs: 5000 }).catch(() => ({ handledByUi: false }));
            const prefix = answer ? 'Ответ человека: ' + answer : 'Человек передал браузер обратно.';
            if (snapRpc.handledByUi && snapRpc.result)
                return prefix + '\n\n' + fmtSnapshot(snapRpc.result);
            if (st?.url) {
                const fb = await fetchDomFallback(uidOf(ctx), st.url, { signal: ctx?.signal }).catch(() => null);
                if (fb)
                    return prefix + '\n\n' + fmtSnapshot(fb);
            }
            return prefix;
        },
    },
];
