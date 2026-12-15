export default {
    /** Внешний вызов: текст запроса уходит провайдеру модели — только с подтверждением человека. */
    effect: 'outbound',
    description: 'Отправить запрос модели ИИ и получить полный текстовый ответ (принимает messages или prompt/message). Внешний вызов — требует подтверждения.',
    params: {
        messages: { type: 'array', description: 'Массив сообщений OpenAI-формата [{ role, content }]', required: false },
        prompt: { type: 'string', description: 'Текст запроса (упрощённая альтернатива messages)', required: false },
        message: { type: 'string', description: 'Синоним prompt', required: false },
        system: { type: 'string', description: 'Опциональный системный промпт (при вызове с prompt/message)', required: false },
        maxOutput: { type: 'number', description: 'Максимум токенов в ответе', required: false },
        temperature: { type: 'number', description: 'Температура генерации', required: false },
        metrics: { type: 'boolean', description: 'Вернуть объект { text, durationMs, ttftMs, tokPerSec, usage }', required: false },
    },
    async execute(params = {}, post) {
        const t0 = Date.now();
        const gen = this.$context.streamChat(params, post);
        let result = '';
        let usage = null;
        for await (const token of gen) {
            if (typeof token === 'string')
                result += token;
            else if (token?.type === 'usage')
                usage = token;
        }
        if (params?.metrics || post?.metrics) {
            const durationMs = Math.max(1, Date.now() - t0);
            const ttftMs = Number(usage?.ttftMs) || 0;
            const completionTokens = Number(usage?.completion_tokens) || 0;
            const tokPerSec = Number(usage?.tokPerSec)
                || (completionTokens > 0 ? +((completionTokens * 1000) / Math.max(1, durationMs - ttftMs)).toFixed(1) : 0);
            return {
                text: result,
                durationMs,
                ttftMs,
                tokPerSec,
                promptTokPerSec: Number(usage?.promptTokPerSec) || 0,
                usage,
            };
        }
        return result;
    },
};
