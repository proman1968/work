# sources/host/ — серверный рантайм

Серверная инфраструктура: запуск HTTP/HTTPS, WebSocket, авторизация, merge class.js. Эти файлы не являются частью объектной модели — они обеспечивают работу сервера.

## Файлы

- `config.js` — env-конфигурация: host, ports, TLS, dev mode, лимиты тела (`MAX_BODY_BYTES`, `MAX_UPLOAD_BYTES`), `PUBLIC_ORIGIN` (адрес в сети WORK)
- `http-server.js` — запуск HTTP/HTTPS, разбор запроса, вызов методов через шлюз доступа (`execItemMethod` → `server/access/gateway.js`)
- `websocket.js` — WebSocket-события (`changed`, `chat.delta`, `chat.done`); подписка только на видимые пути; heartbeat ping/pong (half-open сокеты обрываются через два такта, `WORK_WS_HEARTBEAT_MS`)
- `ws-send.js` — безопасная отправка в WS-сокеты: потолок `bufferedAmount` (4 МБ) и `terminate` переполненного/сорванного сокета; используется рассылками хоста, ядра и дерева
- `metrics.js` — телеметрия живости (память/GC, CPU за интервал, число живых узлов дерева `__items__`, задержка event loop, WS-сокеты и буферы, счётчики активности, статус движка): обезличенный JSONL в `.data/work-metrics.log` (ротация 10 МБ, `WORK_METRICS=0` — выкл, `WORK_METRICS_MS` — интервал) + кольцо 240 снимков; статус запуска (`enabled`/`disabledReason`/`startedAt`); статус движка берётся с таймаутом 3 с, чтобы телеметрия не останавливалась молча; чтение — read-only методы `$server` `metrics_snapshot`/`metrics_log_tail`/`supervisor_status` (READ), `heap_snapshot` (BOSS)
- `heap-guard.js` — охрана heap от OOM: при превышении `WORK_HEAP_GUARD_PCT` (например 85) снимает heap-снимок в `.data/` (хранятся последние 3), под watchdog пишет `restart-request.json` и завершает процесс кодом 75 (watchdog перезапускает с backoff); анти-цикл `WORK_HEAP_GUARD_COOLDOWN_MS` (метка последнего срабатывания — `.data/heap-guard.json`, переживает рестарт); без watchdog только логирует; busy-маркер `.data/heap-snapshot.busy` на время синхронного снимка
- `heap-summary.js` — стрим-разбор `v8.getHeapSnapshot()` без записи файла: агрегаты по (тип, имя) — топ по размеру/количеству, итоги по типам (`$server.heap_summary`, BOSS); компактная сводка сохраняется в `.data/heap-summary-last.json` (`$server.heap_summary_last`, BOSS) — переживает таймаут клиента; для удалённой диагностики утечек
- `index-db.js` — общая локальная БД индексов (`.index/work.db`, node:sqlite): индекс лент, RAG
- `net-guard.js` — исходящие запросы по пользовательским URL и от агента (`guardedGet`, `guardedRequest`): только публичные адреса, DNS-проверка и закрепление IP на каждом переходе, редиректы вручную (при смене origin снимаются `authorization`/`cookie` и заголовки подключения; POST после 301/302/303 → GET без тела; 307/308 с телом на другой origin — отказ), лимиты размера/времени/редиректов, распаковка gzip/br с лимитом
- `secret-box.js` — шифрование секретов на диске (AES-256-GCM, `{v:2, kid, iv, tag, data}`, AAD = владелец записи); ключ — `WORK_SECRET_KEY` или HKDF от `#system/node-key.json`; перебор ключей по `kid` позволяет добавить `WORK_SECRET_KEY` позже (запись перешифруется при чтении). Используется хранилищем подключений агента
- `tls-ca.js` - TLS-агенты для API моделей с нестандартным корнем (GigaChat: корень НУЦ Минцифры из `#system/certs/`) вместо отключения проверки; доступ из адаптера через `WORK.tls_agent(ai)`
- `stun.js` - локальный STUN для WebRTC
- `auth-methods.js` — login/register/session (примешиваются в прототип `$server`)
- `babel-merge.js` — merge `class.js` по слоям наследования (Babel AST)
- `vapid.js`, `push.js` — push-уведомления
- `mail.js`, `email-utils.js` — почта и EML

## Маршрутизация запросов

URL = путь к объекту, первый query-параметр без значения — имя метода:
- `/BASE?info` → `item.info()`
- `/BASE?get_schema` → `item.get_schema()`
- `/BASE?save_file&filename=test.txt` → `item.save_file({filename: 'test.txt'})`

POST: `multipart/form-data` — поля/файлы; `application/json` и `text/*` — строка; остальное (`application/octet-stream`, video, office) — `Buffer`. Иначе `toString('utf-8')` портит OLE/zip (`doc`/`xls`/`xlsx`).

GET тела `$file` (без метода, `?load`, `?script`) — поток с диска (`download`), не `load()`. Сжатие быстрое (brotli/gzip level 4) и только до 256 КБ; крупнее отдаётся как есть. JS/CSS/WASM/SVG — `Cache-Control: must-revalidate, public, max-age=3600`. `load()` — чтение содержимого для кода. `~` merge нескольких JS — по-прежнему строка в памяти. `?download` — вложение, без кэша.

Разрешение метода — только через шлюз (`server/access/gateway.js`): методы ядра из реестра `MEMBERS` с уровнем (`public`/`user`/`read`/`call`/`write`/`admin`), геттеры ядра — чтение, методы `class.js`/`$method` — уровень из `ACCESS` class.js (по умолчанию `call`). Сеттеры, `_…`/`#…` и служебные члены недоступны. Шаги пути `/@свойство` проверяются тем же правилом. Списки в ответе фильтруются по правам.

## Безопасность транспорта

- **Сессии**: ssid — 192 бита `crypto.randomBytes`; неизвестный ssid из cookie не принимается (новая сессия); при входе ssid выдаётся заново (`$server.signIn`); простой > 14 дней — удаление. Cookie `HttpOnly; SameSite=Lax; Max-Age=30д` (+`Secure` по TLS). Субъект сессии — `session.principal` (`{kind: 'user'|'node', id, actor?}`), задаётся только после проверки подписи.
- **CSRF**: уровни `call`/`write`/`admin` требуют заголовок клиента `X-WORK-WSID` (или same-origin по `Sec-Fetch-Site`) и отвергают чужой `Origin`. CORS не разрешён (кроме `/.well-known/work-node`), предзапросы `OPTIONS` получают пустой ответ.
- **Пользовательское содержимое**: html/svg/xml/js из зон и кабинетов — `Content-Security-Policy: sandbox`; везде `X-Content-Type-Options: nosniff`.
- **Range** — с той же проверкой доступа, что `download`.
- **DEV** (`WORK_DEV`) — только для запросов с localhost. Источник режима — переменная окружения (`config.DEV_MODE` — запасной, когда её нет); в `config.json` режим не пишется. Кнопка «переключить в обычный» на плашке отладки (`page.html`) видна только ADMIN корня и зовёт `restart_normal`: отсоединённый помощник ждёт выхода старого процесса и стартует `node run.mjs` с `WORK_DEV=false` (лог — `work-restart.log`). Под менеджером процессов, перезапускающим сервер самим, режим меняется в его настройках.
- **Вход**: `user_login_start` не меняет личность сессии (ожидание привязано к uid и сроку); `user_register_*`: uid = SHA-256(email)[0..16] (код уходит владельцу адреса), код 6 цифр, 5 попыток, лимит отправок.
- **Узлы сети WORK**: запрос с `Work-Signature` — подпись узла из `/NODES` (см. `modules/nodes/readme.md`), эфемерная сессия без cookie.
- Журнал безопасности — `.index/audit/YYYY-MM-DD.jsonl`, чтение — `WORK.security_log({day})` (ADMIN).