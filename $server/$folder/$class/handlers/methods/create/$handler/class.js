/**
 * Универсальный системный метод «Создать <Тип>» на всех `$class`.
 *
 * Сервер (`sources/server/class/create-helpers.js`) разворачивает этот хендлер по `allowTypes` узла
 * в конкретные команды («Создать проект», «Создать роль», «Создать плагин», «Создать провайдера ИИ»,
 * «Создать модель ИИ», «Создать пользователя», «Создать узел сети», «Создать справочник» и т.д.).
 *
 * Единый диалог поддерживает 3 режима (неприменимые скрываются автоматически):
 *  1. С нуля (имя + параметры конкретного типа / физическое создание `$user` / подключение `$node` по URL);
 *  2. Наследованием (`ancestor`) с вышестоящего уровня ИЛИ Из реестра сервера поддержки (Маркетплейс / Сеть);
 *  3. Из сохранённого `.zip`-образа (`create_from_archive`).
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
            $item: this,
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

        return await el.submit();
    },
};

ODA({
    is: 'work-create-class-dialog',
    imports: '/oda//icon.js, /oda//button.js',
    template: /* html */`
        <style>
            :host {
                @apply --vertical;
                gap: 10px;
                padding: 10px 16px 14px;
                min-width: min(500px, 86vw);
                max-width: min(620px, 92vw);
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
            input[type="text"], input[type="email"], input[type="tel"], input[type="password"], input[type="url"], input:not([type]), select {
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
            .grid-3 {
                display: grid;
                grid-template-columns: 1fr 1fr 1fr;
                gap: 8px;
            }
            .chips {
                display: flex;
                flex-wrap: wrap;
                gap: 6px;
            }
            .chip {
                @apply --horizontal;
                align-items: center;
                gap: 5px;
                padding: 4px 9px;
                border-radius: 7px;
                cursor: pointer;
                border: 1px solid var(--subtle-border, var(--border-color));
                font-size: 12px;
                user-select: none;
                transition: border-color .15s, background .15s;
            }
            .chip:hover {
                background: var(--accent-soft, rgba(37, 99, 235, 0.08));
            }
            .chip[active] {
                border-color: var(--accent-color, #2563eb);
                background: var(--accent-soft, rgba(37, 99, 235, 0.12));
                font-weight: 600;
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
            .notice.ok {
                background: rgba(22, 163, 74, 0.12);
                color: light-dark(#15803d, #86efac);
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

        <!-- Переключатель 3 способов создания -->
        <div class="mode-tabs">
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

            <!-- Пользователь ($user): физическое создание учётной записи -->
            <div class="section" ~if="createKind === 'user'">
                <div class="hint">
                    Пользователь сразу создаётся физически в разделе пользователей — его можно назначить в проекты и роли ещё до первого входа.
                </div>
                <div class="grid-2">
                    <fieldset>
                        <legend>Email</legend>
                        <input type="email" placeholder="user@example.com" :value="userEmail" @input="userEmail = $event.target.value; _recalcUserUid()">
                    </fieldset>
                    <fieldset>
                        <legend>Телефон</legend>
                        <input type="tel" placeholder="+79991234567" :value="userPhone" @input="userPhone = $event.target.value; _recalcUserUid()">
                    </fieldset>
                </div>
                <div class="grid-3">
                    <fieldset>
                        <legend>Фамилия</legend>
                        <input placeholder="Иванов" :value="userSurname" @input="userSurname = $event.target.value">
                    </fieldset>
                    <fieldset>
                        <legend>Имя</legend>
                        <input placeholder="Иван" :value="userName" @input="userName = $event.target.value">
                    </fieldset>
                    <fieldset>
                        <legend>Отчество</legend>
                        <input placeholder="Иванович" :value="userPatronymic" @input="userPatronymic = $event.target.value">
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

            <!-- Узел сети ($node): подключение внешнего WORK-сервера по URL -->
            <div class="section" ~if="createKind === 'node'">
                <div class="hint">
                    Укажите URL внешнего сервера WORK — система запросит его карточку <code>/.well-known/work-node</code> и отпечаток ключа.
                </div>
                <div class="horizontal" style="gap: 8px; align-items: stretch;">
                    <fieldset class="flex">
                        <legend>URL внешнего WORK-сервера</legend>
                        <input type="url" placeholder="https://work.example.org" :value="nodeOrigin" @input="nodeOrigin = $event.target.value; nodePreviewCard = null">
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

            <!-- Провайдер ИИ ($provider) -->
            <div class="section" ~if="createKind === 'provider'">
                <fieldset class="box" ~if="providerPresets.length">
                    <legend>Шаблон провайдера</legend>
                    <div class="chips">
                        <div ~for="providerPresets" class="chip" :active="selectedProviderPreset === $for.item.id" @tap="_pickProviderPreset($for.item)">
                            <oda-icon :icon="$for.item.icon || 'carbon:api'" icon-size="15"></oda-icon>
                            <span>{{$for.item.label || $for.item.id}}</span>
                        </div>
                    </div>
                </fieldset>
                <div class="grid-2">
                    <fieldset :invalid="_dirty && !cleanName">
                        <legend>Имя провайдера</legend>
                        <input id="nameInput" :value="name" @input="_onNameInput($event)">
                    </fieldset>
                    <fieldset>
                        <legend>Протокол</legend>
                        <select :value="providerProtocol" @change="providerProtocol = $event.target.value">
                            <option value="openai">openai (OpenAI-совместимый)</option>
                            <option value="anthropic">anthropic</option>
                            <option value="gigachat">gigachat</option>
                            <option value="ollama">ollama</option>
                            <option value="local">local</option>
                        </select>
                    </fieldset>
                </div>
                <fieldset>
                    <legend>Base URL</legend>
                    <input :value="providerBaseUrl" placeholder="https://api.openai.com/v1/chat/completions" @input="providerBaseUrl = $event.target.value">
                </fieldset>
                <fieldset>
                    <legend>API Key / Token (опционально — сохранится в #system)</legend>
                    <input type="password" :value="providerApiKey" placeholder="sk-…" @input="providerApiKey = $event.target.value">
                </fieldset>
                <fieldset ~if="selectedProviderPreset === 'Yandex'">
                    <legend>Folder ID (каталог Yandex Cloud)</legend>
                    <input :value="providerFolderId" placeholder="b1g…" @input="providerFolderId = $event.target.value">
                </fieldset>
                <label class="check-row">
                    <input type="checkbox" :checked="providerIncludeModels" @change="providerIncludeModels = $event.target.checked">
                    <span>Сразу создать типовой набор моделей этого провайдера</span>
                </label>
            </div>

            <!-- Модель ИИ ($ai) -->
            <div class="section" ~if="createKind === 'ai'">
                <fieldset :invalid="_dirty && !cleanName">
                    <legend>Имя / ID модели</legend>
                    <input id="nameInput" placeholder="gpt-4o / qwen3-32b" :value="name" @input="_onNameInput($event)">
                </fieldset>
                <fieldset>
                    <legend>Идентификатор модели в API провайдера (если отличается от имени)</legend>
                    <input placeholder="например: deepseek-reasoner или Qwen/Qwen3-32B" :value="aiModelId" @input="aiModelId = $event.target.value">
                </fieldset>
            </div>

            <!-- Все остальные типы ($project, $role, $plugin, $catalog, $virtual, $struct, $operation, $register, $account) -->
            <div class="section" ~if="!['user', 'node', 'provider', 'ai'].includes(createKind)">
                <fieldset :invalid="_dirty && !cleanName">
                    <legend>Название</legend>
                    <input id="nameInput" :placeholder="'Введите название (' + createTypeLabel + ')'" :value="name" @input="_onNameInput($event)">
                </fieldset>

                <!-- Категория для плагина -->
                <fieldset ~if="createKind === 'plugin'">
                    <legend>Категория плагина (для группировки в дереве)</legend>
                    <input placeholder="например: Учёт и процессы, Коннекторы, Данные" :value="pluginCategory" @input="pluginCategory = $event.target.value">
                </fieldset>

                <!-- Начальные плагины для нового проекта -->
                <fieldset class="box" ~if="createKind === 'project' && projectAvailablePlugins.length">
                    <legend>Сразу подключить плагины (опционально)</legend>
                    <div class="chips">
                        <label ~for="projectAvailablePlugins" class="chip" :active="selectedProjectPlugins.includes($for.item.id)">
                            <input type="checkbox" :checked="selectedProjectPlugins.includes($for.item.id)" @change="_toggleProjectPlugin($for.item.id, $event)" style="width:auto;margin:0;">
                            <oda-icon :icon="$for.item.icon || 'odant:module'" icon-size="14"></oda-icon>
                            <span>{{$for.item.label || $for.item.id}}</span>
                        </label>
                    </div>
                </fieldset>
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

            <!-- Подрежим 2В: Наследование (ancestor) с вышестоящего уровня -->
            <div class="section" ~if="!activeRegistry">
                <fieldset>
                    <legend>Поиск образца для наследования</legend>
                    <input placeholder="Фильтр по названию или пути…" :value="searchQuery" @input="searchQuery = $event.target.value">
                </fieldset>
                <div class="hint" ~if="candidatesLoading">Поиск доступных образцов на вышестоящих уровнях…</div>
                <div class="list-scroll" ~if="!candidatesLoading && filteredCandidates.length">
                    <div ~for="filteredCandidates" class="cand-row" :active="selectedCandidate?.path === $for.item.path" @tap="_pickCandidate($for.item)">
                        <oda-icon :icon="$for.item.icon || typeIcon || 'icons:add'" icon-size="18"></oda-icon>
                        <div class="cand-body">
                            <div class="cand-title">{{$for.item.label || $for.item.id}}</div>
                            <div class="cand-sub">{{$for.item.category ? ($for.item.category + ' · ') : ''}}{{$for.item.path}}</div>
                        </div>
                        <span class="badge ok" ~if="$for.item.installed">установлен</span>
                    </div>
                </div>
                <div class="hint" ~if="!candidatesLoading && !filteredCandidates.length">
                    Нет совместимых образцов для наследования на вышестоящих уровнях.
                </div>
                <fieldset ~if="selectedCandidate" :invalid="_dirty && !cleanName">
                    <legend>Имя создаваемого наследника</legend>
                    <input :value="name" @input="_onNameInput($event)">
                </fieldset>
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
    userSurname: '',
    userName: '',
    userPatronymic: '',
    userCreateInvite: false,
    userSendInvite: false,
    computedUserUid: '',

    // Узел сети ($node)
    nodeOrigin: '',
    nodeLabel: '',
    nodeBusy: false,
    nodePreviewCard: null,

    // Провайдер ($provider)
    providerPresets: [],
    selectedProviderPreset: '',
    providerBaseUrl: 'https://api.openai.com/v1/chat/completions',
    providerProtocol: 'openai',
    providerIcon: 'carbon:api',
    providerApiKey: '',
    providerFolderId: '',
    providerIncludeModels: true,

    // Модель ($ai)
    aiModelId: '',

    // Плагин ($plugin)
    pluginCategory: '',

    // Проект ($project)
    projectAvailablePlugins: [],
    selectedProjectPlugins: [],

    // Наследование (режим 2)
    candidatesLoading: false,
    inheritCandidates: [],
    selectedCandidate: null,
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
        return Boolean(this.activeRegistry || this.inheritCandidates.length > 0);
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

    _pickProviderPreset(preset) {
        if (!preset)
            return;
        this._dirty = true;
        this.selectedProviderPreset = preset.id;
        this.name = preset.id;
        this.customLabel = preset.label || preset.id;
        this.providerBaseUrl = preset.baseUrl || '';
        this.providerProtocol = preset.protocol || 'openai';
        this.providerIcon = preset.icon || 'carbon:api';
    },

    _toggleProjectPlugin(id, e) {
        const set = new Set(this.selectedProjectPlugins || []);
        if (e?.target?.checked)
            set.add(id);
        else
            set.delete(id);
        this.selectedProjectPlugins = [...set];
    },

    _pickCandidate(cand) {
        this.selectedCandidate = cand;
        if (cand) {
            this._dirty = true;
            this.name = cand.id || '';
            this.customLabel = cand.label || cand.id || '';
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
        // 1. Загружаем кандидатов наследования / признак реестра поддержки
        if (this.$item && this.createType) {
            this.candidatesLoading = true;
            try {
                const res = await this.$item.fetch('create_inherit_candidates', { type: this.createType });
                this.inheritCandidates = Array.isArray(res?.candidates) ? res.candidates : [];
                this.activeRegistry = String(res?.registry || '').trim();
                if (Array.isArray(res?.availableModules))
                    this.projectAvailablePlugins = res.availableModules;
                // Для плагина в проекте по умолчанию удобно сразу открыть вкладку «Наследованием», если есть доступные плагины
                if (this.createKind === 'plugin' && !this.activeRegistry && this.inheritCandidates.length) {
                    const firstFree = this.inheritCandidates.find(c => !c.installed) || this.inheritCandidates[0];
                    if (firstFree)
                        this._pickCandidate(firstFree);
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

        // 2. Шаблоны провайдеров ИИ
        if (this.createKind === 'provider') {
            try {
                const target = this.$target || this.$item;
                const res = await target?.fetch?.('provider_presets');
                if (Array.isArray(res?.items) && res.items.length) {
                    this.providerPresets = res.items;
                    const def = res.items.find(p => p.id === 'OpenAI') || res.items[0];
                    if (def)
                        this._pickProviderPreset(def);
                }
            }
            catch { /* ignore */ }
        }

        this.async(() => {
            this.$('#nameInput')?.focus();
        }, 200);
    },

    async submit() {
        this.submitError = '';
        this.insufficientFundsHint = false;
        const target = this.$target || this.$item;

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
            return res;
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
                return res;
            }
            if (this.activeRegistry === 'network') {
                if (!this.selectedNetworkServer?.origin)
                    throw new Error('Выберите сервер из реестра');
                const srv = this.selectedNetworkServer;
                // Шаг 1: предпросмотр отпечатка + шаг 2: подтверждение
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
                    return res;
                }
                target?.reset?.();
                return pre;
            }
            // Наследование (ancestor)
            if (!this.selectedCandidate?.path)
                throw new Error('Выберите образец для наследования');
            if (!this.cleanName)
                throw new Error(EMPTY_NAME_ERROR);
            const res = await this.$item.create({
                type: this.createType,
                id: this.cleanName,
                label: this.customLabel || this.name,
                ancestor: this.selectedCandidate.path,
            });
            target?.reset?.();
            this.$item?.reset?.();
            return res;
        }

        // РЕЖИМ 1: С НУЛЯ
        if (this.createKind === 'user') {
            if (!this.userEmail.trim() && !this.userPhone.trim())
                throw new Error('Укажите email или телефон пользователя');
            const res = await target.fetch('create_user', {}, {
                email: this.userEmail.trim(),
                phone: this.userPhone.trim(),
                surname: this.userSurname.trim(),
                name: this.userName.trim(),
                patronymic: this.userPatronymic.trim(),
                createInvite: this.userCreateInvite,
                sendInvite: this.userSendInvite,
            });
            if (res?.error)
                throw new Error(res.error);
            if (res?.invite?.url && navigator.clipboard?.writeText) {
                navigator.clipboard.writeText(res.invite.url).catch(() => {});
            }
            target?.reset?.();
            return res;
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
                    return pre;
            }
            const res = await target.fetch('node_add', {}, {
                origin,
                fingerprint: card.fingerprint,
                label: String(this.nodeLabel || card.label || '').trim(),
            });
            if (res?.error)
                throw new Error(res.error);
            target?.reset?.();
            return res;
        }

        this._dirty = true;
        if (!this.cleanName)
            throw new Error(EMPTY_NAME_ERROR);

        const createParams = {
            type: this.createType,
            id: this.cleanName,
            label: this.customLabel || this.name,
        };
        if (this.createKind === 'project') {
            if (Array.isArray(this.selectedProjectPlugins) && this.selectedProjectPlugins.length)
                createParams.modules = this.selectedProjectPlugins.join(',');
        }
        else if (this.createKind === 'provider') {
            if (this.selectedProviderPreset)
                createParams.providerPreset = this.selectedProviderPreset;
            if (this.providerBaseUrl)
                createParams.baseUrl = this.providerBaseUrl;
            if (this.providerProtocol)
                createParams.protocol = this.providerProtocol;
            if (this.providerIcon)
                createParams.icon = this.providerIcon;
            if (this.providerApiKey)
                createParams.apiKey = this.providerApiKey;
            if (this.providerFolderId)
                createParams.folderId = this.providerFolderId;
            createParams.includeDefaultModels = this.providerIncludeModels !== false;
        }
        else if (this.createKind === 'ai') {
            if (this.aiModelId.trim())
                createParams.model = this.aiModelId.trim();
        }
        else if (this.createKind === 'plugin') {
            if (this.pluginCategory.trim())
                createParams.category = this.pluginCategory.trim();
        }

        const res = await this.$item.create(createParams);
        target?.reset?.();
        this.$item?.reset?.();
        return res;
    },
});
