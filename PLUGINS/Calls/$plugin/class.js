/**
 * Плагин «Звонки»: WebRTC-звонки, конференции, видеообращения и запись в точку.
 *
 * Клиентский модуль `client.js` загружается ядром для активного корневого плагина;
 * серверные методы и тип `.call` поставляются шаблонной веткой `$folder`.
 */
export default {
    label: 'Звонки',
    version: 0,
    category: 'Коммуникации',
    description: 'WebRTC-звонки, конференции и видеообращения WORK с записью в точку вызова',
    icon: 'communication:call',
    excludeFromDistro: true,
    uiActions: [
        {
            id: 'calls.call',
            surface: 'form-header',
            label: 'Позвонить',
            title: 'Позвонить',
            icon: 'communication:call',
            order: 20,
        },
    ],
};
