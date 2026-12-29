# Шлюз туннелей WORK (`tunnel_hub`)

Корневой Control-Plane плагин сервера поддержки для управления внешним доступом клиентских серверов WORK через кластер Kubernetes (`Piko` + `coturn` за Cilium Gateway и BGP LoadBalancer).
Не входит в клиентский дистрибутив (`excludeFromDistro: true`, `tunnelHub: true`), по умолчанию отключён (`disabled: true`).

- **API:** `/api/tunnel/*` на основном домене (универсальный маршрут `host: '*'`, активатор `tunnel_hub_activate_routes`):
  - `GET /api/tunnel/jwks` — публичный `ES256` JWKS для автономной проверки JWT кластером `Piko` в Kubernetes;
  - `POST /api/tunnel/session` — проверка `owk1`, подписи `Ed25519` узла и лицензии плагина `WORK-MOD-LIC-v1` (с 7-дневным `grace`), выпуск короткоживущего JWT (`piko.endpoints: [slug]`) и временных `TURN REST API` ключей `coturn`;
  - `POST /api/tunnel/slug` — резервирование и смена поддомена (`slug`) со стоп-листом и 30-дневным карантином;
  - `GET /api/tunnel/binary/manifest` и `GET /api/tunnel/binary/:platform` — раздача проверенных по `SHA-256` бинарников `piko`.
- **Личный кабинет `$user`:** отдельной субформы туннелей нет — список туннелей показывается в карточке сервера раздела «Серверы» (`my_tunnels_list` на слое `$user`); действия (`my_tunnels_rename`/`my_tunnels_release`) остаются в API.
- **Администрирование:** операторское место `$plugin/$folder/$class/$structure/$server/handlers/pages/form/admin/tunnels-desk/`.
- **Данные и секреты:** реестр туннелей в корневой `.data/work.db` и каталоге `Туннели` (`byOwner: true`), ключи `jwt-signing-key.json` и настройки K8s/TURN — в `#system/` плагина.
