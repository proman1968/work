# Реализация инсталлятора Windows (Inno Setup) — план

Слой реализации. Решения продукта: `installer/NOTES.md`, `installer/windows/NOTES.md`.
Канон: `docs/architecture.md`; справочник: `docs/autonomous-install-and-licensing.md`.

> Реализация и тесты чистой логики выполняются на Linux (билдеры JSON/XML, резолверы, решения
> маршрутизации). Windows-исполнение (schtasks, WinSW, служба) guarded по `process.platform`,
> проверяется на Windows. Существующий паттерн: `tests/ops-and-notifications.test.js`.

## 1. Карта влияния (7 слоёв)

1. **Канон и типы.** Новых `$тип` нет. Инвариант 12: прикладной уровень в `sources/` не попадает;
   автозапуск — системный инструмент → `scripts/`. Правки ядра (`sources/host/auto-updater.js`) —
   developer-контур. Сверка `npm run check:arch`.
2. **Данные / единый источник истины.** `bin/node.json` (рантайм), `#system/autostart.json` (вид автозапуска),
   `#system/package-manifest.json` (существующий). Защищённые зоны не трогаются (`isProtectedUserPath`).
3. **Права и роли.** Служба LocalSystem; per-machine требует elevation; per-user без админа — только
   onlogon/none. Вне скоупа ролей WORK (инсталлятор — ОС-уровень).
4. **Сервер / WS / интеграции.** Автообновление рантайма в `auto-updater.js` (проверка nodejs.org,
   скачивание ZIP, SHASUMS256, side-by-side, переключение node.json, spawn `autostart.mjs reregister`).
5. **UI-поверхности.** Страницы Inno (два режима, выбор пути, выбор Node/автозапуска). Внутренний UI WORK
   не меняется; форма «Система» может показывать вид автозапуска (вне скоупа первой итерации).
6. **ИИ-контекст и проза.** Заметки `installer/**`; readme-раздел установки (позже).
7. **Контроль и тесты.** `tests/ops-and-notifications.test.js` (расширить), новый
   `tests/installer-runtime.test.js`; `npm run check:arch`; целевой набор AGENTS.md; canon-auditor перед сдачей.

## 2. Структура установки

```
install_root/                      # По умолчанию %SystemDrive%\ODANT-WORK; per-user {localappdata}\ODANT-WORK
  bin/
    node/
      <version>/                   # приватный Node (node.exe + node_modules/npm + npm.cmd)
      current/                     # junction → активная <version> (bootstrap для .bat; обновляется с node.json)
    node.json                      # источник истины о рантайме
    ODANT-WORK.exe                 # WinSW (переименованный WinSW-x64.exe)
    ODANT-WORK.xml                 # конфиг службы (генерируется)
    LICENSE-WinSW.txt              # MIT
  data/                            # рабочий корень WORK (приложение + пользовательские данные)
    run.mjs, sources/, scripts/, node_modules/, #system/, PROJECTS/, USERS/, .data/, ...
    start.bat, stop.bat, autostart.bat   # из npm-пакета
```

`current` — directory junction (`fs.symlinkSync(target, path, 'junction')`, без админа на Win10+).
Нужен, т.к. `start.bat`/`stop.bat` должны найти node без парсинга JSON и без глобального PATH.
`node.json` авторитетен; `current` — производный указатель, обновляется вместе с node.json
(junction; ошибка создания не глотается, а поднимается наверх).
Для `mode:"system"` junction не создаётся, .bat использует `where node`.

## 3. Схемы

### bin/node.json
```json
{
  "mode": "private",
  "channel": "26",
  "version": "26.15.1",
  "path": "node/26.15.1",
  "sha256": "…",
  "updatedAt": "ISO-8601"
}
```
- `path` относительно `bin/` (private); для `mode:"system"` — `"node"` (короткий, из PATH)
  либо абсолютный путь к `node.exe` (выбор при установке в Расширенном).
- Резолвер `resolveNodeRuntime(workRoot)`: `bin/node.json` = `<workRoot>/../bin/node.json`.
  Возвращает `{ mode, version, nodeExe, nodeDir, env }`; нет файла → `{ mode:'system', nodeExe:'node', nodeDir:null }`
  (прежнее поведение, npm/npx). `env.PATH` = `nodeDir` + разделитель + текущий PATH (для private).

### #system/autostart.json
```json
{
  "type": "service",
  "serviceName": "ODANT-WORK",
  "taskName": "ODANT-WORK",
  "wrapperPath": "…\\bin\\ODANT-WORK.exe",
  "wrapperVersion": "2.15.0",
  "setAt": "ISO-8601"
}
```
`type`: `service|onstart|onlogon|none`. Нет файла → legacy (schtasks ONSTART/ONLOGON как сейчас).

### bin/ODANT-WORK.xml (WinSW)
```xml
<service>
  <id>ODANT-WORK</id>
  <name>ODANT-WORK Platform</name>
  <description>ODANT-WORK server supervisor</description>
  <executable>…\bin\node\<version>\node.exe</executable>
  <arguments>"…\data\scripts\watchdog.mjs" --boot "--root=…\data"</arguments>
  <workdir>…\data</workdir>
  <env name="PATH" value="…\bin\node\<version>;…"/>
  <env name="WORK_NO_BROWSER" value="1"/>
  <env name="WORK_UPDATE_INTERVAL_MINUTES" value="…"/>
  <startmode>Automatic</startmode>
  <serviceaccount><username>LocalSystem</username></serviceaccount>
  <onfailure action="restart" delay="10 sec"/>
  <resetfailure>1 hour</resetfailure>
  <log mode="roll-by-size"><sizeThreshold>10240</sizeThreshold><keepFiles>8</keepFiles></log>
</service>
```
`<executable>` и `PATH` ссылаются на активную версию; при переключении рантайма перегенерируются.

## 4. Правки платформы (scripts/ — системные инструменты)

### scripts/runtime-config.mjs (новый, общий)
Чистые резолверы без зависимостей от autostart/watchdog: `resolveNodeRuntime`, `resolveAutostartConfig`,
`runtimeBinDir`, `wrapperPathOf`, `wrapperXmlPathOf`, `readJsonTolerant` (BOM-терпимость).
Импортируется обоими — нет цикла и inline-копий. autostart.mjs реэкспортирует их для совместимости.

### scripts/autostart.mjs (расширить)
Новые экспорты (чистые, тестируемые на Linux):
- `resolveNodeRuntime(workRoot)` — чтение node.json → nodeExe/nodeDir/env (см. §3).
- `resolveAutostartConfig(workRoot)` — чтение #system/autostart.json (или null).
- `buildWinSwXml({ nodeExe, watchdogPath, workRoot, nodeDir, updateIntervalMinutes })` — строка XML.
- `buildNodeJson({...})`, `buildAutostartJson({...})` — сериализация.
- `planAutostartInstall({ type, hasAdmin, hasWrapper })` — валидация выбора (service/onstart требуют
  admin; service требует wrapper) → `{ ok, reason }`.
- `resolveOwnerAction({ config, action })` — решение маршрутизации start/stop →
  `{ kind: 'service'|'task'|'watchdog', ... }` (чистая функция, тестируется).
Windows-исполнение (guarded):
- `installWindows({ type, workRoot })`: service → генерация XML + `ODANT-WORK.exe install`/refresh + start;
  onstart/onlogon → существующий schtasks; none → снятие; запись autostart.json.
- `removeWindows`, `statusWindows` — по записанному виду.
- `reregisterWindows({ workRoot })`: перегенерация XML / `schtasks /Create /F` с новым node + перезапуск владельца.
- `startViaOwner`, `stopViaOwner` — маршрутизация (service → WinSW start/stop; task → schtasks /Run//End
  + fallback; none → watchdog.startDetached/stopWork).
CLI: `node scripts/autostart.mjs <install|remove|status|start|stop|reregister> [--type=…] [--root=…]`.
Прежние экспорты (`normalizeUpdateIntervalMinutes`, `buildSystemdUnit`, `buildCronLine`, …) и Linux-ветка
сохраняются (реэкспорт/без изменений) — тесты не ломаются.

### scripts/watchdog.mjs
- `runSupervisor`: импорт `resolveNodeRuntime`; в `childEnv` инжект PATH из nodeDir (private).
  Сервер спавнится тем же node, что и watchdog (process.execPath) — уже корректно.
- `stopSystemAutostartUnitIfRunning` → owner-aware: чтение autostart.json; service → WinSW stop;
  task → schtasks /End; legacy → как сейчас.
- `printStatus`: показать вид автозапуска и владельца.
- `startDetached`/`stopWork` — без изменений (путь none/manual).

### start.bat / stop.bat
- Резолв node: если есть `..\bin\node\current\node.exe` → использовать его; иначе `where node`.
- `start.bat` → `node scripts/autostart.mjs start --root=…` (маршрутизация; none → watchdog --start).
- `stop.bat` → `node scripts/autostart.mjs stop --root=…` (маршрутизация; none → watchdog --stop).
- Сохранить fallback на `node_modules\odant-work\scripts\…` (npm/npx).
- start.sh/stop.sh — уже owner-aware (systemd); синхронизировать comments/поведение при необходимости.

### sources/host/auto-updater.js (developer-контур)
- Новая функция `checkAndApplyNodeRuntimeUpdate({ workRoot, channel })`:
  nodejs.org `dist/index.json` → последний `v<channel>.*` с `win-x64-zip` → скачивание ZIP + SHASUMS256.txt
  → SHA-256 → распаковка в `bin/node/<version>/` → переключение node.json + junction current →
  spawn `scripts/autostart.mjs reregister` (паттерн npm) → перезапуск владельца.
  Только `mode:"private"`; system не трогается. Хранится одна предыдущая версия (откат), старее — удаляется.
- Встроить в цикл `startAutoUpdateDaemon` рядом с проверкой приложения (интервал общий).
- Распаковка ZIP: встроенный минимальный unzip или `tar.exe` (Win10 1803+ умеет zip); на Linux-тестах —
  чистая логика выбора версии/проверки суммы (mock fetch).

## 5. Инсталлятор Inno Setup (installer/windows/inno_setup/)

Файлы: `work.iss` (UI и оркестрация), `bootstrap.ps1` (логика скачивания/проверки/распаковки/конфигов),
`build.json` (пины каналов: Node 26, WinSW 2.x), `README.md` (сборка: Docker `amake/innosetup`, IS7, требования).

Страницы (два режима):
1. Welcome → выбор режима: «По умолчанию» / «Расширенный» (radio).
2. Каталог установки (в обоих режимах, с дефолтом и возможностью смены).
3. Расширенный: область (per-machine/per-user), источник Node (приватный / системный авто из PATH /
   системный полный путь), вид автозапуска (service/onstart/onlogon/none; без админа service/onstart disabled).
4. Progress: скачивание Node (nodejs.org index.json → ZIP + SHASUMS256), WinSW (GitHub Releases API →
   WinSW-x64.exe + digest), приложения (npm registry → odant-work .tgz + shasum).
5. Распаковка: Node ZIP → bin/node/<version> + junction current; .tgz → data/ (tar.exe); WinSW → bin/.
6. Конфиги: node.json, autostart.json, ODANT-WORK.xml; `npm i --omit=dev` приватным node (cwd=data).
7. Автозапуск: `node scripts/autostart.mjs install --type=<выбор> --root=data`.
8. Первый старт: `node scripts/watchdog.mjs --start --root=data`; открыть браузер http://localhost:8001.
9. Finish.

Скачивание в Inno: `WinHttp.WinHttpRequest.5.1` (или IDownload) в [Code]; HTTPS; проверка SHA-256
через `System.Security.Cryptography.SHA256` (COM/PowerShell) или bundled helper. Распаковка .tgz/ZIP —
`tar.exe` (System32, Win10 1803+) через Exec. Запись JSON/XML — Pascal-строки.

Uninstall: `watchdog.mjs --stop` → `autostart.mjs remove` → удаление файлов; данные сохраняются
(опциональный checkbox «удалить данные»). Служба снимается `ODANT-WORK.exe uninstall`.

## 6. Тесты

- `tests/installer-runtime.test.js` (новый, Linux): resolveNodeRuntime (private/system/нет файла),
  buildWinSwXml (executable/arguments/env/startmode), buildNodeJson/buildAutostartJson,
  planAutostartInstall (admin/wrapper constraints), resolveOwnerAction (все виды × start/stop),
  выбор версии Node из index.json (mock), проверка SHASUMS256 (mock).
- `tests/ops-and-notifications.test.js` (расширить): новые CLI-виды autostart.mjs, owner-routing,
  что start.bat/stop.bat зовут autostart.mjs и резолвят current junction.
- Существующие экспорты autostart/watchdog не ломать.

## 7. Проверка

- `npm run check:arch`
- `node --test tests/ops-and-notifications.test.js tests/installer-runtime.test.js` + целевой набор AGENTS.md
- `node scripts/agent-eval.mjs` (при затрагивании ИИ-контекста — не затрагивается)
- canon-auditor (`.opencode/agents/canon-auditor.md`) на git diff + docs/architecture.md перед сдачей.
- graphify: граф отсутствует (graphify-out/graph.json нет) — пропущен; после кода `graphify update .` при наличии.

## 8. Порядок работ и статус

1. План (этот файл) — готов.
2. Платформа: `scripts/autostart.mjs` (резолверы/билдеры/маршрутизация/CLI четырёх видов) + `watchdog.mjs`
   (PATH из node.json, owner-aware stop/status) + `start.bat`/`stop.bat`/`autostart.bat` — **готово**, тесты зелёные.
3. `auto-updater.js`: `checkAndApplyNodeRuntimeUpdate` + интеграция в демон — **готово**, тесты зелёные.
4. Инсталлятор: `work.iss` + `bootstrap.ps1` + `build.json` + `README.md` — **готово** (черновик, требует проверки на Windows).
5. Проверка: `tests/installer-runtime.test.js` + `ops-and-notifications` + `license-and-deploy` + целевой набор —
   150/151 зелёные; единственный сбой — предсуществующее отклонение инварианта 9 (`approval-batch.js:28`,
   слово «legacy» в комментарии, коммит 88b527d0, не относится к задаче).
6. canon-auditor — **PASS** (канонических нарушений нет). Замечания аудитора исправлены в скоупе:
   BOM в `bootstrap.ps1` (UTF-8 без BOM + BOM-терпимое чтение), осиротевшая служба при uninstall
   (убран `skipifnotsilent`), self-kill при `reregister` задачи (one-shot задача `ODANT-WORK-RR`),
   общий резолвер `scripts/runtime-config.mjs` (устранён дубль и цикл), `build.json` читается,
   WinSW фильтруется по каналу 2.x + обязательная проверка digest, `LICENSE-WinSW.txt` поставляется,
   `wrapperVersion` передаётся, `runtime-config.mjs` добавлен в `CORE_ROOT_SCRIPTS`/`TRACKED_ROOTS`,
   проза заметок и `docs/autonomous-install-and-licensing.md` (§9) синхронизированы, тесты расширены
   (BOM, .bat-маршрутизация, tracked-резолвер).
7. Прогон на Windows выявил и исправил: запуск bootstrap на `ssPostInstall` (после распаковки `[Files]`,
   иначе -196608 «-File не существует»); каталог приватного node в PATH перед `npm i` (lifecycle-скрипты
   пакетов, напр. ssh2, искали `node`); UTF-8 BOM у `bootstrap.ps1`. Установка и работа приложения подтверждены.
8. Прогресс установки (вариант 1 + детали + прогресс скачивания): `progress.ini` (key=value, атомарно),
   `Download-WithProgress` (HttpWebRequest, байты, троттлинг), асинхронный `ewNoWait` + цикл опроса
   с `AppProcessMessage` (user32), живой бар + подпись шага + объём загрузки; кнопка «Детали» (оба режима)
   с `TNewMemo` живого лога (UTF-8 через `MultiByteToWideChar`), в Расширенном развёрнуто сразу.
   Компиляция IS 7.1.1 чистая (без предупреждений/хинтов).
9. Прогон 2026-12-30 выявил parse-error `InvalidVariableReferenceWithDrive`: `"$what:"` в строке
   ретраев PS трактует как drive-qualified переменную и роняет весь скрипт до старта (код -1).
   Исправлено на `${what}:`; регрессия закрыта статическим тестом (BOM + `$var:` в строках).
   Запуск bootstrap обёрнут в `chcp 65001` — даже ранние ошибки (до установки OutputEncoding)
   пишутся в UTF-8 и читаемы в окне ошибки Inno.
10. Прогон 2026-12-30 (UX): после быстрого скачивания UI «стоял» минуту с прежней подписью —
    локальная обработка (SHA-256, Expand-Archive) не отличалась от сети. Введён `phase` в
    progress.ini (connect/download/meta/verify/extract/npm) + подписи фаз в Inno;
    Expand-Archive заменён на .NET ZipFile (секунды вместо минут); на границах фаз — строки
    в activity.log. Регрессия закрыта статическим тестом. Счётчик ожидания «, N с» и пометки
    «(локально…)» убраны по решению владельца: подписи фазы самодостаточны.
11. Страница готовности («Всё готово к установке») в обоих режимах перечисляет все параметры
    установки (папка, режим, источник Node, автозапуск, приложение) — `UpdateReadyMemo`.
    Маппинг выборов вынесен в общие `NodeSourceParam`/`AutostartParam` (сводка и запуск
    bootstrap не расходятся). Пояснения «(параметры выбрал разработчик/пользователем)»
    убраны по решению владельца: названия режимов самодостаточны.
12. Анализ повторов (прогон 2026-12-30, падение на автозапуске): (а) вывод autostart.mjs и
    watchdog --start/--stop теперь tee в activity.log — видно субшаг WinSW; (б) код
    watchdog --stop проверяется: порт занят → повтор stop → гейт до перезаписи файлов;
    (в) repeat службы: install→stop→refresh→(uninstall+install)→start, при ошибке start —
    сверка со status и restart!; (г) код первого старта проверяется (раньше молча игнорировался).
13. Прогон 2026-12-30: `AppendAllText … The process cannot access the file` — sharing-конфликт
    activity.log: Inno читал его LoadStringFromFile без share-write каждые 150 мс. Решение:
    Invoke-IOWithRetry (20×50 мс на IOException) для AppendAllText и записи/переименования
    progress.ini — конфликты гасятся на стороне записи. Чтение осталось LoadStringFromFile:
    вариант ReadFileShared (TFileStream fmShareDenyNone) в следующем прогоне давал пустое
    чтение (memo и хвост ошибки пустые, startup-таймаут -1) — откатан. Регрессия — статический тест.
14. Прогон 2026-12-30 (лог autostart виден благодаря tee): `System.Exception: Unknown command:
    refresh` — в WinSW 2.x команды refresh НЕТ (есть stop/restart/status/test/version…). Repeat
    службы = stop → uninstall → install (installWinSwService и reregisterWindows). Важно:
    bootstrap исполняет autostart.mjs ИЗ npm-пакета, поэтому bootstrap дополнительно снимает
    прежнюю регистрацию ДО install — повтор работает с любой опубликованной версией пакета.
    Первая версия pre-uninstall читала data\#system\autostart.json, но конфиг лежит в
    <data>\<meta>$…\#system (rootSystemDir ищет $-метапапку) — ветка не срабатывала.
    Теперь ориентир — факт регистрации: sc.exe query ODANT-WORK → stop+uninstall обёрткой
    (fallback sc.exe delete); schtasks /Query → /Delete /F.
15. Повтор с НЕизменным видом автозапуска и существующей регистрацией — переустановка
    autostart пропускается (лог «автозапуск без изменений…», шаг сразу 100%): служба/задача
    уже настроена, сервер перезапускается шагом «первый старт». Для службы пропуск также
    требует совпадения источника Node (node.json mode): XML ссылается на рантайм. Конфиг
    ищется в <data>\<meta>$…\#system и запасно в <data>\#system.

> Реализация Inno/PowerShell/WinSW/schtasks на Linux не исполняется — проверка инсталлятора на Windows обязательна.
> Компиляция проверяется кроссплатформенно: `docker run --rm -i -v "$PWD:/work" amake/innosetup work.iss`.
