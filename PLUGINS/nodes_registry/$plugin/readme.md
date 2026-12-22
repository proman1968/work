# Реестр серверов NODES (`nodes_registry`)

Корневой плагин сервера поддержки: централизованная регистрация серверов WORK, видимость, подписанная Ed25519-аттестация ключей и двусторонние заявки на подключение в `/NODES`.
Не входит в клиентский дистрибутив (`excludeFromDistro: true`, `nodesRegistryHub: true`), по умолчанию отключён (`disabled: true`).

- **API:** `/api/network/*` на основном домене (универсальный маршрут `host: '*'`, активатор `nodes_registry_activate_routes`).
- **Администрирование:** рабочее место `$plugin/$folder/$class/$structure/$server/handlers/pages/form/admin/nodes-desk/`.
- **Протоколы:** `WORK-NODES-REGISTRY-v1`, `WORK-NODE-ATTEST-v1`, межсерверный `work-node/2`; подпись аттестации — ключом `authority-key.json` плагина `licensing`.
- **Хранилище:** состояние в корневой `.data/work.db` (таблица `hub_nodes_registry_state`), `#system/` плагина — для локального ключа/настроек.
