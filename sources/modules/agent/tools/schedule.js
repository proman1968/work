/**
 * schedule — повторяющиеся и отложенные запуски текущей задачи (.task) от имени пользователя.
 */
import * as S from '../scheduler.js';

export const scheduleTools = [
    {
        name: 'schedule',
        // создание отложенных запусков и отправка уведомлений после чтения внешнего содержимого — только с подтверждением (taint.js)
        outbound: args => args?.action === 'create' || args?.action === 'send',
        description: 'Расписание задачи и уведомления (Telegram/MAX): create, list, cancel, link, unlink, status, send.',
        parameters: {
            type: 'object',
            properties: {
                action: { type: 'string', enum: ['create', 'list', 'cancel', 'link', 'unlink', 'status', 'send'] },
                prompt: { type: 'string', description: 'Текст задания (create) или уведомления (send)' },
                at: { type: 'string', description: 'Время ЧЧ:ММ' },
                days: { type: 'array', items: { type: 'integer' }, description: 'Дни недели 1–7 (1 — пн)' },
                workdays: { type: 'boolean', description: 'Только пн–пт' },
                every: { type: 'integer', description: 'Интервал в мин (от 15)' },
                until: { type: 'string', description: 'Окончание (ЧЧ:ММ или ISO)' },
                once: { type: 'string', description: 'Однократно (ISO)' },
                date: { type: 'string', description: 'Дата YYYY-MM-DD (с at)' },
                repeat: { type: 'string', enum: ['monthly', 'yearly'], description: 'Повтор для date' },
                scope: { type: 'string', enum: ['personal', 'department'], description: 'personal или department' },
                channel: { type: 'string', enum: ['telegram', 'max'], description: 'Мессенджер (link/unlink)' },
                label: { type: 'string', description: 'Название/заголовок' },
                id: { type: 'string', description: 'id расписания (cancel)' },
                all: { type: 'boolean', description: 'list: все расписания пользователя' },
            },
            required: ['action'],
        },
        permission(args, ctx) {
            if (args?.action === 'send') {
                if (ctx?.session?.scheduled && args.scope !== 'department')
                    return { verdict: 'allow' };
                const target = args.scope === 'department' ? 'всему подразделению' : 'лично вам';
                return { verdict: 'ask', reason: `отправить уведомление (${target}): ${String(args.prompt || args.label || '').slice(0, 200)}` };
            }
            if (args?.action !== 'create')
                return { verdict: 'allow' };
            if (ctx?.host?.allowed?.has?.('schedule'))
                return { verdict: 'allow' };
            const when = args.once ? 'однократно ' + args.once
                : args.every ? 'каждые ' + args.every + ' мин' + (args.at ? ' с ' + args.at : '') + (args.until ? ' до ' + args.until : (args.date ? ' ' + args.date + ' до 23:59' : ''))
                : args.date ? 'календарь ' + args.date + (args.repeat ? ' повтор ' + args.repeat : '') + ' в ' + (args.at || '?')
                : (args.at || '?') + (args.workdays ? ' по рабочим дням' : args.days ? ' по дням ' + args.days.join(',') : ' ежедневно');
            return { verdict: 'ask', reason: 'запускать задачу по расписанию (' + when + '): ' + String(args.prompt || '').slice(0, 200) };
        },
        async run(args, ctx) {
            const uid = ctx?.session?.uid;
            if (!uid || ctx.session.principal?.kind === 'node')
                throw new Error('расписание доступно только пользователю сервера');
            const task = ctx.task?.path;
            const point = ctx.place || task || '/';
            switch (args.action) {
                case 'create': {
                    if (!task)
                        throw new Error('расписание создаётся из задачи (.task): разовый запуск его не поддерживает');
                    const s = await S.createSchedule({
                        uid, task, label: args.label, prompt: args.prompt, tz: ctx.tz,
                        rule: {
                            at: args.at, days: args.days, workdays: args.workdays,
                            every: args.every, until: args.until, once: args.once, date: args.date,
                            repeat: args.repeat, scope: args.scope,
                        },
                    });
                    return 'создано расписание ' + s.id + ': ' + s.when + ' (' + s.tz + '), ближайший запуск ' + (s.next ? new Date(s.next).toISOString() : '—');
                }
                case 'list': {
                    const list = await S.listSchedules({ uid, task: args.all ? undefined : task });
                    if (!list.length)
                        return 'расписаний нет';
                    return list.map(s => s.id + '  ' + s.when + '  «' + s.label + '»  следующий: ' + (s.next ? new Date(s.next).toISOString() : '—')
                        + (s.enabled ? '' : '  [выключено]') + (s.lastError ? '  ошибка: ' + s.lastError : '')
                        + (args.all ? '  ' + s.task : '')).join('\n');
                }
                case 'cancel':
                    await S.cancelSchedule({ uid, id: args.id });
                    return 'расписание ' + args.id + ' удалено';
                case 'link': {
                    const N = await import('../../notify/index.js');
                    const res = await N.createLinkCode({
                        uid,
                        point,
                        target: args.scope === 'department' ? 'group' : 'user',
                        channel: args.channel || '',
                    });
                    const botDesc = res.bot
                        ? `боту «${res.bot.label}» (${res.bot.kind}${res.bot.username ? ', @' + res.bot.username : ''})`
                        : `боту (${res.channel})`;
                    return `Код привязки: ${res.code} (действует 15 мин).\nОтправьте ${botDesc} сообщение:\n${res.command}`
                        + (res.deepLink ? `\nПрямая ссылка: ${res.deepLink}` : '');
                }
                case 'unlink': {
                    const N = await import('../../notify/index.js');
                    await N.unbindUserChat(uid, { channel: args.channel || '' });
                    return 'Привязка мессенджера удалена' + (args.channel ? ` (${args.channel})` : '');
                }
                case 'status': {
                    const N = await import('../../notify/index.js');
                    const st = await N.getPointMessengerStatus(point, { uid });
                    const botLine = st.effectiveBot
                        ? `Бот точки «${st.pointLabel}»: ${st.effectiveBot.label} (${st.effectiveBot.kind}${st.effectiveBot.username ? ' @' + st.effectiveBot.username : ''}${st.effectiveBot.inherited ? ', унаследован от ' + st.effectiveBot.sourcePath : ', собственный'})`
                        : `Бот точки «${st.pointLabel}»: не настроен`;
                    const tg = st.currentUser?.telegram;
                    const mx = st.currentUser?.max;
                    const userLine = `Личные привязки (${uid}): Telegram — ${tg ? 'привязан (' + (tg.username ? '@' + tg.username : tg.chatId) + ')' : 'нет'}, MAX — ${mx ? 'привязан (' + (mx.username || mx.chatId) + ')' : 'нет'}`;
                    const groupLine = st.groupChatId ? `\nОбщий чат подразделения: ${st.groupTitle || st.groupChatId}` : '';
                    return `${botLine}\n${userLine}${groupLine}`;
                }
                case 'send': {
                    const N = await import('../../notify/index.js');
                    const msg = {
                        title: args.label || 'Уведомление WORK',
                        body: String(args.prompt || '').trim(),
                        data: { url: task || '' },
                    };
                    if (args.scope === 'department') {
                        const r = await N.notifyDepartment(point, msg);
                        return r.delivered
                            ? `Отправлено подразделению «${r.pointPath}» (в группу: ${r.groupDelivered ? 'да' : 'нет'}, участникам лично: ${r.membersDelivered.length})`
                            : `Не удалось доставить в мессенджер (участников: ${r.memberCount}, отправлен web-push fallback: ${r.fallbackUids.length})`;
                    }
                    const r = await N.notifyPersonal(uid, msg, { point });
                    return r.delivered
                        ? `Уведомление доставлено в ${r.channel} (бот «${r.botLabel || r.botId}»)`
                        : `Мессенджер не подключён (${r.reason || r.error || 'fallback web-push'})`;
                }
                default:
                    throw new Error('action: create | list | cancel | link | unlink | status | send');
            }
        },
    },
];
