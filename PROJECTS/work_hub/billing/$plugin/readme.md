# Биллинг WORK (`billing`)

Единый расчётный центр экосистемы WORK HUB: кошельки, двойная запись, роялти, подписки и выплаты.
Не входит в клиентский дистрибутив (`excludeFromDistro: true`, `billingHub: true`).

## Возможности
- Виртуальные кошельки владельцев (`accountId`), строго предоплатно, без минуса.
- Явная двойная запись в SQLite (исправление только сторно).
- Сплит 70% автору / 30% платформе (опционально доля партнёра-франчайзи из 30%).
- 14-дневный холд роялти автора, возвраты, вывод средств от 1 000 ₽ (HITL).
- Подписки, автопродление и 7-дневный `grace`-буфер.
- Проверка токена владельца `owk1` общим публичным ключом Ed25519 плагина `licensing`.
- Внутреннее рабочее место `$plugin/$folder/$class/$structure/handlers/pages/form/admin/billing-desk/` (кошельки, начисления/сторно, холды, подписки, заявки на вывод).
- Клиентская вкладка **«Кошелёк»** личного кабинета: `$plugin/$folder/$class/$structure/$role/handlers/pages/form/cabinet/my-wallet/` (`client_wallet*`, контекстное обращение в поддержку `client_ticket_create` с делегированием в `licensing`).

## HTTP API
`GET /api/wallet/summary`, `/api/billing/summary|dashboard`; `POST /api/wallet/topup|withdraw`, `/api/billing/credit|charge|refund|release-holds|subscriptions|renewals`.
