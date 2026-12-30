# Шлюз туннелей WORK — требования к доработке клиента/шлюза (другому программисту)

Плагины `PLUGINS/tunnel` (клиент) и `PLUGINS/tunnel_hub` (шлюз) ведёт другой программист.
Со стороны licensing (`PLUGINS/licensing`), маркетплейса и ядра сделано всё, что закрывает публичный URL сервера как благо подписки **без изменения кода туннеля**: используются только существующие публичные методы `tunnel_hub` (`listTunnels`, `reserveOrSwitchSlug`, `setTunnelStatus`, `getPublicConfig`).

Документ — контракт между сторонами. Разделы 2 и 6 обязательны для обеих сторон; раздел 3 — задачи владельца tunnel/tunnel_hub с критериями приёмки; разделы 4–5 — пояснения и наблюдаемость. Пути и поведение сверены с кодом на момент редакции.

## 1. Что уже работает на стороне licensing/маркетплейса/ядра

- **URL сервера**: `https://<slug>.<tunnelBaseDomain>`; на хабе `tunnelBaseDomain = work.odant.org` (`tunnel_hub_configure`). Slug — транслит имени сервера + суффикс от `licenseId` (`buildServerSlug`, `PLUGINS/licensing/$plugin/lib/tunnel-url.js`), одноуровневый `a-z0-9-` (совместим с извлечением endpoint Piko по первому label).
- **Резерв без подписки**: запись создаётся сразу `suspended` (имя занято, проброса нет); при активной подписке (активированная база или активный addon) — `active`; при истечении — `suspended`; slug сохраняется за сервером. Выдача — `ensureServerTunnelUrl` (`tunnel-url.js`) только публичными методами; `licenseExpiresAt` при резерве не задаётся.
- **Лицензия плагина `tunnel`**: бесплатная модульная лицензия (0 ₽-покупка, единый ledger, продление `licenseRenewer`), доставляется в `syncByOwnerToken` только при активной подписке; без подписки не доставляется и снимается с бокса при следующем синке (`moduleSync`). Проверка: шлюз `evaluateTunnelModuleLicense` (`hub.js`), бокс `checkModuleLicenseSync` (`sources/modules/license/index.js`). **Grace**: в 7-дневный буфер `checkModuleLicenseSync` возвращает `valid:true, grace:true` — агент в это время работать должен.
- **Установка на бокс**: дистрибутив всегда без плагинов; при валидной модульной лицензии ядро (`ensureModulePluginsInstalled`, `sources/modules/license/index.js`) ставит плагин из маркетплейса хаба штатным `buyAndInstallModule` (нулевая цена, owner-токен); есть opt-out `WORK_PLUGIN_AUTOINSTALL=0` и троттлинг повторов.
- **Кабинет**: «Серверы» показывают URL и статус проброса («проброс активен» / «ожидает подписки»), действие «Получить URL» на тайтле карточки (`client_server_reserve_url`).

## 2. Контракт взаимодействия (инвариант обеих сторон)

- **Публичные методы шлюза**, которыми пользуется licensing: `listTunnels`, `reserveOrSwitchSlug`, `setTunnelStatus`, `getPublicConfig`. Сигнатуры и коды ошибок ниже — стабильный контракт; менять только с согласованием licensing.
- **Статусы записи**: `active` (проброс разрешён), `suspended` (проброс запрещён), `quarantine` (30-дневное удержание slug после освобождения). Отдельно `operatorOverride` — служебный допуск без подписки (`grantOperatorTunnel`), **не** операторская блокировка.
- **Grace и карантин**: `MODULE_GRACE_MS = 7 суток`, `SLUG_QUARANTINE_MS = 30 суток` (`hub.js`). Отзыв доступа на Piko — по истечении JWT (`jwtTtlSec`) + локальная остановка агента менеджером; принудительного разрыва upstream в Piko v0.10.x нет.
- **Протокол сессии**: `WORK-TUNNEL-SESSION-v1` (`manager.js`); авторизация `owk1` + Ed25519 `node-key.json` + модульная лицензия `WORK-MOD-LIC-v1`.

### Контракт ошибок шлюза

| Код | HTTP | Смысл | Действие бокса |
|---|---|---|---|
| `LICENSE_REQUIRED` | 403 | нет/невалидна модульная лицензия | остановить агент (REVOCATION) |
| `TUNNEL_SUSPENDED` | 403 | запись suspended (подписка или оператор) | остановить агент (REVOCATION) |
| `SLUG_IN_QUARANTINE` | 409 | slug удерживается за прежним владельцем | остановить агент (REVOCATION) |
| `SLUG_TAKEN` | 409 | slug занят другим сервером | не останавливать; подобрать альтернативный slug |
| `INVALID_NODE_SIGNATURE` | 403 | подпись узла не прошла | остановить агент (REVOCATION) |

`REVOCATION_CODES` (`manager.js`) = первые три + `INVALID_NODE_SIGNATURE`; временные сбои сети/хаба остановкой не считаются (повтор продления).

## 3. Требования к доработке (владелец tunnel / tunnel_hub / инфраструктуры)

### 3.1. Автозапуск/автостоп агента на боксе по подписке

Сейчас `tunnel_start` — только ручная кнопка BOSS бокса. Требуется единая идемпотентная `reconcileTunnelAgent()`:

- **Старт**, когда `checkModuleLicenseSync('tunnel').valid === true` (включая grace) **и** известен slug/URL туннеля. Триггеры: старт сервера, доставка/обновление лицензии (`moduleSync`), появление slug/конфига, периодический safety-тик.
- **Согласованность slug бокс↔хаб (критично).** Licensing резервирует конкретный slug; на боксе он сейчас нигде не хранится, и `manager.start` с пустым `requestedSlug` заставит хаб сгенерировать `generateAutoSlug` — другой slug и вторая запись. Требуется доставлять зарезервированный slug/publicUrl на бокс (метаданные синка лицензий или конфиг туннеля) и использовать его в автозапуске.
- **Стоп**, когда лицензия исчезла/истекла за пределами grace (`valid:false`) или шлюз отказал в продлении кодом REVOCATION. Останавливать и агент, запущенный вручную.
- **Персистентный manual override.** Ручные старт/стоп BOSS сохранять в `#system/state.json` (`manualOverride: stop|start|null`); автозапуск не должен перезапускать агента после ручной остановки BOSS до явного действия BOSS. Семантику override зафиксировать в readme плагина.
- **Grace**: автостоп не срабатывает в 7-дневный буфер (ориентир — `valid/grace` из `checkModuleLicenseSync` и `session.grace`).

**Приёмка:** тесты «автостарт при boot и после синка с валидной лицензией и известным slug», «автостоп при снятии лицензии и при REVOCATION», «ручная остановка не перебивается автозапуском», «агент жив в grace», «slug бокса == slug licensing».

**Реализовано:** `tunnel_reconcile` (`PLUGINS/tunnel/$plugin/class.js`) + чистое решение `decideTunnelAutoAction` и персистентное `manualOverride` (`lib/manager.js`); таймер reconcile 60 с + первый прогон при инициализации менеджера (boot); `tunnel_start`/`tunnel_stop` задают намерение `start`/`stop`. Согласованность slug: автозапуск передаёт прежний slug сессии (зарезервированный licensing), пусто → хаб переиспользует запись сервера (`prevByServer`), а не генерирует второй slug. Тесты — `tests/tunnel-requirements.test.js`.

### 3.2. Статус `suspended` и операторская блокировка

- Резерв без подписки создаёт `suspended` намеренно (не блокировка оператором); `issueSession` для неё — 403 `TUNNEL_SUSPENDED` (ожидаемо, останавливает агент). Активацию подписки licensing делает через `setTunnelStatus`.
- **Пробел (исправить):** текущая эвристика licensing «операторская блокировка = suspended при ранее применённом нами active» (`tunnel-url.js`) не защищает блокировку, наложенную на запись, зарезервированную сразу suspended (`prevApplied='suspended'`): при активации подписки licensing перебьёт её на active. Требуется явный признак причины остановки в записи (например `suspendedBy: 'operator'|'subscription'` или отдельный `operatorBlocked`, выставляемый операторским «Блок» в tunnels-desk); `setTunnelStatus` сейчас его не пишет. Licensing будет уважать этот признак вместо памяти `prevApplied` — согласовать поле и семантику.
- **Rename собственной suspended-записи (реализовано):** `reserveOrSwitchSlug` разрешает rename/переподтверждение **своей прежней** suspended-записи сервера с сохранением статуса (реактивация — через `setTunnelStatus` по подписке); переход на чужую или иного сервера того же владельца suspended-запись по-прежнему `TUNNEL_SUSPENDED` (защита прежней записи сервера). Операторская блокировка (`operatorBlocked`) запрещает rename всегда.
- Отдельный статус «зарезервирован» вводить только по согласованию с licensing.

**Приёмка:** тест «операторская блокировка записи, зарезервированной suspended, не перебивается активацией подписки»; тест rename-политики согласно выбранному варианту.

### 3.3. Sweep не удаляет записи с истёкшей подпиской

- Инвариант: sweep не удаляет `suspended` и записи без `licenseExpiresAt`; `operatorOverride` пропускается; удаление — только после grace+карантина для `active && licenseExpiresAt` (`sweepQuarantine`, `hub.js`).
- **Выбранный вариант (backstop):** `issueSession` записывает `licenseExpiresAt = licEval.expiresAt` как backstop-очистку осиротевших записей (active → grace → quarantine → 30 суток → удаление). Исторечение подписки при этом ведёт licensing через `suspended` (синк/renewer переводит запись в suspended задолго до backstop), поэтому записи licensing sweep не трогает. Инвариант «suspended / без срока не удалять» закреплён комментарием и регрессионным тестом; backstop-очистка осиротевших active-записей сохранена (тест «карантин slug»).
- Rename/переподтверждение suspended допускается только для собственной прежней записи сервера; переход на чужую (или иного сервера того же владельца) suspended-запись запрещён (`TUNNEL_SUSPENDED`), чтобы не разрушить прежнюю запись сервера.

**Приёмка:** тест «sweep не трогает suspended и записи без licenseExpiresAt», «sweep не удаляет запись licensing до перевода в suspended/quarantine по правилам».

### 3.4. Инфраструктура домена и шлюза

- DNS: apex `work.odant.org` → сервер поддержки; wildcard `*.work.odant.org` + `connect.work.odant.org` + `turn.work.odant.org` → Cilium Gateway LB (ExternalDNS).
- TLS: wildcard-сертификат `*.work.odant.org` покрывает одноуровневые slug, `connect`, `turn`; coturn TURN-TLS 443 — тот же сертификат.
- Развёртывание Piko + coturn (чарт `deploy/k8s/tunnel`); `controlPlane.jwksUrl = https://work.odant.org/api/tunnel/jwks` доступен из кластера; задать `controlPlane.issuer` = publicUrl хаба (избежать рассинхрона `iss`).
- Бинарники агента по платформам, включая **подписанный Authenticode win32-x64** (SHA-256 считается по подписанному файлу), загрузка через «Админка → Шлюз туннелей → Бинарники агента piko».
- После `tunnel_hub_configure` с `tunnelBaseDomain = work.odant.org` прогнать `diagnose()` tunnel_hub: находки `tunnel_hub_no_domain` / `tunnel_hub_no_turn` должны исчезнуть.

**Приёмка:** `GET /api/tunnel/jwks` отдаёт JWKS; `diagnose()` чист; E2E `scripts/tunnel-e2e.mjs` проходит; клиентский агент подключается и отдаёт HTTP/WS через `https://<slug>.work.odant.org`.

### 3.5. Клиентский плагин не включать в дистрибутив

- Инвариант: дистрибутив WORK всегда без плагинов; `excludeFromDistro: true` у `tunnel` и `tunnel_hub`; установка только из маркетплейса (`ensureModulePluginsInstalled` / `buyAndInstallModule`).
- `ensureModulePluginsInstalled` не должен срабатывать на самом хабе (там нет доставленных себе модульных лицензий) — зафиксировать оговоркой/проверкой.

**Приёмка:** регрессионный тест «tunnel и tunnel_hub исключены из дистрибутива и npm-пакета».

## 4. Sequence-схемы

**Старт по подписке:**
```
licensing: подписка активна → syncByOwnerToken доставляет license-plugin-tunnel.lic.json + slug/publicUrl
бокс: moduleSync → ensureModulePluginsInstalled (ставит tunnel) → reconcileTunnelAgent()
бокс: checkModuleLicenseSync.valid && slug известен && manualOverride != stop → manager.start(slug)
хаб: issueSession → JWT (+grace) → агент piko подключается к connect.<domain>
```

**Истечение подписки:**
```
licensing: подписка истекла → setTunnelStatus(suspended); следующий sync снимает лицензию с бокса
бокс: reconcileTunnelAgent() → valid:false (за grace) → manager.stop()
хаб: issueSession → 403 TUNNEL_SUSPENDED (если агент ещё пробует продлиться)
```

**Отказ продления / блокировка:**
```
бокс: scheduleTokenRefresh → requestSession → 403 REVOCATION (LICENSE_REQUIRED / TUNNEL_SUSPENDED / SLUG_IN_QUARANTINE / INVALID_NODE_SIGNATURE)
бокс: manager.stop(); состояние error; уведомление
хаб: Piko отключает upstream по истечении JWT (<= jwtTtlSec)
```

## 5. Наблюдаемость и диагностика

- `diagnose()` на боксе (`PLUGINS/tunnel`): находки «нет модульной лицензии», «запись suspended», «рассинхрон slug с licensing», «агент остановлен по REVOCATION».
- Логи авто-старт/стоп и отказов продления в журнале плагина; повторные отказы продления — эскалация в `.task` с `dedupKey` (без дублей), в духе канона диагностики.
- На хабе `diagnose()` tunnel_hub сохраняет `tunnel_hub_no_domain` / `tunnel_hub_no_turn`; операторские KPI и реестр — tunnels-desk.

## 6. Совместимость и версионирование

- Хаб и боксы обновляются независимо: сигнатуры публичных методов (раздел 2), коды ошибок и формат записи реестра — стабильный контракт; изменения только по согласованию licensing и владельца tunnel.
- Новые поля записи (например признак операторской блокировки, доставляемый slug) добавлять обратно-совместимо: старые боксы/хаб игнорируют неизвестные поля, отсутствие поля трактуется как «не операторская блокировка» / «slug неизвестен» с безопасным поведением (не перебивать, не генерировать второй slug молча).
- Протокол сессии версионировать (`WORK-TUNNEL-SESSION-v1` → v2 только по согласованию обеих сторон); поле `protocol`/версия в ответе issueSession для диагностики рассинхрона.
