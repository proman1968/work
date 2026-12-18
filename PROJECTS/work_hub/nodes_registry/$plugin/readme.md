# Реестр серверов NODES (`nodes_registry`)

Централизованный реестр серверов WORK (протокол `WORK-NODES-REGISTRY-v1`), подписанная Хабом Ed25519-аттестация (`WORK-NODE-ATTEST-v1`) и подключение партнёров.
Не входит в клиентский дистрибутив (`excludeFromDistro: true`, `nodesRegistryHub: true`).

- Публичный каталог: `handlers/pages/catalog/index.html` + `./assets/*` (`work.odant.org/nodes/`; по WORK-адресу — `PROJECTS/work_hub/nodes_registry/~/handlers/pages/catalog/`).
- HTTP API `/api/network/*`: `servers` (поиск), `publish`/`register`, `heartbeat`, `attest/:id`, `request`, `confirm`, `links`, `stats`, `verify`.
- Внутреннее рабочее место: `handlers/pages/form/nodes-desk/` (статистика, узлы, заявки, ручная регистрация, проверка подписи).
- Ключ подписи аттестаций — общий ключ Ed25519 Хаба из `licensing/#system/license-store/authority-key.json`.
