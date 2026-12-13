/**
 * item-consultant — упрощённый ИИ-чат «Консультант» в левой панели проводника (вместо дерева).
 *
 * Формально каждый диалог — стандартный файл задачи `.task`, который сохраняется в личном
 * кабинете пользователя (`/USERS/<uid>`), попадает в личные логи (`<user>/$user/logs/YYYY-MM-DD/*.logs`)
 * и автоматически отображается в ленте пользователя (`form/chat`).
 *
 * Поддерживает:
 *  - произвольные вопросы пользователя из панели «ИИ» в переключателях;
 *  - автоматический вопрос по контексту текущей открытой формы по кнопке «Консультант» на форме;
 *  - продолжение диалога в том же `.task`, переключение к недавним консультациям из личных логов,
 *    создание нового диалога и переход к полной задаче или ленте пользователя.
 */

let _uiLoaded = null;
let _activityOf = null;
let _parseWorkHref = null;
let _resolveClientLocation = null;
let _dotStateOfTask = null;
let _VoiceController = null;
let _playTaskCompletionClick = null;

function ensureConsultantUI() {
    return _uiLoaded ??= Promise.all([
        import('/$server/$folder/$file/$task/handlers/pages/form/file/$handler/ui/feed.js'),
        import('/$server/$folder/$file/$task/handlers/pages/form/file/$handler/ui/voice-ui.js'),
        import('/$server/$folder/$file/$task/handlers/pages/form/file/$handler/ui/voice.js').then(m => { _VoiceController = m.VoiceController; }),
        import('/$server/$folder/$file/$task/handlers/pages/form/file/$handler/ui/docs.js').then(m => { _activityOf = m.activityOf; }),
        import('/$server/$folder/$file/$task/handlers/pages/form/file/$handler/ui/util.js').then(m => {
            _parseWorkHref = m.parseWorkHref;
            _resolveClientLocation = m.resolveClientLocation;
            _playTaskCompletionClick = m.playTaskCompletionClick;
            _resolveClientLocation?.(0)?.catch?.(() => {});
        }),
        import('/$server/$folder/lib/dot/dot.js'),
        import('/$server/$folder/lib/dot/dot-math.js').then(m => { _dotStateOfTask = m.dotStateOfTask; }),
        import('/$server/$folder/lib/prompt-bar/prompt-bar.js'),
        import('/$server/$folder/lib/ai-empty-state/ai-empty-state.js'),
    ]).catch(e => console.warn('[consultant] load UI:', e));
}

const STATUS_LABELS = {
    idle: { label: 'Готов', icon: 'carbon:checkmark' },
    running: { label: 'Думает…', icon: 'spinners:3-dots-scale' },
    waiting: { label: 'Ждёт ответа', icon: 'carbon:help' },
    needs_review: { label: 'Проверка', icon: 'carbon:warning' },
    stopped: { label: 'Остановлен', icon: 'carbon:pause' },
    error: { label: 'Ошибка', icon: 'carbon:warning' },
    limit: { label: 'Лимит шагов', icon: 'carbon:warning' },
};

const TIER_RANK = Object.freeze({
    onboarding: 0,
    member: 1,
    unitBoss: 2,
    workBoss: 3,
});

export const CONSULTANT_PROMPT_CATEGORIES = Object.freeze([
    { id: 'all', label: 'Все', icon: 'carbon:apps', minTier: 'member' },
    { id: 'accounting', label: 'Учёт и отчёты', icon: 'carbon:data-table', minTier: 'member' },
    { id: 'org', label: 'Оргструктура и права', icon: 'odant:structure', minTier: 'unitBoss' },
    { id: 'docs', label: 'Документы и задачи', icon: 'enterprise:calendar', minTier: 'member' },
    { id: 'system', label: 'Конструктор и ИИ', icon: 'carbon:tools', minTier: 'unitBoss' },
]);

export const CONSULTANT_PROMPTS = Object.freeze([
    // Стартовый онбординг для нового неназначенного пользователя
    {
        id: 'onb-what-is-work',
        category: 'docs',
        minTier: 'onboarding',
        maxTier: 'onboarding',
        scenario: 0,
        icon: 'icons:help-outline',
        label: 'Как устроена система WORK и с чего начать?',
        prompt: 'Объясни простыми словами, как устроена система WORK (проекты, подразделения, роли и личный кабинет) и с чего начать новому пользователю.',
    },
    {
        id: 'onb-my-access',
        category: 'docs',
        minTier: 'onboarding',
        maxTier: 'onboarding',
        scenario: 0,
        icon: 'icons:supervisor-account',
        label: 'Какие у меня сейчас права и почему нет проектов?',
        prompt: 'Объясни, почему у меня пока не видны проекты и отделы, и как руководитель назначает сотрудника в подразделение.',
    },
    {
        id: 'onb-profile',
        category: 'docs',
        minTier: 'onboarding',
        maxTier: 'onboarding',
        scenario: 0,
        icon: 'icons:account-circle',
        label: 'Как заполнить профиль и настроить уведомления?',
        prompt: 'Подскажи, как заполнить личный профиль, аватар, часовой пояс и настроить уведомления в моей учётной записи.',
    },
    // Сценарий 1: Оргструктура и роли ($project, $role, USER, LINKS, DELEGATE)
    {
        id: 'org-overview',
        category: 'org',
        minTier: 'unitBoss',
        scenario: 1,
        icon: 'odant:structure',
        label: 'Какие организации, подразделения и модули доступны в системе?',
        prompt: 'Покажи доступную структуру организаций (/PROJECTS) и их подразделений в системе.',
    },
    {
        id: 'org-audit-access',
        category: 'org',
        minTier: 'unitBoss',
        scenario: 1,
        icon: 'icons:supervisor-account',
        label: 'Аудит назначений USER, ролей и замещений',
        prompt: 'Проведи аудит настроек безопасности по доступным проектам и ролям: кто назначен ответственным (USER), какие дочерние роли ($role) созданы, где есть ссылки на структуры или временные замещения (DELEGATE), где назначены USERS/GUESTS и какие ссылки LINKS им выданы.',
    },
    {
        id: 'org-setup-unit',
        category: 'org',
        minTier: 'unitBoss',
        scenario: 1,
        icon: 'icons:add',
        label: 'Развернуть подразделение и настроить роли',
        prompt: 'Помоги создать новую роль или подпроект, назначить ответственного (USER) и привязать ссылки LINKS на справочники, операции и счета.',
    },
    // Сценарий 2: Справочники, импорт и качество данных
    {
        id: 'cat-summary',
        category: 'accounting',
        minTier: 'member',
        scenario: 2,
        icon: 'carbon:data-table',
        label: 'Сводка по справочникам и операциям учёта',
        prompt: 'Покажи сводку по основным справочникам и последним операциям в учёте.',
    },
    {
        id: 'cat-quality',
        category: 'accounting',
        minTier: 'member',
        scenario: 2,
        icon: 'carbon:checkmark-outline',
        label: 'Проверить справочники на дубликаты и пустые реквизиты',
        prompt: 'Проверь основные справочники организации (Контрагенты, Номенклатура, Сотрудники, Договоры) на дубликаты, пустые обязательные поля и ошибки заполнения.',
    },
    // Сценарий 3: Хозяйственные операции, проведение и сторно
    {
        id: 'op-register',
        category: 'accounting',
        minTier: 'member',
        scenario: 3,
        icon: 'carbon:task-complete',
        label: 'Зарегистрировать и провести хозяйственную операцию',
        prompt: 'Помоги зарегистрировать новую хозяйственную операцию: покажи доступные классы операций в OPERATIONS, их обязательные поля и аналитики.',
    },
    // Сценарий 4: 4-шаговый анализ по счетам (Ведомость -> Обороты -> Анализ -> Проводки)
    {
        id: 'acc-sheet-balance',
        category: 'accounting',
        minTier: 'member',
        scenario: 4,
        icon: 'carbon:report',
        label: 'Оборотно-сальдовая ведомость и проверка баланса',
        prompt: 'Сформируй оборотно-сальдовую ведомость (report kind=sheet) по регистру учёта за активный период, покажи остатки и обороты по счетам и проверь сходимость баланса.',
    },
    {
        id: 'acc-turnovers',
        category: 'accounting',
        minTier: 'member',
        scenario: 4,
        icon: 'carbon:analytics',
        label: 'Анализ оборотов и задолженности по субконто (60, 62, 51, 41)',
        prompt: 'Проанализируй обороты и конечное сальдо по ключевым счетам (51 Расчётные счета, 60 Поставщики, 62 Покупатели, 41 Товары) в разрезе аналитик.',
    },
    // Сценарий 5: Коллаборация, поручения и офисные документы
    {
        id: 'docs-feed-summary',
        category: 'docs',
        minTier: 'member',
        scenario: 5,
        icon: 'icons:question-answer',
        label: 'Сводка событий, сообщений и задач в ленте',
        prompt: 'Сделай сводку последних событий, сообщений, файлов и проведённых операций по ленте за последние дни.',
    },
    {
        id: 'docs-office-export',
        category: 'docs',
        minTier: 'member',
        scenario: 5,
        icon: 'files-color:s-xlsx',
        label: 'Сформировать отчёт в Excel (.xlsx) или Word (.docx)',
        prompt: 'Сформируй управленческий отчёт или выгрузку в таблицу Excel (.xlsx) либо документ Word (.docx) по данным учёта организации.',
    },
    {
        id: 'docs-delegate-task',
        category: 'docs',
        minTier: 'member',
        scenario: 5,
        icon: 'carbon:send-alt',
        label: 'Поставить поручение сотруднику со сроком исполнения',
        prompt: 'Помоги оформить и отправить поручение сотруднику через ленту подразделения с указанием получателя и срока исполнения (deadline).',
    },
    // Сценарий 6 и 7: Конструктор классов, БД, локальный ИИ и федерация
    {
        id: 'sys-builder-guide',
        category: 'system',
        minTier: 'unitBoss',
        scenario: 6,
        icon: 'carbon:tools',
        label: 'Как добавить поле/аналитику в класс и настроить форму объекта?',
        prompt: 'Объясни и покажи на примере текущей конфигурации, как добавить новое поле или аналитику в класс (METADATA.FIELDS / ANALYTICS) и настроить раскладку карточки объекта в 12-колоночной сетке.',
    },
    {
        id: 'sys-local-ai',
        category: 'system',
        minTier: 'workBoss',
        scenario: 7,
        icon: 'carbon:machine-learning-model',
        label: 'Модели ИИ и дообучение на данных организации (/MODELS)',
        prompt: 'Какие модели ИИ сейчас подключены в /MODELS (включая /MODELS/Local и /MODELS/Halogen) и как собрать датасет организации для локального дообучения LoRA / SFT / GRPO?',
    },
    {
        id: 'sys-mcp-skills',
        category: 'system',
        minTier: 'workBoss',
        scenario: 7,
        icon: 'carbon:plug',
        label: 'Прожарка архитектуры (@grill-me), внешние навыки и MCP (/MODULES)',
        prompt: '@grill-me Давай проведём архитектурное интервью по нашей задаче и проверим подключённые MCP-серверы в /MODULES и навыки ИИ.',
    },
]);

export default {
    imports: 'oda//button, oda//icon, ~/lib//prompt-bar.js',
};

ODA({
    is: 'item-consultant',
    imports: 'oda//button, oda//icon, ~/lib//prompt-bar.js',
    template: /*html*/`
        <style>
            :host {
                @apply --vertical;
                @apply --flex;
                flex: 1 1 0%;
                height: 100%;
                max-height: 100%;
                width: 100%;
                max-width: 100%;
                min-width: 0;
                min-height: 0;
                box-sizing: border-box;
                overflow: hidden;
                background: var(--content-background);
                color: var(--content-color);
                font-size: 14px;
                position: relative;
            }
            .cons-header {
                @apply --horizontal;
                align-items: center;
                gap: 6px;
                padding: 6px 10px;
                border-bottom: 1px solid var(--subtle-border);
                background: var(--content-background);
                min-height: 40px;
                box-sizing: border-box;
            }
            .cons-title {
                font-weight: 700;
                font-size: 14px;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }
            .status-chip {
                @apply --horizontal;
                align-items: center;
                gap: 4px;
                font-size: 11px;
                padding: 2px 7px;
                border-radius: 999px;
                background: var(--subtle-background);
                border: 1px solid var(--subtle-border);
                white-space: nowrap;
            }
            .status-chip[running] {
                background: var(--accent-soft);
                color: var(--accent-color);
                border-color: transparent;
            }
            .status-chip[waiting] {
                background: var(--warning-soft);
                border-color: transparent;
            }
            .status-chip[bad] {
                background: var(--error-soft);
                color: var(--error-color);
                border-color: transparent;
            }
            .dialog-btn {
                width: 28px;
                height: 28px;
                border-radius: 50%;
                padding: 0;
                border: none;
                background: transparent;
                color: inherit;
                cursor: pointer;
                display: flex;
                align-items: center;
                justify-content: center;
                opacity: .8;
            }
            .dialog-btn:hover {
                background: var(--accent-soft);
                opacity: 1;
            }
            .dialog-btn[on] {
                background: var(--accent-soft);
                color: var(--accent-color);
                opacity: 1;
            }
            .dialog-btn work-voice-bars {
                width: 16px;
                height: 16px;
            }
            .history-panel {
                @apply --vertical;
                gap: 4px;
                padding: 8px 10px;
                border-bottom: 1px solid var(--subtle-border);
                background: var(--subtle-background);
                max-height: 220px;
                overflow-y: auto;
            }
            .history-head {
                @apply --horizontal;
                align-items: center;
                justify-content: space-between;
                font-size: 11px;
                font-weight: 700;
                text-transform: uppercase;
                letter-spacing: .04em;
                color: var(--muted-color);
                margin-bottom: 2px;
            }
            .history-row {
                @apply --horizontal;
                align-items: center;
                gap: 6px;
                padding: 5px 8px;
                border-radius: 6px;
                background: var(--content-background);
                border: 1px solid var(--subtle-border);
                cursor: pointer;
                font-size: 12px;
                min-width: 0;
            }
            .history-row:hover, .history-row[active] {
                border-color: var(--accent-color);
                background: var(--accent-soft);
            }
            .history-row-title {
                @apply --flex;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
                font-weight: 500;
            }
            .history-row-time {
                @apply --no-flex;
                font-size: 10px;
                color: var(--muted-color);
            }
            .scroller {
                @apply --vertical;
                @apply --flex;
                flex: 1 1 0%;
                height: 0;
                overflow-y: auto;
                overflow-x: hidden;
                min-height: 0;
                padding: 10px;
            }
            .col {
                @apply --vertical;
                gap: 10px;
                width: 100%;
                min-height: min-content;
                box-sizing: border-box;
            }
            .welcome {
                @apply --vertical;
                gap: 10px;
                padding: 14px 12px;
                border-radius: 10px;
                background: var(--subtle-background);
                border: 1px solid var(--subtle-border);
                margin: 0;
            }
            .welcome-title {
                @apply --horizontal;
                align-items: center;
                gap: 8px;
                font-weight: 700;
                font-size: 15px;
            }
            .welcome-text {
                font-size: 13px;
                line-height: 1.45;
                color: var(--muted-color);
            }
            .quick-chips {
                @apply --vertical;
                gap: 6px;
            }
            .quick-chip {
                @apply --horizontal;
                align-items: center;
                gap: 6px;
                padding: 6px 10px;
                border-radius: 8px;
                border: 1px solid var(--subtle-border);
                background: var(--content-background);
                color: var(--content-color);
                font-size: 12px;
                text-align: left;
                cursor: pointer;
            }
            .quick-chip:hover {
                border-color: var(--accent-color);
                background: var(--accent-soft);
            }
            .prompt-cats {
                @apply --horizontal;
                flex-wrap: wrap;
                gap: 4px;
                margin-bottom: 2px;
            }
            .prompt-cat-pill {
                @apply --horizontal;
                align-items: center;
                gap: 4px;
                padding: 3px 8px;
                border-radius: 999px;
                font-size: 11px;
                font-weight: 600;
                border: 1px solid var(--subtle-border);
                background: var(--content-background);
                color: var(--muted-color);
                cursor: pointer;
                white-space: nowrap;
            }
            .prompt-cat-pill:hover {
                border-color: var(--accent-color);
                color: var(--content-color);
            }
            .prompt-cat-pill[active] {
                border-color: var(--accent-color);
                background: var(--accent-soft);
                color: var(--accent-color);
            }
            .prompts-panel {
                @apply --vertical;
                gap: 6px;
                padding: 8px 10px;
                border-bottom: 1px solid var(--subtle-border);
                background: var(--subtle-background);
                max-height: 280px;
                overflow-y: auto;
            }
            .working {
                @apply --horizontal;
                align-items: center;
                gap: 8px;
                font-size: 12px;
                color: var(--muted-color);
                padding: 6px 2px;
            }
            .bottom {
                @apply --vertical;
                @apply --no-flex;
                flex-shrink: 0;
                padding: 6px 8px 8px;
                border-top: 1px solid var(--subtle-border);
                background: var(--content-background);
                gap: 4px;
                position: relative;
            }
            .down {
                position: absolute;
                top: -42px;
                left: 50%;
                transform: translateX(-50%);
                z-index: 5;
                width: 34px;
                height: 34px;
                border-radius: 50%;
                background: var(--content-background);
                color: var(--content-color);
                border: 1px solid var(--subtle-border);
                box-shadow: 0 2px 8px var(--shadow-color);
            }
            .down.attn {
                width: auto;
                padding: 0 14px 0 10px;
                border-radius: 999px;
                gap: 6px;
                font-size: 12px;
                background: var(--accent-color);
                color: var(--accent-back);
                border-color: transparent;
            }
            .toast {
                position: absolute;
                left: 12px;
                right: 12px;
                bottom: 84px;
                z-index: 10;
                padding: 6px 12px;
                border-radius: 8px;
                font-size: 12px;
                background: var(--content-background);
                border: 1px solid var(--subtle-border);
                box-shadow: 0 2px 8px var(--shadow-color);
                text-align: center;
            }
            .moved-banner {
                display: flex;
                align-items: center;
                gap: 8px;
                margin: 8px 12px 0;
                padding: 8px 10px;
                border-radius: 10px;
                font-size: 12px;
                background: color-mix(in srgb, var(--accent-color) 10%, var(--content-background));
                border: 1px solid color-mix(in srgb, var(--accent-color) 28%, transparent);
            }
            .moved-banner span {
                flex: 1;
                min-width: 0;
            }
        </style>

        <div class="cons-header" no-flex>
            <oda-icon ~if="!uiReady" no-flex icon="bootstrap:robot" :icon-size="20"></oda-icon>
            <work-dot ~if="uiReady" no-flex :size="22" :state="dotState" :title="statusMeta.label"></work-dot>
            <span class="cons-title" flex title="ИИ-чат «Консультант»">Консультант</span>
            <span class="status-chip" no-flex :running="status === 'running'" :waiting="status === 'waiting'" :bad="status === 'error' || status === 'limit' || status === 'needs_review'">
                <oda-icon :icon="statusMeta.icon" :icon-size="11"></oda-icon>{{statusMeta.label}}
            </span>
            <button class="dialog-btn" no-flex ~if="uiReady && canVoice" :on="voiceOn" :title="voiceOn ? 'Выключить живой голосовой диалог' : 'Живой голосовой диалог (с взаимным перебиванием)'" :aria-pressed="voiceOn ? 'true' : 'false'" @tap="toggleVoice()">
                <work-voice-bars :on="voiceOn"></work-voice-bars>
            </button>
            <oda-button no-flex ~if="isWorkBoss" icon="carbon:plug" :icon-size="16" title="Центр расширений ИИ: MCP-серверы (/MODULES) и Навыки (Skills)" @tap="openMcpAndSkills"></oda-button>
            <oda-button no-flex icon="carbon:idea" :icon-size="16" title="Типовые сценарии и промпты" @tap="togglePrompts"></oda-button>
            <oda-button no-flex icon="carbon:recently-viewed" :icon-size="16" title="Мои консультации (из личных логов)" @tap="toggleHistory"></oda-button>
            <oda-button no-flex icon="carbon:chat" :icon-size="16" title="Открыть ленту пользователя" @tap="openUserFeed"></oda-button>
            <oda-button no-flex ~if="taskItem" icon="box:i-expand" :icon-size="15" title="Открыть задачу полностью" @tap="openFullTask"></oda-button>
            <oda-button no-flex icon="carbon:add" :icon-size="18" title="Новый вопрос (новая задача)" @tap="startNewChat"></oda-button>
        </div>

        <div class="prompts-panel" no-flex ~if="showPrompts && hasMessages">
            <div class="history-head">
                <span>Типовые сценарии и промпты</span>
                <oda-button icon="carbon:close" :icon-size="14" @tap="showPrompts = false"></oda-button>
            </div>
            <div class="prompt-cats" ~if="showCategoryPills">
                <button class="prompt-cat-pill" ~for="promptCategories" :active="promptCategory === $for.item.id" @tap="promptCategory = $for.item.id">
                    <oda-icon no-flex :icon="$for.item.icon" :icon-size="12"></oda-icon>
                    <span>{{$for.item.label}}</span>
                </button>
            </div>
            <div class="quick-chips">
                <button class="quick-chip" ~for="filteredPrompts" @tap="sendQuickQuestion($for.item.prompt)">
                    <oda-icon no-flex :icon="$for.item.icon" :icon-size="15"></oda-icon>
                    <span>{{$for.item.label}}</span>
                </button>
            </div>
        </div>

        <div class="history-panel" no-flex ~if="showHistory">
            <div class="history-head">
                <span>Личные консультации ({{recentTasks.length}})</span>
                <oda-button icon="carbon:close" :icon-size="14" @tap="showHistory = false"></oda-button>
            </div>
            <div ~if="!recentTasks.length" style="font-size: 12px; color: var(--muted-color); padding: 4px 0;">Консультаций в личных логах пока нет.</div>
            <div class="history-row" ~for="recentTasks" :active="taskItem?.path === $for.item.path" @tap="selectHistoryTask($for.item)">
                <oda-icon no-flex icon="bootstrap:robot" :icon-size="14"></oda-icon>
                <span class="history-row-title" :title="$for.item.title">{{$for.item.title}}</span>
                <span class="history-row-time">{{$for.item.timeText}}</span>
            </div>
        </div>

        <div class="scroller" flex @scroll="onScroll">
            <div class="col">
                <div class="welcome" ~if="!hasMessages">
                    <div class="welcome-title">
                        <oda-icon icon="bootstrap:robot" :icon-size="22"></oda-icon>
                        <span>ИИ-чат «Консультант»</span>
                    </div>
                    <div class="welcome-text">
                        Задайте вопрос по работе в системе, структуре данных или учёту, выберите один из типовых сценариев ниже либо нажмите кнопку <b>«?»</b> в шапке открытой формы. Все диалоги сохраняются как задачи в ваших личных логах.
                    </div>
                    <div class="quick-chips" ~if="activeFormSummary && !isUnassignedUser">
                        <button class="quick-chip" @tap="askCurrentForm">
                            <oda-icon no-flex icon="icons:dashboard" :icon-size="15"></oda-icon>
                            <span>Что сейчас открыто в форме «{{activeFormSummary.label}}»?</span>
                        </button>
                        <button class="quick-chip" ~if="contextSecondaryPrompt" @tap="sendQuickQuestion(contextSecondaryPrompt.prompt)">
                            <oda-icon no-flex :icon="contextSecondaryPrompt.icon" :icon-size="15"></oda-icon>
                            <span>{{contextSecondaryPrompt.label}}</span>
                        </button>
                    </div>
                    <div class="prompt-cats" ~if="showCategoryPills">
                        <button class="prompt-cat-pill" ~for="promptCategories" :active="promptCategory === $for.item.id" @tap="promptCategory = $for.item.id">
                            <oda-icon no-flex :icon="$for.item.icon" :icon-size="12"></oda-icon>
                            <span>{{$for.item.label}}</span>
                        </button>
                    </div>
                    <div class="quick-chips">
                        <button class="quick-chip" ~for="filteredPrompts" @tap="sendQuickQuestion($for.item.prompt)">
                            <oda-icon no-flex :icon="$for.item.icon" :icon-size="15"></oda-icon>
                            <span>{{$for.item.label}}</span>
                        </button>
                    </div>
                </div>

                <microchat-feed ~if="uiReady && hasMessages" :items="feedItems"></microchat-feed>

                <div class="working" ~if="activity">
                    <oda-icon icon="spinners:3-dots-scale" :icon-size="15"></oda-icon>
                    <span>{{activity.text}}</span>
                </div>
            </div>
        </div>

        <div class="moved-banner" no-flex ~if="movedNotice">
            <oda-icon icon="carbon:move" :icon-size="15"></oda-icon>
            <span>Задача перенесена в «{{movedNotice.targetLabel}}»</span>
            <oda-button hide-icon accent-invert label="Открыть" @tap="openMovedTask()"></oda-button>
            <oda-button icon="carbon:close" :icon-size="14" title="Скрыть" @tap="movedNotice = null"></oda-button>
        </div>

        <div class="bottom" no-flex ~if="!aiChecked || aiAvailable">
            <oda-button class="down" ~if="hasScrollBelow && !needsHuman" icon="carbon:arrow-down" :icon-size="18" title="К последнему" @tap="toBottom"></oda-button>
            <oda-button class="down attn" ~if="(hasScrollBelow || !pinned) && needsHuman" accent-invert icon="carbon:arrow-down" :icon-size="16" label="Агент ждёт вас" title="Перейти к вопросу или разрешению" @tap="toBottom"></oda-button>
            <microchat-voice ~if="voiceOn"></microchat-voice>
            <work-prompt-bar ai :hide-model-picker="isUnassignedUser" ::value ::files :pending="busy" :placeholder="placeholderText"
                ::model
                @model-changed.stop="onModelChanged"
                @send="send" @stop="stop"></work-prompt-bar>
        </div>

        <work-ai-empty-state ~if="aiChecked && !aiAvailable" compact :can-configure="canConfigureModels" :models-path="modelsPath" @recheck="_refreshAiStatus"></work-ai-empty-state>

        <div class="toast" ~if="toastText">{{toastText}}</div>
    `,
    label: 'ИИ',
    icon: 'bootstrap:robot',
    __microchatShell: true,
    uiReady: false,
    aiChecked: false,
    aiAvailable: true,
    canConfigureModels: false,
    modelsPath: '',
    $item: null,
    taskItem: null,
    data: null,
    streams: {},
    status: 'idle',
    optimistic: null,
    groupOpen: {},
    pinned: true,
    value: '',
    files: [],
    model: { $def: '', $save: true },
    toastText: '',
    showHistory: false,
    showPrompts: false,
    promptCategory: 'all',
    recentTasks: [],
    activeFormContext: null,
    activeFormSummary: null,
    userScope: null,
    hasScrollBelow: false,
    movedNotice: null,
    _sending: false,
    voiceOn: {
        $def: false,
        set(v) {
            this.async(() => this._bindVoiceBars(v ? this._voice : null));
        },
    },

    get accessTier() {
        const s = this.userScope;
        if (!s)
            return globalThis.WORK?.DEV_MODE ? 'workBoss' : 'onboarding';
        if (s.isWorkBoss)
            return 'workBoss';
        if (s.isUnitBoss)
            return 'unitBoss';
        if (s.hasAnyRole)
            return 'member';
        return 'onboarding';
    },
    get isUnassignedUser() {
        return this.accessTier === 'onboarding';
    },
    get isWorkBoss() {
        return this.accessTier === 'workBoss';
    },
    get showCategoryPills() {
        return this.promptCategories.length > 1;
    },
    get promptCategories() {
        const rank = TIER_RANK[this.accessTier] ?? 0;
        return CONSULTANT_PROMPT_CATEGORIES.filter(c => rank >= (TIER_RANK[c.minTier] ?? 0));
    },
    get filteredPrompts() {
        const rank = TIER_RANK[this.accessTier] ?? 0;
        const allowed = CONSULTANT_PROMPTS.filter(p => {
            const minR = TIER_RANK[p.minTier] ?? 0;
            const maxR = p.maxTier != null ? (TIER_RANK[p.maxTier] ?? 99) : 99;
            return rank >= minR && rank <= maxR;
        });
        const cat = this.promptCategory || 'all';
        if (cat === 'all' || this.isUnassignedUser)
            return allowed;
        return allowed.filter(p => p.category === cat);
    },
    get contextSecondaryPrompt() {
        if (this.isUnassignedUser)
            return null;
        const ctx = this.activeFormSummary;
        if (!ctx?.path)
            return null;
        const t = ctx.type || '';
        const lbl = ctx.label || ctx.path;
        if (t === '$account' || t === '$register') {
            return {
                icon: 'carbon:analytics',
                label: `Проанализировать обороты и сальдо «${lbl}»`,
                prompt: `Проанализируй обороты, аналитики и конечное сальдо по «${lbl}» (${ctx.path}) за активный период.`,
            };
        }
        if (t === '$catalog' || t === '$virtual') {
            return {
                icon: 'carbon:checkmark-outline',
                label: `Проверить качество данных в «${lbl}»`,
                prompt: `Проверь справочник «${lbl}» (${ctx.path}) на дубликаты, пустые обязательные поля и покажи статистику объектов.`,
            };
        }
        if (t === '$operation') {
            return {
                icon: 'carbon:task-complete',
                label: `Помочь создать или проверить операцию «${lbl}»`,
                prompt: `Покажи схему операции «${lbl}» (${ctx.path}), её проводки и последние зарегистрированные документы.`,
            };
        }
        if ((ctx.DATA?.isStructure && !ctx.DATA?.isUser && t !== '$user') || t === '$structure' || t === '$project' || t === '$server') {
            return {
                icon: 'icons:supervisor-account',
                label: `Проверить назначения USER, роли и ленту «${lbl}»`,
                prompt: `Покажи настройки безопасности (USER, временные замещения, дочерние роли, привязанные ссылки LINKS) и последние события в «${lbl}» (${ctx.path}).`,
            };
        }
        if (t === '$ai' || t === '$provider') {
            return {
                icon: 'carbon:machine-learning-model',
                label: `Параметры модели и локальное дообучение «${lbl}»`,
                prompt: `Опиши возможности модели/провайдера «${lbl}» (${ctx.path}) и параметры локального инференса и дообучения.`,
            };
        }
        return null;
    },
    get canVoice() {
        return !!(navigator.mediaDevices?.getUserMedia || window.SpeechRecognition || window.webkitSpeechRecognition);
    },
    get statusMeta() {
        return STATUS_LABELS[this.status] || STATUS_LABELS.idle;
    },
    get dotState() {
        return _dotStateOfTask
            ? _dotStateOfTask({ status: this.status, waitingKind: this.data?.waiting?.kind })
            : (this.status === 'running' ? 'busy' : 'idle');
    },
    get busy() {
        return this.status === 'running' || this._sending;
    },
    get items() {
        return this.data?.items || [];
    },
    get starting() {
        const d = this.data, count = this.items.length, optimistic = this.optimistic, status = this.status;
        return !!d && !count && !optimistic && status === 'idle' && !!(d.prompt || d.name) && Date.now() - (+d.created || 0) < 20000;
    },
    get feedItems() {
        const o = this.optimistic;
        if (this.starting) {
            return [{ id: 'starting', type: 'user', content: this.data.prompt || this.data.name, time: +this.data.created || Date.now() }];
        }
        const queue = this.data?.queue || [];
        const list = (!o || this.items.some(i => i.type === 'user' && i.content === o.content && i.time >= o.time - 5000))
            ? this.items
            : [...this.items, o];
        return queue.length ? [...list, ...queue] : list;
    },
    get hasMessages() {
        return this.feedItems.length > 0;
    },
    get needsHuman() {
        return this.status === 'waiting';
    },
    get activity() {
        if (this._sending && !this.feedItems.length)
            return { kind: 'start', text: 'Создаю задачу Консультанту…' };
        if (this.starting)
            return { kind: 'start', text: 'Запускаю Консультанта…' };
        if (_activityOf) {
            return _activityOf({
                status: this.status,
                items: this.items,
                streams: this.streams,
                nowMs: this._clock || Date.now(),
                lastDeltaMs: this._lastDelta,
            });
        }
        return this.status === 'running' ? { kind: 'work', text: 'Консультант работает…' } : null;
    },
    get placeholderText() {
        if (this.status === 'waiting')
            return 'Ответьте Консультанту…';
        return this.hasMessages ? 'Уточнить у Консультанта…' : 'Задайте вопрос Консультанту…';
    },

    attached() {
        ensureConsultantUI().then(() => {
            this.uiReady = true;
            this._refreshUserScope();
            this._hydrateModel();
            this.refreshFormContext();
        });
        this._mdLinkHandler ??= e => {
            const { href, ctrl } = e.detail || {};
            const target = !ctrl && _parseWorkHref?.(href);
            if (!target)
                return;
            e.preventDefault();
            this.openWorkPath(target.path, target.nav);
        };
        this.addEventListener('md-link', this._mdLinkHandler);
        this._activityTimer ??= setInterval(() => {
            if (this.status === 'running')
                this._clock = Date.now();
        }, 1000);
        this._ro ??= new ResizeObserver(() => {
            if (this.hasMessages)
                this._stick();
            this._updateScrollState();
        });
        this.async(() => {
            const col = this.$('.col');
            const scroller = this.$('.scroller');
            if (col)
                this._ro.observe(col);
            if (scroller)
                this._ro.observe(scroller);
            this._updateScrollState();
        }, 50);
        this._watchPresence();
    },
    detached() {
        clearInterval(this._runPollTimer);
        this._runPollTimer = null;
        this._unwatchPresence();
        this._unbindTask();
        this._voice?.disable();
        this.voiceOn = false;
        this._bindVoiceBars(null);
        this._ro?.disconnect();
        if (this._mdLinkHandler)
            this.removeEventListener('md-link', this._mdLinkHandler);
        clearInterval(this._activityTimer);
        this._activityTimer = null;
    },

    async toggleVoice(on) {
        await ensureConsultantUI();
        this.uiReady = true;
        const want = typeof on === 'boolean' ? on : !this.voiceOn;
        if (!want) {
            this._voice?.disable();
            this.voiceOn = false;
            return;
        }
        if (!_VoiceController)
            return;
        this._voice ??= new _VoiceController(this);
        this.voiceOn = await this._voice.enable();
    },

    _bindVoiceBars(v) {
        for (const [k, fn] of Object.entries(this._vOn || {}))
            this._vRef?.removeEventListener(k, fn);
        this._vOn = this._vRef = null;
        const setLv = lv => {
            for (const el of this.$$('work-voice-bars') || [])
                el?.setLevel?.(lv);
            this.$('work-prompt-bar')?.setDialogLevel?.(lv);
        };
        setLv(0);
        if (!v)
            return;
        let user = 0, speech = 0, state = v.state;
        const push = () => setLv(state === 'speaking' ? speech : user);
        this._vRef = v;
        this._vOn = {
            level: e => { user = e.detail; push(); },
            speechlevel: e => { speech = e.detail; push(); },
            state: e => { state = e.detail; if (state !== 'speaking') speech = 0; if (state !== 'hearing' && state !== 'listening') user = 0; push(); },
        };
        for (const [k, fn] of Object.entries(this._vOn))
            v.addEventListener(k, fn);
    },

    async _refreshUserScope() {
        if (!globalThis.WORK?.uid) {
            this.userScope = { isUnassigned: true, hasAnyRole: false, isUnitBoss: false, isWorkBoss: false };
            return;
        }
        if (globalThis.WORK?.DEV_MODE) {
            this.userScope = { isUnassigned: false, hasAnyRole: true, isUnitBoss: true, isWorkBoss: true };
            return;
        }
        const res = await globalThis.WORK.fetch('/', 'my_scope').catch(() => null);
        if (res) {
            this.userScope = res;
            const cats = this.promptCategories;
            if (this.promptCategory !== 'all' && !cats.some(c => c.id === this.promptCategory))
                this.promptCategory = 'all';
        }
    },

    async onShow() {
        await ensureConsultantUI();
        this.uiReady = true;
        this._refreshUserScope();
        this._hydrateModel();
        this.refreshFormContext();
        this.async(() => {
            this.$('work-prompt-bar')?.focusInput?.();
        }, 80);
    },

    refreshFormContext() {
        const form = this._findActiveWorkForm();
        if (form?.buildConsultantContext) {
            this.activeFormContext = form.buildConsultantContext();
            this.activeFormSummary = this.activeFormContext;
        }
        else if (form?.$item) {
            this.activeFormSummary = {
                path: form.$item.short || form.$item.path || '',
                label: form.$item.DATA?.label || form.$item.label || form.$item.id || '',
            };
        }
    },

    _findActiveWorkForm() {
        try {
            const exp = window.top?.explorer || window.explorer;
            if (exp) {
                const iframe = (exp.$$?.('iframe') || []).find(f => f.src === exp.focusedPage);
                const wf = iframe?.contentWindow?.document?.querySelector?.('work-form')
                    || iframe?.contentWindow?.document?.querySelector?.('pages-form')?.$?.('work-form');
                if (wf)
                    return wf;
            }
            const localWf = document.querySelector?.('work-form')
                || document.querySelector?.('pages-form')?.$?.('work-form');
            if (localWf)
                return localWf;
        }
        catch { /* ignore cross-frame */ }
        return null;
    },

    async _refreshAiStatus() {
        if (typeof WORK?.fetch !== 'function')
            return;
        try {
            const st = await WORK.fetch('/', 'agent_ai_status').catch(() => null);
            if (st && typeof st.available === 'boolean') {
                this.aiAvailable = st.available;
                this.canConfigureModels = Boolean(st.canConfigureModels);
                this.modelsPath = st.modelsPath || '';
                this.aiChecked = true;
                if (st.available && !this.model && st.defaultModel)
                    this.model = st.defaultModel;
            }
        }
        catch { /* ignore */ }
    },

    async _hydrateModel() {
        await this._refreshAiStatus();
        if (this.aiChecked && !this.aiAvailable)
            return;
        try {
            const uid = globalThis.WORK?.uid || globalThis.WORK?.USER?.id || globalThis.WORK?.credentials?.uid || 'default';
            const rawUserModel = localStorage.getItem(`work.user.ai:${uid}:model`)
                || localStorage.getItem('work.user.ai:default:model')
                || '';
            const trimmed = rawUserModel.trim();
            const modelsBase = ['MODELS'].join('/');
            const userModel = /^\/?MODELS(?:\/|$)/i.test(trimmed)
                ? '/' + modelsBase + (trimmed.startsWith('/') ? trimmed : '/' + trimmed).slice('/MODELS'.length)
                : rawUserModel;
            if (userModel && !/(flux|sdxl|stable-?diffusion|z-image|embedding|bge-|rerank|whisper|\basr\b|\btts\b|\bstt\b|voice|kokoro|musicgen|wan2|ltx-video)/i.test(userModel)) {
                this.model = userModel;
                return;
            }
        }
        catch { /* ignore */ }
        if (this.model && !/(flux|sdxl|stable-?diffusion|z-image|embedding|bge-|rerank|whisper|\basr\b|\btts\b|\bstt\b|voice|kokoro|musicgen|wan2|ltx-video)/i.test(this.model))
            return;
        try {
            const defModel = await WORK.fetch('/', 'agent_default_model', { nodePath: '/' }).catch(() => '');
            if (typeof defModel === 'string' && defModel.trim())
                this.model = defModel.trim();
        }
        catch { /* ignore */ }
    },

    /** Личный кабинет пользователя (/USERS/<uid>), куда пишутся личные логи и лента пользователя. */
    async _getPersonalCabinet() {
        let uid = String(WORK.uid || '').trim();
        if (!uid) {
            try {
                uid = String(WORK.credentials?.uid || ODA.LocalStorage.create('work-secure')?.getItem('credentials')?.uid || '').trim();
            }
            catch { /* ignore */ }
        }
        if (uid && WORK.USER && WORK.USER.id === uid && typeof WORK.USER.save_file === 'function')
            return WORK.USER;
        if (uid) {
            const u = await WORK.get_$user(uid).catch(() => null);
            if (u && typeof u.save_file === 'function') {
                if (uid === WORK.uid)
                    WORK.USER = u;
                return u;
            }
        }
        if (WORK.USER && typeof WORK.USER.save_file === 'function' && (WORK.USER.DATA?.isUser === true || WORK.USER.type === '$user'))
            return WORK.USER;
        return null;
    },

    onModelChanged(e) {
        const v = e?.detail?.value;
        if (!v)
            return;
        this.model = v;
        try {
            const uid = globalThis.WORK?.uid || globalThis.WORK?.USER?.id || globalThis.WORK?.credentials?.uid || 'default';
            localStorage.setItem(`work.user.ai:${uid}:model`, v);
            localStorage.setItem('work.user.ai:default:model', v);
        }
        catch { /* ignore */ }
        if (this.taskItem)
            this.taskItem.fetch('configure', { model: v }).catch(() => {});
    },

    startNewChat() {
        this._unbindTask();
        this.taskItem = null;
        this.data = null;
        this.streams = {};
        this.optimistic = null;
        this.status = 'idle';
        this.groupOpen = {};
        this.showHistory = false;
        this.showPrompts = false;
        this.movedNotice = null;
        this.refreshFormContext();
        this.async(() => this.$('work-prompt-bar')?.focusInput?.(), 50);
    },

    togglePrompts() {
        if (!this.hasMessages) {
            this.showHistory = false;
            return;
        }
        this.showPrompts = !this.showPrompts;
        if (this.showPrompts)
            this.showHistory = false;
    },

    async sendQuickQuestion(text) {
        this.showPrompts = false;
        this.value = text;
        await this.send();
    },

    async askCurrentForm() {
        this.refreshFormContext();
        const ctx = this.activeFormSummary;
        if (ctx)
            await this.askAboutContext(ctx);
    },

    /**
     * Автоматически задать Консультанту вопрос касательно того, что сейчас открыто в форме.
     * Создаёт новую задачу `.task` в личных логах пользователя и отображает её в панели Консультанта.
     */
    async askAboutContext(ctx = {}) {
        await ensureConsultantUI();
        this.uiReady = true;
        if (typeof ctx === 'string')
            ctx = { prompt: ctx, title: ctx };
        this.activeFormContext = ctx;
        const prompt = String(ctx.prompt || '').trim()
            || `Проконсультируй по открытой форме «${ctx.label || ctx.path || ''}» (${ctx.path || '/'}). Объясни назначение, какие данные здесь представлены и какие действия доступны; если обнаружишь дефект настройки или аномалию — выполни безопасное авто-исправление (autoFix) или автоматически эскалируй ответственному при нехватке прав и сообщи результат.`;
        const title = String(ctx.title || ('Консультация: ' + (ctx.label || ctx.path || 'Форма'))).trim();

        // Если уже открыта задача ровно по этому же запросу и она ещё выполняется — не дублируем
        const nextKey = (ctx.path || '') + ':' + (ctx.viewId || '') + ':' + (ctx.focusSubject || '');
        if (this.taskItem && this.busy && this._lastContextKey && this._lastContextKey === nextKey) {
            return this.taskItem;
        }
        this._lastContextKey = nextKey;
        this.startNewChat();
        this.activeFormContext = ctx;
        this.activeFormSummary = ctx;
        if (!this.aiChecked || !this.aiAvailable)
            await this._refreshAiStatus();
        if (this.aiChecked && !this.aiAvailable)
            return null;
        return this._submitQuestion({ text: prompt, title, contextPath: ctx.path || '' });
    },

    async send() {
        if (this._sending && !this.taskItem)
            return;
        await ensureConsultantUI();
        this.uiReady = true;
        const bar = this.$('work-prompt-bar');
        const files = bar?.files ?? this.files ?? [];
        const text = String(this.value ?? '').trim();
        if (!text && !files.length)
            return;
        this.value = '';
        this.files = [];
        let spokenText;
        if (this._voice?.speaker?.busy) {
            spokenText = this._voice.speaker.spokenText;
            this._voice.speaker.cancel('barge');
        }
        await this._submitQuestion({ text, files, voice: !!this.voiceOn, interrupt: true, spokenText });
        this.async(() => bar?.focusInput?.(), 50);
    },

    async sendVoiceText(text, { voice = true, interrupt = true, spokenText } = {}) {
        text = String(text ?? '').trim();
        if (!text)
            return null;
        return this._submitQuestion({ text, voice, interrupt, spokenText });
    },

    async _submitQuestion({ text, title = '', files = [], contextPath = '', voice = false, interrupt = false, spokenText } = {}) {
        if (this._sending && !this.taskItem)
            return null;
        this._sending = true;
        this.movedNotice = null;
        try {
            await ensureConsultantUI();
            this.uiReady = true;
            await this._hydrateModel();
            if (this.aiChecked && !this.aiAvailable)
                return null;
            const cabinet = await this._getPersonalCabinet();
            if (!cabinet || !(cabinet.DATA?.isUser === true || cabinet.type === '$user'))
                throw new Error('Войдите в систему, чтобы писать ИИ-консультанту (задачи сохраняются в личный кабинет)');
            const cabinetPrefix = String(cabinet.path || '').replace(/\/+$/, '') + '/';
            const location = await _resolveClientLocation?.(200)?.catch?.(() => null);
            const attachments = [];

            // Задачи Консультанта живут строго в ЛК пользователя (/USERS/<uid>): если открытая задача из другого узла — начинаем новую в ЛК
            if (this.taskItem && !String(this.taskItem.path || '').startsWith(cabinetPrefix)) {
                this._unbindTask();
                this.taskItem = null;
            }

            // Если в текущем диалоге уже есть открытая задача .task в ЛК — сохраняем вложения в папку этого таска и отправляем реплику
            if (this.taskItem) {
                if (files.length && typeof this.taskItem.save_file === 'function') {
                    for (const file of files) {
                        if (!(file instanceof File))
                            continue;
                        const up = await this.taskItem.save_file(file, { encoding: 'utf-8', ignore_save_logs: true, mainContext: this.taskItem.path });
                        const p = up?.logFullPath || up?.path;
                        if (p)
                            attachments.push({ path: p.startsWith('/') ? p : '/' + p, name: file.name });
                    }
                }
                this.optimisticUser(text, attachments, voice);
                const payload = JSON.stringify({
                    prompt: text,
                    attachments,
                    ...(location ? { location, ...(location.tz ? { tz: location.tz } : {}) } : {}),
                    ...(voice ? { voice: true } : {}),
                    ...(interrupt ? { interrupt: true } : {}),
                    ...(spokenText !== undefined ? { spokenText } : {}),
                });
                const res = await this.taskItem.fetch('prompt', {}, payload);
                if (res?.busy)
                    this.toast(res.error || 'Консультант занят');
                return this.taskItem;
            }

            // Иначе создаём новый .task строго в личном кабинете пользователя (попадает в личные логи и ленту ЛК)
            this.optimisticUser(text, attachments, voice);
            const rawTitle = title || text.split('\n')[0] || (files || []).map(f => f?.name).filter(Boolean).join(', ') || 'Консультация';
            const safeName = String(rawTitle).replace(/[<>:"/\\|?*\n\r]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 90) || 'Консультация';
            const body = {
                name: safeName,
                title: safeName,
                prompt: text,
                created: Date.now(),
                items: [],
                source: 'consultant',
                ...(location ? { location, ...(location.tz ? { tz: location.tz } : {}) } : {}),
                ...(voice ? { voice: true } : {}),
            };
            if (this.model)
                body.model = this.model;
            if (contextPath)
                body.contextPath = contextPath;

            const saveParams = {
                encoding: 'utf-8',
                sender: WORK.uid || cabinet?.id || '',
                prompt: text,
                ...(location ? { location: JSON.stringify(location), ...(location.tz ? { tz: location.tz } : {}) } : {}),
                ...(voice ? { voice: true } : {}),
            };
            if (files.length)
                saveParams.skip_file_handler = true;

            const taskFileObj = new File([JSON.stringify(body, null, 2)], safeName + '.task', { type: 'application/json' });
            const log = await cabinet.save_file(taskFileObj, saveParams);
            let path = log?.DATA?.logFullPath || log?.DATA?.path || log?.logFullPath || log?.path || '';
            if (path && typeof path.then === 'function')
                path = await path;
            path = typeof path === 'string' ? (path.startsWith('/') ? path : '/' + path) : '';
            if (!path)
                throw new Error('Сервер не вернул путь созданной задачи');

            const createdTask = await WORK.get_item(path);
            if (createdTask && files.length) {
                const targetHolder = typeof createdTask.save_file === 'function' ? createdTask : cabinet;
                for (const file of files) {
                    if (!(file instanceof File))
                        continue;
                    const up = await targetHolder.save_file(file, { encoding: 'utf-8', ignore_save_logs: true, mainContext: path });
                    const p = up?.logFullPath || up?.path;
                    if (p)
                        attachments.push({ path: p.startsWith('/') ? p : '/' + p, name: file.name });
                }
                if (attachments.length) {
                    const includePaths = attachments.map(a => a.path);
                    await cabinet.fetch('append_log_includes', { entryPath: path, includePaths }).catch(() => {});
                }
                await createdTask.fetch('prompt', {}, JSON.stringify({ prompt: text, attachments, ...(voice ? { voice: true } : {}) }));
            }
            if (createdTask)
                this._bindTask(createdTask);
            cabinet.fire?.('changed');
            return createdTask;
        }
        catch (err) {
            console.warn('[consultant] submit error:', err);
            this.optimistic = null;
            this.status = 'idle';
            this.toast('Не удалось отправить: ' + (err?.message || err));
            return null;
        }
        finally {
            this._sending = false;
        }
    },

    _watchPresence() {
        this._presenceIO ??= new IntersectionObserver(entries => {
            this._notifyPresence(entries.some(e => e.isIntersecting));
        });
        this._presenceIO.observe(this);
        this._presenceOnVis = () => this._notifyPresence();
        document.addEventListener('visibilitychange', this._presenceOnVis);
        this._presenceOnSw = e => {
            const msg = e?.data;
            const port = e?.ports?.[0] || msg?.port;
            const mine = this.taskItem?.path;
            if (msg?.type !== 'work:is-task-visible' || !port || !mine || msg.path !== mine)
                return;
            if (this._isOnScreen()) {
                try { port.postMessage({ visible: true }); } catch { /* ignore */ }
            }
        };
        navigator.serviceWorker?.addEventListener?.('message', this._presenceOnSw);
        this.async(() => this._notifyPresence(), 150);
    },
    _unwatchPresence() {
        const p = this.taskItem?.path;
        if (p) globalThis.WORK?.setTaskPresence?.(p, false);
        this._presenceIO?.disconnect();
        this._presenceIO = null;
        if (this._presenceOnVis) document.removeEventListener('visibilitychange', this._presenceOnVis);
        this._presenceOnVis = null;
        if (this._presenceOnSw) navigator.serviceWorker?.removeEventListener?.('message', this._presenceOnSw);
        this._presenceOnSw = null;
    },
    _isOnScreen() {
        if (document.visibilityState !== 'visible' || !this.isConnected)
            return false;
        const r = this.getBoundingClientRect?.();
        if (!r || r.width < 2 || r.height < 2)
            return false;
        const w = window.innerWidth || 0;
        const h = window.innerHeight || 0;
        return r.bottom > 0 && r.right > 0 && r.top < h && r.left < w;
    },
    _notifyPresence(intersecting) {
        const path = this.taskItem?.path;
        if (!path) return;
        const visible = intersecting === false ? false : this._isOnScreen();
        globalThis.WORK?.setTaskPresence?.(path, visible);
        if (!visible) return;
        try {
            navigator.serviceWorker?.ready?.then(reg => reg.active?.postMessage({ type: 'work:task-visible', path })).catch(() => {});
        } catch { /* ignore */ }
    },
    _bindTask(task) {
        const prevPath = this.taskItem?.path;
        if (prevPath && prevPath !== task?.path)
            globalThis.WORK?.setTaskPresence?.(prevPath, false);
        this._unbindTask();
        this.taskItem = task || null;
        this._hasActiveRun = false;
        if (!task) {
            clearInterval(this._runPollTimer);
            this._runPollTimer = null;
            return;
        }
        globalThis.WORK?._subscribeWsPath?.(task.short || task.path);
        this._taskHandlers = {
            'changed': () => { this._lastWsEvent = Date.now(); this._reloadTask(); },
            'task.moved': e => this._handleTaskMoved(e.detail?.value || e.detail),
            'task.delta': e => {
                this._lastWsEvent = Date.now();
                this._hasActiveRun = true;
                this._onDelta(e.detail?.value);
            },
            'chat.start': () => {
                this._lastWsEvent = Date.now();
                this._hasActiveRun = true;
                if (this.status !== 'running')
                    this.status = 'running';
                this._ensureRunPoll();
            },
            'task.state': e => {
                this._lastWsEvent = Date.now();
                const s = e.detail?.value?.status;
                if (s) {
                    const prev = this.status;
                    this.status = s;
                    this._lastDelta = Date.now();
                    if (s === 'running') {
                        this._hasActiveRun = true;
                        this._ensureRunPoll();
                    }
                    else if (s === 'waiting' && (this._hasActiveRun || prev === 'running') && this._isOnScreen()) {
                        this._hasActiveRun = false;
                        _playTaskCompletionClick?.();
                    }
                }
            },
            'chat.done': () => {
                this._lastWsEvent = Date.now();
                if (this._hasActiveRun && this._isOnScreen())
                    _playTaskCompletionClick?.();
                this._hasActiveRun = false;
                this._reloadTask();
            },
        };
        for (const [k, fn] of Object.entries(this._taskHandlers))
            task.listen?.(k, fn);
        this._reloadTask();
        this._ensureRunPoll();
        this._notifyPresence();
    },

    _ensureRunPoll() {
        if (this._runPollTimer)
            return;
        this._runPollTimer = setInterval(() => {
            if (!this.taskItem) {
                clearInterval(this._runPollTimer);
                this._runPollTimer = null;
                return;
            }
            const active = this.status === 'running' || Boolean(this.optimistic) || this.starting;
            if (!active) {
                clearInterval(this._runPollTimer);
                this._runPollTimer = null;
                return;
            }
            const sinceWs = Date.now() - (this._lastWsEvent || 0);
            if (sinceWs >= 1500)
                this._reloadTask();
        }, 1800);
    },

    _unbindTask() {
        clearInterval(this._runPollTimer);
        this._runPollTimer = null;
        const t = this.taskItem;
        if (t && this._taskHandlers) {
            for (const [k, fn] of Object.entries(this._taskHandlers))
                t.unlisten?.(k, fn);
        }
        this._taskHandlers = null;
    },

    _onDelta(d) {
        if (!d?.item)
            return;
        const cur = this.streams[d.item] || {};
        if (d.field === 'tool') {
            this.streams = {
                ...this.streams,
                [d.item]: { ...cur, tool: { name: d.name || '', target: d.target || '', chars: Number(d.chars) || 0 } },
            };
            this._lastDelta = Date.now();
            if (this.status !== 'running')
                this.status = 'running';
            this._stick();
            return;
        }
        if (!d.token)
            return;
        const field = d.field === 'reasoning' ? 'reasoning' : 'content';
        const next = { ...cur, [field]: (cur[field] || '') + d.token };
        if (next.tool)
            delete next.tool;
        this.streams = { ...this.streams, [d.item]: next };
        this._lastDelta = Date.now();
        if (this.status !== 'running')
            this.status = 'running';
        this._stick();
        this._voice?.onDelta({ item: d.item, field });
    },

    _reloadTask() {
        if (!this.taskItem)
            return;
        if (this._loading) {
            this._again = true;
            return;
        }
        this._loading = (async () => {
            let tries = 0;
            try {
                do {
                    this._again = false;
                    try {
                        const stateRes = await this.taskItem?.fetch?.('state').catch(() => null);
                        const isLiveObj = Boolean(stateRes && typeof stateRes === 'object' && 'body' in stateRes);
                        const raw = isLiveObj ? stateRes.body : await this.taskItem?.load();
                        const data = typeof raw === 'string' ? JSON.parse(raw || '{}') : (raw || {});
                        const isRunning = isLiveObj ? Boolean(stateRes.running) : (data.status === 'running');
                        const done = new Set((data.items || []).filter(i => i.type === 'assistant' && (i.durationMs || i.stopped || i.interrupted)).map(i => i.id));
                        if (Object.keys(this.streams).some(id => done.has(id))) {
                            const s = {};
                            for (const [id, v] of Object.entries(this.streams)) {
                                if (!done.has(id))
                                    s[id] = v;
                            }
                            this.streams = s;
                        }
                        this.data = data;
                        const hasAssistant = (data.items || []).some(i => i.type === 'assistant');
                        if (this.items.length)
                            this.optimistic = null;
                        // Пока задача активна на сервере или только что создана (нет ответа и < 15с), не сбрасываем в idle
                        const recentStart = Boolean(data.created && (Date.now() - (+data.created || 0) < 15000) && !hasAssistant);
                        this.status = isRunning
                            ? (data.status === 'waiting' ? 'waiting' : 'running')
                            : (data.status && data.status !== 'idle'
                                ? data.status
                                : ((this.optimistic || (recentStart && data.status !== 'error' && data.status !== 'stopped')) ? 'running' : (data.status || 'idle')));
                        if (this.status === 'running') {
                            this._hasActiveRun = true;
                            this._ensureRunPoll();
                        }
                        this._lastDelta = Date.now();
                        this._stick();
                        this._voice?.onData({ ...data, status: this.status });
                        tries = 0;
                    }
                    catch {
                        if (++tries > 4)
                            break;
                        this._again = true;
                        await new Promise(r => setTimeout(r, 250 * tries));
                    }
                } while (this._again);
            }
            finally {
                this._loading = null;
            }
        })();
    },

    optimisticUser(text, attachments = [], voice = false) {
        if (!text && !attachments?.length)
            return;
        this.optimistic = { id: 'optimistic', type: 'user', content: text, attachments, time: Date.now(), ...(voice ? { voice: true } : {}) };
        this.pinned = true;
        this.status = 'running';
        this._stick();
    },

    stop() {
        if (this.taskItem && this.status === 'running')
            this.taskItem.fetch('stop', {}).catch(() => {});
    },

    toggleGroup(id, open) {
        if (!id)
            return;
        this.groupOpen = { ...this.groupOpen, [id]: open };
    },

    async reply(callId, payload = {}) {
        const res = await this.taskItem?.fetch('approve', {}, JSON.stringify({ call: callId, ...payload }));
        if (res && res.ok === false) {
            this.toast(res.error || 'Не удалось отправить ответ');
            return;
        }
        if (res?.moved?.newPath) {
            await this._handleTaskMoved(res.moved);
            return;
        }
        if (this.taskItem?.path && navigator.serviceWorker?.controller) {
            try {
                navigator.serviceWorker.controller.postMessage({ type: 'work:task-visible', path: this.taskItem.path });
            }
            catch { /* ignore */ }
        }
    },
    async _handleTaskMoved(moved) {
        if (!moved?.newPath || this._movedHandledPath === moved.newPath)
            return;
        this._movedHandledPath = moved.newPath;
        const notice = {
            newPath: moved.newPath,
            targetPath: moved.targetNodePath || '/',
            targetLabel: moved.targetLabel || 'WORK',
            mode: moved.mode || 'move',
        };
        this.movedNotice = notice;
        if (notice.mode === 'move') {
            this._unbindTask();
            this.taskItem = null;
            this.data = null;
            this.streams = {};
            this.optimistic = null;
            this.status = 'idle';
            this.groupOpen = {};
        }
        else {
            await this._reloadTask();
        }
        await this.openMovedTask(notice);
    },
    async openMovedTask(info = this.movedNotice) {
        if (!info?.newPath)
            return;
        await this.openWorkPath(info.targetPath || '/', { view: 'chat', openTaskPath: info.newPath });
    },
    async explainCall(callId) {
        return this.taskItem?.fetch('explain_call', {}, JSON.stringify({ call: callId }));
    },

    async revert(item) {
        if (!item?.id || item.id === 'optimistic' || !this.taskItem)
            return;
        const res = await this.taskItem.fetch('revert', { id: item.id });
        if (res?.prompt != null)
            this.value = res.prompt;
    },

    async unqueue(item) {
        if (!item?.id || !this.taskItem)
            return;
        await this.taskItem.fetch('unqueue', { id: item.id });
    },

    async openWorkPath(path, nav = null) {
        const raw = String(path || '').trim();
        if (!raw)
            return;
        const m = raw.match(/^(.*)\/\.([^/]+)\/history\/[^/]+\/[^/]+$/);
        const targetPath = m ? m[1] + '/' + m[2] : raw;
        let item = targetPath === '/' ? WORK : await WORK.get_item(targetPath);
        if (Array.isArray(item))
            item = item.at(-1) || null;
        if (!item && targetPath !== raw) {
            item = await WORK.get_item(raw);
            if (Array.isArray(item))
                item = item.at(-1) || null;
        }
        if (!item) {
            this.toast('Не найден элемент: ' + targetPath);
            return;
        }
        const exec = window.top?.execute || window.execute;
        if (typeof exec === 'function')
            exec(item, nav || undefined);
    },

    openDoc(doc) {
        if (doc?.path)
            this.openWorkPath(doc.path);
    },

    openFullTask() {
        if (!this.taskItem)
            return;
        const exec = window.top?.execute || window.execute;
        if (typeof exec === 'function')
            exec(this.taskItem);
    },

    async openUserFeed() {
        const cabinet = await this._getPersonalCabinet();
        if (!cabinet)
            return;
        const exec = window.top?.execute || window.execute;
        if (typeof exec === 'function')
            exec(cabinet, { view: 'chat' });
    },

    async openMcpAndSkills() {
        const rootInfo = await WORK.fetch('/', 'info', { deep: 1, tree: 'main' }).catch(() => null);
        const modEntry = (rootInfo?.items || []).find(i => i?.modulesContainer === true);
        const srv = modEntry?.path ? await WORK.get_item(modEntry.path).catch(() => null) : null;
        if (!srv)
            return;
        const exec = window.top?.execute || window.execute;
        if (typeof exec === 'function')
            exec(srv, { view: 'marketplace' });
    },

    async toggleHistory() {
        this.showHistory = !this.showHistory;
        if (this.showHistory) {
            this.showPrompts = false;
            await this.loadRecentTasks();
        }
    },

    async loadRecentTasks() {
        try {
            const cabinet = await this._getPersonalCabinet();
            if (!cabinet)
                return;
            const rows = await cabinet.fetch('logs', { mode: 'bodies', ext: 'task' });
            const list = [];
            const seen = new Set();
            for (const row of (Array.isArray(rows) ? rows : [])) {
                const p = row?.path;
                if (!p || seen.has(p))
                    continue;
                seen.add(p);
                let title = '';
                if (row.content) {
                    try {
                        const parsed = typeof row.content === 'string' ? JSON.parse(row.content) : row.content;
                        title = parsed?.title || parsed?.name || '';
                    }
                    catch { /* ignore */ }
                }
                if (!title)
                    title = p.split('/').pop()?.replace(/\.task$/, '') || 'Задача';
                const timeText = row.time
                    ? new Date(row.time).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
                    : '';
                list.push({ path: p, title, time: row.time || 0, timeText });
                if (list.length >= 20)
                    break;
            }
            this.recentTasks = list;
        }
        catch (err) {
            console.warn('[consultant] loadRecentTasks:', err);
            this.recentTasks = [];
        }
    },

    async selectHistoryTask(entry) {
        if (!entry?.path)
            return;
        await ensureConsultantUI();
        this.uiReady = true;
        const item = await WORK.get_item(entry.path);
        if (item) {
            this.showHistory = false;
            this.optimistic = null;
            this.streams = {};
            this._bindTask(item);
        }
    },

    onScroll(e) {
        if (this._sticking)
            return;
        const el = e.target;
        const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
        const movedUp = this._lastScrollTop != null && el.scrollTop < this._lastScrollTop - 4;
        this._lastScrollTop = el.scrollTop;
        if (dist < 60) {
            if (!this.pinned)
                this.pinned = true;
        }
        else if (movedUp && this.pinned) {
            this.pinned = false;
        }
        this.hasScrollBelow = dist > 80;
    },

    _updateScrollState() {
        const el = this.$('.scroller');
        if (!el || el.clientHeight <= 0) {
            this.hasScrollBelow = false;
            return;
        }
        const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
        this.hasScrollBelow = dist > 80;
    },

    toBottom() {
        this.pinned = true;
        this.hasScrollBelow = false;
        const el = this.$('.scroller');
        if (el) {
            el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
            this._lastScrollTop = el.scrollHeight;
        }
    },

    _stick() {
        if (!this.hasMessages || !this.pinned)
            return;
        cancelAnimationFrame(this._raf);
        this._raf = requestAnimationFrame(() => {
            const el = this.$('.scroller');
            if (!el || !this.hasMessages || !this.pinned)
                return;
            this._sticking = true;
            el.scrollTop = el.scrollHeight;
            this._lastScrollTop = el.scrollTop;
            this.hasScrollBelow = false;
            requestAnimationFrame(() => {
                if (this.hasMessages && this.pinned && el) {
                    el.scrollTop = el.scrollHeight;
                    this._lastScrollTop = el.scrollTop;
                    this.hasScrollBelow = false;
                }
                this._sticking = false;
            });
        });
    },

    toast(text) {
        this.toastText = String(text || '');
        clearTimeout(this._toastT);
        this._toastT = setTimeout(() => { this.toastText = ''; }, 3500);
    },
});
