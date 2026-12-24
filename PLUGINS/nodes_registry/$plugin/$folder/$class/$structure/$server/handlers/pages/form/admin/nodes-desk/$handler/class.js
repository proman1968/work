/**
 * Рабочее место «Реестр серверов NODES» сервера поддержки (внутренняя форма WORK).
 * Показывает статистику сети, узлы и их аттестацию, заявки на подключение,
 * позволяет зарегистрировать узел, подтвердить/отклонить заявку и проверить подпись Ed25519.
 */
export default {
    label: 'Реестр серверов NODES',
    description: 'Централизованный реестр серверов WORK: узлы, видимость, подписанная Ed25519-аттестация и заявки на подключение партнёров',
    icon: 'carbon:network-4',
    order: 15,
    roles: ['BOSS'],
    component: {
        imports: 'oda//icon',
        template: /* html */`
        <style>
            :host { @apply --vertical; @apply --flex; overflow: auto; background: var(--content-background); color: var(--content-color); padding: 16px 20px 28px; gap: 14px; box-sizing: border-box; }
            .bar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; justify-content: space-between; }
            .kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(130px, 1fr)); gap: 10px; }
            .kpi { border: 1px solid var(--border-color, #e2e8f0); border-radius: 12px; background: var(--header-background, #fff); padding: 12px 14px; }
            .kpi-v { font-size: 20px; font-weight: 700; }
            .kpi-l { font-size: 11.5px; opacity: 0.7; margin-top: 2px; }
            .card { border: 1px solid var(--border-color, #e2e8f0); border-radius: 12px; background: var(--header-background, #fff); padding: 14px 16px; display: flex; flex-direction: column; gap: 10px; }
            .h { font-size: 14.5px; font-weight: 700; display: flex; align-items: center; gap: 8px; }
            .btn { display: inline-flex; align-items: center; gap: 6px; padding: 7px 12px; border-radius: 8px; border: 1px solid var(--border-color, #cbd5e1); background: var(--content-background, #fff); color: inherit; font-size: 12.5px; font-weight: 600; cursor: pointer; }
            .btn[primary] { background: #7c3aed; border-color: #7c3aed; color: #fff; }
            .btn:disabled { opacity: 0.55; cursor: default; }
            .inp { padding: 5px 8px; border-radius: 7px; border: 1px solid var(--border-color, #cbd5e1); background: var(--content-background, #fff); color: inherit; font-size: 12.5px; }
            table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
            th, td { text-align: left; padding: 7px 8px; border-bottom: 1px solid var(--border-color, #f1f5f9); }
            th { font-size: 11.5px; opacity: 0.7; font-weight: 600; }
            .notice { padding: 10px 13px; border-radius: 9px; font-size: 12.5px; background: rgba(16, 185, 129, 0.12); color: #047857; }
            .notice[error] { background: rgba(239, 68, 68, 0.12); color: #b91c1c; }
            .muted { opacity: 0.65; font-size: 12.5px; }
            pre.json { margin: 0; padding: 10px; border-radius: 8px; background: rgba(15, 23, 42, 0.06); font-size: 11.5px; max-height: 220px; overflow: auto; white-space: pre-wrap; word-break: break-all; }
        </style>

        <div class="bar">
            <div style="display:flex;gap:8px;flex-wrap:wrap;">
                <button class="btn" primary :disabled="busy" @tap="activateRoutes"><oda-icon icon="carbon:api" :size="16"></oda-icon><span>Маршруты /api/network</span></button>
                <button class="btn" :disabled="busy" @tap="loadAll"><oda-icon icon="icons:refresh" :size="16"></oda-icon><span>Обновить</span></button>
            </div>
        </div>

        <div ~if="noticeText" class="notice" :error="noticeError">{{noticeText}}</div>

        <div class="kpis" ~if="stats">
            <div class="kpi"><div class="kpi-v">{{stats.total}}</div><div class="kpi-l">Узлов в реестре</div></div>
            <div class="kpi"><div class="kpi-v">{{stats.public}}</div><div class="kpi-l">Публичных</div></div>
            <div class="kpi"><div class="kpi-v">{{stats.byInvite}}</div><div class="kpi-l">По приглашению</div></div>
            <div class="kpi"><div class="kpi-v">{{stats.private}}</div><div class="kpi-l">Приватных</div></div>
            <div class="kpi"><div class="kpi-v">{{stats.pendingRequests}}</div><div class="kpi-l">Заявок в ожидании</div></div>
            <div class="kpi"><div class="kpi-v">{{stats.links}}</div><div class="kpi-l">Активных связей</div></div>
        </div>

        <div class="card">
            <div class="h"><oda-icon icon="carbon:server" :size="18"></oda-icon><span>Узлы реестра ({{(nodes || []).length}})</span></div>
            <table ~if="(nodes || []).length">
                <thead><tr><th>Узел</th><th>Origin</th><th>Видимость</th><th>Отпечаток</th><th>Аттестация</th></tr></thead>
                <tbody>
                    <tr ~for="nodes">
                        <td><b>{{$for.item.label || $for.item.nodeId}}</b><div style="font-size:11px;opacity:.65;">{{$for.item.nodeId}}</div></td>
                        <td>{{$for.item.origin || '—'}}</td>
                        <td>{{$for.item.visibility}}</td>
                        <td style="font-family:monospace;font-size:11px;">{{$for.item.fingerprint || '—'}}</td>
                        <td><button class="btn" :disabled="busy" @tap="showAttestation($for.item)">Показать</button></td>
                    </tr>
                </tbody>
            </table>
            <div ~if="!(nodes || []).length" class="muted">Узлов пока нет. Зарегистрируйте первый сервер ниже или из WORK → /NODES.</div>
        </div>

        <div class="card" ~if="selectedAttestation">
            <div class="h"><oda-icon icon="carbon:certificate" :size="18"></oda-icon><span>Аттестация узла {{selectedNodeId}}</span></div>
            <pre class="json">{{selectedAttestation}}</pre>
        </div>

        <div class="card">
            <div class="h"><oda-icon icon="carbon:link" :size="18"></oda-icon><span>Заявки на подключение ({{(requests || []).length}})</span></div>
            <table ~if="(requests || []).length">
                <thead><tr><th>№</th><th>Откуда → Куда</th><th>Сообщение</th><th>Статус</th><th></th></tr></thead>
                <tbody>
                    <tr ~for="requests">
                        <td>{{$for.item.requestId}}</td>
                        <td>{{$for.item.fromNodeId}} → {{$for.item.toNodeId}}</td>
                        <td>{{$for.item.message || '—'}}</td>
                        <td>{{$for.item.status}}</td>
                        <td style="display:flex;gap:6px;">
                            <button ~if="$for.item.status === 'pending'" class="btn" primary :disabled="busy" @tap="confirmRequest($for.item, true)">Подтвердить</button>
                            <button ~if="$for.item.status === 'pending'" class="btn" :disabled="busy" @tap="confirmRequest($for.item, false)">Отклонить</button>
                        </td>
                    </tr>
                </tbody>
            </table>
            <div ~if="!(requests || []).length" class="muted">Заявок на подключение пока нет.</div>
        </div>

        <div class="card">
            <div class="h"><oda-icon icon="carbon:add-alt" :size="18"></oda-icon><span>Зарегистрировать узел вручную</span></div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
                <input class="inp" type="text" ::value="regNodeId" placeholder="nodeId (напр. partner-msk)" style="min-width:160px;" />
                <input class="inp" type="text" ::value="regOrigin" placeholder="https://work.partner.ru" style="min-width:200px;" />
                <input class="inp" type="text" ::value="regLabel" placeholder="Название организации" style="min-width:180px;" />
                <input class="inp" type="text" ::value="regPublicKey" placeholder="Ed25519 publicKey (base64 SPKI)" style="min-width:240px;" />
                <input class="inp" type="text" ::value="regInn" placeholder="ИНН" style="width:120px;" />
                <select class="inp" ::value="regVisibility">
                    <option value="private">private</option>
                    <option value="by_invite">by_invite</option>
                    <option value="public">public</option>
                </select>
                <button class="btn" primary :disabled="busy" @tap="registerNode">Зарегистрировать</button>
            </div>
            <div class="muted">Публичный ключ Ed25519, отпечаток и аттестация WORK-NODE-ATTEST-v1 выдаются Хабом автоматически.</div>
        </div>

        <div class="card">
            <div class="h"><oda-icon icon="carbon:checkmark-outline" :size="18"></oda-icon><span>Проверка аттестации Ed25519</span></div>
            <textarea class="inp" rows="4" ::value="verifyInput" placeholder='{"protocol":"WORK-NODE-ATTEST-v1", ...}'></textarea>
            <div style="display:flex;gap:8px;flex-wrap:wrap;">
                <button class="btn" primary :disabled="busy" @tap="verifyAttestation">Проверить подпись</button>
            </div>
            <pre ~if="verifyResult" class="json">{{verifyResult}}</pre>
        </div>
        `,
        $item: { $def: null, set(n) { /* загрузка в attached() */ } },
        pluginSource: { $def: null, set(n) { /* значение кэширует Reactor.set */ } },
        busy: false,
        noticeText: '',
        noticeError: false,
        stats: null,
        nodes: [],
        requests: [],
        selectedAttestation: '',
        selectedNodeId: '',
        regNodeId: '',
        regOrigin: '',
        regLabel: '',
        regPublicKey: '',
        regInn: '',
        regVisibility: 'private',
        verifyInput: '',
        verifyResult: '',
        async attached() {
            if ((this.pluginSource || this.$item) && !this.stats)
                await this.loadAll(this.pluginSource || this.$item);
        },
        async loadAll(item) {
            const target = item || this.pluginSource || this.$item;
            if (!target?.fetch) return;
            this.busy = true;
            try {
                const [stats, search, reqs] = await Promise.all([
                    target.fetch('nodes_registry_stats'),
                    target.fetch('nodes_registry_search', {}, JSON.stringify({ includePrivate: true })),
                    target.fetch('nodes_registry_requests', {}, JSON.stringify({})),
                ]);
                this.stats = stats;
                this.nodes = Array.isArray(search?.nodes) ? search.nodes : (Array.isArray(search?.servers) ? search.servers : []);
                this.requests = Array.isArray(reqs?.requests) ? reqs.requests : [];
            }
            catch (e) {
                this.noticeError = true;
                this.noticeText = String(e?.message || e);
            }
            finally {
                this.busy = false;
            }
        },
        async runAction(method, payload, okText) {
            const api = this.pluginSource || this.$item;
            if (!api?.fetch || this.busy) return;
            this.busy = true;
            this.noticeText = '';
            this.noticeError = false;
            try {
                await api.fetch(method, {}, JSON.stringify(payload || {}));
                this.noticeText = okText;
                await this.loadAll();
            }
            catch (e) {
                this.noticeError = true;
                this.noticeText = String(e?.message || e);
            }
            finally {
                this.busy = false;
            }
        },
        async activateRoutes() { await this.runAction('nodes_registry_activate_routes', {}, 'HTTP-маршруты реестра NODES активированы.'); },
        async showAttestation(n) {
            const api = this.pluginSource || this.$item;
            if (!api?.fetch) return;
            try {
                const res = await api.fetch('nodes_registry_attest', {}, JSON.stringify({ nodeId: n.nodeId }));
                this.selectedNodeId = n.nodeId || n.label || '';
                this.selectedAttestation = JSON.stringify(res?.attestation || res, null, 2);
            }
            catch (e) {
                this.noticeError = true;
                this.noticeText = String(e?.message || e);
            }
        },
        async confirmRequest(r, approve) { await this.runAction('nodes_registry_confirm', { requestId: r.requestId, approve }, approve ? 'Заявка подтверждена, узел добавлен в NODES.' : 'Заявка отклонена.'); },
        async registerNode() {
            if (!String(this.regNodeId || '').trim() || !String(this.regOrigin || '').trim() || !String(this.regPublicKey || '').trim()) {
                this.noticeError = true;
                this.noticeText = 'Укажите nodeId, origin и публичный ключ Ed25519 узла.';
                return;
            }
            await this.runAction('nodes_registry_register', {
                nodeId: String(this.regNodeId).trim(),
                origin: String(this.regOrigin).trim(),
                label: String(this.regLabel || '').trim(),
                publicKey: String(this.regPublicKey).trim(),
                inn: String(this.regInn || '').trim(),
                visibility: this.regVisibility || 'private',
            }, `Узел ${String(this.regNodeId).trim()} зарегистрирован, аттестация выдана Хабом.`);
        },
        async verifyAttestation() {
            try {
                const parsed = JSON.parse(String(this.verifyInput || '{}'));
                const api = this.pluginSource || this.$item;
                const res = await api.fetch('nodes_registry_verify', {}, JSON.stringify({ attestation: parsed }));
                this.verifyResult = JSON.stringify(res, null, 2);
            }
            catch (e) {
                this.verifyResult = 'Ошибка: ' + String(e?.message || e);
            }
        },
    },
};
