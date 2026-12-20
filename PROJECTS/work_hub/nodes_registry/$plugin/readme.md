# Реестр серверов NODES (`nodes_registry`)

Централизованный реестр серверов WORK (протокол `WORK-NODES-REGISTRY-v1`), подписанная Хабом Ed25519-аттестация (`WORK-NODE-ATTEST-v1`) и подключение партнёров.
Не входит в клиентский дистрибутив (`excludeFromDistro: true`, `nodesRegistryHub: true`).

- Публичного каталога `catalog` больше нет: реестр доступен через API `/api/network/*` и рабочее место оператора `$plugin/$folder/$class/$structure/handlers/pages/form/admin/nodes-desk/`.
- HTTP API `/api/network/*`: `servers` (поиск), `publish`/`register`, `heartbeat`, `attest/:id`, `request`, `confirm`, `links`, `stats`, `verify`.
- Внутреннее рабочее место: `$plugin/$folder/$class/$structure/handlers/pages/form/admin/nodes-desk/` (статистика, узлы, заявки, ручная регистрация, проверка подписи).
- Ключ подписи аттестаций — общий ключ Ed25519 Хаба из `licensing/#system/license-store/authority-key.json`.
