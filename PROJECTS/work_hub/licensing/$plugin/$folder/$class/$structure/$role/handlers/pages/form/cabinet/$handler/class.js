/**
 * «Личный кабинет» клиента WORK HUB — общая форма-контейнер (work-subview-container, layout: 'sidebar').
 * Собирается из профильных плагинов: licensing («Мои серверы»), billing («Кошелёк»),
 * marketplace («Маркетплейс»). Видна только на портальной роли (`portalRole: true`).
 */
export default {
    label: 'Личный кабинет',
    description: 'Серверы и лицензии, кошелёк и маркетплейс клиента WORK HUB',
    icon: 'carbon:user-avatar',
    order: 10,
    default: true,
    layout: 'sidebar',
    allowSave: false,
    allowUse($context) {
        return $context?.DATA?.portalRole === true;
    },
};
