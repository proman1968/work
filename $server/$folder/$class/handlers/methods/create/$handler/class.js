/**
 * Универсальный системный метод «Создать <Тип>» на всех `$class`.
 *
 * Сервер (`sources/server/class/create-helpers.js`) разворачивает этот хендлер по `allowTypes` узла
 * в конкретные команды («Создать проект», «Создать роль», «Создать плагин», «Создать провайдера ИИ»,
 * «Создать модель ИИ», «Создать пользователя», «Создать узел сети», «Создать справочник» и т.д.).
 *
 * Диалог запрашивает только минимум, необходимый для физического создания узла:
 *  - С нуля: только имя (для $user — email/телефон и приглашение, для $node — URL и отпечаток);
 *  - Наследованием (ancestor) или из реестра центра поддержки (Маркетплейс / Сеть);
 *  - Из сохранённого .zip-образа (create_from_archive).
 * Сразу после физического создания открывается форма нового узла на вкладке «Система → Свойства».
 */

const sanitizeName = (name = '') => String(name)
    .replace(/[<>:"/\\|?*]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '');

const EMPTY_NAME_ERROR = 'Укажите корректное имя';

async function resolveTargetForCreate(contextItem, createContainer) {
    const rel = String(createContainer || '').trim();
    if (!rel)
        return contextItem;
    if (rel.startsWith('/')) {
        const dst = await WORK.get_item(rel).catch(() => null);
        return dst || contextItem;
    }
    const base = (!contextItem?.path || contextItem.path === '/') ? '' : String(contextItem.path).replace(/\/+$/, '');
    const dst = await WORK.get_item(`${base}/${rel}`).catch(() => null);
    return dst || contextItem;
}

function resetParentCaches(parentPath) {
    const clean = String(parentPath || '/').replace(/\/+$/, '') || '/';
    for (const w of [window, window.parent, window.top]) {
        try {
            const wk = w?.WORK;
            if (!wk?.items)
                continue;
            const node = wk.items[clean];
            if (node) {
                if (node[w.R]?.cache) {
                    delete node[w.R].cache.items;
                    delete node[w.R].cache.info;
                }
                node.reset?.();
            }
        }
        catch { /* ignore */ }
    }
}

async function openCreatedProperties(createdPath, parentPath) {
    if (!createdPath)
        return;
    resetParentCaches(parentPath);
    const topWin = (typeof window !== 'undefined' && window.top) ? window.top : window;
    const loader = (topWin?.WORK && typeof topWin.WORK.get_item === 'function') ? topWin.WORK : WORK;
    const createdItem = await loader.get_item(createdPath).catch(() => null);
    if (!createdItem)
        return;
    const execFn = (typeof topWin?.execute === 'function') ? topWin.execute : window?.execute;
    if (typeof execFn === 'function')
        await execFn(createdItem, { view: 'system/requisites' });
}

const dialogDefPromise = ODA({
    is: 'work-create-class-dialog',
    imports: '/oda//icon.js, /oda//button.js',
    template: /* html */`
        <style>
            :host {
                @apply --vertical;
                gap: 10px;
                padding: 12px 16px 14px;
                min-width: min(460px, 86vw);
                max-width: min(580px, 92vw);
                box-sizing: border-box;
                font-size: 13px;
            }
            .mode-tabs {
                @apply --horizontal;
                gap: 6px;
                padding: 4px;
                border-radius: 10px;
                background: var(--subtle-background, rgba(127, 127, 127, 0.08));
                border: 1px solid var(--subtle-border, var(--border-color));
            }
            .mode-tab {
                @apply --horizontal;
                @apply --flex;
                align-items: center;
                justify-content: center;
                gap: 6px;
                padding: 7px 10px;
                border: none;
                border-radius: 7px;
                background: transparent;
                color: var(--content-color);
                font: inherit;
                font-size: 12.5px;
                font-weight: 500;
                cursor: pointer;
                transition: background .15s, color .15s, box-shadow .15s;
            }
            .mode-tab:hover {
                background: color-mix(in oklch, var(--accent-color, #2563eb) 10%, transparent);
            }
            .mode-tab[active] {
                background: var(--content-background, #fff);
                color: var(--accent-color, #2563eb);
                font-weight: 600;
                box-shadow: 0 1px 3px rgba(0, 0, 0, 0.12);
            }
            .section {
                @apply --vertical;
                gap: 8px;
            }
            fieldset {
                @apply --horizontal;
                align-items: center;
                gap: 6px;
                margin: 0;
                min-width: 0;
                padding: 4px 10px 6px;
                border: 1px solid var(--subtle-border, var(--border-color));
                border-radius: 9px;
                transition: border-color .15s;
            }
            fieldset:focus-within:not([invalid]) {
                border-color: color-mix(in oklch, var(--accent-color, #2563eb) 55%, var(--subtle-border, transparent));
            }
            fieldset[invalid] {
                border-color: var(--error-color, #dc2626);
            }
            fieldset.box {
                @apply --vertical;
                align-items: stretch;
                padding: 8px 10px;
                gap: 6px;
            }
            legend {
                font-size: 11.5px;
                padding: 0 5px;
                color: var(--muted-color, inherit);
            }
            input[type="text"], input[type="email"], input[type="tel"], input[type="password"], input[type="url"], input:not([type]) {
                @apply --flex;
                min-width: 0;
                width: 100%;
                padding: 4px 0;
                border: none;
                outline: none;
                background: transparent;
                color: inherit;
                font: inherit;
            }
            .grid-2 {
                display: grid;
                grid-template-columns: 1fr 1fr;
                gap: 8px;
            }
            .list-scroll {
                @apply --vertical;
                gap: 6px;
                max-height: 260px;
                overflow-y: auto;
                padding-right: 2px;
            }
            .cand-row {
                @apply --horizontal;
                align-items: center;
                gap: 8px;
                padding: 7px 10px;
                border-radius: 8px;
                border: 1px solid var(--subtle-border, var(--border-color));
                cursor: pointer;
                transition: border-color .14s, background .14s;
            }
            .cand-row:hover {
                background: var(--accent-soft, rgba(37, 99, 235, 0.06));
            }
            .cand-row[active] {
                border-color: var(--accent-color, #2563eb);
                background: var(--accent-soft, rgba(37, 99, 235, 0.12));
            }
            .cand-row[disabled] {
                opacity: 0.6;
                cursor: default;
            }
            .cand-row input[type="checkbox"] {
                flex: none;
                width: auto;
                margin: 0;
                cursor: pointer;
            }
            .select-bar {
                @apply --horizontal;
                align-items: center;
                justify-content: space-between;
                gap: 8px;
                font-size: 12px;
                color: var(--muted-color);
            }
            .cand-body {
                @apply --vertical;
                @apply --flex;
                min-width: 0;
                gap: 2px;
            }
            .cand-title {
                font-weight: 600;
                font-size: 12.5px;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }
            .cand-sub {
                font-size: 11px;
                color: var(--muted-color);
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }
            .badge {
                font-size: 10.5px;
                padding: 2px 7px;
                border-radius: 999px;
                border: 1px solid var(--subtle-border, var(--border-color));
                white-space: nowrap;
                flex: none;
            }
            .badge.ok {
                background: rgba(22, 163, 74, 0.14);
                border-color: rgba(22, 163, 74, 0.35);
                color: light-dark(#15803d, #86efac);
            }
            .badge.price {
                background: rgba(37, 99, 235, 0.12);
                border-color: rgba(37, 99, 235, 0.35);
                color: light-dark(#1d4ed8, #93c5fd);
                font-weight: 600;
            }
            .btn-inline {
                padding: 5px 10px;
                border-radius: 7px;
                border: 1px solid var(--subtle-border, var(--border-color));
                background: var(--subtle-background);
                color: var(--content-color);
                font: inherit;
                font-size: 12px;
                font-weight: 500;
                cursor: pointer;
                flex: none;
            }
            .btn-inline.primary {
                background: var(--accent-color, #2563eb);
                border-color: var(--accent-color, #2563eb);
                color: #fff;
            }
            .btn-inline:disabled {
                opacity: 0.5;
                cursor: default;
            }
            .check-row {
                @apply --horizontal;
                align-items: center;
                gap: 6px;
                cursor: pointer;
                font-size: 12.5px;
                user-select: none;
            }
            .check-row input {
                flex: none;
                width: auto;
            }
            .hint {
                font-size: 11.5px;
                color: var(--muted-color);
                line-height: 1.35;
            }
            .notice {
                padding: 8px 10px;
                border-radius: 8px;
                font-size: 12px;
                line-height: 1.35;
            }
            .notice.err {
                background: rgba(239, 68, 68, 0.12);
                color: light-dark(#b91c1c, #f87171);
            }
            .notice.info {
                background: rgba(37, 99, 235, 0.1);
                color: light-dark(#1d4ed8, #93c5fd);
            }
            .uid-preview {
                font-family: monospace;
                font-size: 11.5px;
                color: var(--muted-color);
            }
        </style>

        <!-- Переключатель способов создания (скрывается, если доступен только 1 режим) -->
        <div class="mode-tabs" ~if="showModeTabs">
            <button type="button" class="mode-tab" :active="mode === 'new'" @tap="setMode('new')">
                <oda-icon icon="icons:add-circle-outline" icon-size="15"></oda-icon>
                <span>{{createKind === 'node' ? 'По URL' : 'С нуля'}}</span>
            </button>
            <button type="button" class="mode-tab" ~if="showSecondTab" :active="mode === 'second'" @tap="setMode('second')">
                <oda-icon :icon="secondTabIcon" icon-size="15"></oda-icon>
                <span>{{secondTabLabel}}</span>
            </button>
            <button type="button" class="mode-tab" :active="mode === 'zip'" @tap="setMode('zip')">
                <oda-icon icon="carbon:upload" icon-size="15"></oda-icon>
                <span>Из .zip</span>
            </button>
        </div>

        <!-- РЕЖИМ 1: С НУЛЯ -->
        <div class="section" ~if="mode === 'new'">

            <!-- Пользователь ($user): минимум для вычисления UID + приглашение; ФИО заполняется в «Свойствах» -->
            <div class="section" ~if="createKind === 'user'">
                <div class="hint">
                    Укажите email или телефон для создания учётной записи; ФИО и остальные поля откроются на форме «Свойства».
                </div>
                <div class="grid-2">
                    <fieldset>
                        <legend>Email</legend>
                        <input id="nameInput" type="email" placeholder="user@example.com" :value="userEmail" @input="_onUserEmailInput($event)">
                    </fieldset>
                    <fieldset>
                        <legend>Телефон</legend>
                        <input type="tel" placeholder="+79991234567" :value="userPhone" @input="_onUserPhoneInput($event)">
                    </fieldset>
                </div>
                <div class="uid-preview" ~if="computedUserUid">
                    UID пользователя: <b>{{computedUserUid}}</b> <span ~if="userEmail">(по email)</span><span ~if="!userEmail && userPhone">(по телефону)</span>
                </div>
                <label class="check-row">
                    <input type="checkbox" :checked="userCreateInvite" @change="userCreateInvite = $event.target.checked">
                    <span>Сразу создать одноразовую ссылку-приглашение для входа</span>
                </label>
                <label class="check-row" ~if="userCreateInvite">
                    <input type="checkbox" :checked="userSendInvite" @change="userSendInvite = $event.target.checked">
                    <span>Отправить приглашение на указанный email / телефон</span>
                </label>
            </div>

            <!-- Узел сети ($node): подключение внешнего WORK-сервера по URL и сверка отпечатка -->
            <div class="section" ~if="createKind === 'node'">
                <div class="hint">
                    Укажите URL внешнего сервера WORK — система запросит его карточку <code>/.well-known/work-node</code> и отпечаток ключа.
                </div>
                <div class="horizontal" style="gap: 8px; align-items: stretch;">
                    <fieldset class="flex">
                        <legend>URL внешнего WORK-сервера</legend>
                        <input id="nameInput" type="url" placeholder="https://work.example.org" :value="nodeOrigin" @input="_onNodeOriginInput($event)">
                    </fieldset>
                    <button type="button" class="btn-inline primary" :disabled="nodeBusy || !nodeOrigin.trim()" @tap="previewNodeUrl()">
                        {{nodeBusy ? 'Проверка…' : 'Проверить'}}
                    </button>
                </div>
                <div class="notice info" ~if="nodePreviewCard">
                    <div><b>{{nodePreviewCard.label || nodePreviewCard.origin}}</b></div>
                    <div style="font-size:11px;margin-top:2px;">ID: <code>{{nodePreviewCard.id}}</code></div>
                    <div style="font-size:11px;margin-top:2px;word-break:break-all;">Отпечаток ключа: <code>{{nodePreviewCard.fingerprint}}</code></div>
                </div>
                <fieldset ~if="nodePreviewCard">
                    <legend>Название узла в дереве (опционально)</legend>
                    <input :value="nodeLabel" :placeholder="nodePreviewCard.label || nodePreviewCard.origin" @input="nodeLabel = $event.target.value">
                </fieldset>
            </div>

            <!-- Единый минимальный ввод названия для всех остальных классов -->
            <div class="section" ~if="createKind !== 'user' && createKind !== 'node'">
                <fieldset :invalid="_dirty && !cleanName">
                    <legend>Название</legend>
                    <input id="nameInput" autocomplete="off" :placeholder="'Введите название (' + createTypeLabel + ')'" :value="name" @input="_onNameInput($event)">
                </fieldset>
                <div class="hint">
                    После создания откроется форма «Система → Свойства» для настройки параметров.
                </div>
            </div>
        </div>

        <!-- РЕЖИМ 2: НАСЛЕДОВАНИЕМ ИЛИ ИЗ РЕЕСТРА ПОДДЕРЖКИ -->
        <div class="section" ~if="mode === 'second'">
            <!-- Подрежим 2А: Реестр плагинов (Маркетплейс сервера поддержки) -->
            <div class="section" ~if="activeRegistry === 'marketplace'">
                <div class="horizontal" style="gap: 8px; align-items: stretch;">
                    <fieldset class="flex">
                        <legend>Поиск в реестре плагинов</legend>
                        <input placeholder="Название, категория или описание…" :value="searchQuery" @input="searchQuery = $event.target.value">
                    </fieldset>
                    <button type="button" class="btn-inline" :disabled="registryLoading" @tap="loadMarketplaceRegistry()">
                        {{registryLoading ? 'Загрузка…' : 'Обновить'}}
                    </button>
                </div>
                <div class="hint" ~if="registryLoading">Запрос каталога плагинов на сервере поддержки…</div>
                <div class="notice err" ~if="registryError">{{registryError}}</div>
                <div class="list-scroll" ~if="!registryLoading && filteredMarketplaceItems.length">
                    <div ~for="filteredMarketplaceItems" class="cand-row" :active="selectedRegistryItem?.moduleId === $for.item.moduleId" @tap="selectedRegistryItem = $for.item">
                        <oda-icon :icon="$for.item.icon || 'odant:module'" icon-size="20"></oda-icon>
                        <div class="cand-body">
                            <div class="cand-title">{{$for.item.label || $for.item.moduleId}}</div>
                            <div class="cand-sub">{{[$for.item.category, $for.item.version ? ('v' + $for.item.version) : '', $for.item.description].filter(Boolean).join(' · ')}}</div>
                        </div>
                        <span class="badge ok" ~if="$for.item.installed">Установлен</span>
                        <span class="badge ok" ~if="!$for.item.installed && (!$for.item.price || $for.item.owned)">{{$for.item.owned ? 'Оплачен' : 'Бесплатно'}}</span>
                        <span class="badge price" ~if="!$for.item.installed && $for.item.price > 0 && !$for.item.owned">{{$for.item.price}} ₽</span>
                    </div>
                </div>
                <div class="hint" ~if="!registryLoading && !registryError && !filteredMarketplaceItems.length">
                    Подходящих плагинов в реестре не найдено.
                </div>
                <div class="notice info" ~if="selectedRegistryItem">
                    Выбран плагин: <b>{{selectedRegistryItem.label || selectedRegistryItem.moduleId}}</b>
                    <span ~if="selectedRegistryItem.price > 0 && !selectedRegistryItem.owned"> — при нажатии «Создать» будет выполнена покупка с баланса кошелька ({{selectedRegistryItem.price}} ₽) и установка.</span>
                    <span ~if="!selectedRegistryItem.price || selectedRegistryItem.owned"> — будет установлен в 1 клик.</span>
                </div>
                <div ~if="insufficientFundsHint" class="notice err">
                    Недостаточно средств на балансе кошелька.
                    <button type="button" class="btn-inline" style="margin-left:8px;" @tap="openMarketplaceTab()">Открыть Маркетплейс</button>
                </div>
            </div>

            <!-- Подрежим 2Б: Реестр серверов WORK (сервер поддержки / лицензирования) -->
            <div class="section" ~if="activeRegistry === 'network'">
                <div class="horizontal" style="gap: 8px; align-items: stretch;">
                    <fieldset class="flex">
                        <legend>Поиск зарегистрированных серверов WORK</legend>
                        <input placeholder="Имя или адрес сервера…" :value="searchQuery" @input="searchQuery = $event.target.value">
                    </fieldset>
                    <button type="button" class="btn-inline" :disabled="registryLoading" @tap="loadNetworkRegistry()">
                        {{registryLoading ? 'Поиск…' : 'Обновить'}}
                    </button>
                </div>
                <div class="hint" ~if="registryLoading">Запрос реестра серверов на центре поддержки…</div>
                <div class="notice err" ~if="registryError">{{registryError}}</div>
                <div class="list-scroll" ~if="!registryLoading && filteredNetworkServers.length">
                    <div ~for="filteredNetworkServers" class="cand-row" :active="selectedNetworkServer?.origin === $for.item.origin" @tap="_pickNetworkServer($for.item)">
                        <oda-icon icon="carbon:network-3" icon-size="20"></oda-icon>
                        <div class="cand-body">
                            <div class="cand-title">{{$for.item.label || $for.item.origin}}</div>
                            <div class="cand-sub">{{$for.item.origin}} {{$for.item.host_id ? ('· ' + $for.item.host_id) : ''}}</div>
                        </div>
                        <span class="badge ok" ~if="$for.item.connected">Подключён</span>
                    </div>
                </div>
                <div class="hint" ~if="!registryLoading && !registryError && !filteredNetworkServers.length">
                    В реестре поддержки доступных серверов не найдено.
                </div>
            </div>

            <!-- Подрежим 2В: Наследование (ancestor) с вышестоящего уровня или модели провайдера -->
            <div class="section" ~if="!activeRegistry">
                <fieldset>
                    <legend>{{createKind === 'ai' ? 'Поиск доступных моделей провайдера' : 'Поиск образца для наследования'}}</legend>
                    <input placeholder="Фильтр по названию или ID…" :value="searchQuery" @input="searchQuery = $event.target.value">
                </fieldset>
                <div class="hint" ~if="candidatesLoading">{{createKind === 'ai' ? 'Запрос списка моделей провайдера…' : 'Поиск доступных образцов на вышестоящих уровнях…'}}</div>
                <div class="select-bar" ~if="!candidatesLoading && selectableCandidates.length">
                    <label class="check-row" ~if="selectableCandidates.length > 1">
                        <input type="checkbox" :checked="allSelectableChecked" @change="toggleAllCandidates()">
                        <span>Выбрать все ({{selectableCandidates.length}})</span>
                    </label>
                    <span ~if="selectedCandidates.length">Выбрано: <b>{{selectedCandidates.length}}</b></span>
                </div>
                <div class="list-scroll" ~if="!candidatesLoading && filteredCandidates.length">
                    <div ~for="filteredCandidates" class="cand-row" :active="isCandidateSelected($for.item)" :disabled="$for.item.installed" @tap="toggleCandidate($for.item)">
                        <input type="checkbox" :checked="isCandidateSelected($for.item)" :disabled="$for.item.installed" @tap.stop="toggleCandidate($for.item)">
                        <oda-icon :icon="$for.item.icon || typeIcon || 'icons:add'" icon-size="18"></oda-icon>
                        <div class="cand-body">
                            <div class="cand-title">{{$for.item.label || $for.item.id}}</div>
                            <div class="cand-sub">{{[$for.item.category, $for.item.providerModel ? $for.item.model : $for.item.path].filter(Boolean).join(' · ')}}</div>
                        </div>
                        <span class="badge ok" ~if="$for.item.installed">установлен</span>
                    </div>
                </div>
                <div class="hint" ~if="!candidatesLoading && !filteredCandidates.length">
                    {{candidatesEmptyHint}}
                </div>
            </div>
        </div>

        <!-- РЕЖИМ 3: ИЗ .ZIP ОБРАЗА -->
        <div class="section" ~if="mode === 'zip'">
            <fieldset class="box">
                <legend>Выберите файл архива (<code>.zip</code>)</legend>
                <input type="file" accept=".zip" @change="_onArchivePicked($event)">
            </fieldset>
            <div class="notice info" ~if="archivePreview">
                <div>Тип в архиве: <b>{{archivePreview.type}}</b> · файлов: {{archivePreview.filesCount}}</div>
                <div ~if="archivePreview.label">Название: <b>{{archivePreview.label}}</b></div>
            </div>
            <div class="notice err" ~if="archiveTypeMismatch">
                В архиве находится тип <b>{{archivePreview?.type}}</b>, а сейчас создаётся <b>{{createType}}</b>. Выберите совместимый архив.
            </div>
            <fieldset ~if="archivePreview && !archiveTypeMismatch" :invalid="_dirty && !cleanName">
                <legend>Имя создаваемого узла</legend>
                <input :value="name" @input="_onNameInput($event)">
            </fieldset>
            <label class="check-row" ~if="archivePreview?.hasSecrets && !archiveTypeMismatch">
                <input type="checkbox" :checked="archiveApplySecrets" @change="archiveApplySecrets = $event.target.checked">
                <span>Импортировать секреты (<code>#system</code>)</span>
            </label>
            <fieldset ~if="archivePreview?.hasSecrets && archiveApplySecrets && !archiveTypeMismatch">
                <legend>Пароль от секретов архива</legend>
                <input type="password" placeholder="Введите пароль шифрования" :value="archiveSecretPassword" @input="archiveSecretPassword = $event.target.value">
            </fieldset>
            <div class="notice err" ~if="archiveError">{{archiveError}}</div>
        </div>

        <div class="notice err" ~if="submitError">{{submitError}}</div>
    `,

    $item: null,
    $target: null,
    createType: '',
    createContainer: '',
    createKind: '',
    createLabel: '',
    createTypeLabel: '',
    createRegistry: '',
    createInheritable: true,
    typeIcon: 'icons:add',

    mode: 'new',
    _dirty: false,
    name: '',
    customLabel: '',
    searchQuery: '',
    submitError: '',

    // Пользователь ($user)
    userEmail: '',
    userPhone: '',
    userCreateInvite: false,
    userSendInvite: false,
    computedUserUid: '',

    // Узел сети ($node)
    nodeOrigin: '',
    nodeLabel: '',
    nodeBusy: false,
    nodePreviewCard: null,

    // Наследование (режим 2)
    candidatesLoading: false,
    inheritCandidates: [],
    selectedCandidates: [],
    candidatesRemoteError: '',
    candidatesAllInstalled: false,
    activeRegistry: '',

    // Реестр поддержки (Маркетплейс / Сеть)
    registryLoading: false,
    registryError: '',
    marketplaceItems: [],
    selectedRegistryItem: null,
    insufficientFundsHint: false,
    networkServers: [],
    selectedNetworkServer: null,

    // Архив (.zip, режим 3)
    archiveFile: null,
    archivePreview: null,
    archiveApplySecrets: false,
    archiveSecretPassword: '',
    archiveError: '',

    get cleanName() {
        return sanitizeName(this.name);
    },
    get showSecondTab() {
        return Boolean(this.activeRegistry || this.inheritCandidates.length > 0 || (this.createKind === 'ai' && (this.candidatesLoading || this.candidatesAllInstalled || this.candidatesRemoteError)));
    },
    get selectableCandidates() {
        return (this.filteredCandidates || []).filter(c => !c.installed);
    },
    get allSelectableChecked() {
        const list = this.selectableCandidates;
        return list.length > 0 && list.every(c => this.isCandidateSelected(c));
    },
    get candidatesEmptyHint() {
        if (this.createKind === 'ai') {
            if (this.candidatesAllInstalled)
                return 'Все доступные модели этого провайдера уже добавлены.';
            if (this.candidatesRemoteError)
                return `Не удалось получить список моделей провайдера (${this.candidatesRemoteError}). Добавьте модель вручную во вкладке «С нуля».`;
            return 'Нет не добавленных моделей в списке провайдера.';
        }
        return 'Нет совместимых образцов для наследования на вышестоящих уровнях.';
    },
    get showModeTabs() {
        return true;
    },
    get secondTabLabel() {
        if (this.activeRegistry === 'marketplace')
            return 'Из реестра (Маркетплейс)';
        if (this.activeRegistry === 'network')
            return 'Из реестра серверов';
        return 'Наследованием';
    },
    get secondTabIcon() {
        if (this.activeRegistry === 'marketplace')
            return 'carbon:store';
        if (this.activeRegistry === 'network')
            return 'carbon:network-3';
        return 'carbon:branch';
    },
    get archiveTypeMismatch() {
        if (!this.archivePreview)
            return false;
        if (this.createType && this.archivePreview.type && this.archivePreview.type !== this.createType)
            return true;
        return this.archivePreview.compatibleForCreate === false;
    },
    get filteredCandidates() {
        const q = String(this.searchQuery || '').trim().toLowerCase();
        if (!q)
            return this.inheritCandidates || [];
        return (this.inheritCandidates || []).filter(c =>
            String(c.label || '').toLowerCase().includes(q)
            || String(c.id || '').toLowerCase().includes(q)
            || String(c.model || '').toLowerCase().includes(q)
            || String(c.category || '').toLowerCase().includes(q)
            || String(c.path || '').toLowerCase().includes(q)
        );
    },
    get filteredMarketplaceItems() {
        const q = String(this.searchQuery || '').trim().toLowerCase();
        if (!q)
            return this.marketplaceItems || [];
        return (this.marketplaceItems || []).filter(m =>
            String(m.label || '').toLowerCase().includes(q)
            || String(m.moduleId || '').toLowerCase().includes(q)
            || String(m.category || '').toLowerCase().includes(q)
            || String(m.description || '').toLowerCase().includes(q)
        );
    },
    get filteredNetworkServers() {
        const q = String(this.searchQuery || '').trim().toLowerCase();
        if (!q)
            return this.networkServers || [];
        return (this.networkServers || []).filter(s =>
            String(s.label || '').toLowerCase().includes(q)
            || String(s.origin || '').toLowerCase().includes(q)
            || String(s.host_id || '').toLowerCase().includes(q)
        );
    },

    setMode(m) {
        this.mode = m;
        this.submitError = '';
        this.insufficientFundsHint = false;
        if (m === 'second') {
            if (this.activeRegistry === 'marketplace' && !this.marketplaceItems.length)
                this.loadMarketplaceRegistry();
            else if (this.activeRegistry === 'network' && !this.networkServers.length)
                this.loadNetworkRegistry();
        }
    },

    _onNameInput(e) {
        this._dirty = true;
        this.name = e.target.value;
        this.customLabel = '';
    },

    _onUserEmailInput(e) {
        this.userEmail = e.target.value;
        this._recalcUserUid();
    },

    _onUserPhoneInput(e) {
        this.userPhone = e.target.value;
        this._recalcUserUid();
    },

    _onNodeOriginInput(e) {
        this.nodeOrigin = e.target.value;
        this.nodePreviewCard = null;
    },

    async _recalcUserUid() {
        const email = String(this.userEmail || '').trim().toLowerCase();
        const phoneDigits = String(this.userPhone || '').replace(/\D+/g, '');
        let normPhone = '';
        if (phoneDigits.length === 11 && phoneDigits.startsWith('8'))
            normPhone = '+7' + phoneDigits.slice(1);
        else if (phoneDigits.length === 10)
            normPhone = '+7' + phoneDigits;
        else if (phoneDigits.length >= 11)
            normPhone = '+' + phoneDigits;
        const src = email || (normPhone ? ('tel:' + normPhone) : '');
        if (!src || !globalThis.crypto?.subtle) {
            this.computedUserUid = '';
            return;
        }
        try {
            const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(src));
            const hex = Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
            this.computedUserUid = hex.slice(0, 16).toUpperCase();
        }
        catch {
            this.computedUserUid = '';
        }
    },

    isCandidateSelected(cand) {
        if (!cand?.path)
            return false;
        return (this.selectedCandidates || []).some(c => c.path === cand.path);
    },

    toggleCandidate(cand) {
        if (!cand?.path || cand.installed)
            return;
        const cur = Array.isArray(this.selectedCandidates) ? this.selectedCandidates : [];
        if (cur.some(c => c.path === cand.path))
            this.selectedCandidates = cur.filter(c => c.path !== cand.path);
        else
            this.selectedCandidates = [...cur, cand];
    },

    toggleAllCandidates() {
        const selectable = this.selectableCandidates;
        if (!selectable.length)
            return;
        const cur = Array.isArray(this.selectedCandidates) ? this.selectedCandidates : [];
        if (this.allSelectableChecked) {
            const drop = new Set(selectable.map(c => c.path));
            this.selectedCandidates = cur.filter(c => !drop.has(c.path));
        }
        else {
            const seen = new Set(cur.map(c => c.path));
            const next = [...cur];
            for (const c of selectable) {
                if (!seen.has(c.path)) {
                    seen.add(c.path);
                    next.push(c);
                }
            }
            this.selectedCandidates = next;
        }
    },

    _pickNetworkServer(srv) {
        this.selectedNetworkServer = srv;
    },

    async previewNodeUrl() {
        this.submitError = '';
        this.nodePreviewCard = null;
        const origin = String(this.nodeOrigin || '').trim();
        if (!origin)
            return;
        this.nodeBusy = true;
        try {
            const target = this.$target || this.$item;
            const res = await target.fetch('node_add', {}, { origin });
            if (res?.error)
                throw new Error(res.error);
            if (res?.card) {
                this.nodePreviewCard = res.card;
                this.nodeLabel = res.card.label || '';
            }
            else if (res?.ok) {
                this.nodePreviewCard = { origin, label: res.label || origin, id: res.id || '', fingerprint: res.fingerprint || '' };
            }
        }
        catch (err) {
            this.submitError = String(err?.message || err);
        }
        finally {
            this.nodeBusy = false;
        }
    },

    async loadMarketplaceRegistry() {
        this.registryLoading = true;
        this.registryError = '';
        this.insufficientFundsHint = false;
        try {
            const target = this.$target || this.$item;
            const [catRes, instRes] = await Promise.all([
                target.fetch('marketplace_catalog', {}).catch(e => ({ error: e?.message || String(e) })),
                target.fetch('marketplace_installed', {}).catch(() => ({ items: [] })),
            ]);
            if (catRes?.error)
                throw new Error(catRes.error);
            const installedMap = new Map();
            for (const it of (instRes?.items || [])) {
                if (it?.moduleId)
                    installedMap.set(it.moduleId, it);
            }
            const rawList = Array.isArray(catRes?.items) ? catRes.items : (Array.isArray(catRes?.modules) ? catRes.modules : []);
            this.marketplaceItems = rawList.map(m => ({
                ...m,
                moduleId: m.moduleId || m.id,
                installed: installedMap.has(m.moduleId || m.id),
                owned: Boolean(m.owned || installedMap.get(m.moduleId || m.id)?.hasLicense),
            }));
        }
        catch (err) {
            this.registryError = String(err?.message || err);
            this.marketplaceItems = [];
        }
        finally {
            this.registryLoading = false;
        }
    },

    async loadNetworkRegistry() {
        this.registryLoading = true;
        this.registryError = '';
        try {
            const target = this.$target || this.$item;
            const res = await target.fetch('network_discover', {});
            if (res?.error)
                throw new Error(res.error);
            this.networkServers = Array.isArray(res?.servers) ? res.servers : [];
        }
        catch (err) {
            this.registryError = String(err?.message || err);
            this.networkServers = [];
        }
        finally {
            this.registryLoading = false;
        }
    },

    async openMarketplaceTab() {
        const target = this.$target || this.$item;
        if (target && typeof window.execute === 'function')
            window.execute(target, { view: 'marketplace' });
        this.parentElement?.close?.();
    },

    async _onArchivePicked(e) {
        this.archiveError = '';
        this.archivePreview = null;
        this.archiveFile = null;
        const file = e?.target?.files?.[0];
        if (!file)
            return;
        this.archiveFile = file;
        const target = this.$target || this.$item;
        const targetUrl = encodeURI(target?.short || target?.path || '/');
        const fd = new FormData();
        fd.append('file', file, file.name);
        try {
            const resp = await fetch(`${targetUrl}?inspect_archive`, { method: 'POST', credentials: 'include', body: fd });
            const res = await resp.json().catch(() => null);
            if (!resp.ok || res?.error)
                throw new Error(res?.error || `Ошибка чтения архива (${resp.status})`);
            this.archivePreview = res;
            if (res.id) {
                this._dirty = true;
                this.name = res.id;
            }
            if (res.label)
                this.customLabel = res.label;
        }
        catch (err) {
            this.archiveError = String(err?.message || err);
        }
    },

    async attached() {
        if (this.$item && this.createType) {
            this.candidatesLoading = true;
            try {
                const res = await this.$item.fetch('create_inherit_candidates', { type: this.createType });
                this.inheritCandidates = Array.isArray(res?.candidates) ? res.candidates : [];
                this.candidatesRemoteError = String(res?.remoteError || '').trim();
                this.candidatesAllInstalled = Boolean(res?.allInstalled);
                this.activeRegistry = String(res?.registry || '').trim();
                if (this.createKind === 'ai' && !this.activeRegistry && this.inheritCandidates.length) {
                    this.mode = 'second';
                }
                else if (this.createKind === 'plugin' && !this.activeRegistry && this.inheritCandidates.length) {
                    const firstFree = this.inheritCandidates.find(c => !c.installed);
                    if (firstFree)
                        this.selectedCandidates = [firstFree];
                }
            }
            catch {
                this.inheritCandidates = [];
                this.activeRegistry = this.createRegistry || '';
            }
            finally {
                this.candidatesLoading = false;
            }
        }

        this.async(() => {
            this.$('#nameInput')?.focus();
        }, 120);
    },

    async submit() {
        this.submitError = '';
        this.insufficientFundsHint = false;
        const target = this.$target || this.$item;
        const targetBase = (!target?.path || target.path === '/') ? '' : String(target.path).replace(/\/+$/, '');
        const joinTarget = (id) => `${targetBase}/${id}`;

        // РЕЖИМ 3: ИЗ .ZIP ОБРАЗА
        if (this.mode === 'zip') {
            if (!this.archiveFile || !this.archivePreview)
                throw new Error('Выберите .zip-архив класса');
            if (this.archiveTypeMismatch)
                throw new Error(`Тип в архиве (${this.archivePreview.type}) не соответствует создаваемому типу (${this.createType})`);
            if (!this.cleanName)
                throw new Error(EMPTY_NAME_ERROR);
            const targetUrl = encodeURI(target?.short || target?.path || '/');
            const qs = new URLSearchParams({
                name: this.cleanName,
                applySecrets: String(Boolean(this.archiveApplySecrets)),
            });
            if (this.archiveApplySecrets && this.archiveSecretPassword)
                qs.set('secretPassword', this.archiveSecretPassword);
            const fd = new FormData();
            fd.append('file', this.archiveFile, this.archiveFile.name);
            const resp = await fetch(`${targetUrl}?create_from_archive&${qs.toString()}`, {
                method: 'POST',
                credentials: 'include',
                body: fd,
            });
            const res = await resp.json().catch(() => null);
            if (!resp.ok || res?.error)
                throw new Error(res?.error || `Ошибка создания из архива (${resp.status})`);
            target?.reset?.();
            this.$item?.reset?.();
            return { result: res, createdPath: res?.path || joinTarget(this.cleanName), parentPath: target?.path || '/' };
        }

        // РЕЖИМ 2: ИЗ РЕЕСТРА ПОДДЕРЖКИ ИЛИ НАСЛЕДОВАНИЕМ
        if (this.mode === 'second') {
            if (this.activeRegistry === 'marketplace') {
                if (!this.selectedRegistryItem?.moduleId)
                    throw new Error('Выберите плагин в реестре');
                const res = await target.fetch('marketplace_buy', {}, { moduleId: this.selectedRegistryItem.moduleId });
                if (res?.error) {
                    if (/средств|баланс|wallet|funds/i.test(String(res.error)))
                        this.insufficientFundsHint = true;
                    throw new Error(res.error);
                }
                target?.reset?.();
                const rel = String(res?.relPath || this.selectedRegistryItem.moduleId).replace(/^\/+/, '');
                return { result: res, createdPath: joinTarget(rel), parentPath: target?.path || '/' };
            }
            if (this.activeRegistry === 'network') {
                if (!this.selectedNetworkServer?.origin)
                    throw new Error('Выберите сервер из реестра');
                const srv = this.selectedNetworkServer;
                const pre = await target.fetch('node_add', {}, { origin: srv.origin });
                if (pre?.error)
                    throw new Error(pre.error);
                if (pre?.card?.fingerprint) {
                    const res = await target.fetch('node_add', {}, {
                        origin: srv.origin,
                        fingerprint: pre.card.fingerprint,
                        label: srv.label || pre.card.label || '',
                    });
                    if (res?.error)
                        throw new Error(res.error);
                    target?.reset?.();
                    return { result: res, createdPath: res?.added || '', parentPath: target?.path || '/' };
                }
                target?.reset?.();
                return { result: pre, createdPath: pre?.added || '', parentPath: target?.path || '/' };
            }
            // Наследование (ancestor) или модели из списка провайдера (поддерживается мультивыбор без переименования)
            const picked = (this.selectedCandidates || []).filter(c => c && !c.installed);
            if (!picked.length)
                throw new Error('Выберите хотя бы один элемент');
            const results = [];
            const createdPaths = [];
            for (const cand of picked) {
                const candId = sanitizeName(cand.id || cand.label || cand.model || '');
                if (!candId)
                    continue;
                const payload = cand.providerModel
                    ? {
                        type: this.createType,
                        id: candId,
                        label: cand.label || candId,
                        model: cand.model || candId,
                        ...(cand.icon ? { icon: cand.icon } : {}),
                        ...(cand.maxTokens ? { maxTokens: cand.maxTokens } : {}),
                        ...(cand.maxOutput ? { maxOutput: cand.maxOutput } : {}),
                        ...(cand.capabilities ? { capabilities: cand.capabilities } : {}),
                        ...(typeof cand.functionCalling === 'boolean' ? { functionCalling: cand.functionCalling } : {}),
                        ...(cand.efforts ? { efforts: cand.efforts } : {}),
                        ...(cand.modality ? { modality: cand.modality } : {}),
                    }
                    : {
                        type: this.createType,
                        id: candId,
                        label: cand.label || candId,
                        ancestor: cand.path,
                    };
                const res = await this.$item.create(payload);
                results.push(res);
                createdPaths.push(joinTarget(candId));
            }
            target?.reset?.();
            this.$item?.reset?.();
            return {
                result: results.length === 1 ? results[0] : results,
                createdPath: createdPaths.length === 1 ? createdPaths[0] : '',
                createdPaths,
                parentPath: target?.path || '/',
            };
        }

        // РЕЖИМ 1: С НУЛЯ
        if (this.createKind === 'user') {
            if (!this.userEmail.trim() && !this.userPhone.trim())
                throw new Error('Укажите email или телефон пользователя');
            const res = await target.fetch('create_user', {}, {
                email: this.userEmail.trim(),
                phone: this.userPhone.trim(),
                createInvite: this.userCreateInvite,
                sendInvite: this.userSendInvite,
            });
            if (res?.error)
                throw new Error(res.error);
            if (res?.invite?.url && navigator.clipboard?.writeText) {
                navigator.clipboard.writeText(res.invite.url).catch(() => {});
            }
            target?.reset?.();
            return { result: res, createdPath: res?.path || '', parentPath: target?.path || '/' };
        }

        if (this.createKind === 'node') {
            const origin = String(this.nodeOrigin || '').trim();
            if (!origin)
                throw new Error('Укажите URL внешнего WORK-сервера');
            let card = this.nodePreviewCard;
            if (!card) {
                const pre = await target.fetch('node_add', {}, { origin });
                if (pre?.error)
                    throw new Error(pre.error);
                card = pre?.card || null;
                if (!card)
                    return { result: pre, createdPath: pre?.added || '', parentPath: target?.path || '/' };
            }
            const res = await target.fetch('node_add', {}, {
                origin,
                fingerprint: card.fingerprint,
                label: String(this.nodeLabel || card.label || '').trim(),
            });
            if (res?.error)
                throw new Error(res.error);
            target?.reset?.();
            return { result: res, createdPath: res?.added || '', parentPath: target?.path || '/' };
        }

        this._dirty = true;
        if (!this.cleanName)
            throw new Error(EMPTY_NAME_ERROR);

        const res = await this.$item.create({
            type: this.createType,
            id: this.cleanName,
            label: this.customLabel || this.name,
        });
        target?.reset?.();
        this.$item?.reset?.();
        return { result: res, createdPath: joinTarget(this.cleanName), parentPath: target?.path || '/' };
    },
});

export default {
    icon: 'icons:add',
    label: 'Создать',
    isAction: true,
    access: 'c',
    roles: ['BOSS', 'USER'],
    async execute() {
        const $context = await (this.$context || this.$item?.$context || this.$item);
        if (!$context)
            return;
        const meta = this.DATA || {};
        const createType = String(meta.createType || '').trim();
        const createContainer = String(meta.createContainer || '').trim();
        const createKind = String(meta.createKind || '').trim();
        const createLabel = String(meta.createLabel || meta.createTypeLabel || createType || 'элемент').trim();
        const createTypeLabel = String(meta.createTypeLabel || createLabel).trim();
        const createRegistry = String(meta.createRegistry || '').trim();
        const createInheritable = meta.createInheritable !== false;
        const icon = meta.icon || 'icons:add';

        const $target = await resolveTargetForCreate($context, createContainer);

        await dialogDefPromise;
        await ODA.waitReg?.('work-create-class-dialog');

        const el = ODA.createElement('work-create-class-dialog', {
            $item: $context,
            $target,
            createType,
            createContainer,
            createKind,
            createLabel,
            createTypeLabel,
            createRegistry,
            createInheritable,
            typeIcon: icon,
        });

        const params = {
            allowClose: true,
            TITLE: { label: `Создать ${createLabel}`, icon },
            OK: {
                label: 'Создать',
                icon: 'icons:check',
                result: 'ok',
                infoInvert: true,
            },
            CANCEL: {
                label: 'Отмена',
                icon: 'icons:close',
            },
        };

        let result;
        try {
            result = await WORK.showDialog(el, params);
        }
        catch (err) {
            if (err instanceof WORK.CancelError)
                return;
            throw err;
        }
        if (result !== 'ok')
            return result;

        const out = await el.submit();
        if (out?.createdPath)
            await openCreatedProperties(out.createdPath, out.parentPath).catch(() => {});
        else if (out?.parentPath)
            resetParentCaches(out.parentPath);
        return out?.result ?? out;
    },
};
