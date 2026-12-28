# Портал license.odant.org — рабочая карта этапов (Blueprint)

> Рабочий документ сессии разработки (не справочник канона). Нормативная опора — `docs/architecture.md`.
> Согласовано владельцем через grill-me сессию (Q1–Q26); этап 0 сдан (коммит `0085f3f8`, аудит PASS).

## Согласованные решения (выжимка)

- Портал = этот репозиторий, 7 хозяйских плагинов в `/PLUGINS`; legacy `odant-hub` не трогаем.
- Один механизм выпуска/подписи/обработки для base/addon/module; ручной выпуск админом без заказа; параметры решает владелец.
- Заказов как концепции не будет (этап 3): единый кошелёк billing, покупка = списание двойной записью → автовыпуск.
- Токен owk1 — механизм привязки; HWID — аппаратный идентификатор. Автопривязка при первой установке через подтверждённый email-код (Q24), ручная вставка — запасной путь.
- Привязка плагинов: `per_server` → nodeFingerprint (проверка на клиенте), `per_project` → аккаунт + maxProjects.
- Биллинг: предоплатный кошелёк, автопополнение с привязанной карты на сумму нехватки (округление до 100 ₽) для подписок/плагинов; крупные покупки — вручную/счёт; grace 7 дней; песочница ЮKassa до проверки.
- Лендинг software-first: npm → «Солопренер» → покупка лицензии/SLA; ПАК/франшиза вторичны.
- Единый кабинет ЛК+админка — этап 5 (после биллинга), компоненты выпуска переиспользуемые.
- Чужие незакоммиченные правки не трогаем; коммитим только свои файлы по этапам.
- Накатка на портал через MCP work-hub (личное разрешение владельца), ядро — через npm-релиз (публикация с подтверждением).

## Этап 0 — сдан

Ключ ЦС `_licensing_hub_signing_key` (закрыт от RPC/агента/ИИ-схемы), очистка при синхронизации не удаляет плагин-лицензии (`isModuleLicenseFileName`), комментарии 10 мест / SLA 10/15/20. Тест `tests/license-security-sync.test.js`.

## Этап 1 — единый выпуск + админка (1A+1B сданы: коммит 7a84569a, аудит PASS после 4 раундов)

### 1A. Store — ГОТОВО (тесты 77/77, UI 11/11)
- `revokeLicense(licenseId, {reason})`: флаг `revoked/revokedAt` подписывается в сертификате (условное поле в канонической строке, зеркально клиент/хаб); отказ в `syncByOwnerToken`, `authorizeConnectedClient`, `issueOrUpdateLicense` (409), `adminManageServer`; `buildLicenseFiles` не отдаёт файлы.
- `revokeHubToken(licenseId)`: гашение `hubTokenSecret` сервера и совпадающего пользовательского токена.
- RPC `support_rotate_token`, `support_revoke_license`, `support_revoke_token`, `support_reverse_order` (BOSS) + записи в ACCESS.
- `reversePaidOrder` (сторно paid): отзыв addon по orderId, деактивация базы по baseOrderId, `reversePartnerSale`, статус refunded, идемпотентность; франшизные заказы — отдельный этап; денежный возврат — кабинет ЮKassa (API возврата — этап 3).
- `baseActivated`: новая лицензия без явного значения неактивна; партнёрская выдача — явный true; fallback grantAddonSubscription — явный false.
- `issuedManually/manualIssuedAt`: отметка ручного выпуска (RPC + HTTP /api/license/issue).

### 1B. Админка — ГОТОВО (UI-тест 11/11)
- Форма выпуска (e-mail обяз., сервер, ID, HWID, покупатель/ИНН, места, безлимит, тариф, чекбокс активации по умолчанию вкл) → `support_issue_license`.
- Карточка: переименование, перевыпуск токена (одноразовый показ + копирование), отзыв токена, отзыв лицензии; отозванная карточка заблокирована.
- Заказы: сторно для paid; статус «Сторно».
- readme формы обновлён; UI-тест расширен (11 сценариев).
- Урок: обёртка `<for-contents>` (display:contents) наследует класс шаблона ~for и агрегирует текст всех карточек — тестовые селекторы карточек обязаны исключать её (tests/ui/for-patch-repro.html фиксирует семантику). Дефекта ядра ODA нет — ранняя гипотеза опровергнута минимальным repro.

### 1B-fix. Полнота отзыва/сторно по канон-аудиту — ГОТОВО (81/81 серверных, 11/11 UI)
- `refunded` терминален: completePaidOrder (повторный webhook/return-url/счёт) → alreadyProcessed; cancelOrder отказывает; deleteUserServer не затирает.
- `wallet_topup` исключён из сторно до симметричного списания в биллинге (этап 3).
- generateUserHubToken: 409 для отозванной лицензии (единая точка для ЛК /api/cabinet/token и админ-RPC); вход в ЛК не перевыпускает токен отозванной лицензии; listUserServers не мигрирует/не показывает токен отозванного сервера.
- Отзыв доводится до клиента: syncByOwnerToken возвращает подписанный сертификат с revoked + пустые файлы (токен не гасится при отзыве лицензии — гашение токена отдельная операция); клиентский evaluateLicenseState трактует revoked как «Солопренер» (1 сессия).
- projections ЛК (client_my_servers/client_my_licenses) и форма my-servers: флаг revoked, бейдж «отозвана», токен и привязка скрыты.
- Сырая запись и сводка согласованы: revokeLicense деактивирует базу.

### 1B-fix2. Персистентный отзыв и сторно после sync (аудит раунда 2) — ГОТОВО (86/86, UI 11/11+4/4)
- loadLocalLicense пробрасывает revoked/revokedAt, база неактивна, аддоны не мержатся при отзыве (персистентный путь после перезапуска).
- license_install не форсирует активацию для отозванного/явно неактивированного сертификата.
- issueOrUpdateLicense сохраняет baseOrderId → сторно базы работает после синхронизаций; orderId базового файла не пустеет.
- createOrder/completePaidOrder: 409 по отозванной лицензии; webhook ЮKassa глушит 409 и повторные canceled/refunded без 500.
- revokeLicense отзывает сырые аддоны и снимает discoverable; searchNetworkServers фильтрует отозванные; deleteUserServer удаляет отозванный сервер с аддонами; админ-реестр не показывает фантомные аддоны/места.
- Диалог отзыва соответствует семантике (токен сохраняется, клиент получает отзыв).
- docs/autonomous-install-and-licensing.md §5.3: отзыв/сторно/терминальный refunded; §5.3→5.4 (код входа).
- Тесты: персистентный путь, license_install, сторно после sync, guards заказов, франшизный guard, каталог/удаление (15 тестов файла).

### 1B-fix3. Безлимит × отзыв и целостность слияния (аудит раунда 3) — ГОТОВО (88/88, UI 11/11+4/4)
- Н1: evaluateLicenseState — unlimited с guard revoked (единая точка для немедленных и персистентного путей); проекции ЛК client_my_licenses/client_my_servers гасят unlimited при revoked. Тест: отзыв безлимитной → 1 сессия в обоих путях.
- Д1: mergeStoreStates — refunded терминален (приоритет над paid), revoked монотонен (лицензии и per-sub аддоны), baseActivated гасится, baseOrderId/revokedAt/revokeReason сохраняются; isAutoPlaceholderLicense пропускает отозванные (журнал отзыва не вычищается).
- Д2: renameUserServer — 409 при revoked.
- Д3: авто-синхронизация work.js — отозванный клиент опрашивает хаб раз в 15 мин, не каждые 30 с.
- Д4: webhook-ответ _finalizePaidOrder — status 'refunded' для сторнированного.

### 1.3. Единый выпускател module-лицензий — СРЕЗ 1 ГОТОВ (109/109 тестов, UI 11/11+4/4, канон 12/12)
Срез 1 (крипто + доставка + closure аудита CANON_GAP):
- Протокол WORK-MOD-LIC-v2: kind входит в каноническую строку/подпись; v1-файлы валидны (версионная канонизация); даунгрейд протокола ломает подпись.
- saveLicenseFilesToSystem маршрутизирует kind:module (verifyModuleLicense + moduleLicenseFileName), покупки плагинов переживают replaceExisting.
- marketplace: при ключе ЦС от licensing покупки подписываются протоколом v2 (опция moduleLicenseProtocol); getOwnerModuleLicenses(accountId) читает purchases БЕЗ возвращённых (refunded терминален — принцип владельца распространён на module-покупки, зафиксировано в docs §5.2 п.5).
- licensing: syncByOwnerToken async, moduleLicenseProvider инжектируется из sibling marketplace (_moduleLicensesForOwner) в getWorkSupportHub (disabled marketplace не поставляет покупки); sync доставляет module-лицензии вместе с базовыми и при отзыве базы; флаг moduleSync — авторитетный список покупок.
- Клиент bindOwnerTokenAndSync: базовые файлы строго, module поштучно (чужая подпись не блокирует базу), при moduleSync снимает локальные файлы возвращённых покупок.
- licensing `_issueModuleLicense(payload)` — внутренний выпускател v2 для ручного выпуска/продлений (срез 2).
- Пересоздание кэша хаба закрывает прежний SQLite-хэндл (close); код ошибки UNTRUSTED_LICENSE_FILE исправлен; JSDoc размещены корректно; доки/readme синхронизированы (v2, доставка, refund lifecycle).
- Тесты: tests/module-license-unified.test.js (9: v1/v2, save-маршрутизация, untrusted, sync-доставка+отзыв, gateway-закрытость `_`-методов, refund-фильтр, клиентский bind/moduleSync, код ошибки), async-конверсии syncByOwnerToken в ux-licensing-polish/network-and-ui-fixes/license-admin-actions.
Срез 2 + fixes аудита — ГОТОВ (119/119 серверных, UI 12/12, канон 12/12):
- Продление: billing licenseRenewer в обеих фабриках (class.js и handlers/http, ключ кэша, close), вызов только при active (past_due — grace), мьютекс параллельных продлений, licenseRenewed = r?.ok===true, партнёрская доля при продлении (partner_account_id в подписках).
- Marketplace: renewModuleLicense (не деградирует вечные/ручные лицензии), recordManualModuleLicense (не перетирает оплаченную покупку), moduleLicenseIssuer, disabled-проверка licensing.
- Ручной выпуск плагинов: форма kind:module + nodeFingerprint для per_server, e-mail→аккаунт.
- Клиент: license_install module, per_server отпечаток, trial якорь (trial-start.json при первом подключении плагина).
- Флейк таймера франшизы 40→500мс.
Дизайн (до кода, 7 слоёв):
- **Общий выпускател** — внутренний sibling-метод licensing `_issueModuleLicense(payload)` (паттерн `_licensing_hub_signing_key`, только серверный вызов): принимает moduleId, ownerAccountId, nodeFingerprint, unit, maxProjects, period, pricing, price, expiresAt, trialUntil, graceUntil, licenseType, autoRenew; подписывает ключом ЦС, возвращает подписанную лицензию. Marketplace buyModule вызывает его вместо локального signModuleLicense; запись остаётся в purchases.license_json (единый источник истины не дублируется).
- **Протокол**: новый выпуск — WORK-MOD-LIC-v2, kind входит в каноническую строку/подпись; verifyModuleLicense версионно принимает v1 (старые файлы валидны) и v2. Клиентский signModuleLicense остаётся для совместимости, но боевой выпуск идёт через выпускател хаба.
- **Ручной выпуск плагинов** — та же форма админки «Выпустить лицензию» с kind:module (moduleId, unit, maxProjects, срок); licensing вызывает внутренний метод marketplace `_recordManualModuleLicense` для записи в purchases (без оплаты, отметка manual).
- **Sync по токену отдаёт module-лицензии**: licensing агрегирует через внутренний sibling-метод marketplace `_moduleLicensesForOwner(accountId)`; licenseFiles пополняются kind:module с именем moduleLicenseFileName. Клиентский saveLicenseFilesToSystem маршрутизирует kind:module через verifyModuleLicense; загрузчик/оценщик module — существующие loadModuleLicenses/checkModuleLicenseSync.
- **Продление перевыпускает файл**: billing runRenewals после успешного charge вызывает sibling-метод marketplace `_renewModuleLicense(accountId, moduleId, {periodEnd, pricing, projects})` → общий выпускател → обновление purchases.license_json; клиент подтягивает по sync.
- **Проверки на клиенте (Q19)**: per_server → nodeFingerprint, per_project → maxProjects; фикс вечного trial (trialStartedAt хранится в лицензии).
- Слои: канон/типы — без новых типов, `_`-методы; данные — записи у владельцев, без dual-write; права — выпуск BOSS, sibling только серверный; сервер — sync/renewals/webhook; UI — форма выпуска расширяется kind:module, my-products показывает срок; проза — readme + docs §5; контроль — тесты выпуска/sync/renewal/ручного выпуска + регрессия marketplace/billing.

### 1.4. Автопривязка по e-mail-коду (Q24) — ГОТОВ (123/123 серверных, канон 12/12, аудит PASS после fixes)
- Хаб: `POST /api/license/binding-code/request` (код генерирует хаб, хэш+salt в ПАМЯТИ, TTL 10 мин, лимит 5 попыток с гашением, timing-safe, письмо с темой «Код привязки»; анти-энумерация — одинаковый 200; общий лимит `email:*` 5/час + IP 20/час; сбой SMTP сбрасывает код) и `POST /api/license/binding-code/verify` (сначала формат/отпечаток узла↔ключ узла/`precheckUserServerBinding` без побочных эффектов, затем гашение кода, затем `ensureUserServerByHwid`; обобщённый 401; `hubUrl` канонический).
- Центральный guard чужого HWID в `issueOrUpdateLicense` (409 при попытке перехватить лицензию другого владельца по HWID); `ensureUserServerByHwid` — регистронезависимое сравнение HWID, 409 на отозванную, проброс nodeFingerprint/nodePublicKey; `getLicenseSummary` скрывает токен отозванной.
- Клиент: `requestBindingCode` + `bindWithEmailCode` (verify → bindOwnerTokenAndSync); UI «Система → Лицензия»: «Привязать по e-mail» (email → код → привязать), ручная вставка токена сохранена.
- Тесты: tests/binding-code.test.js (4: store-механика, HTTP с анти-энумерацией/порядком проверок/одноразовостью, безопасность чужого HWID и отзыва, клиентская привязка).
Факт: email-код сейчас генерирует и проверяет клиент, хаб только пересылает письмо. Для автопривязки нужен серверный шов:
- Новый поток привязки: `request-binding-code` (хаб генерирует код, хранит хэш+TTL+лимит попыток, шлёт письмо) → `verify-binding-code` (хаб проверяет, `ensureUserServerByHwid`, выпускает owk1, возвращает токен+файлы). Существующий login-relay не трогаем.
- Клиент: после подтверждённого входа/регистрации с email аккаунта портала — автопривязка без вставки токена; ручная вставка остаётся запасным путём.

### 7 слоёв влияния (этап 1)
1. **Канон/типы:** новых типов нет; `_`-методы — штатный механизм; kind/протокол — данные лицензии, не ветвления в ядре.
2. **Данные:** записи у владельцев плагинов; без dual-write; сторно — исправление записей, не удаление.
3. **Права:** все новые RPC — BOSS (`ACCESS: 'admin'` + assertAccess); токен одноразово, не в проекциях.
4. **Сервер/интеграции:** sync-by-token, authorizeConnectedClient, buildLicenseFiles, yookassa refund, billing runRenewals (перевыпуск — этап 3, шов подготовить).
5. **UI:** только form/admin/licenses через $handler-метаданные и слоты; без спец-веток в work-form/lib.
6. **ИИ-контекст/проза:** readme админки, docs/autonomous-install-and-licensing.md §4 (расхождение: HTTP confirm-invoice в доке есть, в коде только RPC — поправить доку), AGENTS.md ↔ ai/AGENT.md не затрагиваются.
7. **Контроль:** tests/license-and-deploy, marketplace, ux-licensing-polish, license-security-sync, plugin-pricing-billing + UI-тест админки + новые тесты revoke/storno/rotate/module-sync; check:arch; canon-auditor перед сдачей.

## Этап 2 — лендинг software-first (после этапа 1)
## Этап 3 — биллинг: единый кошелёк, покупки вместо заказов, автопополнение, перевыпуск при продлении
## Этап 4 — боевая ЮKасса (ключи у владельца)
## Этап 5 — единый кабинет ЛК+админка (правка канона владельцем)

## Отложено осознанно
Франшиз-админка; выплаты авторам через провайдера; персонализированные дистрибутивы; nodes_registry читает ключ ЦС с диска (унифицировать по sibling-паттерну); дубль resolveLicensingAuthorityKey в marketplace (class.js + handlers/http).
Бэклог аудита (не блокирует): Д-Б — mergeStoreStates может воскресить токен, погашенный revokeHubToken, при слиянии со старым снапшотом (нужна монотонность отзыва токена); Д-В — license_install мержит {...current, ...cert}, новый сертификат без revoked:false не снимает локальный revoked (fail-closed; перевыпуск через unbind/rebind или новую лицензию) — отметить для UX перевыпуска.
Предсуществующий красный тест (вне скоупа, подтверждён на HEAD): tests/distro-marketplace-support.test.js тест 4 ожидает publicOrigin work.odant.org, код осознанно возвращает license.odant.org (миграция домена, LEGACY_SUPPORT_HUB_URLS). Ожидание теста устарело — правка после подтверждения владельца.

## Ожидают решения владельца
- unbindOwnerToken: исключить плагин-лицензии из очистки при отвязке (рекомендовано; аудитор запросил решение).
- supportHubUrl в корень портала при накатке (правка корневого файла).
- npm-релиз 1.0.279 для доставки фикса ядра на портал.