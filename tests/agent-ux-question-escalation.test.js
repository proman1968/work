/**
 * Регрессионные проверки UX вопросов агента (§7 docs/agent-system-analysis.md) и карточки эскалации (§6):
 * 1. Карточка вопроса в ленте — без textarea: варианты кнопками, multiple — чекбоксы + отправка,
 *    свободный ответ — в промпт-панели (одно поле ввода).
 * 2. Промпт-панель: плейсхолдер «Или Ваш вариант…», ответ на вопрос каналом карточки (approve).
 * 3. Превью: «Другой ответ…» фокусирует промпт-панель раскрытой задачи.
 * 4. Карточка эскалации (logs kind 'order' → meta.escalation): Принять/Отклонить только ready+open,
 *    решение действием agent_escalation_decide, причина отклонения — в промпт-панели чата.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf-8');
const TASK_UI = '$server/$folder/$file/$task/handlers/pages/form/file/$handler';

describe('§7: одно поле ввода — карточка вопроса и промпт-панель', () => {
    it('feed.js: textarea «Или свой ответ…» убрана, варианты и multiple-отправка остались', () => {
        const src = read(`${TASK_UI}/ui/feed.js`);
        assert.ok(!src.includes('Или свой ответ…'), 'placeholder своего ответа удалён из карточки вопроса');
        const questionBlock = src.split('~if="isQuestion"')[1]?.split('<div class="details"')[0] || '';
        assert.ok(questionBlock && !questionBlock.includes('<textarea'), 'в блоке вопроса нет textarea');
        assert.ok(src.includes('Свой ответ напишите в панели ввода ниже'), 'свободный вопрос подсказывает про панель ввода');
        assert.ok(src.includes('answerBtnLabel'), 'кнопка отправки multiple осталась');
        assert.ok(src.includes('Выбрать все') && src.includes('Снять все'), 'выбор всех вариантов остался');
        assert.ok(/const text = this\.picked\.join\(', '\);/.test(src), 'ответ карточки — только выбранные варианты');
        assert.ok(!/onKey\(e\)/.test(src), 'обработчик Enter удалённого textarea убран');
    });

    it('panel.js: плейсхолдер «Или Ваш вариант…» и ответ на вопрос каналом approve (shell.reply)', () => {
        const src = read(`${TASK_UI}/ui/panel.js`);
        assert.ok(src.includes('Или Ваш вариант…'), 'плейсхолдер активного вопроса');
        assert.ok(!src.includes('Ответьте выше или напишите свой ответ…'), 'старый плейсхолдер удалён');
        assert.ok(/w\?\.kind === 'question' && w\.call && text && !files\.length/.test(src), 'перехват свободного ответа при ожидающем вопросе');
        assert.ok(/shell\?\.reply\(w\.call, \{ content: text \}\)/.test(src), 'ответ уходит тем же каналом, что карточка (approve)');
        assert.ok(src.includes('Выберите вариант в карточке выше или напишите свой ответ здесь'), 'подсказка строки статуса обновлена');
    });

    it('шелл задачи: reply возвращает результат (null при ошибке) — панель возвращает текст в поле', () => {
        const src = read(`${TASK_UI}/class.js`);
        const reply = src.slice(src.indexOf('async reply(callId'), src.indexOf('async _handleTaskMoved'));
        assert.ok(reply.includes('return null;'), 'ошибка ответа возвращает null');
        assert.ok(reply.includes('return res;'), 'успех возвращает ответ сервера');
    });

    it('preview.js: «Другой ответ…» раскрывает задачу и фокусирует промпт-панель', () => {
        const src = read('$server/$folder/$file/$task/handlers/preview/$handler/preview.js');
        assert.ok(src.includes('Выбрать варианты…') && src.includes('Другой ответ…'), 'подписи кнопок остались');
        assert.ok(/this\.pendingCall\?\.name === 'ask_user'[\s\S]{0,80}this\._focusPromptPanel\(\)/.test(src), 'для вопроса фокусируется панель');
        assert.ok(src.includes('_focusPromptPanel()'), 'метод фокусировки панели есть');
        assert.ok(src.includes("localName === 'microchat-panel'"), 'панель ищется в раскрытой карточке');
    });
});

describe('§6: карточка эскалации с решением босса', () => {
    it('chat-item.js: кнопки только для ready+open, статусы без кнопок, черновик — обычное сообщение', () => {
        const src = read('$server/$folder/lib/chat-item/chat-item.js');
        assert.ok(src.includes('meta?.escalation'), 'эскалация читается из meta записи ленты');
        assert.ok(/this\.escalation\.maturity === 'ready' && this\.escalationStatus === 'open'/.test(src), 'кнопки только для созревшего открытого предложения');
        assert.ok(src.includes('✓ Принято') && src.includes('✕ Отклонено') && src.includes('✓ Решено'), 'статусные подписи закрытых эскалаций');
        assert.ok(src.includes('label="Принять"') && src.includes('label="Отклонить"'), 'кнопки решения босса');
        assert.ok(src.includes('escalationBoxVisible'), 'черновик без кнопок и подписи (обычное сообщение)');
    });

    it('chat-item.js: решение действием agent_escalation_decide, локальное обновление после подтверждения', () => {
        const src = read('$server/$folder/lib/chat-item/chat-item.js');
        assert.ok(/owner\.fetch\('agent_escalation_decide', \{\}, JSON\.stringify\(\{ dedupKey: e\.dedupKey, decision, reason \}\)\)/.test(src), 'канал действий ленты (item.fetch)');
        assert.ok(src.includes('escalationOverride'), 'локальное состояние карточки после решения');
        assert.ok(/res\?\.ok/.test(src), 'статус меняется после подтверждения канала');
    });

    it('chat-item.js: отклонение — причина через промпт-панель (событие с submit/cancel), не второе поле', () => {
        const src = read('$server/$folder/lib/chat-item/chat-item.js');
        assert.ok(src.includes('chat-escalation-reject'), 'событие запроса причины');
        assert.ok(src.includes('submit: reason => this._decideEscalation(\'reject\', reason)'), 'отправка причины решением reject');
        assert.ok(src.includes('cancel: () =>'), 'отмена возвращает карточку в обычный режим');
        assert.ok(!/escalation[\s\S]{0,400}<textarea/.test(src), 'своего поля ввода в карточке эскалации нет');
    });

    it('oda-chat: режим причины в композере — плейсхолдер, баннер, отправка и отмена', () => {
        const src = read('$server/$folder/$class/$structure/handlers/pages/form/chat/$handler/class.js');
        assert.ok(src.includes('Причина отклонения…'), 'плейсхолдер режима причины');
        assert.ok(src.includes('@chat-escalation-reject="onEscalationReject($event)"'), 'панель слушает запрос карточки');
        assert.ok(src.includes('escalationReject: null'), 'режим причины объявлен реактивно');
        assert.ok(/const ok = await esc\.submit\(reason\)/.test(src), 'отправка шлёт причину решением карточки');
        assert.ok(/if \(!reason\) return;/.test(src), 'причина обязательна — пустая отправка не закрывает режим');
        assert.ok(/esc\?\.cancel\?\.\(\)/.test(src), 'отмена (баннер/Esc) возвращает обычный режим');
        assert.ok(src.includes('Отклонение эскалации'), 'баннер режима причины');
    });
});
