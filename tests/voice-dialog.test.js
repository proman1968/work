/**
 * Голосовая болталка: классификация «беседа/задача», компактный контекст и текст объявления результата.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
    classifyVoiceUtterance, dialogContext, backgroundAnnouncement, parseVoiceTaskCommand,
    DIALOG_SYSTEM, BACKGROUND_ACK,
} from '../sources/modules/agent/voice-dialog.js';

describe('voice-dialog: болталка vs задача', () => {
    it('вопросы и реплики — беседа; императивы дел — задача', () => {
        assert.equal(classifyVoiceUtterance('Привет, как дела?').intent, 'dialog');
        assert.equal(classifyVoiceUtterance('Расскажи, что умеешь').intent, 'dialog');
        assert.equal(classifyVoiceUtterance('Сколько сделок было вчера?').intent, 'dialog');
        assert.equal(classifyVoiceUtterance('Посчитай остатки на складе').intent, 'task');
        assert.equal(classifyVoiceUtterance('Пожалуйста, создай отчёт за неделю').intent, 'task');
        assert.equal(classifyVoiceUtterance('можешь отправить письмо клиенту').intent, 'task');
        assert.equal(classifyVoiceUtterance('покажи продажи за квартал').intent, 'task');
    });

    it('явная команда «это задача» всегда поручение, режим dialog:task — тем более', () => {
        assert.deepEqual(parseVoiceTaskCommand('это задача найди отчёт'), { text: 'найди отчёт', forceTask: true });
        assert.deepEqual(parseVoiceTaskCommand('Задача выполнена?'), { text: 'Задача выполнена?', forceTask: false });
        assert.deepEqual(parseVoiceTaskCommand('Задача на сегодня — много дел'), { text: 'Задача на сегодня — много дел', forceTask: false });
        assert.equal(classifyVoiceUtterance('это задача привет').intent, 'task');
        assert.equal(classifyVoiceUtterance('Задача выполнена?').intent, 'dialog');
        assert.equal(classifyVoiceUtterance('давай просто поговорим', { dialogMode: 'task' }).intent, 'task');
    });

    it('dialogContext: только реплики диалога, последние N, без инструментов и ошибок', () => {
        const items = [
            { type: 'user', content: 'Привет' },
            { type: 'assistant', content: '', tools: [{ name: 'ls' }] },
            { type: 'assistant', content: 'Здравствуйте!' },
            { type: 'error', content: 'сбой' },
            { type: 'user', content: 'Как дела?' },
            { type: 'assistant', content: 'Отлично.' },
            { type: 'user', content: 'Что нового?' },
            { type: 'assistant', content: 'Всё спокойно.' },
        ];
        const ctx = dialogContext(items, 4);
        assert.equal(ctx.length, 4);
        assert.deepEqual(ctx.map(m => m.role), ['user', 'assistant', 'user', 'assistant']);
        assert.equal(ctx[0].content, 'Как дела?');
        assert.equal(ctx.at(-1).content, 'Всё спокойно.');
        assert.ok(DIALOG_SYSTEM.includes('1–3 предложения'));
    });

    it('backgroundAnnouncement: готово, ошибка, ожидание действия', () => {
        assert.match(BACKGROUND_ACK, /Принял/);
        assert.equal(backgroundAnnouncement({ status: 'idle', items: [{ type: 'assistant', content: 'Отчёт создан.' }] }), 'Готово. Отчёт создан.');
        assert.match(backgroundAnnouncement({ status: 'error', items: [{ type: 'error', content: 'Нет доступа' }] }), /Не получилось.*Нет доступа/);
        assert.match(backgroundAnnouncement({ status: 'waiting', waiting: { kind: 'approval' } }), /на экране/);
    });
});
