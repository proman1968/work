/**
 * Универсальный адаптивный визард «Создать» (`form/system/actions/create`) на `$class`.
 *
 * Наследует и расширяет `$folder/handlers/pages/form/system/actions/create`:
 *  - работает строго от `allowed_child_types` текущего узла (`create_specs`), без серверного разворота и подмешивания чужих корней;
 *  - автоматически пропускает шаги с единственным вариантом:
 *      1) Способ создания (С нуля / Наследование или реестр / Из файла `.<тип>`)
 *      2) Тип элемента (если допустимо > 1 типа)
 *      3) Параметры создания (имя / контакты `$user` / URL `$node` / ответственный `USER` / выбор из списка / загрузка `.<тип>`)
 *  - при создании из файла `<input type="file" accept="..." multiple>` фильтрует архивы строго по допустимым `.<тип>` расширениям
 *    и поддерживает выбор нескольких архивов за один раз (каждый создаётся в своём целевом контейнере по типу манифеста).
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

const _regCreateDialog = typeof WORK === 'function' ? WORK : (typeof ODA === 'function' ? ODA : null);
const dialogDefPromise = _regCreateDialog ? _regCreateDialog({
    is: 'work-create-class-dialog',
    imports: typeof WORK === 'function' ? '/oda//icon.js, /oda//button.js, ~/lib//node' : '/oda//icon.js, /oda//button.js',
    template: /* html */`
        <style>
            :host {
                @apply --vertical;
                gap: 12px;
                padding: 12px 16px 14px;
                min-width: min(460px, 88vw);
                max-width: min(580px, 92vw);
                box-sizing: border-box;
                font-size: 13px;
                color: var(--content-color);
            }
            .wiz-head {
                @apply --horizontal;
                align-items: center;
                gap: 8px;
                padding-bottom: 6px;
                border-bottom: 1px solid var(--subtle-border, var(--border-color));
                font-size: 12.5px;
                color: var(--muted-color);
            }
            .back-btn {
                @apply --horizontal;
                align-items: center;
                gap: 4px;
                padding: 4px 8px;
                border-radius: 6px;
                border: 1px solid var(--subtle-border, var(--border-color));
                background: var(--content-background);
                color: var(--content-color);
                font: inherit;
                font-size: 12px;
                cursor: pointer;
            }
            .back-btn:hover { border-color: var(--accent-color); color: var(--accent-color); }
            .wiz-cards {
                @apply --vertical;
                gap: 8px;
            }
            .wiz-card {
                @apply --horizontal;
                align-items: center;
                gap: 10px;
                padding: 10px 12px;
                border-radius: 9px;
                border: 1px solid var(--subtle-border, var(--border-color));
                background: var(--content-background);
                color: var(--content-color);
                text-align: left;
                cursor: pointer;
                font: inherit;
                transition: border-color .14s, background .14s;
            }
            .wiz-card:hover {
                border-color: var(--accent-color);
                background: color-mix(in srgb, var(--accent-color) 6%, transparent);
            }
            .wiz-card-body { @apply --vertical; @apply --flex; min-width: 0; gap: 2px; }
            .wiz-card-title { font-weight: 600; font-size: 13px; }
            .wiz-card-desc { font-size: 11.5px; color: var(--muted-color); }
            .section { @apply --vertical; gap: 8px; }
            fieldset {
                @apply --horizontal;
                align-items: center;
                gap: 6px;
                margin: 0;
                min-width: 0;
                padding: 4px 10px 6px;
                border: 1px solid var(--subtle-border, var(--border-color));
                border-radius: 9px;
            }
            fieldset:focus-within:not([invalid]) {
                border-color: color-mix(in oklch, var(--accent-color) 55%, var(--subtle-border, transparent));
            }
            fieldset[invalid] { border-color: var(--error-color); }
            fieldset.box {
                @apply --vertical;
                align-items: stretch;
                padding: 8px 10px;
                gap: 6px;
            }
            legend { font-size: 11.5px; padding: 0 5px; color: var(--muted-color, inherit); }
            input[type="text"], input[type="email"], input[type="tel"], input[type="password"], input[type="url"], select, input:not([type]) {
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
            .grid-2 { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
            .list-scroll {
                @apply --vertical;
                gap: 6px;
                max-height: 300px;
                overflow-y: auto;
                padding-right: 2px;
            }
            .group-block {
                @apply --vertical;
                gap: 5px;
            }
            .group-head {
                @apply --horizontal;
                align-items: center;
                gap: 6px;
                padding: 4px 2px 2px;
                font-size: 11.5px;
                font-weight: 700;
                text-transform: uppercase;
                letter-spacing: 0.03em;
                color: var(--muted-color);
            }
            .group-head .group-cnt {
                margin-left: auto;
                font-weight: 500;
                opacity: 0.75;
            }
            .cand-row {
                @apply --horizontal;
                align-items: center;
                gap: 8px;
                padding: 7px 10px;
                border-radius: 8px;
                border: 1px solid var(--subtle-border, var(--border-color));
                cursor: pointer;
            }
            .cand-row:hover { background: var(--accent-soft); }
            .cand-row[active] {
                border-color: var(--accent-color);
                background: var(--accent-soft);
            }
            .cand-row[disabled] { opacity: 0.6; cursor: default; }
            .cand-row input[type="checkbox"] { flex: none; width: auto; margin: 0; cursor: pointer; }
            .select-bar {
                @apply --horizontal;
                align-items: center;
                justify-content: space-between;
                gap: 8px;
                font-size: 12px;
                color: var(--muted-color);
            }
            .cand-body { @apply --vertical; @apply --flex; min-width: 0; gap: 2px; }
            .cand-title { font-weight: 600; font-size: 12.5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
            .cand-sub { font-size: 11.5px; color: var(--muted-color); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
            .badge {
                padding: 2px 7px;
                border-radius: 999px;
                font-size: 11px;
                background: var(--subtle-background);
                color: var(--muted-color);
                white-space: nowrap;
            }
            .badge.ok { background: var(--success-soft); color: var(--success-color); }
            .check-row { @apply --horizontal; align-items: center; gap: 7px; font-size: 12.5px; cursor: pointer; user-select: none; }
            .check-row input { width: auto; flex: none; }
            .hint { font-size: 12px; color: var(--muted-color); line-height: 1.4; }
            .err-box {
                font-size: 12px;
                color: var(--error-color);
                background: color-mix(in oklch, var(--error-color) 8%, transparent);
                border-radius: 7px;
                padding: 7px 10px;
            }
            .preview-box {
                @apply --vertical;
                gap: 5px;
                padding: 8px 10px;
                border-radius: 8px;
                border: 1px solid var(--subtle-border, var(--border-color));
                background: var(--subtle-background);
                font-size: 12px;
            }
            .btn-mini {
                padding: 4px 10px;
                border-radius: 6px;
                border: 1px solid var(--subtle-border, var(--border-color));
                background: transparent;
                color: inherit;
                font: inherit;
                font-size: 12px;
                cursor: pointer;
                white-space: nowrap;
            }
            .btn-mini:hover:not(:disabled) { border-color: var(--accent-color); color: var(--accent-color); }
            .btn-mini:disabled { opacity: 0.55; cursor: default; }
        </style>

        <div class="wiz-head" ~if="step !== 'mode' || stepHistory.length > 0">
            <button ~if="stepHistory.length > 0" type="button" class="back-btn" @tap="goBack()">
                <oda-icon icon="icons:arrow-back" icon-size="14"></oda-icon>
                <span>Назад</span>
            </button>
            <span flex>{{wizardSubtitle}}</span>
        </div>

        <!-- ШАГ 1: ВЫБОР СПОСОБА СОЗДАНИЯ -->
        <div ~if="step === 'mode'" class="wiz-cards">
            <button ~for="availableModes" type="button" class="wiz-card" @tap="pickMode($for.item.id)">
                <oda-icon :icon="$for.item.icon" icon-size="22" style="color: var(--accent-color);"></oda-icon>
                <div class="wiz-card-body">
                    <div class="wiz-card-title">{{$for.item.label}}</div>
                    <div class="wiz-card-desc">{{$for.item.desc}}</div>
                </div>
                <oda-icon icon="icons:chevron-right" icon-size="18" style="opacity:0.5;"></oda-icon>
            </button>
        </div>

        <!-- ШАГ 2: ВЫБОР ДОПУСТИМОГО ТИПА -->
        <div ~if="step === 'type'" class="wiz-cards">
            <button ~for="eligibleSpecs" type="button" class="wiz-card" @tap="pickSpec($for.item)">
                <oda-icon :icon="$for.item.icon || 'odant:class'" :fill="$for.item.color || ''" icon-size="22"></oda-icon>
                <div class="wiz-card-body">
                    <div class="wiz-card-title">{{$for.item.label}}</div>
                    <div class="wiz-card-desc">{{$for.item.type}}</div>
                </div>
                <oda-icon icon="icons:chevron-right" icon-size="18" style="opacity:0.5;"></oda-icon>
            </button>
        </div>

        <!-- ШАГ 3: ПАРАМЕТРЫ СОЗДАНИЯ -->
        <div ~if="step === 'details'" class="section">
            <!-- Режим 1: С нуля -->
            <div ~if="mode === 'new'" class="section">
                <div ~if="createKind === 'user'" class="section">
                    <div class="grid-2">
                        <fieldset>
                            <legend>Email</legend>
                            <input type="email" :value="userEmail" placeholder="user@example.com" @input="_onUserEmailInput($event)" @keydown.stop>
                        </fieldset>
                        <fieldset>
                            <legend>Телефон</legend>
                            <input type="tel" :value="userPhone" placeholder="+79991112233" @input="_onUserPhoneInput($event)" @keydown.stop>
                        </fieldset>
                    </div>
                    <div class="hint" ~if="computedUserUid">UID учётной записи: <code>{{computedUserUid}}</code></div>
                    <label class="check-row">
                        <input type="checkbox" :checked="userCreateInvite" @change="userCreateInvite = $event.target.checked">
                        <span>Сформировать одноразовую ссылку-приглашение</span>
                    </label>
                    <label class="check-row" ~if="userCreateInvite">
                        <input type="checkbox" :checked="userSendInvite" @change="userSendInvite = $event.target.checked">
                        <span>Отправить приглашение по email / SMS</span>
                    </label>
                </div>

                <div ~if="createKind === 'node'" class="section">
                    <fieldset>
                        <legend>URL внешнего сервера WORK *</legend>
                        <input type="url" :value="nodeOrigin" placeholder="https://partner.example.org" @input="_onNodeOriginInput($event)" @keydown.stop>
                        <button type="button" class="btn-mini" :disabled="nodeBusy || !nodeOrigin.trim()" @tap="previewNodeUrl()">
                            {{nodeBusy ? 'Запрос…' : 'Проверить'}}
                        </button>
                    </fieldset>
                    <fieldset>
                        <legend>Название узла</legend>
                        <input type="text" :value="nodeLabel" placeholder="Определится с сервера или введите своё" @input="nodeLabel = $event.target.value" @keydown.stop>
                    </fieldset>
                    <div class="preview-box" ~if="nodePreviewCard">
                        <div><b>Сервер:</b> {{nodePreviewCard.label || nodePreviewCard.origin}}</div>
                        <div class="hint">Отпечаток (fingerprint): <code>{{nodePreviewCard.fingerprint || '—'}}</code></div>
                    </div>
                </div>

                <div ~if="createKind !== 'user' && createKind !== 'node'" class="section">
                    <fieldset :invalid="_dirty && !cleanName">
                        <legend>Имя *</legend>
                        <input id="nameInput" type="text" :value="name" :placeholder="'Введите имя (' + (selectedSpec?.createLabel || 'элемента') + ')'"
                            @input="_onNameInput($event)" @keydown.stop>
                    </fieldset>
                    <fieldset ~if="selectedSpec?.requireHuman">
                        <legend>Ответственный (USER) *</legend>
                        <select :value="selectedHumanUser" @change="selectedHumanUser = $event.target.value">
                            <option value="">— Выберите человека —</option>
                            <option ~for="allUsers" :value="$for.item.id">{{$for.item.label}}</option>
                        </select>
                    </fieldset>
                </div>
            </div>

            <!-- Режим 2: Наследование / Реестр -->
            <div ~if="mode === 'second'" class="section">
                <div ~if="marketplaceRegistryAvailable && activeRegistry !== 'marketplace'" class="section">
                    <button type="button" class="back-btn" @tap="openMarketplaceRegistry()">
                        <oda-icon icon="carbon:store" icon-size="15"></oda-icon>
                        <span>Нет нужного плагина? Открыть Маркетплейс WORK</span>
                    </button>
                </div>
                <div ~if="activeRegistry === 'marketplace'" class="section">
                    <fieldset>
                        <legend>Поиск в маркетплейсе</legend>
                        <input type="text" :value="searchQuery" placeholder="Название, категория или описание…" @input="searchQuery = $event.target.value" @keydown.stop>
                    </fieldset>
                    <div class="hint" ~if="registryLoading"><oda-icon icon="spinners:3-dots-bounce" icon-size="16"></oda-icon> Загрузка каталога…</div>
                    <div class="err-box" ~if="registryError">{{registryError}}</div>
                    <div class="list-scroll" ~if="!registryLoading && filteredMarketplaceItems.length">
                        <div class="cand-row" ~for="filteredMarketplaceItems" :active="selectedRegistryItem?.moduleId === $for.item.moduleId" @tap="selectedRegistryItem = $for.item">
                            <oda-icon :icon="$for.item.icon || 'odant:module'" icon-size="18"></oda-icon>
                            <div class="cand-body">
                                <div class="cand-title">{{$for.item.label || $for.item.moduleId}}</div>
                                <div class="cand-sub">{{$for.item.description || $for.item.category || ''}}</div>
                            </div>
                            <span class="badge ok" ~if="$for.item.installed">Установлен</span>
                            <span class="badge" ~if="!$for.item.installed">{{$for.item.price > 0 ? ($for.item.price + ' ₽') : 'Бесплатно'}}</span>
                        </div>
                    </div>
                </div>

                <div ~if="activeRegistry === 'network'" class="section">
                    <fieldset>
                        <legend>Поиск в реестре серверов</legend>
                        <input type="text" :value="searchQuery" placeholder="Название, адрес или ID сервера…" @input="searchQuery = $event.target.value" @keydown.stop>
                    </fieldset>
                    <div class="hint" ~if="registryLoading"><oda-icon icon="spinners:3-dots-bounce" icon-size="16"></oda-icon> Поиск серверов…</div>
                    <div class="err-box" ~if="registryError">{{registryError}}</div>
                    <div class="list-scroll" ~if="!registryLoading && filteredNetworkServers.length">
                        <div class="cand-row" ~for="filteredNetworkServers" :active="selectedNetworkServer?.origin === $for.item.origin" @tap="selectedNetworkServer = $for.item">
                            <oda-icon icon="carbon:network-3" icon-size="18"></oda-icon>
                            <div class="cand-body">
                                <div class="cand-title">{{$for.item.label || $for.item.origin}}</div>
                                <div class="cand-sub">{{$for.item.origin}}</div>
                            </div>
                        </div>
                    </div>
                </div>

                <div ~if="!activeRegistry" class="section">
                    <fieldset ~if="!candidatesLoading && (inheritCandidates.length > 0 || searchQuery)">
                        <legend>Поиск</legend>
                        <input type="text" :value="searchQuery" placeholder="Фильтр по названию, типу или пути…" @input="searchQuery = $event.target.value" @keydown.stop>
                    </fieldset>
                    <div class="hint" ~if="candidatesLoading"><oda-icon icon="spinners:3-dots-bounce" icon-size="16"></oda-icon> Загрузка списка…</div>
                    <div class="err-box" ~if="candidatesRemoteError">{{candidatesRemoteError}}</div>
                    <div class="hint" ~if="!candidatesLoading && !filteredInheritGroups.length">{{candidatesEmptyHint}}</div>
                    <div class="select-bar" ~if="!candidatesLoading && selectableCandidates.length > 1">
                        <label class="check-row">
                            <input type="checkbox" :checked="allSelectableChecked" @change="toggleAllCandidates()">
                            <span>Выбрать все ({{selectableCandidates.length}})</span>
                        </label>
                        <span>Выбрано: {{selectedCandidates.length}}</span>
                    </div>
                    <div class="list-scroll" ~if="!candidatesLoading && filteredInheritGroups.length">
                        <div class="group-block" ~for="filteredInheritGroups">
                            <div class="group-head" ~if="filteredInheritGroups.length > 1">
                                <oda-icon :icon="$for.item.icon || 'odant:class'" :fill="$for.item.color || ''" icon-size="15"></oda-icon>
                                <span>{{$for.item.label}}</span>
                                <span class="group-cnt">{{$for.item.candidates.length}}</span>
                            </div>
                            <div class="cand-row" ~for="$for.item.candidates" :active="isCandidateSelected($for.$for.item)" :disabled="Boolean($for.$for.item.installed)" @tap="toggleCandidate($for.$for.item)">
                                <input type="checkbox" :checked="isCandidateSelected($for.$for.item)" :disabled="Boolean($for.$for.item.installed)" @tap.stop="toggleCandidate($for.$for.item)">
                                <item-node compact :interactive="false" :$item="$for.$for.item.item || $for.$for.item" :icon-size="20" :subtitle="$for.$for.item.description || $for.$for.item.path" flex style="min-width:0;"></item-node>
                                <span class="badge ok" ~if="$for.$for.item.installed">Подключён</span>
                            </div>
                        </div>
                    </div>
                    <fieldset ~if="!candidatesLoading && selectedCandidates.length === 1">
                        <legend>Имя (можно оставить исходное)</legend>
                        <input type="text" :value="name" :placeholder="selectedCandidates[0]?.id || selectedCandidates[0]?.label || ''" @input="_onNameInput($event)" @keydown.stop>
                    </fieldset>
                </div>
            </div>

            <!-- Режим 3: Из файла (.тип), можно выбрать несколько архивов -->
            <div ~if="mode === 'zip'" class="section">
                <fieldset class="box">
                    <legend>Файлы архивов ({{archiveAccept}})</legend>
                    <input type="file" :accept="archiveAccept" multiple @change="_onArchivePicked($event)">
                    <div class="hint">Можно выбрать один или несколько архивов совместимых типов для текущего узла.</div>
                </fieldset>
                <div class="hint" ~if="archiveInspecting"><oda-icon icon="spinners:3-dots-bounce" icon-size="16"></oda-icon> Проверка архивов…</div>
                <div class="preview-box" ~if="archiveItems.length">
                    <div ~for="archiveItems" style="display:flex;flex-direction:column;gap:3px;padding:4px 0;border-bottom:1px solid var(--subtle-border, var(--border-color))">
                        <div><b>Тип в архиве:</b> {{$for.item.preview?.type || '—'}} · <b>{{$for.item.preview?.label || $for.item.preview?.id || $for.item.file?.name || ''}}</b></div>
                        <div class="hint">Файл: {{$for.item.file?.name}}</div>
                        <div class="hint" ~if="$for.item.preview">Файлов: {{$for.item.preview.filesCount}}{{$for.item.preview.hasData ? ' · данные' : ''}}{{$for.item.preview.hasSecrets ? ' · секреты' : ''}}</div>
                        <div class="err-box" ~if="$for.item.error">{{$for.item.error}}</div>
                        <div class="err-box" ~if="$for.item.preview && !$for.item.preview.compatibleForCreate">
                            В текущем узле тип {{$for.item.preview.type}} создать нельзя.
                        </div>
                    </div>
                    <div class="hint" ~if="isMultiArchive">Имена создаваемых узлов берутся из манифестов архивов (id).</div>
                </div>
                <fieldset ~if="archivePreview && !isMultiArchive" :invalid="_dirty && !cleanName">
                    <legend>Имя создаваемого узла *</legend>
                    <input type="text" :value="name" @input="_onNameInput($event)" @keydown.stop>
                </fieldset>
                <label class="check-row" ~if="archiveHasSecrets">
                    <input type="checkbox" :checked="archiveApplySecrets" @change="archiveApplySecrets = $event.target.checked">
                    <span>Импортировать секреты (#system)</span>
                </label>
                <fieldset ~if="archiveHasSecrets && archiveApplySecrets">
                    <legend>Пароль от секретов архива *</legend>
                    <input type="password" :value="archiveSecretPassword" placeholder="Пароль шифрования" @input="archiveSecretPassword = $event.target.value" @keydown.stop>
                </fieldset>
            </div>
        </div>

        <div class="err-box" ~if="submitError">{{submitError}}</div>
        <div class="hint" ~if="submitting">
            <oda-icon icon="spinners:3-dots-bounce" icon-size="16"></oda-icon>
            {{ mode === 'zip' ? 'Загрузка архива и создание узла…' : 'Создание…' }}
        </div>
    `,

    $item: null,
    $target: null,
    specs: [],
    allUsers: [],
    selectedHumanUser: '',
    step: 'mode',
    stepHistory: [],
    mode: 'new',
    selectedSpec: null,

    createType: '',
    createContainer: '',
    createKind: '',
    createLabel: '',
    createTypeLabel: '',
    createRegistry: '',
    createInheritable: true,
    typeIcon: 'icons:add',

    name: '',
    customLabel: '',
    searchQuery: '',
    _dirty: false,
    submitError: '',
    submitting: false,

    userEmail: '',
    userPhone: '',
    userCreateInvite: true,
    userSendInvite: false,
    computedUserUid: '',

    nodeOrigin: '',
    nodeLabel: '',
    nodeBusy: false,
    nodePreviewCard: null,

    candidatesLoading: false,
    inheritGroups: [],
    inheritCandidates: [],
    selectedCandidates: [],
    candidatesRemoteError: '',
    candidatesAllInstalled: false,
    activeRegistry: '',
    marketplaceRegistryAvailable: false,

    registryLoading: false,
    registryError: '',
    marketplaceItems: [],
    selectedRegistryItem: null,
    networkServers: [],
    selectedNetworkServer: null,

    archiveItems: [],
    archiveInspecting: false,
    archiveApplySecrets: false,
    archiveSecretPassword: '',

    get archiveAccept() {
        const list = (this.specs || []).map(s => s?.type).filter(Boolean);
        return list.length ? list.map(t => '.' + t).join(',') : '.zip';
    },
    get isMultiArchive() {
        return (this.archiveItems || []).length > 1;
    },
    get archivePreview() {
        const items = this.archiveItems || [];
        return items.length === 1 ? (items[0]?.preview || null) : null;
    },
    get archiveHasSecrets() {
        return (this.archiveItems || []).some(it => Boolean(it?.preview?.hasSecrets));
    },
    get eligibleSpecs() {
        const all = Array.isArray(this.specs) ? this.specs : [];
        if (this.mode === 'second')
            return all.filter(s => s.createInheritable !== false || Boolean(s.createRegistry));
        if (this.mode === 'new')
            return all.filter(s => s.createFromScratch !== false);
        return all;
    },
    get availableModes() {
        const modes = [];
        const all = Array.isArray(this.specs) ? this.specs : [];
        if (all.some(s => s.createFromScratch !== false))
            modes.push({ id: 'new', label: 'С нуля', desc: 'Создать новый пустой элемент', icon: 'icons:add' });
        if (all.some(s => s.createInheritable !== false || Boolean(s.createRegistry)))
            modes.push({ id: 'second', label: 'Наследованием / из реестра', desc: 'Унаследовать существующий или подключить из реестра', icon: 'carbon:branch' });
        if (all.length)
            modes.push({ id: 'zip', label: 'Из файла', desc: `Загрузить готовый архив (${this.archiveAccept})`, icon: 'carbon:upload' });
        return modes;
    },
    get wizardSubtitle() {
        if (this.step === 'mode')
            return 'Шаг 1: выберите способ создания';
        if (this.step === 'type')
            return 'Выберите тип создаваемого элемента';
        const mLbl = (this.availableModes.find(m => m.id === this.mode)?.label) || '';
        const tLbl = this.selectedSpec?.label || '';
        return tLbl ? `${mLbl} · ${tLbl}` : mLbl;
    },
    get cleanName() { return sanitizeName(this.name); },
    /** Кнопка OK диалога заблокирована, пока идёт отправка (загрузка архива/создание). */
    get enable() { return !this.submitting; },
    get selectableCandidates() { return (this.filteredCandidates || []).filter(c => !c.installed); },
    get allSelectableChecked() {
        const list = this.selectableCandidates;
        return list.length > 0 && list.every(c => this.isCandidateSelected(c));
    },
    get candidatesEmptyHint() {
        if (String(this.searchQuery || '').trim())
            return 'По заданному фильтру ничего не найдено.';
        return this.candidatesAllInstalled ? 'Все доступные элементы уже установлены.' : 'Нет доступных элементов для наследования.';
    },
    get filteredInheritGroups() {
        const q = String(this.searchQuery || '').trim().toLowerCase();
        const groups = Array.isArray(this.inheritGroups) ? this.inheritGroups : [];
        const out = [];
        for (const g of groups) {
            const raw = Array.isArray(g?.candidates) ? g.candidates : [];
            const cands = !q
                ? raw
                : raw.filter(c =>
                    String(c.label || '').toLowerCase().includes(q)
                    || String(c.id || '').toLowerCase().includes(q)
                    || String(c.description || '').toLowerCase().includes(q)
                    || String(c.path || '').toLowerCase().includes(q)
                    || String(c.category || '').toLowerCase().includes(q)
                    || String(g.label || '').toLowerCase().includes(q)
                );
            if (cands.length)
                out.push({ ...g, candidates: cands });
        }
        return out;
    },
    get filteredCandidates() {
        return this.filteredInheritGroups.flatMap(g => g.candidates || []);
    },
    get filteredMarketplaceItems() {
        const q = String(this.searchQuery || '').trim().toLowerCase();
        if (!q) return this.marketplaceItems || [];
        return (this.marketplaceItems || []).filter(m =>
            String(m.label || '').toLowerCase().includes(q)
            || String(m.moduleId || '').toLowerCase().includes(q)
            || String(m.description || '').toLowerCase().includes(q)
        );
    },
    get filteredNetworkServers() {
        const q = String(this.searchQuery || '').trim().toLowerCase();
        if (!q) return this.networkServers || [];
        return (this.networkServers || []).filter(s =>
            String(s.label || '').toLowerCase().includes(q)
            || String(s.origin || '').toLowerCase().includes(q)
        );
    },

    attached() {
        if (this.step !== 'mode')
            return;
        const modes = this.availableModes;
        if (modes.length === 1) {
            this.pickMode(modes[0].id, { pushHistory: false });
        }
        else {
            this.step = 'mode';
            this.stepHistory = [];
        }
    },

    goBack() {
        const prev = this.stepHistory.pop();
        this.stepHistory = [...this.stepHistory];
        this.submitError = '';
        if (prev)
            this.step = prev;
    },

    async pickMode(modeId, { pushHistory = true } = {}) {
        this.submitError = '';
        if (pushHistory && this.step !== 'mode')
            this.stepHistory = [...this.stepHistory, this.step];
        else if (pushHistory && this.availableModes.length > 1)
            this.stepHistory = ['mode'];
        this.mode = modeId;

        if (modeId === 'zip') {
            this.$target = this.$item;
            this.selectedSpec = (this.specs || []).length === 1 ? this.specs[0] : null;
            this.step = 'details';
            return;
        }

        if (modeId === 'second') {
            this.selectedSpec = null;
            this.selectedCandidates = [];
            this.searchQuery = '';
            this.name = '';
            this.customLabel = '';
            this.$target = this.$item;
            this.step = 'details';
            await this.loadAllInheritCandidates();
            return;
        }

        const list = this.eligibleSpecs;
        if (list.length === 1) {
            await this.pickSpec(list[0], { pushHistory: false });
            return;
        }
        this.step = 'type';
    },

    async pickSpec(spec, { pushHistory = true } = {}) {
        if (!spec)
            return;
        this.submitError = '';
        if (pushHistory)
            this.stepHistory = [...this.stepHistory, 'type'];
        this.selectedSpec = spec;
        this.createType = spec.type || '';
        this.createContainer = spec.container || '';
        this.createKind = spec.createKind || '';
        this.createLabel = spec.createLabel || spec.label || spec.type;
        this.createTypeLabel = spec.label || spec.type;
        this.createRegistry = spec.createRegistry || '';
        this.createInheritable = spec.createInheritable !== false;
        this.typeIcon = spec.icon || 'icons:add';
        this.$target = await resolveTargetForCreate(this.$item, this.createContainer);
        this.step = 'details';

        if (spec.requireHuman && !this.allUsers.length && this.$item?.fetch) {
            const st = await this.$item.fetch('staff_tree').catch(() => null);
            this.allUsers = Array.isArray(st?.allUsers) ? st.allUsers : [];
            if (!this.selectedHumanUser && this.allUsers.length) {
                const me = globalThis.WORK?.USER?.id;
                this.selectedHumanUser = (me && this.allUsers.some(u => u.id === me)) ? me : this.allUsers[0].id;
            }
        }
        if (this.mode === 'second') {
            await this.loadInheritCandidates();
            if (this.activeRegistry === 'marketplace' && !this.marketplaceItems.length)
                this.loadMarketplaceRegistry();
            else if (this.activeRegistry === 'network' && !this.networkServers.length)
                this.loadNetworkRegistry();
        }
        else {
            this.async(() => this.$('#nameInput')?.focus?.(), 60);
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
        return Boolean(cand?.path && (this.selectedCandidates || []).some(c => c.path === cand.path));
    },
    toggleCandidate(cand) {
        if (!cand?.path || cand.installed)
            return;
        const cur = Array.isArray(this.selectedCandidates) ? this.selectedCandidates : [];
        const next = cur.some(c => c.path === cand.path)
            ? cur.filter(c => c.path !== cand.path)
            : [...cur, cand];
        this.selectedCandidates = next;
        if (next.length === 1) {
            this.name = sanitizeName(next[0].id || next[0].label || '');
            this.customLabel = next[0].label || '';
        }
        else {
            this.name = '';
            this.customLabel = '';
        }
    },
    toggleAllCandidates() {
        const selectable = this.selectableCandidates;
        if (!selectable.length) return;
        const cur = Array.isArray(this.selectedCandidates) ? this.selectedCandidates : [];
        if (this.allSelectableChecked) {
            const drop = new Set(selectable.map(c => c.path));
            this.selectedCandidates = cur.filter(c => !drop.has(c.path));
        }
        else {
            const seen = new Set(cur.map(c => c.path));
            this.selectedCandidates = [...cur, ...selectable.filter(c => !seen.has(c.path))];
        }
        if (this.selectedCandidates.length === 1) {
            this.name = sanitizeName(this.selectedCandidates[0].id || this.selectedCandidates[0].label || '');
            this.customLabel = this.selectedCandidates[0].label || '';
        }
        else {
            this.name = '';
            this.customLabel = '';
        }
    },
    async previewNodeUrl() {
        this.submitError = '';
        this.nodePreviewCard = null;
        const origin = String(this.nodeOrigin || '').trim();
        if (!origin) return;
        this.nodeBusy = true;
        try {
            const target = this.$target || this.$item;
            const res = await target.fetch('node_add', {}, { origin });
            if (res?.error) throw new Error(res.error);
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
    async openMarketplaceRegistry() {
        this.activeRegistry = 'marketplace';
        this.searchQuery = '';
        this.selectedRegistryItem = null;
        await this.loadMarketplaceRegistry();
    },
    async loadMarketplaceRegistry() {
        this.registryLoading = true;
        this.registryError = '';
        try {
            const target = this.$target || this.$item;
            const [catRes, instRes] = await Promise.all([
                target.fetch('marketplace_catalog', {}).catch(e => ({ error: e?.message || String(e) })),
                target.fetch('marketplace_installed', {}).catch(() => ({ items: [] })),
            ]);
            if (catRes?.error) throw new Error(catRes.error);
            const installedMap = new Map((instRes?.items || []).filter(i => i?.moduleId).map(i => [i.moduleId, i]));
            const rawList = Array.isArray(catRes?.items) ? catRes.items : (Array.isArray(catRes?.modules) ? catRes.modules : []);
            this.marketplaceItems = rawList.map(m => ({
                ...m,
                moduleId: m.moduleId || m.id,
                installed: installedMap.has(m.moduleId || m.id),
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
            if (res?.error) throw new Error(res.error);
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
    async _onArchivePicked(e) {
        this.archiveItems = [];
        this.archiveInspecting = false;
        const files = Array.from(e?.target?.files || []);
        if (!files.length) return;
        const target = this.$target || this.$item;
        const targetUrl = encodeURI(target?.short || target?.path || '/');
        const inspectOne = async (file) => {
            try {
                const fd = new FormData();
                fd.append('file', file, file.name);
                const resp = await fetch(`${targetUrl}?inspect_archive`, { method: 'POST', credentials: 'include', body: fd });
                // Успех — JSON, ошибка сервера — text/plain: читаем текст и пробуем разобрать JSON.
                const rawText = await resp.text();
                let res = null;
                try { res = JSON.parse(rawText); } catch { /* тело ошибки — обычный текст */ }
                if (!resp.ok || res?.error || !res)
                    throw new Error(res?.error || rawText.trim() || `Ошибка чтения архива (${resp.status})`);
                return { file, preview: res, error: '' };
            }
            catch (err) {
                return { file, preview: null, error: String(err?.message || err) };
            }
        };
        this.archiveInspecting = true;
        try {
            const items = await Promise.all(files.map(inspectOne));
            this.archiveItems = items;
            const single = items.length === 1 ? items[0] : null;
            if (single?.preview) {
                const res = single.preview;
                if (res.id) {
                    this._dirty = true;
                    this.name = res.id;
                }
                if (res.label)
                    this.customLabel = res.label;
                if (res.type) {
                    const matchedSpec = (this.specs || []).find(s => s.type === res.type);
                    if (matchedSpec?.container)
                        this.$target = await resolveTargetForCreate(this.$item, matchedSpec.container);
                }
            }
            else if (items.length > 1) {
                this.name = '';
                this.customLabel = '';
            }
        }
        finally {
            this.archiveInspecting = false;
        }
    },
    async loadAllInheritCandidates() {
        if (!this.$item) return;
        this.candidatesLoading = true;
        this.candidatesRemoteError = '';
        this.activeRegistry = '';
        try {
            const res = await this.$item.fetch('create_inherit_candidates', {});
            const rawGroups = Array.isArray(res?.groups) ? res.groups : [];

            // Если это корневой реестровый контейнер (например /PLUGINS -> marketplace, /NODES -> network)
            const firstGroupHasCandidates = Array.isArray(rawGroups[0]?.candidates) && rawGroups[0].candidates.length > 0;
            const regGroup = rawGroups.length === 1 && rawGroups[0]?.registry && !firstGroupHasCandidates ? rawGroups[0] : null;
            if (regGroup) {
                this.selectedSpec = (this.specs || []).find(s => s.type === regGroup.type) || null;
                this.createType = regGroup.type || '';
                this.createContainer = regGroup.container || '';
                this.$target = await resolveTargetForCreate(this.$item, this.createContainer);
                this.activeRegistry = String(regGroup.registry || '').trim();
                this.inheritGroups = [];
                this.inheritCandidates = [];
                this.candidatesAllInstalled = false;
                if (this.activeRegistry === 'marketplace' && !this.marketplaceItems.length)
                    this.loadMarketplaceRegistry();
                else if (this.activeRegistry === 'network' && !this.networkServers.length)
                    this.loadNetworkRegistry();
                return;
            }

            const nonEmpty = rawGroups.filter(g => Array.isArray(g?.candidates) && g.candidates.length > 0);
            const allCands = nonEmpty.flatMap(g => g.candidates);
            const remoteErr = rawGroups.map(g => g?.remoteError).filter(Boolean).join('; ');
            this.inheritGroups = nonEmpty;
            this.inheritCandidates = allCands;
            this.candidatesRemoteError = remoteErr;
            this.candidatesAllInstalled = Boolean(res?.allInstalled);
            this.candidatesRefreshable = rawGroups.some(g => Boolean(g?.refreshable));
            this.marketplaceRegistryAvailable = rawGroups.some(g => String(g?.registry || '') === 'marketplace');

            if (allCands.length && typeof WORK?.get_item === 'function') {
                Promise.all(allCands.map(async (c) => {
                    if (!c?.path || c.item)
                        return;
                    try {
                        const it = await WORK.get_item(c.path);
                        c.item = Array.isArray(it) ? it.at(-1) : it;
                    }
                    catch { /* ignore */ }
                })).then(() => {
                    this.inheritGroups = nonEmpty.map(g => ({ ...g, candidates: [...g.candidates] }));
                    this.inheritCandidates = [...allCands];
                });
            }
        }
        catch (err) {
            this.inheritGroups = [];
            this.inheritCandidates = [];
            this.candidatesRemoteError = String(err?.message || err);
        }
        finally {
            this.candidatesLoading = false;
        }
    },
    async loadInheritCandidates() {
        if (!this.$item || !this.createType) return;
        this.candidatesLoading = true;
        this.candidatesRemoteError = '';
        try {
            const res = await this.$item.fetch('create_inherit_candidates', { type: this.createType });
            const rawCands = Array.isArray(res?.candidates) ? res.candidates : [];
            const group = rawCands.length ? [{
                type: this.createType,
                container: this.createContainer || '',
                label: this.createTypeLabel || this.createType,
                icon: this.typeIcon || 'odant:class',
                candidates: rawCands.map(c => ({ ...c, _type: this.createType, _container: this.createContainer || '' })),
            }] : [];
            this.inheritGroups = group;
            this.inheritCandidates = rawCands;
            this.candidatesRemoteError = String(res?.remoteError || '').trim();
            this.candidatesAllInstalled = Boolean(res?.allInstalled);
            const reg = String(res?.registry || '').trim();
            this.marketplaceRegistryAvailable = reg === 'marketplace';
            this.activeRegistry = (reg && !rawCands.length) ? reg : '';
            if (rawCands.length && typeof WORK?.get_item === 'function') {
                Promise.all(rawCands.map(async (c) => {
                    if (!c?.path || c.item)
                        return;
                    try {
                        const it = await WORK.get_item(c.path);
                        c.item = Array.isArray(it) ? it.at(-1) : it;
                    }
                    catch { /* ignore */ }
                })).then(() => {
                    this.inheritGroups = group.map(g => ({ ...g, candidates: [...g.candidates] }));
                    this.inheritCandidates = [...rawCands];
                });
            }
        }
        catch (err) {
            this.inheritGroups = [];
            this.inheritCandidates = [];
            this.candidatesRemoteError = String(err?.message || err);
            this.activeRegistry = this.createRegistry || '';
        }
        finally {
            this.candidatesLoading = false;
        }
    },

    async submit() {
        this.submitError = '';
        if (this.step !== 'details')
            throw new Error('Завершите выбор шагов мастера создания');

        const target = this.$target || this.$item;
        const targetBase = (!target?.path || target.path === '/') ? '' : String(target.path).replace(/\/+$/, '');
        const joinTarget = (id) => `${targetBase}/${id}`;

        if (this.mode === 'zip') {
            const items = Array.isArray(this.archiveItems) ? this.archiveItems : [];
            if (!items.length)
                throw new Error(`Выберите файл архива (${this.archiveAccept})`);
            const single = items.length === 1;
            const seenNames = new Set();
            const targetByContainer = new Map();
            const resolveArchiveTarget = async (container) => {
                if (!container)
                    return this.$target || this.$item;
                if (!targetByContainer.has(container))
                    targetByContainer.set(container, await resolveTargetForCreate(this.$item, container));
                return targetByContainer.get(container);
            };
            const plan = [];
            for (const item of items) {
                const preview = item?.preview;
                if (item?.error || !preview)
                    throw new Error(item?.error || `Не удалось прочитать архив ${item?.file?.name || ''}`);
                if (!preview.compatibleForCreate)
                    throw new Error(`Тип в архиве (${preview.type}) нельзя создать в этом узле (${item.file?.name || preview.id || ''})`);
                const rawName = single ? this.cleanName : sanitizeName(preview.id || '');
                if (!rawName)
                    throw new Error(single ? EMPTY_NAME_ERROR : `В архиве ${item.file?.name || ''} не указано имя узла`);
                const nameKey = rawName.toLowerCase();
                if (seenNames.has(nameKey))
                    throw new Error(`Архивы содержат одинаковое имя узла: ${rawName}`);
                seenNames.add(nameKey);
                if (preview.hasSecrets && this.archiveApplySecrets && !this.archiveSecretPassword)
                    throw new Error(`Укажите пароль от секретов архива (${item.file?.name || rawName})`);
                const matchedSpec = (this.specs || []).find(s => s.type === preview.type);
                const itemTarget = await resolveArchiveTarget(matchedSpec?.container || '');
                plan.push({ item, preview, rawName, itemTarget });
            }
            const results = [];
            const createdPaths = [];
            const touchedTargets = new Set();
            let parentPath = target?.path || '/';
            try {
                for (const { item, rawName, itemTarget } of plan) {
                    const targetUrl = encodeURI(itemTarget?.short || itemTarget?.path || '/');
                    const qs = new URLSearchParams({
                        name: rawName,
                        applySecrets: String(Boolean(this.archiveApplySecrets)),
                    });
                    if (this.archiveApplySecrets && this.archiveSecretPassword)
                        qs.set('secretPassword', this.archiveSecretPassword);
                    const fd = new FormData();
                    fd.append('file', item.file, item.file.name);
                    const resp = await fetch(`${targetUrl}?create_from_archive&${qs.toString()}`, {
                        method: 'POST',
                        credentials: 'include',
                        body: fd,
                    });
                    const rawText = await resp.text();
                    let res = null;
                    try { res = JSON.parse(rawText); } catch { /* тело ошибки — обычный текст */ }
                    if (!resp.ok || res?.error || !res) {
                        const done = createdPaths.length ? ` Уже создано: ${createdPaths.join(', ')}.` : '';
                        throw new Error(`${res?.error || rawText.trim() || `Ошибка создания из архива (${resp.status})`} (${item.file?.name || rawName})${done}`);
                    }
                    results.push(res);
                    const itemBase = (!itemTarget?.path || itemTarget.path === '/') ? '' : String(itemTarget.path).replace(/\/+$/, '');
                    createdPaths.push(res?.path || `${itemBase}/${rawName}`);
                    touchedTargets.add(itemTarget);
                    parentPath = itemTarget?.path || '/';
                }
            }
            finally {
                for (const t of touchedTargets) {
                    t?.reset?.();
                    resetParentCaches(t?.path || '/');
                }
                this.$item?.reset?.();
            }
            return {
                result: results.length === 1 ? results[0] : results,
                createdPath: createdPaths.length === 1 ? createdPaths[0] : '',
                createdPaths,
                parentPath,
            };
        }

        if (this.mode === 'second') {
            if (this.activeRegistry === 'marketplace') {
                if (!this.selectedRegistryItem?.moduleId)
                    throw new Error('Выберите плагин в реестре');
                const res = await target.fetch('marketplace_buy', {}, { moduleId: this.selectedRegistryItem.moduleId });
                if (res?.error) throw new Error(res.error);
                target?.reset?.();
                const rel = String(res?.relPath || this.selectedRegistryItem.moduleId).replace(/^\/+/, '');
                return { result: res, createdPath: joinTarget(rel), parentPath: target?.path || '/' };
            }
            if (this.activeRegistry === 'network') {
                if (!this.selectedNetworkServer?.origin)
                    throw new Error('Выберите сервер из реестра');
                const srv = this.selectedNetworkServer;
                const pre = await target.fetch('node_add', {}, { origin: srv.origin });
                if (pre?.error) throw new Error(pre.error);
                if (pre?.card?.fingerprint) {
                    const res = await target.fetch('node_add', {}, {
                        origin: srv.origin,
                        fingerprint: pre.card.fingerprint,
                        label: srv.label || pre.card.label || '',
                    });
                    if (res?.error) throw new Error(res.error);
                    target?.reset?.();
                    return { result: res, createdPath: res?.added || '', parentPath: target?.path || '/' };
                }
                target?.reset?.();
                return { result: pre, createdPath: pre?.added || '', parentPath: target?.path || '/' };
            }
            const picked = (this.selectedCandidates || []).filter(c => c && !c.installed);
            if (!picked.length)
                throw new Error('Выберите хотя бы один элемент');
            const results = [];
            const createdPaths = [];
            const touchedTargets = new Set();
            const defaultHuman = String(this.selectedHumanUser || globalThis.WORK?.USER?.id || globalThis.WORK?.uid || '').trim();
            for (const cand of picked) {
                const candType = cand._type || this.createType;
                const candContainer = cand._container ?? this.createContainer ?? '';
                const candTarget = await resolveTargetForCreate(this.$item, candContainer);
                const candBase = (!candTarget?.path || candTarget.path === '/') ? '' : String(candTarget.path).replace(/\/+$/, '');
                const candId = (picked.length === 1 && this.cleanName)
                    ? this.cleanName
                    : sanitizeName(cand.id || cand.label || '');
                if (!candId || !candType) continue;
                const candLabel = (picked.length === 1 && this.cleanName)
                    ? (this.customLabel || this.name || cand.label || candId)
                    : (cand.label || candId);
                const payload = (cand.createPayload && typeof cand.createPayload === 'object')
                    ? { type: candType, id: candId, label: candLabel, ...cand.createPayload }
                    : {
                        type: candType,
                        id: candId,
                        label: candLabel,
                        ancestor: cand.path,
                        ...(cand._requireHuman && defaultHuman ? { user: defaultHuman } : {}),
                    };
                const res = await this.$item.create(payload);
                results.push(res);
                createdPaths.push(`${candBase}/${candId}`);
                if (candTarget) touchedTargets.add(candTarget);
            }
            for (const t of touchedTargets)
                t?.reset?.();
            this.$item?.reset?.();
            return {
                result: results.length === 1 ? results[0] : results,
                createdPath: createdPaths.length === 1 ? createdPaths[0] : '',
                createdPaths,
                parentPath: target?.path || '/',
            };
        }

        if (this.createKind === 'user') {
            if (!this.userEmail.trim() && !this.userPhone.trim())
                throw new Error('Укажите email или телефон пользователя');
            const res = await target.fetch('create_user', {}, {
                email: this.userEmail.trim(),
                phone: this.userPhone.trim(),
                createInvite: this.userCreateInvite,
                sendInvite: this.userSendInvite,
            });
            if (res?.error) throw new Error(res.error);
            if (res?.invite?.url && navigator.clipboard?.writeText)
                navigator.clipboard.writeText(res.invite.url).catch(() => {});
            target?.reset?.();
            return { result: res, createdPath: res?.path || '', parentPath: target?.path || '/' };
        }

        if (this.createKind === 'node') {
            const origin = String(this.nodeOrigin || '').trim();
            if (!origin) throw new Error('Укажите URL внешнего WORK-сервера');
            let card = this.nodePreviewCard;
            if (!card) {
                const pre = await target.fetch('node_add', {}, { origin });
                if (pre?.error) throw new Error(pre.error);
                card = pre?.card || null;
                if (!card)
                    return { result: pre, createdPath: pre?.added || '', parentPath: target?.path || '/' };
            }
            const res = await target.fetch('node_add', {}, {
                origin,
                fingerprint: card.fingerprint,
                label: String(this.nodeLabel || card.label || '').trim(),
            });
            if (res?.error) throw new Error(res.error);
            target?.reset?.();
            return { result: res, createdPath: res?.added || '', parentPath: target?.path || '/' };
        }

        this._dirty = true;
        if (!this.cleanName)
            throw new Error(EMPTY_NAME_ERROR);
        if (this.selectedSpec?.requireHuman && !String(this.selectedHumanUser || '').trim())
            throw new Error('Выберите ответственного (USER)');

        const res = await this.$item.create({
            type: this.createType,
            id: this.cleanName,
            label: this.customLabel || this.name,
            ...(this.selectedSpec?.requireHuman && this.selectedHumanUser ? { user: this.selectedHumanUser } : {}),
        });
        target?.reset?.();
        this.$item?.reset?.();
        return { result: res, createdPath: joinTarget(this.cleanName), parentPath: target?.path || '/' };
    },
}) : Promise.resolve();

export default {
    icon: 'icons:add',
    label: 'Создать',
    description: 'Создать дочерний элемент',
    order: 10,
    access: 'c',
    roles: ['BOSS', 'USER'],
    async allowUse($context, params) {
        if (!$context || $context.isMetaFolder)
            return false;
        const id = String($context.id || '');
        if (id.startsWith('$') || id.startsWith('#'))
            return false;
        if (typeof $context.create_specs === 'function') {
            const info = await $context.create_specs(params).catch(() => null);
            return Boolean(info?.canCreate && Array.isArray(info?.specs) && info.specs.length > 0);
        }
        return true;
    },
    async execute(opts = {}) {
        const $context = await (this.$context || this.$item?.$context || this.$item);
        if (!$context)
            return;
        const anchor = opts?.anchor ?? this.anchor;
        const skipAutoOpen = Boolean(opts?.skipAutoOpen ?? this.skipAutoOpen);

        const info = typeof $context.fetch === 'function'
            ? await $context.fetch('create_specs').catch(() => null)
            : null;
        const specs = Array.isArray(info?.specs) ? info.specs : [];
        if (!specs.length)
            throw new Error('В текущем узле нет допустимых типов для создания');

        await dialogDefPromise;
        await ODA.waitReg?.('work-create-class-dialog');

        const el = ODA.createElement('work-create-class-dialog', {
            $item: $context,
            $target: $context,
            specs,
        });

        const params = {
            allowClose: true,
            TITLE: { label: `Создать в «${$context.DATA?.label || $context.label || $context.id || 'WORK'}»`, icon: 'icons:add' },
            OK: {
                label: 'Создать',
                icon: 'icons:check',
                infoInvert: true,
                tap: async (dlg) => {
                    if (el.submitting)
                        return;
                    if (el.step !== 'details') {
                        el.submitError = 'Выберите вариант на текущем шаге мастера';
                        return;
                    }
                    el.submitError = '';
                    el.submitting = true;
                    try {
                        const out = await el.submit();
                        const createdPaths = Array.isArray(out?.createdPaths) ? out.createdPaths : (out?.createdPath ? [out.createdPath] : []);
                        if (createdPaths.length && typeof ODA !== 'undefined' && typeof ODA.toast === 'function')
                            ODA.toast(createdPaths.length === 1 ? `Создано: ${createdPaths[0]}` : `Создано узлов: ${createdPaths.length}`, { kind: 'success' });
                        // Закрываем диалог: содержимое закрывает окно через parentElement.close(result) (канон ODA-поповера).
                        if (typeof el.parentElement?.close === 'function')
                            el.parentElement.close(out);
                        else
                            dlg?.close?.(out);
                    }
                    catch (err) {
                        el.submitError = String(err?.message || err);
                    }
                    finally {
                        el.submitting = false;
                    }
                },
            },
            CANCEL: {
                label: 'Отмена',
                icon: 'icons:close',
            },
        };

        let out;
        try {
            out = await WORK.showDialog(el, params, anchor);
        }
        catch (err) {
            if (err instanceof WORK.CancelError)
                return;
            throw err;
        }
        if (!out || typeof out !== 'object')
            return out;

        if (!skipAutoOpen && out.createdPath)
            await openCreatedProperties(out.createdPath, out.parentPath).catch(() => {});
        else if (out.parentPath)
            resetParentCaches(out.parentPath);
        return out.result ?? out;
    },
};
