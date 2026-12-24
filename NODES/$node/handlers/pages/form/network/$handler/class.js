/**
 * Сеть серверов WORK (/NODES):
 *  - поиск публичных и собственных серверов на центре поддержки (work.odant.org) и подключение в 1 клик;
 *  - публикация текущего сервера в каталоге сети WORK;
 *  - ручное подключение закрытых/LAN серверов по URL со сверкой отпечатка;
 *  - список подключённых серверов и интерактивный граф сети.
 */
const COLORS = {
  self: '#3f51b5',
  active: '#16a34a',
  remote: '#64748b',
  pending: '#d97706',
  key_changed: '#dc2626',
  id_changed: '#dc2626'
};
const STATUS_LABELS = {
  self: 'Этот сервер',
  active: 'Активен',
  remote: 'Через соседей',
  pending: 'Ожидает',
  key_changed: 'Ключ изменился',
  id_changed: 'ID изменился'
};
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  })[c]);
}
function layout(graph, size) {
  const c = size / 2;
  const byLevel = new Map();
  for (const n of graph.nodes) (byLevel.get(n.level) || byLevel.set(n.level, []).get(n.level)).push(n);
  const pos = new Map();
  for (const [level, list] of byLevel) {
    const r = level === 0 ? 0 : level * size * 0.18;
    list.forEach((n, i) => {
      const a = 2 * Math.PI * i / list.length - Math.PI / 2 + level * 0.3;
      pos.set(n.id, {
        x: c + r * Math.cos(a),
        y: c + r * Math.sin(a)
      });
    });
  }
  return pos;
}
function render(graph) {
  if (!graph?.nodes?.length) return '<div class="empty">Реестр узлов пуст</div>';
  const levels = Math.max(...graph.nodes.map(n => n.level || 0));
  const size = Math.max(420, 260 + levels * 240);
  const pos = layout(graph, size);
  const lines = graph.edges.map(e => {
    const a = pos.get(e.from),
      b = pos.get(e.to);
    return a && b ? `<line x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}" stroke="#94a3b8" stroke-width="1.5"/>` : '';
  }).join('');
  const nodes = graph.nodes.map(n => {
    const p = pos.get(n.id);
    const color = COLORS[n.status] || COLORS.remote;
    const r = n.self ? 22 : n.known ? 16 : 11;
    const title = [n.label, n.origin, 'id ' + n.id, n.status, n.error].filter(Boolean).map(esc).join('\n');
    return `<g><title>${title}</title>` + `<circle cx="${p.x}" cy="${p.y}" r="${r}" fill="${color}" stroke="#fff" stroke-width="2"/>` + `<text x="${p.x}" y="${p.y + r + 14}" text-anchor="middle" font-size="12" fill="currentColor">${esc(n.label)}</text></g>`;
  }).join('');
  return `<svg viewBox="0 0 ${size} ${size}" width="100%" style="max-height: 460px;">${lines}${nodes}</svg>`;
}
export default {
  icon: 'carbon:network-3',
  label: 'Сеть',
  component: {
    imports: 'oda//icon, oda//button',
    template: /* html */`
        <style>
            :host {
                display: flex;
                flex-direction: column;
                flex: 1;
                min-height: 0;
                overflow: auto;
                padding: 20px 24px 32px;
                box-sizing: border-box;
                background: var(--content-background, #ffffff);
                color: var(--content-color, #1f2937);
                font-family: var(--font-family, system-ui, -apple-system, sans-serif);
            }
            .page {
                width: min(1040px, 100%);
                margin: 0 auto;
                display: flex;
                flex-direction: column;
                gap: 16px;
            }
            .header {
                display: flex;
                align-items: flex-start;
                justify-content: space-between;
                gap: 12px;
                flex-wrap: wrap;
            }
            .title-row {
                display: flex;
                align-items: center;
                gap: 12px;
            }
            .title-ico {
                width: 40px;
                height: 40px;
                border-radius: 10px;
                display: flex;
                align-items: center;
                justify-content: center;
                background: color-mix(in srgb, var(--accent-color, #2563eb) 14%, transparent);
                color: var(--accent-color, #2563eb);
                flex-shrink: 0;
            }
            h2 {
                margin: 0;
                font-size: 18px;
                font-weight: 700;
            }
            .subtitle {
                margin: 3px 0 0;
                font-size: 13px;
                opacity: 0.75;
            }
            .card {
                border: 1px solid var(--subtle-border, var(--border-color, rgba(128, 128, 128, 0.25)));
                border-radius: 12px;
                background: var(--subtle-background, rgba(128, 128, 128, 0.03));
                padding: 16px;
                display: flex;
                flex-direction: column;
                gap: 12px;
            }
            .card-head {
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 10px;
                flex-wrap: wrap;
            }
            .card-head h3 {
                margin: 0;
                font-size: 15px;
                font-weight: 600;
            }
            .row {
                display: flex;
                align-items: center;
                gap: 8px;
                flex-wrap: wrap;
            }
            .input {
                flex: 1 1 240px;
                min-width: 180px;
                padding: 9px 12px;
                border-radius: 8px;
                border: 1px solid var(--control-border-color, var(--border-color, #cbd5e1));
                background: var(--content-background, #ffffff);
                color: var(--content-color, #1f2937);
                font: inherit;
                font-size: 13.5px;
                box-sizing: border-box;
            }
            .btn {
                display: inline-flex;
                align-items: center;
                justify-content: center;
                gap: 6px;
                min-height: 36px;
                padding: 0 14px;
                border-radius: 8px;
                border: 1px solid var(--control-border-color, var(--border-color, #cbd5e1));
                background: var(--content-background, #ffffff);
                color: var(--content-color, #1f2937);
                font: inherit;
                font-size: 13.5px;
                font-weight: 600;
                cursor: pointer;
                white-space: nowrap;
            }
            .btn:hover:not(:disabled) {
                background: color-mix(in srgb, var(--accent-color, #2563eb) 7%, var(--content-background, #ffffff));
            }
            .btn:disabled {
                opacity: 0.55;
                cursor: not-allowed;
            }
            .btn-primary {
                background: var(--accent-color, #2563eb);
                border-color: var(--accent-color, #2563eb);
                color: #ffffff;
            }
            .btn-primary:hover:not(:disabled) {
                background: color-mix(in srgb, var(--accent-color, #2563eb) 88%, #000000);
            }
            .btn-sm {
                min-height: 30px;
                padding: 0 10px;
                font-size: 12.5px;
            }
            .grid {
                display: grid;
                grid-template-columns: repeat(auto-fill, minmax(300px, 1fr));
                gap: 10px;
            }
            .node-card {
                border: 1px solid var(--subtle-border, var(--border-color, rgba(128, 128, 128, 0.24)));
                border-radius: 10px;
                background: var(--content-background, #ffffff);
                padding: 12px 14px;
                display: flex;
                flex-direction: column;
                gap: 8px;
            }
            .node-top {
                display: flex;
                align-items: flex-start;
                justify-content: space-between;
                gap: 8px;
            }
            .node-title {
                font-weight: 600;
                font-size: 14px;
            }
            .node-meta {
                font-size: 12.5px;
                opacity: 0.76;
                line-height: 1.4;
                word-break: break-word;
            }
            .mono {
                font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
                font-size: 11.5px;
            }
            .badge {
                display: inline-flex;
                align-items: center;
                padding: 2px 8px;
                border-radius: 999px;
                font-size: 11.5px;
                font-weight: 600;
                background: color-mix(in srgb, var(--accent-color, #2563eb) 12%, transparent);
                color: var(--accent-color, #2563eb);
                white-space: nowrap;
            }
            .badge.ok {
                background: rgba(22, 163, 74, 0.14);
                color: #15803d;
            }
            .badge.warn {
                background: rgba(217, 119, 6, 0.14);
                color: #b45309;
            }
            .badge.bad {
                background: rgba(220, 38, 38, 0.14);
                color: #dc2626;
            }
            .notice {
                padding: 9px 12px;
                border-radius: 8px;
                font-size: 13px;
                font-weight: 500;
                background: rgba(16, 185, 129, 0.12);
                color: #047857;
            }
            .notice[error] {
                background: rgba(220, 38, 38, 0.1);
                color: var(--error-color, #dc2626);
            }
            .confirm-box {
                border: 1px solid #d97706;
                border-radius: 10px;
                background: color-mix(in srgb, #f59e0b 8%, var(--content-background, #ffffff));
                padding: 12px 14px;
                display: flex;
                flex-direction: column;
                gap: 8px;
            }
            .legend {
                display: flex;
                flex-wrap: wrap;
                gap: 12px;
                font-size: 12.5px;
                opacity: 0.85;
            }
            .legend span {
                display: inline-flex;
                align-items: center;
                gap: 5px;
            }
            .legend i {
                width: 10px;
                height: 10px;
                border-radius: 50%;
                display: inline-block;
            }
            .empty {
                padding: 20px;
                opacity: .68;
                text-align: center;
                font-size: 13.5px;
            }
        </style>

        <div class="page">
            <div class="header">
                <div class="title-row">
                    <div class="title-ico">
                        <oda-icon icon="carbon:network-3" icon-size="22"></oda-icon>
                    </div>
                    <div>
                        <h2>Сеть серверов WORK</h2>
                        <p class="subtitle">Поиск организаций и серверов через {{hubHostLabel}}, безопасное подключение и граф федерации.</p>
                    </div>
                </div>
                <div class="row" ~if="isBoss">
                    <span class="badge" ~class="selfPublished ? 'ok' : ''">{{selfPublished ? 'Опубликован в каталоге' : 'Скрыт из каталога'}}</span>
                    <button class="btn btn-sm" :disabled="publishing" @tap="togglePublish">
                        {{publishing ? 'Сохраняю…' : (selfPublished ? 'Скрыть из каталога' : 'Опубликовать сервер')}}
                    </button>
                </div>
            </div>

            <div ~if="notice" class="notice" :error="!!noticeError">{{notice}}</div>

            <div class="card" ~if="isBoss">
                <div class="card-head">
                    <h3>Поиск серверов на сервере поддержки ({{hubHostLabel}})</h3>
                    <span class="badge" ~if="publicOrigin">Наш адрес: {{publicOrigin}}</span>
                </div>
                <div class="row">
                    <input class="input" type="text" placeholder="Название организации, ИНН, имя сервера, домен или ID узла" ::value="searchQuery" @keydown.enter="discover">
                    <button class="btn btn-primary" :disabled="discovering" @tap="discover">
                        <oda-icon icon="icons:search" icon-size="16"></oda-icon>
                        <span>{{discovering ? 'Поиск…' : 'Найти'}}</span>
                    </button>
                </div>
                <div ~if="discoverError" class="notice" error>{{discoverError}}</div>
                <div ~if="!discovering && !discoverError && !discovered.length" class="empty">
                    Подходящие серверы в каталоге не найдены. Вы можете подключить сервер напрямую по адресу ниже.
                </div>
                <div class="grid" ~if="discovered.length">
                    <div class="node-card" ~for="discovered">
                        <div class="node-top">
                            <div class="node-title">{{$for.item.serverName || $for.item.companyName || $for.item.serverId}}</div>
                            <span class="badge ok" ~if="$for.item.connected">Подключён</span>
                            <span class="badge" ~if="!$for.item.connected && $for.item.own">Ваш сервер</span>
                            <span class="badge" ~if="!$for.item.connected && !$for.item.own && $for.item.discoverable">Публичный</span>
                        </div>
                        <div class="node-meta">
                            <div ~if="$for.item.companyName">{{$for.item.companyName}}<span ~if="$for.item.inn"> · ИНН {{$for.item.inn}}</span></div>
                            <div ~if="$for.item.origin">{{$for.item.origin}}</div>
                            <div class="mono" ~if="$for.item.fingerprint">Отпечаток: {{$for.item.fingerprint}}</div>
                        </div>
                        <div class="row" style="justify-content:flex-end; margin-top:auto;">
                            <button ~if="$for.item.connected && $for.item.nodePath" class="btn btn-sm" @tap="openNode($for.item.nodePath)">Открыть</button>
                            <button ~if="!$for.item.connected" class="btn btn-sm btn-primary" :disabled="!$for.item.origin || connectingOrigin === $for.item.origin" @tap="connectCatalog($for.item)">
                                {{connectingOrigin === $for.item.origin ? 'Подключаю…' : 'Подключить'}}
                            </button>
                        </div>
                    </div>
                </div>
            </div>

            <div class="card" ~if="isBoss">
                <div class="card-head">
                    <h3>Подключить сервер по прямому адресу (URL)</h3>
                </div>
                <div class="row">
                    <input class="input" type="text" placeholder="https://work.company.ru или http://192.168.1.50:8001" ::value="manualOrigin" @keydown.enter="previewManual">
                    <input class="input" style="max-width:240px;" type="text" placeholder="Название (необязательно)" ::value="manualLabel">
                    <button class="btn" :disabled="!manualOrigin || manualBusy" @tap="previewManual">
                        {{manualBusy ? 'Проверка…' : 'Проверить узел'}}
                    </button>
                </div>
                <div class="confirm-box" ~if="pendingConfirm">
                    <div style="font-weight:600; font-size:13.5px;">
                        {{pendingConfirm.fingerprintMismatch ? 'Внимание: отпечаток ключа отличается от каталога!' : 'Подтвердите подключение узла'}}
                    </div>
                    <div class="node-meta">
                        <div><b>{{pendingConfirm.card.label}}</b> ({{pendingConfirm.card.origin}})</div>
                        <div class="mono">ID: {{pendingConfirm.card.id}} · Отпечаток: {{pendingConfirm.card.fingerprint}}</div>
                    </div>
                    <div class="row">
                        <button class="btn btn-sm btn-primary" :disabled="manualBusy" @tap="confirmManual">Подтвердить и подключить</button>
                        <button class="btn btn-sm" @tap="pendingConfirm = null">Отмена</button>
                    </div>
                </div>
            </div>

            <div class="card">
                <div class="card-head">
                    <h3>Подключённые узлы ({{connectedNodes.length}})</h3>
                    <button class="btn btn-sm" @tap="reloadGraph">
                        <oda-icon icon="icons:refresh" icon-size="15"></oda-icon>
                        <span>Обновить</span>
                    </button>
                </div>
                <div ~if="!connectedNodes.length" class="empty">Подключённых внешних серверов пока нет.</div>
                <div class="grid" ~if="connectedNodes.length">
                    <div class="node-card" ~for="connectedNodes">
                        <div class="node-top">
                            <div class="node-title">{{$for.item.label || $for.item.id}}</div>
                            <span class="badge" ~class="$for.item.statusClass">{{$for.item.statusText}}</span>
                        </div>
                        <div class="node-meta">
                            <div ~if="$for.item.origin">{{$for.item.origin}}</div>
                            <div class="mono">ID: {{$for.item.id}}</div>
                            <div ~if="$for.item.error" style="color:var(--error-color, #dc2626);">{{$for.item.error}}</div>
                        </div>
                        <div class="row" style="justify-content:flex-end; margin-top:auto;">
                            <button ~if="isBoss && $for.item.path" class="btn btn-sm" @tap="refreshOne($for.item.path)">Проверить связь</button>
                            <button ~if="$for.item.path" class="btn btn-sm" @tap="openNode($for.item.path)">Открыть</button>
                        </div>
                    </div>
                </div>
            </div>

            <div class="card">
                <div class="card-head">
                    <h3>Граф сети WORK</h3>
                    <div class="row">
                        <label style="font-size:13px;">Глубина
                            <select ::value="depth" style="padding:4px 8px; border-radius:6px; border:1px solid var(--border-color, #cbd5e1); background:var(--content-background); color:var(--content-color);">
                                <option value="1">1</option>
                                <option value="2">2</option>
                                <option value="3">3</option>
                            </select>
                        </label>
                    </div>
                </div>
                <div class="legend">
                    <span><i style="background:#3f51b5"></i>наш сервер</span>
                    <span><i style="background:#16a34a"></i>активен</span>
                    <span><i style="background:#64748b"></i>через соседей</span>
                    <span><i style="background:#d97706"></i>ожидает</span>
                    <span><i style="background:#dc2626"></i>ключ изменился</span>
                </div>
                <div ~html="svgHtml"></div>
            </div>
        </div>
    `,
    $item: null,
    depth: {
      $def: 2,
      set() {
        this.reloadGraph();
      }
    },
    isBoss: false,
    hubUrl: 'https://license.odant.org',
    publicOrigin: '',
    selfPublished: false,
    searchQuery: '',
    discovered: [],
    discovering: false,
    discoverError: '',
    connectingOrigin: '',
    manualOrigin: '',
    manualLabel: '',
    manualBusy: false,
    pendingConfirm: null,
    publishing: false,
    notice: '',
    noticeError: false,
    connectedNodes: [],
    svgHtml: '<div class="empty">Загрузка графа…</div>',
    get hubHostLabel() {
      try {
        return new URL(this.hubUrl || 'https://license.odant.org').host;
      } catch {
        return 'license.odant.org';
      }
    },
    attached() {
      this._initAll();
    },
    async _initAll() {
      try {
        const roles = await WORK?.roles?.().catch(() => []);
        this.isBoss = Boolean(WORK?.DEV_MODE || (Array.isArray(roles) && roles.includes('BOSS')));
      } catch {
        this.isBoss = Boolean(WORK?.DEV_MODE);
      }
      await this.reloadGraph();
      if (this.isBoss) {
        await this.discover();
      }
    },
    setNotice(text, isError = false) {
      this.notice = String(text || '');
      this.noticeError = Boolean(isError);
    },
    async reloadGraph() {
      try {
        const graph = await this.$item?.fetch?.('network_graph', { depth: this.depth });
        this.svgHtml = render(graph);
        const nodes = (graph?.nodes || []).filter(n => !n.self && n.known);
        this.connectedNodes = nodes.map(n => ({
          ...n,
          statusText: STATUS_LABELS[n.status] || n.status || 'Подключён',
          statusClass: n.status === 'active' ? 'ok' : (n.status === 'key_changed' || n.status === 'id_changed') ? 'bad' : 'warn'
        }));
      } catch (e) {
        this.svgHtml = '<div class="empty">' + esc(e?.message || e) + '</div>';
      }
    },
    async discover() {
      if (!this.isBoss || !this.$item?.fetch) return;
      this.discovering = true;
      this.discoverError = '';
      try {
        const res = await this.$item.fetch('network_discover', { query: this.searchQuery || '' });
        if (res?.hubUrl) this.hubUrl = res.hubUrl;
        this.publicOrigin = res?.publicOrigin || '';
        this.selfPublished = Boolean(res?.selfPublished);
        this.discovered = Array.isArray(res?.items) ? res.items : [];
      } catch (e) {
        this.discoverError = e?.message || String(e || '');
      } finally {
        this.discovering = false;
      }
    },
    async togglePublish() {
      if (this.publishing || !this.$item?.fetch) return;
      const next = !this.selfPublished;
      let publicOrigin = this.publicOrigin;
      if (next && !publicOrigin) {
        publicOrigin = prompt('Укажите публичный URL этого сервера (например https://work.company.ru), по которому к нему будут подключаться другие серверы WORK:', location.origin) || '';
        if (!publicOrigin.trim()) return;
      }
      this.publishing = true;
      this.setNotice('');
      try {
        const res = await this.$item.fetch('network_publish', {}, {
          discoverable: next,
          ...(publicOrigin ? { publicOrigin: publicOrigin.trim() } : {})
        });
        this.selfPublished = Boolean(res?.discoverable);
        if (res?.origin) this.publicOrigin = res.origin;
        this.setNotice(this.selfPublished ? 'Сервер опубликован в каталоге сети WORK' : 'Сервер скрыт из каталога сети WORK');
      } catch (e) {
        this.setNotice(e?.message || String(e || ''), true);
      } finally {
        this.publishing = false;
      }
    },
    async connectCatalog(srv) {
      if (!srv?.origin || this.connectingOrigin) return;
      this.connectingOrigin = srv.origin;
      this.setNotice('');
      try {
        const res = await this.$item.fetch('node_add', {}, {
          origin: srv.origin,
          fingerprint: srv.fingerprint || '',
          label: srv.serverName || srv.companyName || ''
        });
        if (res?.confirm) {
          this.pendingConfirm = res;
        } else {
          this.setNotice(`Сервер «${srv.serverName || srv.origin}» подключён`);
          await Promise.all([this.reloadGraph(), this.discover()]);
        }
      } catch (e) {
        this.setNotice(e?.message || String(e || ''), true);
      } finally {
        this.connectingOrigin = '';
      }
    },
    async previewManual() {
      const origin = String(this.manualOrigin || '').trim();
      if (!origin || this.manualBusy) return;
      this.manualBusy = true;
      this.setNotice('');
      this.pendingConfirm = null;
      try {
        const res = await this.$item.fetch('node_add', {}, {
          origin,
          label: String(this.manualLabel || '').trim()
        });
        if (res?.confirm) {
          this.pendingConfirm = res;
        } else if (res?.added) {
          this.manualOrigin = '';
          this.manualLabel = '';
          this.setNotice('Сервер подключён: ' + res.added);
          await Promise.all([this.reloadGraph(), this.discover()]);
        }
      } catch (e) {
        this.setNotice(e?.message || String(e || ''), true);
      } finally {
        this.manualBusy = false;
      }
    },
    async confirmManual() {
      const card = this.pendingConfirm?.card;
      if (!card || this.manualBusy) return;
      this.manualBusy = true;
      try {
        const res = await this.$item.fetch('node_add', {}, {
          origin: card.origin,
          fingerprint: card.fingerprint,
          label: String(this.manualLabel || '').trim() || card.label
        });
        this.pendingConfirm = null;
        this.manualOrigin = '';
        this.manualLabel = '';
        this.setNotice('Сервер подключён: ' + (res?.added || card.origin));
        await Promise.all([this.reloadGraph(), this.discover()]);
      } catch (e) {
        this.setNotice(e?.message || String(e || ''), true);
      } finally {
        this.manualBusy = false;
      }
    },
    async refreshOne(nodePath) {
      try {
        const item = await WORK.get_item(nodePath);
        await item?.fetch?.('node_refresh');
        this.setNotice('Карточка узла обновлена');
        await this.reloadGraph();
      } catch (e) {
        this.setNotice(e?.message || String(e || ''), true);
      }
    },
    async openNode(nodePath) {
      const item = await WORK.get_item(nodePath).catch(() => null);
      if (item && typeof window.execute === 'function')
        window.execute(item);
    },
    reload() {
      this.reloadGraph();
    }
  }
};
