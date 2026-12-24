/**
 * Публичный лендинг ODANT-WORK.
 * Плагин поставляет корню `$server` публичную `$handler`-страницу `pages/landing`
 * (ветка `$plugin/$folder/$class/$structure/$server/handlers/pages/landing`).
 * Корень `/` отдаёт её гостю, если плагин активен; авторизованный пользователь попадает в WORK.
 */
export default {
    label: 'Лендинг WORK',
    version: '1.0.0',
    category: 'Сервер поддержки',
    description: 'Публичный лендинг ODANT-WORK (публичная страница /)',
    icon: 'carbon:application-web',
    excludeFromDistro: true,
    disabled: true,
    publicPage: true,
};
