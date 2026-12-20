/**
 * «Личный кабинет» клиента WORK HUB — общая форма-контейнер (work-subview-container, layout: 'sidebar').
 * Суб-формы лежат рядом с $handler: my-licenses, my-servers, my-wallet, my-support, marketplace-client.
 * Единый заголовок суб-формы и действие «Обновить» (headerActions) рисует контейнер.
 */
export default {
    label: 'Личный кабинет',
    description: 'Лицензии, серверы, кошелёк, поддержка и маркетплейс клиента WORK HUB',
    icon: 'carbon:user-avatar',
    order: 10,
    default: true,
    layout: 'sidebar',
    allowSave: false,
};
