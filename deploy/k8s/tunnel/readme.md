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
