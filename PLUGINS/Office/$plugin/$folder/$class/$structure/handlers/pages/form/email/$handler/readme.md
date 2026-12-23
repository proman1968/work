# Email — форма почты класса

## 1. Что это

Page-handler почты класса: три колонки (входящие / исходящие / корзина) и просмотр, написание или ответ на письмо. Письмо — JSON в `.eml` + запись лога с `ext: 'eml'`.

## 2. Зачем это нужно

Один экран переписки организации: список из логов класса, отправка через `save_file` → `outbound.eml` → SMTP-триггер, приём — метод `mail_refresh` (IMAP, ядро `sources/server/class/mail-calendar.js`). Секреты ящиков — `email.json`.

## 3. Как это работает

- Колонки — `boxes`: `inbox` | `outbox` | `trash`. Письмо попадает в колонку по полю `box`.
- Дни — `logs({ mode: 'dates' })`, одна загрузка на форму. Письма дня — `logs({ mode: 'bodies', day, ext: 'eml' })` при раскрытии дня, кэш общий для трёх колонок.
- Метаданные списка — `message` лога `{ uid, subject, from, to, date, box, mailbox, status, messageId }`. Старые записи без `box` в `message` читаются из файла (legacy).
- Тело — лениво при открытии (`fetch(row.path)`). HTML показывается в `<iframe sandbox>` без скриптов.
- Написать — поле «От» (список ящиков, по умолчанию первый), проверка «Кому», `outbound.eml` в `folder: <address>` с `uid`. Триггер `$eml` / `on_save` отправляет и сохраняет новую версию со `status: sent | failed` (+ `error`); в «Исходящих» — последняя версия по `uid`.
- Ответить — `Re: тема`, «Кому» = отправитель, «От» = ящик письма, цитата тела, `inReplyTo` = `messageId`.
- Живое обновление — `listen('changed')` на `$item` и папке логов, отписка в `detached`.
- Обновить — `$item.fetch('mail_refresh')`. Настройки — `showSettings` (общий тулбар handler), `read_secret` / `save_secret` (`email.json`).

## 4. Из чего это состоит

- [`$handler/class.js`](/PLUGINS/Office/$plugin/$folder/$class/$structure/handlers/pages/form/email/$handler/class.js/~/handlers/pages/form/) — форма, колонки, день, просмотр/compose/ответ, диалог ящиков, `showSettings`
- IMAP-синхронизация в `.eml` + лог — ядро [`mail-calendar.js`](/sources/server/class/mail-calendar.js) (`mailRefresh`)
- [`on_save (.eml)`](/$server/$folder/$file/$eml/triggers/on_save/$trigger/class.js/~/handlers/pages/form/) — SMTP для `outbound.eml`

## 5. В каком это состоянии

- ✅ три колонки, загрузка через `logs`, изолированный HTML
- ✅ compose с выбором ящика, ответ, статусы `pending` / `sent` / `failed`
- ✅ настройки ящиков в `#system/`
- ✅ IMAP-синхронизация папок inbox/outbox/trash через ядро `mail_refresh`
- ❌ вложения, пересылка, пометка прочитанных

## 6. Дальнейшие планы

- Вложения и пересылка
