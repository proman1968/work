# Личный кабинет WORK HUB (`cabinet`)

Плагин «Личный кабинет» проекта WORK HUB: единая форма-контейнер `$plugin/$folder/$class/$structure/handlers/pages/form/cabinet/`
(`layout: 'sidebar'`) с пятью клиентскими суб-формами рядом с `$handler`:

- `my-licenses` — мои лицензии и серверы (`client_my_licenses` / `client_profile`);
- `my-servers` — мои серверы: добавить, переименовать, удалить (`client_server_*`);
- `my-wallet` — кошелёк work-wallet, пополнение и вывод (`client_wallet*`);
- `my-support` — мои обращения и переписка (`client_my_tickets`, `client_ticket_*`);
- `marketplace-client` — каталог и покупка со своего кошелька (`client_marketplace_*`).

Доступен любому вошедшему пользователю WORK (`allowAllUsers: true`): клиент без назначений в дереве
структур автоматически попадает в форму `cabinet` из `portalPath` (`#system/http-routes.json`).
Методы `client_*` делегируют профильным плагинам проекта (`licensing`, `billing`, `marketplace`)
и работают только с данными текущей сессии WORK (`session.uid`); при первом входе нового клиента
создаётся пустой клиентский профиль, кошелёк открывается с нулевым балансом.
