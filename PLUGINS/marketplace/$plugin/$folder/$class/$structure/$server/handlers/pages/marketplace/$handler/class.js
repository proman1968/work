/**
 * Публичная витрина Маркетплейса WORK — `$handler`-страница корня `$server` (`public: true`).
 * Плагин marketplace поставляет её через ветку `$structure/$server`; открывается с лендинга `/`.
 * Данные каталога загружаются через HTTP API `/api/marketplace/catalog`.
 */
export default {
    label: 'Маркетплейс WORK',
    title: 'Маркетплейс WORK — плагины, классы, модели, роли, навыки и субагенты',
    description: 'Каталог цифровых товаров экосистемы ODANT-WORK: плагины, классы данных, ИИ-модели, роли, навыки, субагенты и готовые конфигурации.',
    icon: 'carbon:store',
    order: 20,
    public: true,
    component: {
        imports: 'oda//icon',
        template: /* html */`
        <style>
            :host {
                display: block;
                min-height: 100vh;
                background: #070b18;
                color: #eef2ff;
                font-family: "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
                box-sizing: border-box;
            }
            .shell { max-width: 1240px; margin: 0 auto; padding: 28px 24px 64px; }
            .top { display: flex; align-items: center; justify-content: space-between; gap: 16px; flex-wrap: wrap; margin-bottom: 28px; }
            .brand { display: flex; align-items: center; gap: 12px; font-size: 22px; font-weight: 800; letter-spacing: -.02em; }
            .brand img { width: 40px; height: 40px; }
            .brand b { color: #a855f7; }
            .nav { display: flex; gap: 8px; flex-wrap: wrap; }
            .btn {
                display: inline-flex; align-items: center; gap: 8px; padding: 10px 16px;
                border-radius: 10px; border: 1px solid rgba(168, 150, 255, .26);
                background: rgba(16, 22, 44, .7); color: inherit; font-weight: 600; font-size: 13.5px;
                text-decoration: none; cursor: pointer;
            }
            .btn.primary { background: linear-gradient(135deg, #7c3aed, #2563eb); border-color: transparent; color: #fff; }
            h1 { margin: 0 0 10px; font-size: clamp(2rem, 3.5vw, 3rem); letter-spacing: -.03em; }
            .lead { margin: 0 0 26px; color: #b7b3d4; font-size: 16px; max-width: 760px; }
            .filters { display: flex; gap: 10px; flex-wrap: wrap; margin-bottom: 22px; }
            .inp, select {
                padding: 10px 13px; border-radius: 10px; border: 1px solid rgba(168, 150, 255, .26);
                background: rgba(5, 8, 19, .72); color: inherit; font: inherit; font-size: 14px;
            }
            .items { display: grid; grid-template-columns: repeat(auto-fill, minmax(280px, 1fr)); gap: 16px; }
            .item {
                display: flex; flex-direction: column; gap: 8px; padding: 18px;
                border-radius: 16px; border: 1px solid rgba(168, 150, 255, .16);
                background: rgba(16, 22, 44, .66);
            }
            .item h3 { margin: 0; font-size: 17px; }
            .muted { color: #8c87a8; font-size: 12.5px; }
            .summary { color: #c2bddc; font-size: 13.5px; line-height: 1.5; flex: 1; }
            .row { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-top: 6px; }
            .price { font-size: 17px; font-weight: 800; }
            .tag { display: inline-block; padding: 3px 9px; border-radius: 999px; font-size: 11px; font-weight: 700; background: rgba(124, 58, 237, .16); color: #c4b5fd; }
            .empty, .err { padding: 28px; border-radius: 16px; border: 1px dashed rgba(168, 150, 255, .26); color: #b7b3d4; text-align: center; }
            .err { color: #fca5a5; border-color: rgba(248, 113, 113, .35); }
            a { color: inherit; }
        </style>

        <div class="shell">
            <div class="top">
                <a class="brand" href="/" style="text-decoration:none">
                    <img src="/sources/odant.png" alt="ODANT">
                    <span>ODANT<b>·</b>WORK</span>
                </a>
                <nav class="nav">
                    <a class="btn" href="/">← Лендинг</a>
                    <a class="btn primary" href="/index.html">Личный кабинет</a>
                </nav>
            </div>
            <h1>Маркетплейс WORK</h1>
            <p class="lead">Плагины, классы данных, ИИ-модели, роли, навыки, субагенты и готовые конфигурации проектов. Покупка и подписки — через кошелёк work-wallet в личном кабинете.</p>
            <div class="filters">
                <input class="inp" type="text" ::value="query" placeholder="Поиск по каталогу" style="flex:1;min-width:220px;" @keydown.enter="load()" />
                <select class="inp" ::value="category">
                    <option value="">Все категории</option>
                    <option ~for="categories" :value="$for.item">{{$for.item}}</option>
                </select>
                <button type="button" class="btn primary" :disabled="loading" @tap="load()"><oda-icon icon="carbon:search" :size="16"></oda-icon><span>Найти</span></button>
            </div>
            <div class="err" ~if="error">{{error}}</div>
            <div class="empty" ~if="!loading && !error && !items.length">Каталог Маркетплейса пока пуст.</div>
            <div class="muted" ~if="!loading && !error && items.length" style="margin-bottom:12px;">Найдено товаров: {{items.length}}</div>
            <div class="items">
                <div class="item" ~for="items">
                    <div style="display:flex;align-items:center;gap:8px;">
                        <oda-icon icon="carbon:cube" :size="20"></oda-icon>
                        <h3>{{$for.item.label}}</h3>
                    </div>
                    <div class="muted">{{$for.item.kind}} · {{$for.item.category || 'без категории'}} · v{{$for.item.version}}</div>
                    <div class="summary">{{$for.item.summary}}</div>
                    <div class="row">
                        <span class="price">{{Number($for.item.price || 0) === 0 ? 'бесплатно' : Number($for.item.price || 0).toLocaleString('ru-RU') + ' ₽'}}</span>
                        <span class="tag">{{$for.item.official ? 'ODANT' : ($for.item.authorName || 'автор')}}</span>
                    </div>
                </div>
            </div>
        </div>
        `,
        loading: false,
        loaded: false,
        error: '',
        query: '',
        category: '',
        categories: [],
        items: [],
        async attached() {
            if (!this.loaded)
                await this.load();
        },
        async load() {
            this.loading = true;
            this.error = '';
            try {
                const qs = new URLSearchParams();
                if (String(this.query || '').trim()) qs.set('q', String(this.query).trim());
                if (String(this.category || '').trim()) qs.set('category', String(this.category).trim());
                const res = await fetch('/api/marketplace/catalog' + (qs.toString() ? '?' + qs.toString() : ''));
                const data = await res.json().catch(() => ({}));
                if (!res.ok || data?.ok === false)
                    throw new Error(data?.error || `HTTP ${res.status}`);
                this.items = Array.isArray(data?.items) ? data.items : [];
                const cats = new Set(this.categories || []);
                for (const it of this.items)
                    if (it?.category) cats.add(String(it.category));
                this.categories = [...cats].sort((a, b) => a.localeCompare(b, 'ru'));
                this.loaded = true;
            }
            catch (err) {
                this.error = `Каталог недоступен: ${String(err?.message || err)}`;
            }
            finally {
                this.loading = false;
            }
        },
    },
};
