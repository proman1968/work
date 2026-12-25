# Лицензии и заказы — подраздел админки хаба поддержки

## 1. Что это

Page-handler админки сервера поддержки (`$server`, плагин licensing): сводка счётчиков, реестр лицензий/серверов с поиском и реестр заказов с подтверждением оплаты счетов.

## 2. Зачем это нужно

Один экран оператора хаба для управления выданными лицензиями без прямого доступа к базе: активация/деактивация базы, выдача доп. подписок, сброс привязки HWID и подтверждение безналичной оплаты юрлиц.

## 3. Как это работает

- Данные — RPC `support_overview` плагина licensing (`counts`, `licenses`, `orders`, `tickets`, `publicOrigin`); повторный вызов после каждого действия.
- Поиск по e-mail, имени сервера, клиенту, номеру лицензии и HWID — фильтр на клиенте (`filteredLicenses`).
- Активация/деактивация базы и сброс HWID — `support_manage_server` (`{ licenseId, baseActivated }` / `{ licenseId, resetHwid: true }`) с подтверждением `window.confirm`.
- Доп. подписка — форма (места, тариф `start|business|enterprise`, срок 1–5 лет) → `support_manage_server` (`{ licenseId, addonSeats, addonTier, addonYears }`).
- Подтверждение оплаты — только для заказов `paymentMethod: 'invoice'` со статусом `awaiting_invoice` → `support_confirm_invoice` (`{ orderId }`).
- Доступ наследуется от родителя `admin` (`allowUse` — босс сервера); собственных правок формы нет (`allowSave: false`).

## 4. Из чего это состоит

- [`$handler/class.js`](/PLUGINS/licensing/$plugin/$folder/$class/$structure/$server/handlers/pages/form/admin/licenses/$handler/class.js/~/handlers/pages/form/) — сводка, реестры, действия.
- RPC и хранилище — плагин licensing: [`class.js`](/PLUGINS/licensing/$plugin/class.js) (`support_overview`, `support_manage_server`, `support_confirm_invoice`), `lib/store.js` (`adminManageServer`, `confirmInvoicePayment`).
- Навигация — родитель `admin` (`layout: 'sidebar'`): дети перечисляются автоматически сервером `folder.handlers()`.

## 5. В каком это состоянии

- ✅ сводка, реестр лицензий с поиском, реестр заказов
- ✅ активация/деактивация базы, доп. подписки, сброс HWID, подтверждение счетов
- ✅ UI-тест `tests/ui/work-hub-admin-licenses.html`

## 6. Дальнейшие планы

- Пагинация реестров (сейчас overview отдаёт последние 50 записей)
