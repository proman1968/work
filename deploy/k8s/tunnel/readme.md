# Helm-чарт Kubernetes: шлюз внешнего доступа WORK (`Piko` + `coturn`)

Инфраструктурный контур Data-Plane для публикации локальных серверов WORK за NAT/CGNAT через белый IP кластера Kubernetes с **Cilium Gateway API**, **Cilium BGP LoadBalancer** и **ExternalDNS**.

> Чарт исключён из клиентского дистрибутива `odant-work` (`.npmignore`, `distro.js`, `auto-updater.js`).

## Состав
1. **`Piko` (`StatefulSet`, `2+` реплики, MIT):**
   - принимает исходящие соединения агентов `/PLUGINS/tunnel` на `connect.<tunnelBaseDomain>` (порт `:443` через Cilium `HTTPRoute`);
   - обслуживает внешний браузерный, API и WebSocket трафик на `*.<tunnelBaseDomain>` (порт `:443` через Cilium `HTTPRoute`);
   - объединяет поды в gossip-кластер (`piko-headless:8003`) — запрос на любой под прозрачно доставляется в под, держащий сокет нужного сервера;
   - локально проверяет `ES256` JWT клиентов по `JWKS` плагина `/PLUGINS/tunnel_hub` (`https://<support-domain>/api/tunnel/jwks`) с кешированием ключей.
2. **`coturn` (`Deployment` + `Service type: LoadBalancer` с `labels.announce: "bgp"`):**
   - получает выделенный белый IP от Cilium BGP и DNS-имя `turn.<tunnelBaseDomain>` через `external-dns.kubernetes.io/hostname`;
   - работает по `TURN REST API` (`--use-auth-secret`) и закрыт от SSRF во внутренние подсети кластера (`--denied-peer-ip` на RFC1918/loopback/link-local).

## Установка в кластер

```bash
helm upgrade --install work-tunnel ./deploy/k8s/tunnel \
  --namespace work-tunnel --create-namespace \
  --set tunnelBaseDomain="tunnel.example.org" \
  --set gateway.name="cilium-gateway" \
  --set gateway.namespace="kube-system" \
  --set controlPlane.jwksUrl="https://support.example.org/api/tunnel/jwks" \
  --set controlPlane.pikoAdminToken="<PIKO_ADMIN_SECRET>" \
  --set controlPlane.coturnSharedSecret="<COTURN_HMAC_SECRET>"
```

После выкладки укажите те же `tunnelBaseDomain`, `turnHost` (`turn.tunnel.example.org`) и `coturnSharedSecret` в операторском месте **«Админка → Шлюз туннелей»** плагина `/PLUGINS/tunnel_hub` на сервере поддержки WORK и нажмите **«Активировать маршруты»** в шапке представления.

## Проверенные особенности Piko v0.10.x (учтены в чарте)

- **JWKS-аутентификация появилась в v0.8.0**, ключ конфигурации — `upstream.auth.jwks.endpoint` (схемы `http`/`https`/`file`). Образ должен быть `>= v0.10.1`.
- **Извлечение endpoint из `Host` нативно**: Piko берёт первый label домена (`acme.tunnel.example.org` → `acme`), заголовок `x-piko-endpoint` имеет приоритет. Дополнительные фильтры Cilium не нужны.
- **Admin-порт требует JWT даже на `/health`/`/ready`**, если включён `admin.auth`. Поэтому пробы K8s — `tcpSocket`, а не `httpGet`. Admin status API: `GET /status/upstream/endpoints` (возвращает `map[endpointID]count`), авторизация — `HS256` JWT с секретом `pikoAdminToken`.
- **В Piko нет эндпоинта принудительного разрыва upstream.** Отзыв доступа обеспечивается истечением JWT (`disable_disconnect_on_expiry: false` → Piko сам отключает upstream по `exp`) и остановкой агента клиентским менеджером при отказе в продлении сессии. Максимальная задержка отзыва = `jwtTtlSec` (по умолчанию 1 ч).
- **Таймауты**: `proxy.timeout: 0s` и `proxy.http.read_timeout/write_timeout: 0s` отключают обрыв длинных загрузок/стриминга WORK; WebSocket и так без таймаута.
- **Схема YAML агента** — `listeners[].endpoint_id/addr/protocol/timeout` (timeout обязателен, ненулевой), `connect.url/token/timeout`, ненулевой `grace_period`. Запуск: `piko agent start --config.path …`.

## Бинарники агента и Windows

Официальные релизы Piko содержат только `linux/amd64`, `linux/arm64`, `darwin/amd64`, `darwin/arm64` — **Windows-сборки нет**. Агент — чистый Go (без cgo), поэтому кросс-компилируется под Windows без машины на Windows:

```bash
node scripts/fetch-piko-binaries.mjs --version v0.10.1 --out ./piko-binaries
# для win32-x64 нужен установленный Go: GOOS=windows GOARCH=amd64 go install github.com/andydunstall/piko@v0.10.1
```

Проверено: `piko.exe` собирается (`PE32+ executable for MS Windows, x86-64`). Загрузите бинарники на сервер поддержки через **«Админка → Шлюз туннелей → Бинарники агента piko»** (метод `tunnel_hub_binary_upload`, проверка SHA-256). Для боевого распространения под Windows рекомендуется подпись кода (Authenticode), чтобы избежать эвристик SmartScreen/Defender.

## E2E-проверка с настоящим бинарником

```bash
node scripts/fetch-piko-binaries.mjs --platforms linux-x64 --out ./piko-binaries
node scripts/tunnel-e2e.mjs --bin ./piko-binaries/piko-linux-x64
```

Скрипт поднимает реальный `piko server` (file:// JWKS от `tunnel_hub`), клиентский менеджер с настоящим агентом и проверяет HTTP + WebSocket через туннель и механизм отзыва.
