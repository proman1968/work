# Инсталлятор ODANT-WORK для Windows (Inno Setup 7)

Windows x64, одиночная машина. Компиляция: `docker run --rm -i -v "$PWD:/work" amake/innosetup work.iss`
(образ содержит IS 7.1.1). Решения продукта: `installer/NOTES.md`, `installer/windows/NOTES.md`.
Канон: `docs/architecture.md`; справочник: `docs/autonomous-install-and-licensing.md`.

## Состав

- `work.iss` — сценарий Inno Setup 7: UI двух режимов, выбор пути/Node/автозапуска, вызов bootstrap, uninstall.
- `bootstrap.ps1` — логика установки: скачивание и проверка Node/WinSW/приложения, раскладка
  `install_root/{bin,data}`, запись `bin/node.json`, `npm i`, автозапуск, первый старт.
- `build.json` — пины каналов (Node 26, WinSW 2.x), registry и dist-base.

## Требования

- **Inno Setup 7** (unicode). Компиляция через Docker-образ `amake/innosetup` (содержит IS 7.1.1,
  запускает ISCC под Wine) — не требует Windows. Альтернатива на Windows: `ISCC.exe` из Inno Setup 7.
- Целевая ОС: Windows 10/11 x64 (IS7 поддерживает также x64-приложения на Arm64 Windows 11 через
  `x64compatible`); PowerShell 5.1+; `tar.exe` (System32, Win10 1803+); .NET Framework 4.6.1+
  (встроен, нужен WinSW).
- Интернет на установке: nodejs.org, api.github.com, registry.npmjs.org.

## Сборка

Через Docker (рекомендуется, кроссплатформенно), из каталога `installer/windows/inno_setup/`:
```bash
docker run --rm -i -v "$PWD:/work" amake/innosetup work.iss
```
На Windows: `ISCC.exe work.iss`. Результат: `output/ODANT-WORK-Setup.exe`.
Версия приложения в `work.iss` (`MyAppVersion`) — версия инсталлятора; версия WORK резолвится
при установке из npm registry (текущий релиз).

## Раскладка

```
install_root/            # По умолчанию %SystemDrive%\ODANT-WORK; per-user {localappdata}\ODANT-WORK
  bin/
    node/<version>/      # приватный Node (node.exe + npm)
    node/current/        # junction → активная версия (bootstrap для .bat)
    node.json            # источник истины о рантайме
    ODANT-WORK.exe       # WinSW (для службы)
    ODANT-WORK.xml       # генерирует scripts/autostart.mjs
  data/                  # рабочий корень WORK (приложение + данные)
```

## Поведение

- Режим «По умолчанию»: per-machine, приватный Node, служба WinSW.
- «Расширенный»: выбор источника Node (приватный / системный из PATH / полный путь) и вида автозапуска
  (service/onstart/onlogon/none); без админа доступны только onlogon/none.
- Страница «Всё готово к установке» в обоих режимах перечисляет все параметры: папка, режим,
  источник Node.js, автозапуск, приложение.
- Повторная установка: bootstrap снимает прежнюю регистрацию автозапуска до install, ориентируясь
  на факт регистрации (служба — `sc.exe query` → stop+uninstall обёрткой, fallback `sc.exe delete`;
  задача — `schtasks /Query` → `/Delete /F`): в WinSW 2.x нет команды `refresh`, а исполняемый
  `autostart.mjs` приходит из npm-пакета и может не уметь repeat. Если вид автозапуска не
  изменился и регистрация существует — переустановка autostart пропускается (для службы
  дополнительно требуется совпадение источника Node).
- Обновление приложения и патчей Node — встроенным автообновлением WORK; мажоры Node и обновление
  WinSW — новым инсталлятором. Системный Node WORK не обновляет.
- Uninstall: остановка сервера, снятие автозапуска, удаление `bin`; данные сохраняются (опционально — полное удаление).

## Прогресс установки

- `bootstrap.ps1` пишет `{tmp}\progress.ini` (плоский `key=value`, ASCII, атомарно temp+rename):
  `step/key/total/percent/status/dl_received/dl_total/exitCode/phase`. Русские подписи шагов и фаз
  хранит Inno (ключ → Caption), поэтому кириллица в файле не нужна.
- Фазы шага (`connect/download/meta/verify/extract/npm`) показываются подписью: «соединение с
  сервером», «скачивание», «запрос метаданных», «проверка контрольной суммы», «распаковка»,
  «npm i» — пользователь отличает скачивание от локальной обработки.
- Скачивание (Node/WinSW/приложение) — `HttpWebRequest` + чтение потока с учётом байтов
  (`ContentLength`), троттлинг записи прогресса ~300 мс; в подписи фазы скачивания виден объём
  «X.X / Y.Y МБ (Z%)». Распаковка Node-zip — .NET `ZipFile.ExtractToDirectory` (секунды), а не
  `Expand-Archive` PS 5.1 (минуты без прогресса).
- Inno запускает bootstrap асинхронно (`ewNoWait`) и крутит цикл опроса с собственной прокачкой
  сообщений (`AppProcessMessage` через user32): живой `ProgressGauge`, подпись текущего шага,
  финал по `status/exitCode`; startup-таймаут ~30 с без файла прогресса; при ошибке — окно с хвостом лога.
- Кнопка **«Детали»** под прогресс-баром (в обоих режимах) раскрывает/сворачивает `TNewMemo` с живым
  логом. Источник — `{tmp}\activity.log`: bootstrap пишет его немедленно (`AppendAllText`, чистый UTF-8,
  без буферизации, с ретраем при sharing-конфликте), включая вывод `npm i`/`autostart`/`watchdog`
  (tee построчно); чтение Inno — проверенный `LoadStringFromFile`, конфликты чтения/записи
  гасятся ретраем записи (`Invoke-IOWithRetry`); перенаправленный `bootstrap.log`
  буферизуется PowerShell до выхода и для живого показа не годится (оставлен для диагностики ошибок).
  «По умолчанию» — свёрнуто, «Расширенный» — развёрнуто сразу; при открытии контрол заполняется сразу.
  Кириллица: декодирование UTF-8 в Inno (`MultiByteToWideChar`).
- Шаги: Node → WinSW (если служба) → приложение → npm → автозапуск → первый старт;
  `percent = ((step-1)+fraction)/total`.

## Проверка

Чистая логика платформы покрыта тестами на любой ОС:
```
node --test tests/installer-runtime.test.js tests/ops-and-notifications.test.js
```
Сам инсталлятор компилируется кроссплатформенно через Docker (`amake/innosetup`, IS 7.1.1) — проверено.
Поведение при установке (Inno/WinSW/schtasks/PowerShell) проверяется **на Windows**: установка в обоих
режимах, все виды автозапуска, обновление рантайма, uninstall с сохранением данных.
