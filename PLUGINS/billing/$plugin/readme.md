# Биллинг WORK (`billing`)

Единый расчётный центр экосистемы WORK: кошельки, двойная запись, роялти, подписки и выплаты.
Не входит в клиентский дистрибутив (`excludeFromDistro: true`, `billingHub: true`), по умолчанию отключён (`disabled: true`).

- **Личный кабинет `$user`:** субформа **«Мой кошелёк»** в «Поддержке» `$user` (`$plugin/$folder/$class/$structure/$user/handlers/pages/form/support/my-wallet/`) — баланс work-wallet, пополнение, вывод, история операций и обращение в поддержку (методы `client_wallet`, `client_wallet_topup`, `client_wallet_withdraw`, `client_ticket_create`).
- **API:** `/api/billing/*`, `/api/wallet/*` на основном домене (универсальные маршруты `host: '*'`).
- **Администрирование:** рабочее место `$plugin/$folder/$class/$structure/$server/handlers/pages/form/admin/billing-desk/`.
- **Классы данных:** `REGISTER/` (4 счёта), `OPERATIONS/` (3 операции), `CATALOGS/Заявки на вывод` — копия плагина в `/USERS` проецирует их в `/USERS` через `types`; объекты — в корневой `.data/work.db`.
- **Учёт:** двойная запись (исправление только сторно), сплит 70% автору / 30% платформе, 14-дневный холд роялти, выплаты от 1 000 ₽, подписки и 7-дневный grace-буфер.
