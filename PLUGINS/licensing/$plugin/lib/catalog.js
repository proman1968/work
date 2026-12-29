/**
 * Каталог комплектации ODANT-WORK, атомарного ценообразования (годовая лицензия на место +
 * годовая поддержка отдельно; вечное место = 25 годовых лицензий), паков «Старт / Бизнес / Корпорация»,
 * скидок от количества и региональной франшизы для сервера https://license.odant.org (витрина — work.odant.org).
 *
 * Владелец атомарных цен — ядро `sources/modules/license/index.js` (LICENSE_PRICING, SUPPORT_TIERS, PAK_HARDWARE_SPEC).
 * Каталог НЕ дублирует числа: он наследует атомы и добавляет витринные метаданные, паки, услуги и франшизу.
 */
import {
    LICENSE_PRICING as CORE_LICENSE_PRICING,
    SUPPORT_TIERS as CORE_SUPPORT_TIERS,
    PAK_HARDWARE_SPEC as CORE_PAK_HARDWARE_SPEC,
    PACK_SEAT_LOTS as CORE_PACK_SEAT_LOTS,
    PACK_HARDWARE_PRICES as CORE_PACK_HARDWARE_PRICES,
} from '../../../../sources/modules/license/index.js';

const rubFmt = (n) => Number(n || 0).toLocaleString('ru-RU');

/**
 * Атомарные единицы ценообразования (значения унаследованы из ядра LICENSE_PRICING).
 * - годовая лицензия на 1 конкурентное место (ИИ-система включена) — 16 000 ₽/год;
 * - вечное место = 25 годовых лицензий = 400 000 ₽ (право использования бессрочно, страховка от потери связи/провайдера);
 * - поддержка на 1 место в год — Start 5 000 / Business 10 000 / Enterprise 15 000 ₽;
 * - инсталляция (развёртывание, модели, привязка, обучение ~2 ч) — 100 000 ₽;
 * - железо — рыночная цена по прайсу на дату заказа (обновляется ежемесячно) + инсталляция.
 */
export const PRICING = Object.freeze({
    ...CORE_LICENSE_PRICING,
    includedSupportTier: 'enterprise',
    includedSupportYears: 1,
    minCustomSeats: 1,
    volumeDiscountAppliesBeyondPackLot: true,
});

/** Бесплатный режим «Солопренер» до активации командной/базовой лицензии. */
export const SOLO_MODE = Object.freeze({
    name: 'Солопренер',
    seats: 1,
    aiAgentsEnabled: true,
    support: false,
    description: 'Бесплатный режим «Солопренер»: 1 одновременная сессия BOSS с полной агентской ИИ-системой, без SLA-поддержки.',
});

/**
 * Паки ODANT-WORK: пак = платформа (железо по рыночному прайсу + инсталляция) + лот вечных мест +
 * 1-й год поддержки Enterprise на места лота. Цены паков публикуются «от» и пересчитываются из атомов.
 */
export const WORK_PACKS = Object.freeze([
    Object.freeze({
        id: 'start',
        name: 'Старт',
        sku: 'WORK-PAK-395-128-2T',
        licenseSku: 'WORK-LIC-PACK-START-3',
        platform: 'AMD Ryzen™ AI Max+ 395 · 128 ГБ Unified RAM · SSD 2 ТБ',
        seats: CORE_PACK_SEAT_LOTS.start,
        recommendedSeats: '3–5',
        hardwarePriceRub: CORE_PACK_HARDWARE_PRICES.start,
        orderOnly: false,
        description: 'Минимальный пак: 3 вечных конкурентных места, локальные модели базового контура (при Windows — флагман в кванте Q3/EXL3).',
    }),
    Object.freeze({
        id: 'business',
        name: 'Бизнес',
        sku: 'WORK-PAK-495-192-4T',
        licenseSku: 'WORK-LIC-PACK-BUSINESS-10',
        platform: 'AMD Ryzen™ AI Max+ PRO 495 · 192 ГБ Unified RAM · SSD 4 ТБ',
        seats: CORE_PACK_SEAT_LOTS.business,
        recommendedSeats: '10',
        hardwarePriceRub: CORE_PAK_HARDWARE_SPEC.hardwarePriceRub,
        orderOnly: false,
        description: 'Базовый пак: 10 вечных конкурентных мест, флагман Qwen3.8-Flash-Next (Q4+MTP), полный NPU-стек.',
    }),
    Object.freeze({
        id: 'corporate',
        name: 'Корпорация',
        sku: 'WORK-PAK-M5U-512',
        licenseSku: 'WORK-LIC-PACK-CORPORATE-20',
        platform: 'Apple Mac Studio M5 Ultra · 512 ГБ Unified RAM · MLX-движок',
        seats: CORE_PACK_SEAT_LOTS.corporate,
        recommendedSeats: '20–30',
        hardwarePriceRub: CORE_PACK_HARDWARE_PRICES.corporate,
        orderOnly: true,
        description: 'Топ-пак под заказ: 20 вечных мест, единый пул 512 ГБ, MLX-движок (отдельный этап интеграции).',
    }),
]);

export function getPackById(packId = 'business') {
    const id = String(packId || 'business').trim().toLowerCase();
    return WORK_PACKS.find(p => p.id === id) || WORK_PACKS.find(p => p.id === 'business');
}

/** Цена пака «от»: лот вечных мест + (опционально) железо по рыночному прайсу + инсталляция. */
export function calculatePackPrice(packId = 'business', { withHardware = true, hardwarePriceRub = null, includeInstallation = true } = {}) {
    const pack = getPackById(packId);
    const seatsRub = pack.seats * PRICING.perpetualSeatRub;
    const hardwareRub = withHardware ? Math.max(0, Number(hardwarePriceRub ?? pack.hardwarePriceRub) || 0) : 0;
    const installationRub = (withHardware && includeInstallation) ? PRICING.installationRub : 0;
    return {
        packId: pack.id,
        packName: pack.name,
        seats: pack.seats,
        seatsRub,
        hardwareRub,
        installationRub,
        totalRub: seatsRub + hardwareRub + installationRub,
    };
}

/**
 * Хаб-подписки (допы): каналы связи включены в Business/Enterprise, премиум-сервисы — отдельные подписки.
 * Облачный бэкап и API моделей — вторая волна («запуск 2027»), в каталоге помечены статусом planned.
 */
export const HUB_SUBSCRIPTIONS = Object.freeze([
    Object.freeze({
        id: 'hub-login-codes',
        title: 'Коды входа и регистрации (e-mail/SMS через хаб)',
        priceRub: 0,
        period: 'month',
        status: 'included',
        includedIn: ['start', 'business', 'enterprise'],
        note: 'Бесплатно для всех тарифов всегда.',
    }),
    Object.freeze({
        id: 'hub-channels',
        title: 'Каналы хаба: SMTP/SMS-релей и 1 поддомен/туннель',
        priceRub: 0,
        period: 'month',
        status: 'included',
        includedIn: ['business', 'enterprise'],
        note: 'Включено в поддержку Business/Enterprise в пределах лимитов хаба.',
    }),
    Object.freeze({
        id: 'extra-subdomain',
        title: 'Дополнительный поддомен/туннель',
        priceRub: 500,
        period: 'month',
        status: 'available',
        note: 'Сверх включённого поддомена; тарифицируется помесячно.',
    }),
    Object.freeze({
        id: 'cloud-backup',
        title: 'Облачный бэкап организации (до 100 ГБ)',
        priceRub: 1_500,
        period: 'month',
        status: 'planned',
        launch: '2027',
        note: 'Запуск 2027: сервис в разработке.',
    }),
]);

/**
 * Тарифы доступа к моделям через хаб (вторая волна, «запуск 2027»): кредиты с весами классов моделей.
 * Цены указаны «от» и пересчитываются ежемесячно из живых каталогов upstream-провайдеров.
 */
export const MODEL_API_TARIFFS = Object.freeze([
    Object.freeze({
        id: 'open',
        name: 'Открытый',
        weight: 1,
        modelClass: 'gpt-oss-120b и открытые Apache-модели',
        packages: Object.freeze([
            Object.freeze({ tokens: 10_000_000, priceRubFrom: 99 }),
            Object.freeze({ tokens: 100_000_000, priceRubFrom: 990 }),
        ]),
    }),
    Object.freeze({
        id: 'worker',
        name: 'Рабочий',
        weight: 13,
        modelClass: 'Qwen3.8-27B',
        packages: Object.freeze([
            Object.freeze({ tokens: 10_000_000, priceRubFrom: 1_100 }),
            Object.freeze({ tokens: 100_000_000, priceRubFrom: 11_000 }),
        ]),
    }),
    Object.freeze({
        id: 'flagship',
        name: 'Флагман',
        weight: 100,
        modelClass: 'GPT / Claude / Gemini-класс через агрегатор',
        packages: Object.freeze([
            Object.freeze({ tokens: 1_000_000, priceRubFrom: 990 }),
            Object.freeze({ tokens: 10_000_000, priceRubFrom: 9_900 }),
        ]),
    }),
]);

export const PAK_PRODUCT = Object.freeze({
    sku: 'WORK-PAK-495-192-4T',
    baseLicenseSku: 'WORK-LIC-BASE-10',
    name: 'ODANT-WORK',
    domain: 'work.odant.org',
    // «Бизнес» с железом «от» — производные ядра (CORE_PAK_HARDWARE_SPEC): платформа + инсталляция + лот вечных мест.
    basePriceRub: CORE_PAK_HARDWARE_SPEC.basePriceRub,
    baseLicensePriceRub: CORE_PAK_HARDWARE_SPEC.baseLicensePriceRub,
    baseSeats: CORE_PAK_HARDWARE_SPEC.baseSeats,
    unlicensedBossSeats: 1,
    perpetualBase: true,
    includedSupportYears: 1,
    includedSupportTier: 'enterprise',
    includedSupportTierName: 'Enterprise',
    postYearPolicy: 'Продление поддержки (N мест × тариф × годы) и докупка мест (годовых или вечных) — по желанию клиента; вечные лицензии работают бессрочно.',
    hardware: Object.freeze({
        cpu: 'AMD Ryzen™ AI Max+ PRO 495 (Zen 5, 16 ядер / 32 потока, до 5.2 ГГц, кэш 80 МБ)',
        gpu: 'AMD Radeon™ 8065S Graphics (40 ядер, 3000 МГц, до 61 TFLOPS FP16)',
        aiEngine: 'До 132 TOPS (NPU 55 TOPS + 61 TFLOPS FP16 AI Compute)',
        ram: '192 ГБ 256-bit LPDDR5x-8533 Unified RAM',
        ramGb: 192,
        storage: 'SSD 4 ТБ NVMe PCIe® 4.0 (поддержка RAID0 / RAID1)',
        ssdTb: 4,
        security: 'AMD PRO Technologies · AMD Memory Guard · AMD Secure Processor',
    }),
    software: Object.freeze({
        accounting: 'Встроенная система учёта, документооборота, управления процессами и приватный мультимодальный ИИ (справочники, план счетов, двойная запись, оборотно-сальдовая ведомость, анализ счёта, первичные документы и сквозные процессы)',
        seatModel: 'По одновременным активным сессиям: лот вечных мест пака + 1-й год поддержки Enterprise включён; далее — продление поддержки и докупка годовых или вечных мест по желанию',
        hardwareBinding: 'Привязка вечной лицензии к Hardware ID материнской платы/CPU AMD Ryzen + криптографическому ключу узла (#system/node-key.json)',
    }),
    modelsPolicy: 'Интегрированные локальные модели предназначены для базовых ежедневных операций внутри контура. Если требуются более мощные модели ИИ, их можно подключить через стандартный API из любого источника (облачные провайдеры, собственный GPU-кластер или API регионального партнёра).',
    preinstalledModels: Object.freeze([
        {
            id: 'llm',
            type: 'Большая языковая модель (LLM)',
            title: 'Базовое текстовое и учётное ядро',
            badge: 'Базовые операции · Учёт · Документы',
            description: 'Выполнение базовых операций: живой диалог, типовые хозяйственные проводки, шаблоны документов и повседневные задачи. Для глубокой аналитики и тяжёлых задач подключаются более мощные модели через API из любого источника.',
            ramGb: 18.5,
        },
        {
            id: 'voice',
            type: 'Голосовая модель (распознавание и синтез речи)',
            title: 'Полнодуплексный речевой контур',
            badge: 'Голосовой диалог · ASR · TTS',
            description: 'Локальное распознавание устной речи, стенографирование совещаний и синтез естественного голоса с мгновенным откликом и взаимным перебиванием.',
            ramGb: 4.2,
        },
        {
            id: 'image',
            type: 'Модель генерации изображений',
            title: 'Визуальный и графический синтез',
            badge: 'Иллюстрации · Карточки · Схемы',
            description: 'Локальное создание иллюстраций, визуального оформления карточек номенклатуры, презентационных материалов и графики внутри закрытого контура.',
            ramGb: 12.0,
        },
        {
            id: 'embedding',
            type: 'Модель векторных представлений (Embedding)',
            title: 'Семантический поиск и база знаний (RAG)',
            badge: 'Векторный индекс · Поиск по смыслу',
            description: 'Глубокая индексация всех договоров, первичных документов, регламентов, задач и истории переписки предприятия для мгновенного поиска по смыслу.',
            ramGb: 2.5,
        },
    ]),
});

/**
 * Агентная ИИ-платформа ODANT-WORK: ИИ-консультант в каждой форме, мультиагентная система
 * из ролевых субагентов и библиотека навыков (по контрактам $server/$folder/$class/ai/{agents,skills}).
 */
export const AI_PLATFORM = Object.freeze({
    consultant: Object.freeze({
        title: 'ИИ-консультант в каждой форме',
        features: Object.freeze([
            'Вкладка «ИИ» в проводнике и кнопка «?» в шапке любой формы — вопрос по открытой форме задаётся автоматически',
            'Полнодуплексный голосовой диалог: распознавание и синтез речи с взаимным перебиванием',
            'Действует в рамках роли и прав пользователя (ADMIN · BOSS · USER)',
            'Инструменты учётного ядра: описание класса, поиск объектов, проведение операций, отчёты',
            'Каждая консультация сохраняется задачей в личном кабинете и в ленте пользователя',
            'Базовые операции выполняются интегрированными локальными моделями, а при необходимости более мощных ИИ — подключение через API из любого источника',
        ]),
    }),
    orchestration: Object.freeze([
        { title: 'Декомпозиция и параллельное исполнение', description: 'Основной агент раскладывает задачу на поручения и запускает независимые субагенты параллельно, собирая их итоговые отчёты.' },
        { title: 'Жёсткие границы прав', description: 'Субагент никогда не получает больше инструментов и прав, чем у вызвавшего; аудитор и ревьюер работают строго на чтение — на уровне кода.' },
        { title: 'Изолированные ветки изменений', description: 'Параллельные правки готовятся в изолированных ветках и сливаются в оригинал с проверкой конфликтов и единым откатом.' },
        { title: 'Фоновые продолжимые задачи', description: 'Долгая работа идёт отдельной задачей в фоне: её можно проверить, дополнить сообщением или остановить.' },
        { title: 'Подтверждение человеком', description: 'Значимые изменения агент согласует с ответственным сотрудником в той же задаче — с полным журналом действий.' },
        { title: 'Навыки и самообучение', description: 'Удачно выполненная работа сохраняется как навык подразделения и переиспользуется всеми агентами.' },
    ]),
    agents: Object.freeze([
        { id: 'explore', title: 'Разведчик', description: 'Исследует дерево организации только на чтение и возвращает отчёт с путями' },
        { id: 'web', title: 'Веб-исследователь', description: 'Находит факты в интернете и подтверждает их ссылками' },
        { id: 'general', title: 'Исполнитель', description: 'Самостоятельно решает подзадачу со всеми разрешёнными инструментами' },
        { id: 'analyst', title: 'Аналитик', description: 'Отчёты и сводки по объектам, лентам и документам, таблицы xlsx / csv' },
        { id: 'secretary', title: 'Секретарь', description: 'Входящие, поручения с исполнителями и сроками, контроль исполнения' },
        { id: 'auditor', title: 'Аудитор', description: 'Аудит прав доступа и журнала безопасности — строго только чтение' },
        { id: 'builder', title: 'Конструктор', description: 'Прикладная модель: типы, поля, роли, зоны доступа и контракты' },
        { id: 'developer', title: 'Разработчик', description: 'Код, точечные правки, git, проверки и диагностика' },
        { id: 'reviewer', title: 'Ревьюер', description: 'Ревью изменений классов, методов и контрактов' },
        { id: 'it-admin', title: 'ИТ-администратор', description: 'Сервер и локальная сеть: здоровье, службы, устройства' },
        { id: 'integrator', title: 'Интегратор', description: 'Чтение внешних учётных систем по OData, выгрузка и сверка данных' },
        { id: 'negotiator', title: 'Представитель', description: 'Действует от имени компании на серверах-партнёрах федерации' },
        { id: 'operator', title: 'Оператор ПК', description: 'Команды, экран и браузер в изолированной песочнице' },
    ]),
    skills: Object.freeze([
        'Согласование документов', 'Протокол совещания', 'Документ по шаблону', 'Импорт таблиц',
        'Отчёты по расписанию', 'Делегирование поручений', 'Контроль качества данных', 'Онбординг сотрудника',
        'Почта и календарь', 'Сканирование в систему', 'Проверка резервных копий', 'ИИ-триггеры на события',
        'Инвентаризация сети', 'Восстановление файлов', 'Офисные документы', 'Создание новых навыков',
    ]),
    skillsCount: 26,
});

/** Разработчик и правообладатель платформы ODANT. */
export const VENDOR_CONTACTS = Object.freeze({
    company: 'ООО «БИС»',
    inn: '6234049193',
    ogrn: '1076234013712',
    description: 'Разработка и продажа программного обеспечения, автоматизация бизнес-процессов',
    address: '390000, г. Рязань, ул. Ленина, 47',
    phones: Object.freeze(['+7 (4912) 77-70-21', '+7 (4912) 77-70-22']),
    site: 'https://www.odant.ru',
    geo: Object.freeze({ lat: 54.62795, lon: 39.74585 }),
});

/**
 * Уровни поддержки (SLA) на 1 конкурентное место в год: цены унаследованы из ядра SUPPORT_TIERS
 * (licensePricePerUserYearRub, supportPricePerUserYearRub, pricePerUserYearRub — без дублей чисел),
 * здесь только витринные метаданные (бейджи, расписание, состав features).
 */
const SLA_TIER_META = Object.freeze({
    start: Object.freeze({
        badge: 'Базовый SLA',
        reactionLabel: 'до 8 рабочих часов',
        scheduleLabel: 'Пн–Пт, 09:00–18:00 МСК',
        hubChannelsIncluded: false,
        extraFeatures: [
            'До 12 обращений в техподдержку в год на каждое место',
            'Время реакции инженера — до 8 рабочих часов',
            'Поддержка через боты MAX, Telegram, VK',
            'Доступ ко всем обновлениям ядра ODANT-WORK и встроенной системы учёта',
        ],
    }),
    business: Object.freeze({
        badge: 'Рекомендуемый',
        reactionLabel: 'до 2 часов',
        scheduleLabel: 'Ежедневно, 08:00–22:00 МСК',
        hubChannelsIncluded: true,
        extraFeatures: [
            'До 48 обращений в техподдержку в год на каждое место',
            'Приоритетное время реакции — до 2 часов',
            'Консультации по настройке учётных схем, документооборота и процессов',
            'Помощь в администрировании предустановленных локальных моделей ИИ',
            'Каналы хаба: SMTP/SMS-релей в пределах лимитов и 1 поддомен/туннель включены',
        ],
    }),
    enterprise: Object.freeze({
        badge: 'Максимальный 24/7',
        reactionLabel: 'до 15 минут (24/7)',
        scheduleLabel: 'Круглосуточно 24/7/365',
        hubChannelsIncluded: true,
        extraFeatures: [
            'Безлимитное количество обращений в поддержку',
            'Критическое время реакции — до 15 минут 24/7',
            'Выделенный инженер и прямая линия сопровождения',
            'Помощь с дообучением моделей ИИ под процессы предприятия',
            'Каналы хаба: SMTP/SMS-релей в пределах лимитов и 1 поддомен/туннель включены',
        ],
    }),
});

function makeSlaTier(id) {
    const core = CORE_SUPPORT_TIERS[id];
    const meta = SLA_TIER_META[id];
    return Object.freeze({
        id: core.id,
        name: core.name,
        badge: meta.badge,
        licensePricePerUserYearRub: core.licensePricePerUserYearRub,
        supportPricePerUserYearRub: core.supportPricePerUserYearRub,
        pricePerUserYearRub: core.pricePerUserYearRub,
        ticketsLimitPerSeatYear: core.ticketsPerSeatYear,
        reactionMinutes: core.reactionMinutes,
        reactionLabel: meta.reactionLabel,
        scheduleLabel: meta.scheduleLabel,
        channels: core.channels,
        hubChannelsIncluded: meta.hubChannelsIncluded,
        features: [
            `Годовая лицензия на 1 конкурентное место (${rubFmt(core.licensePricePerUserYearRub)} ₽/год, ИИ-система включена)`,
            `Поддержка ${core.name} — ${rubFmt(core.supportPricePerUserYearRub)} ₽/место/год; всего ${rubFmt(core.pricePerUserYearRub)} ₽ за место в год`,
            ...meta.extraFeatures,
        ],
    });
}

export const SLA_TIERS = Object.freeze({
    start: makeSlaTier('start'),
    business: makeSlaTier('business'),
    enterprise: makeSlaTier('enterprise'),
});

/**
 * Шкала скидок от количества докупаемых пользовательских лицензий (объёмная скидка для клиентов).
 */
export const SEAT_VOLUME_DISCOUNTS = Object.freeze([
    { minSeats: 100, discountPercent: 25, label: 'Корпоративный пакет (100+ мест): −25%' },
    { minSeats: 50,  discountPercent: 20, label: 'Крупный пакет (50–99 мест): −20%' },
    { minSeats: 25,  discountPercent: 15, label: 'Расширенный пакет (25–49 мест): −15%' },
    { minSeats: 10,  discountPercent: 10, label: 'Командный пакет (10–24 места): −10%' },
    { minSeats: 5,   discountPercent: 5,  label: 'Малый пакет (5–9 мест): −5%' },
    { minSeats: 1,   discountPercent: 0,  label: 'Стандарт (1–4 места): 0%' },
]);

/**
 * Вычислить процент скидки от количества докупаемых пользователей.
 */
export function calculateSeatVolumeDiscount(seats = 1) {
    const count = Math.max(0, Math.floor(Number(seats || 0)));
    for (const tier of SEAT_VOLUME_DISCOUNTS) {
        if (count >= tier.minSeats) {
            return {
                seats: count,
                discountPercent: tier.discountPercent,
                label: tier.label,
            };
        }
    }
    return { seats: count, discountPercent: 0, label: 'Без скидки' };
}

/**
 * Отдельная базовая постоянная лицензия на 10 вечных пользователей (без оборудования) —
 * для клиентов, самостоятельно приобретших автономную машину AMD Ryzen™ AI Max+ PRO 495 (192 ГБ)
 * и установивших систему через npm.
 */
export const BASE_LICENSE_PRODUCT = Object.freeze({
    sku: 'WORK-LIC-BASE-10',
    name: 'Базовая постоянная лицензия «Бизнес» ODANT-WORK (10 вечных мест, без железа)',
    priceRub: CORE_PACK_SEAT_LOTS.business * CORE_LICENSE_PRICING.perpetualSeatRub,
    baseSeats: CORE_PACK_SEAT_LOTS.business,
    perpetualBase: true,
    aiAgentsEnabled: true,
    includedSupportYears: 1,
    includedSupportTier: 'enterprise',
    description: '10 вечных конкурентных мест × 400 000 ₽ (ИИ-система включена) + 1-й год поддержки Enterprise. Цена без железа; платформа клиента — по рыночному прайсу + инсталляция.',
});

/**
 * Дополнительные услуги и товары, доступные в личном кабинете владельца.
 */
export const ADDITIONAL_PRODUCTS = Object.freeze([
    {
        id: 'installation-service',
        sku: 'WORK-SRV-INSTALL',
        title: 'Инсталляция ODANT-WORK: развёртывание, установка и настройка моделей, привязка лицензии, обучение администратора (~2 ч), гарантия работ 1 год',
        priceRub: PRICING.installationRub,
        category: 'service',
    },
    {
        id: 'ai-finetune-pack',
        sku: 'WORK-SRV-FINETUNE',
        title: 'Пакет дообучения локальных моделей ИИ (LoRA) и разработки навыков под предприятие',
        priceRub: 600_000,
        category: 'service',
    },
    {
        id: 'nas-backup-kit',
        sku: 'WORK-HW-NAS',
        title: 'Комплект резервного копирования и архивации баз организаций (NAS)',
        priceRub: 350_000,
        category: 'hardware',
    },
    {
        id: 'audit-migration-pack',
        sku: 'WORK-SRV-MIGRATION',
        title: 'Пакет переноса исторических учётных баз, справочников и остатков',
        priceRub: 450_000,
        category: 'service',
    },
]);

/**
 * Рассчитать стоимость заказа из атомов:
 * - пак (packId: start|business|corporate) + baseMode: with_hardware (железо по прайсу + инсталляция + лот вечных мест)
 *   или license_only (лот вечных мест без железа) или none (только доп. места/услуги);
 * - докупка годовых мест (лицензия 16 000 ₽ + поддержка тарифа = 21 000/26 000/31 000 ₽ за место в год);
 * - докупка вечных мест (400 000 ₽/место);
 * - продление поддержки (N мест × supportPricePerUserYearRub × годы);
 * - прочие услуги/товары (ADDITIONAL_PRODUCTS).
 * Объёмная скидка 0…−25% применяется к сумме докупаемых мест (годовые + вечные) сверх лота пака.
 * Совместимость: legacy-флаги includeBasePak / includeBaseLicenseOnly работают как пак «Бизнес» с железом / без железа.
 */
export function calculateOrderQuote({
    includeBasePak = false,
    includeBaseLicenseOnly = false,
    packId = '',
    baseMode = '',
    withHardware = null,
    hardwarePriceRub = null,
    includeInstallation = null,
    customSeats = 0,
    tier = 'business',
    addonSeats = 0,
    years = 1,
    perpetualSeats = 0,
    supportRenewalSeats = 0,
    supportTier = '',
    supportYears = 1,
    extraProductIds = [],
} = {}) {
    const tierKey = String(tier || 'business').toLowerCase();
    const tierSpec = SLA_TIERS[tierKey] || SLA_TIERS.business;
    const seats = Math.max(0, Math.floor(Number(addonSeats || 0)));
    const periodYears = Math.max(1, Math.min(5, Math.floor(Number(years || 1))));
    const perpetualCount = Math.max(0, Math.floor(Number(perpetualSeats || 0)));
    const supportSeats = Math.max(0, Math.floor(Number(supportRenewalSeats || 0)));
    const supportPeriodYears = Math.max(1, Math.min(5, Math.floor(Number(supportYears || 1))));
    const supportTierKey = String(supportTier || tier || 'business').toLowerCase();
    const supportTierSpec = SLA_TIERS[supportTierKey] || tierSpec;

    const explicitPack = String(packId || '').trim().toLowerCase();
    const pack = getPackById(explicitPack || 'business');
    let mode = String(baseMode || '').trim().toLowerCase();
    if (!mode) {
        if (includeBasePak) mode = 'with_hardware';
        else if (includeBaseLicenseOnly) mode = 'license_only';
        else if (withHardware === true) mode = 'with_hardware';
        else if (withHardware === false && (explicitPack || includeBaseLicenseOnly)) mode = 'license_only';
        else mode = 'none';
    }
    if (!['with_hardware', 'license_only', 'none'].includes(mode)) mode = 'none';
    const hasFullPak = mode === 'with_hardware';
    const hasBaseLicOnly = mode === 'license_only';
    const hasPack = hasFullPak || hasBaseLicOnly;

    // Кастомный лот: любое железо + N вечных мест от 1 (если customSeats не задан — лот пака).
    const customLot = Math.max(0, Math.floor(Number(customSeats || 0)));
    const packSeats = hasPack ? (customLot > 0 ? customLot : pack.seats) : 0;
    const packSeatsRub = packSeats * PRICING.perpetualSeatRub;
    const hardwareRub = hasFullPak ? Math.max(0, Number(hardwarePriceRub ?? pack.hardwarePriceRub) || 0) : 0;
    const installationRub = (hasFullPak && includeInstallation !== false) ? PRICING.installationRub : 0;
    const basePakPriceRub = hasFullPak ? hardwareRub + installationRub + packSeatsRub : 0;
    const baseLicenseOnlyPriceRub = hasBaseLicOnly ? packSeatsRub : 0;

    // Скидка от объёма — по суммарному числу докупаемых мест (годовые + вечные), лот пака — по прайсу.
    const volumeDiscount = calculateSeatVolumeDiscount(seats + perpetualCount);
    const volumeDiscountPercent = volumeDiscount.discountPercent;

    const addonsGrossAmountRub = seats * tierSpec.pricePerUserYearRub * periodYears;
    const addonsDiscountRub = Math.round(addonsGrossAmountRub * (volumeDiscountPercent / 100));
    const addonsAmountRub = addonsGrossAmountRub - addonsDiscountRub;
    const effectiveUnitPriceRub = seats > 0 ? Math.round(addonsAmountRub / seats) : tierSpec.pricePerUserYearRub * periodYears;
    // Декомпозиция годового места: лицензия (база партнёрской скидки) и поддержка (база скидки не входит).
    const addonsLicenseGrossAmountRub = seats * tierSpec.licensePricePerUserYearRub * periodYears;
    const addonsLicenseAmountRub = seats > 0 ? Math.round(addonsLicenseGrossAmountRub * (1 - volumeDiscountPercent / 100)) : 0;
    const addonsSupportAmountRub = Math.max(0, addonsAmountRub - addonsLicenseAmountRub);

    const perpetualGrossAmountRub = perpetualCount * PRICING.perpetualSeatRub;
    const perpetualDiscountRub = Math.round(perpetualGrossAmountRub * (volumeDiscountPercent / 100));
    const perpetualAmountRub = perpetualGrossAmountRub - perpetualDiscountRub;

    const supportRenewalGrossAmountRub = supportSeats * supportTierSpec.supportPricePerUserYearRub * supportPeriodYears;
    const supportRenewalAmountRub = supportRenewalGrossAmountRub;

    const items = [];
    if (hasFullPak) {
        if (hardwareRub > 0) {
            items.push({
                sku: pack.sku,
                title: `Платформа «${pack.name}»: ${pack.platform} (рыночная цена по прайсу на дату заказа)`,
                quantity: 1,
                unitPriceRub: hardwareRub,
                totalRub: hardwareRub,
            });
        }
        if (installationRub > 0) {
            items.push({
                sku: 'WORK-SRV-INSTALL',
                title: 'Инсталляция ODANT-WORK: развёртывание, установка и настройка моделей, привязка лицензии, обучение администратора (~2 ч), гарантия работ 1 год',
                quantity: 1,
                unitPriceRub: installationRub,
                totalRub: installationRub,
            });
        }
    }
    if (hasPack) {
        items.push({
            sku: pack.licenseSku || pack.sku,
            title: `Вечные лицензии «${pack.name}»: ${packSeats} конкурентных мест × ${PRICING.perpetualSeatRub.toLocaleString('ru-RU')} ₽ (ИИ-система включена; 1-й год поддержки Enterprise включён)`,
            quantity: packSeats,
            unitPriceRub: PRICING.perpetualSeatRub,
            totalRub: packSeatsRub,
        });
    }
    if (seats > 0) {
        const discSuffix = volumeDiscountPercent > 0 ? `, скидка −${volumeDiscountPercent}% за объём` : '';
        items.push({
            sku: `WORK-LIC-ADDON-${tierSpec.id.toUpperCase()}`,
            title: `Годовые лицензии ODANT-WORK: ${seats} раб. мест × ${periodYears} г. (уровень ${tierSpec.name}: лицензия ${tierSpec.licensePricePerUserYearRub.toLocaleString('ru-RU')} ₽ + поддержка ${tierSpec.supportPricePerUserYearRub.toLocaleString('ru-RU')} ₽ = ${tierSpec.pricePerUserYearRub.toLocaleString('ru-RU')} ₽/место/год, ${effectiveUnitPriceRub.toLocaleString('ru-RU')} ₽/место${discSuffix})`,
            quantity: seats,
            unitPriceRub: effectiveUnitPriceRub,
            totalRub: addonsAmountRub,
        });
    }
    if (perpetualCount > 0) {
        const discSuffix = volumeDiscountPercent > 0 ? `, скидка −${volumeDiscountPercent}% за объём` : '';
        items.push({
            sku: 'WORK-LIC-PERPETUAL',
            title: `Вечные лицензии ODANT-WORK: ${perpetualCount} мест × ${PRICING.perpetualSeatRub.toLocaleString('ru-RU')} ₽ (25 годовых лицензий, ИИ-система включена${discSuffix})`,
            quantity: perpetualCount,
            unitPriceRub: Math.round(perpetualAmountRub / perpetualCount),
            totalRub: perpetualAmountRub,
        });
    }
    if (supportSeats > 0) {
        items.push({
            sku: `WORK-SUP-${supportTierSpec.id.toUpperCase()}`,
            title: `Продление поддержки ODANT-WORK: ${supportSeats} мест × ${supportPeriodYears} г. (уровень ${supportTierSpec.name}, ${supportTierSpec.supportPricePerUserYearRub.toLocaleString('ru-RU')} ₽/место/год)`,
            quantity: supportSeats,
            unitPriceRub: Math.round(supportRenewalAmountRub / supportSeats),
            totalRub: supportRenewalAmountRub,
        });
    }

    let extraAmountRub = 0;
    const extraIds = Array.isArray(extraProductIds) ? extraProductIds : [];
    for (const pid of extraIds) {
        const prod = ADDITIONAL_PRODUCTS.find(p => p.id === pid || p.sku === pid);
        if (!prod) continue;
        // Инсталляция уже включена в пак с железом — не задваиваем.
        if (prod.sku === 'WORK-SRV-INSTALL' && installationRub > 0) continue;
        extraAmountRub += prod.priceRub;
        items.push({
            sku: prod.sku,
            title: prod.title,
            quantity: 1,
            unitPriceRub: prod.priceRub,
            totalRub: prod.priceRub,
        });
    }

    const totalAmountRub = basePakPriceRub + baseLicenseOnlyPriceRub + addonsAmountRub + perpetualAmountRub + supportRenewalAmountRub + extraAmountRub;
    // База партнёрской скидки — только лицензии на конкурентные места (лот пака + годовые лицензии + вечные места);
    // железо, инсталляция, поддержка, продление и услуги в неё не входят.
    const licenseAmountRub = packSeatsRub + perpetualAmountRub + addonsLicenseAmountRub;

    return {
        includeBasePak: hasFullPak,
        includeBaseLicenseOnly: hasBaseLicOnly,
        packId: pack.id,
        packName: pack.name,
        packPlatform: pack.platform,
        baseMode: mode,
        hardwareAmountRub: hardwareRub,
        installationAmountRub: installationRub,
        basePakPriceRub,
        baseLicenseOnlyPriceRub,
        baseSeats: packSeats,
        includedSupportYears: hasPack ? PRICING.includedSupportYears : 0,
        includedSupportTier: PRICING.includedSupportTier,
        tier: tierSpec.id,
        tierName: tierSpec.name,
        pricePerUserYearRub: tierSpec.pricePerUserYearRub,
        licensePricePerUserYearRub: tierSpec.licensePricePerUserYearRub,
        supportPricePerUserYearRub: tierSpec.supportPricePerUserYearRub,
        addonSeats: seats,
        years: periodYears,
        volumeDiscountPercent,
        volumeDiscountLabel: volumeDiscount.label,
        addonsGrossAmountRub,
        addonsDiscountRub,
        addonsAmountRub,
        addonsLicenseAmountRub,
        addonsSupportAmountRub,
        licenseAmountRub,
        perpetualSeats: perpetualCount,
        perpetualGrossAmountRub,
        perpetualDiscountRub,
        perpetualAmountRub,
        supportRenewalSeats: supportSeats,
        supportRenewalYears: supportPeriodYears,
        supportRenewalTier: supportTierSpec.id,
        supportRenewalTierName: supportTierSpec.name,
        supportRenewalAmountRub,
        extraAmountRub,
        totalAmountRub,
        reactionMinutes: tierSpec.reactionMinutes,
        reactionLabel: tierSpec.reactionLabel,
        ticketsAdded: seats * tierSpec.ticketsLimitPerSeatYear * periodYears,
        items,
    };
}

/**
 * Параметры партнёрской программы и региональной франшизы ODANT-WORK:
 * - Базовый паушальный взнос = 500 000 ₽ (корректируется пропорционально экономическому индексу региона).
 * - Сразу при резервировании франшизы вносится невозвратный залог = 100 000 ₽, полная оплата паушального взноса — в течение 1 года (12 мес.).
 * - Максимальное количество франшиз в регионе пропорционально населению региона (partnersPerMillion * populationMillions, мин. 1).
 * - Партнёрская скидка растёт пропорционально годовому объёму продаж ЛИЦЕНЗИЙ (на места) от 10% до 50%.
 *   Скидка применяется только к лицензиям на конкурентные места (вечные и годовые); железо, услуги,
 *   поддержка и хаб-подписки партнёр поставляет клиенту самостоятельно (100% его дохода, без скидки).
 */
export const FRANCHISE_PROGRAM = Object.freeze({
    baseFranchiseFeeRub: 500_000,           // Базовый паушальный взнос (500 тыс. ₽ при экономическом индексе 1.0)
    reservationDepositRub: 100_000,         // Невозвратный залог сразу за резервирование региональной франшизы (100 тыс. ₽)
    fullPaymentPeriodMonths: 12,            // Срок полной оплаты паушального взноса — в течение 1 года (12 месяцев)
    fullPaymentPeriodYears: 1,              // 1 год на полную оплату паушального взноса после резервирования
    partnersPerMillionPopulation: 1,        // Норматив квоты партнёров: 1 франшиза на 1 млн населения региона
    minDiscountPercent: 10,                 // Начальная партнёрская скидка (10%)
    maxDiscountPercent: 50,                 // Максимальная партнёрская скидка (50%)
    maxDiscountAnnualSalesRub: 50_000_000,  // Годовой объём продаж лицензий (50 млн ₽), при котором достигается скидка 50%
    discountBase: 'seat-licenses-only',     // Скидка только на лицензии на места (вечные и годовые)
    hardwareWarrantyYears: 1,               // Годовая гарантия на оборудование, предоставляемая партнёром
    includedSupportSeats: 10,               // При активации франшизы партнёр автоматически получает 10 вечных лицензий для своего сервера поддержки
    includedSupportLicenseTitle: 'Сервер поддержки франчайзера (10 вечных лицензий)',
    partnerOperationsModel: Object.freeze([
        'При активации франшизы партнёр автоматически получает базовую вечную лицензию на 10 рабочих мест для своего регионального сервера поддержки в сети WORK (/NODES)',
        'Партнёр самостоятельно закупает аппаратную платформу (AMD Ryzen™ AI Max+ PRO 495 · Radeon™ 8065S · 192 ГБ RAM · SSD 4 ТБ)',
        'Партнёр устанавливает ODANT-WORK, систему учёта, документооборота, процессов и 4 локальные модели ИИ',
        'Партнёр самостоятельно привязывает оборудование (HWID + #system/node-key.json) и выдаёт лицензии клиентам',
        'Партнёр предоставляет клиенту годовую гарантию (1 год) на поставленное оборудование',
    ]),
    partnerRevenueStreams: Object.freeze([
        {
            id: 'pak-license-margin',
            title: 'Продажа лицензий на конкурентные места (скидка 10% → 50%)',
            share: 'Скидка партнёра 10%→50% только от стоимости лицензий на места (вечные и годовые) пропорционально годовому объёму продаж лицензий; железо, услуги и подписки партнёр поставляет клиенту самостоятельно (100% его дохода)',
            recommendedAvgRub: 1_500_000,
        },
        {
            id: 'nas-backup-hardware',
            title: 'Поставка NAS-систем для резервного копирования',
            share: '100% доход партнёра',
            description: 'Поставка и настройка сетевых хранилищ NAS для автоматической архивации и резервного копирования баз организаций',
            recommendedAvgRub: 350_000,
        },
        {
            id: 'inference-hardware',
            title: 'Оборудование для инференса и ИИ-кластеров',
            share: '100% доход партнёра',
            description: 'Поставка дополнительных GPU-серверов, нейроускорителей и вычислительных узлов для масштабирования инференса',
            recommendedAvgRub: 1_200_000,
        },
        {
            id: 'partner-model-api',
            title: 'Собственный платный API партнёра к моделям ИИ',
            share: '100% регулярный (ARR) доход партнёра',
            description: 'Подключение клиентов к собственному модельному кластеру партнёра по платной подписке (провайдер в /MODELS)',
            recommendedAvgRub: 360_000,
        },
        {
            id: 'partner-tech-support',
            title: 'Техническая поддержка и сервисное сопровождение',
            share: 'Доход партнёра по договорам SLA и гарантийному обслуживанию',
            description: 'Первая и вторая линия техподдержки предприятий региона, администрирование серверов и регламентное ТО',
            recommendedAvgRub: 240_000,
        },
        {
            id: 'agent-training-skills',
            title: 'Дообучение ИИ-агентов (LoRA) и разработка навыков (skills)',
            share: '100% проектный доход партнёра',
            description: 'Сборка датасетов предприятия, дообучение моделей под отраслевую специфику, создание навыков (skills) и процессных схем',
            recommendedAvgRub: 600_000,
        },
    ]),
});

/**
 * Перечень всех субъектов Российской Федерации для партнёрской программы:
 * численность населения (populationMillions — определяет квоту франшиз), ВРП (grpTrillionRub, оценка)
 * и экономический индекс (economicIndex — множитель базовой стоимости франшизы).
 * Контуры субъектов для интерактивной карты лежат в assets/russia-regions.json (по коду субъекта).
 * Служебный «Типовой регион» (RU-REG, hidden) используется для расчётов и на витрине не показывается.
 */
const region = (code, name, district, populationMillions, grpTrillionRub, economicIndex, extra = {}) => Object.freeze({
    code,
    name,
    district,
    populationMillions,
    grpTrillionRub,
    activeEnterprises: Math.round(populationMillions * 22_000 / 1000) * 1000,
    economicIndex,
    ...extra,
});

export const FEDERAL_DISTRICTS = Object.freeze({
    'ЦФО': 'Центральный',
    'СЗФО': 'Северо-Западный',
    'ЮФО': 'Южный',
    'СКФО': 'Северо-Кавказский',
    'ПФО': 'Приволжский',
    'УФО': 'Уральский',
    'СФО': 'Сибирский',
    'ДФО': 'Дальневосточный',
});

export const REGIONS_CATALOG = Object.freeze([
    // Центральный федеральный округ
    region('RU-MOW', 'Москва', 'ЦФО', 13.1, 28.5, 2.0, { activeEnterprises: 620_000 }),
    region('RU-MOS', 'Московская область', 'ЦФО', 8.6, 8.4, 1.4, { activeEnterprises: 185_000 }),
    region('RU-BEL', 'Белгородская область', 'ЦФО', 1.5, 1.4, 0.9),
    region('RU-BRY', 'Брянская область', 'ЦФО', 1.15, 0.6, 0.7),
    region('RU-VLA', 'Владимирская область', 'ЦФО', 1.33, 0.75, 0.8),
    region('RU-VOR', 'Воронежская область', 'ЦФО', 2.3, 1.5, 0.9),
    region('RU-IVA', 'Ивановская область', 'ЦФО', 0.91, 0.35, 0.6),
    region('RU-KLU', 'Калужская область', 'ЦФО', 1.07, 0.8, 0.8),
    region('RU-KOS', 'Костромская область', 'ЦФО', 0.57, 0.3, 0.6),
    region('RU-KRS', 'Курская область', 'ЦФО', 1.07, 0.8, 0.8),
    region('RU-LIP', 'Липецкая область', 'ЦФО', 1.12, 1.0, 0.9),
    region('RU-ORL', 'Орловская область', 'ЦФО', 0.7, 0.35, 0.6),
    region('RU-RYA', 'Рязанская область', 'ЦФО', 1.08, 0.65, 0.8, { headquarters: true }),
    region('RU-SMO', 'Смоленская область', 'ЦФО', 0.88, 0.45, 0.7),
    region('RU-TAM', 'Тамбовская область', 'ЦФО', 0.97, 0.5, 0.7),
    region('RU-TVE', 'Тверская область', 'ЦФО', 1.21, 0.7, 0.8),
    region('RU-TUL', 'Тульская область', 'ЦФО', 1.5, 1.1, 0.9),
    region('RU-YAR', 'Ярославская область', 'ЦФО', 1.2, 0.9, 0.9),

    // Северо-Западный федеральный округ
    region('RU-SPE', 'Санкт-Петербург', 'СЗФО', 5.6, 11.2, 1.6, { activeEnterprises: 245_000 }),
    region('RU-LEN', 'Ленинградская область', 'СЗФО', 2.0, 1.8, 1.0),
    region('RU-KGD', 'Калининградская область', 'СЗФО', 1.0, 0.9, 0.9),
    region('RU-MUR', 'Мурманская область', 'СЗФО', 0.7, 1.2, 1.0),
    region('RU-ARK', 'Архангельская область', 'СЗФО', 0.96, 1.1, 0.9),
    region('RU-NEN', 'Ненецкий автономный округ', 'СЗФО', 0.04, 0.35, 0.6),
    region('RU-VLG', 'Вологодская область', 'СЗФО', 1.1, 1.1, 0.9),
    region('RU-KR', 'Республика Карелия', 'СЗФО', 0.52, 0.45, 0.7),
    region('RU-KO', 'Республика Коми', 'СЗФО', 0.72, 0.9, 0.9),
    region('RU-NGR', 'Новгородская область', 'СЗФО', 0.58, 0.4, 0.7),
    region('RU-PSK', 'Псковская область', 'СЗФО', 0.58, 0.25, 0.6),

    // Южный федеральный округ
    region('RU-KDA', 'Краснодарский край', 'ЮФО', 5.8, 4.3, 1.3, { activeEnterprises: 120_000 }),
    region('RU-ROS', 'Ростовская область', 'ЮФО', 4.2, 2.6, 1.0),
    region('RU-VGG', 'Волгоградская область', 'ЮФО', 2.5, 1.4, 0.9),
    region('RU-AST', 'Астраханская область', 'ЮФО', 0.95, 0.6, 0.8),
    region('RU-AD', 'Республика Адыгея', 'ЮФО', 0.5, 0.15, 0.6),
    region('RU-KL', 'Республика Калмыкия', 'ЮФО', 0.26, 0.1, 0.5),
    region('RU-CR', 'Республика Крым', 'ЮФО', 1.91, 0.75, 0.8),
    region('RU-SEV', 'Севастополь', 'ЮФО', 0.56, 0.2, 0.8),
    region('RU-DPR', 'Донецкая Народная Республика', 'ЮФО', 2.29, null, 0.6),
    region('RU-LPR', 'Луганская Народная Республика', 'ЮФО', 1.32, null, 0.6),
    region('RU-ZAP', 'Запорожская область', 'ЮФО', 0.49, null, 0.6),
    region('RU-KHE', 'Херсонская область', 'ЮФО', 0.36, null, 0.6),

    // Северо-Кавказский федеральный округ
    region('RU-STA', 'Ставропольский край', 'СКФО', 2.9, 1.3, 0.9),
    region('RU-DA', 'Республика Дагестан', 'СКФО', 3.2, 1.0, 0.8),
    region('RU-CE', 'Чеченская Республика', 'СКФО', 1.53, 0.35, 0.6),
    region('RU-KB', 'Кабардино-Балкарская Республика', 'СКФО', 0.9, 0.25, 0.6),
    region('RU-SE', 'Республика Северная Осетия — Алания', 'СКФО', 0.68, 0.2, 0.6),
    region('RU-IN', 'Республика Ингушетия', 'СКФО', 0.52, 0.1, 0.5),
    region('RU-KC', 'Карачаево-Черкесская Республика', 'СКФО', 0.47, 0.13, 0.5),

    // Приволжский федеральный округ
    region('RU-TA', 'Республика Татарстан', 'ПФО', 4.0, 4.6, 1.3, { activeEnterprises: 98_000 }),
    region('RU-BA', 'Республика Башкортостан', 'ПФО', 4.1, 2.4, 1.0),
    region('RU-NIZ', 'Нижегородская область', 'ПФО', 3.1, 2.5, 1.1),
    region('RU-SAM', 'Самарская область', 'ПФО', 3.1, 2.6, 1.1),
    region('RU-PER', 'Пермский край', 'ПФО', 2.5, 2.1, 1.0),
    region('RU-SAR', 'Саратовская область', 'ПФО', 2.4, 1.3, 0.9),
    region('RU-ORE', 'Оренбургская область', 'ПФО', 1.84, 1.6, 0.9),
    region('RU-UD', 'Удмуртская Республика', 'ПФО', 1.5, 1.0, 0.9),
    region('RU-PNZ', 'Пензенская область', 'ПФО', 1.24, 0.6, 0.7),
    region('RU-ULY', 'Ульяновская область', 'ПФО', 1.18, 0.6, 0.7),
    region('RU-CU', 'Чувашская Республика', 'ПФО', 1.17, 0.45, 0.7),
    region('RU-KIR', 'Кировская область', 'ПФО', 1.12, 0.5, 0.7),
    region('RU-MO', 'Республика Мордовия', 'ПФО', 0.76, 0.3, 0.6),
    region('RU-ME', 'Республика Марий Эл', 'ПФО', 0.67, 0.25, 0.6),

    // Уральский федеральный округ
    region('RU-SVE', 'Свердловская область', 'УФО', 4.2, 4.2, 1.3, { activeEnterprises: 112_000 }),
    region('RU-CHE', 'Челябинская область', 'УФО', 3.4, 2.5, 1.0),
    region('RU-TYU', 'Тюменская область', 'УФО', 1.6, 1.9, 1.1),
    region('RU-KHM', 'ХМАО — Югра', 'УФО', 1.7, 6.9, 1.5),
    region('RU-YAN', 'Ямало-Ненецкий автономный округ', 'УФО', 0.5, 5.4, 1.4),
    region('RU-KGN', 'Курганская область', 'УФО', 0.76, 0.3, 0.6),

    // Сибирский федеральный округ
    region('RU-NVS', 'Новосибирская область', 'СФО', 2.8, 2.3, 1.1, { activeEnterprises: 82_000 }),
    region('RU-KYA', 'Красноярский край', 'СФО', 2.9, 3.5, 1.2),
    region('RU-KEM', 'Кемеровская область — Кузбасс', 'СФО', 2.6, 2.2, 1.0),
    region('RU-IRK', 'Иркутская область', 'СФО', 2.3, 2.4, 1.1),
    region('RU-ALT', 'Алтайский край', 'СФО', 2.1, 1.1, 0.8),
    region('RU-OMS', 'Омская область', 'СФО', 1.8, 1.1, 0.9),
    region('RU-TOM', 'Томская область', 'СФО', 1.1, 0.9, 0.9),
    region('RU-KK', 'Республика Хакасия', 'СФО', 0.53, 0.35, 0.7),
    region('RU-TY', 'Республика Тыва', 'СФО', 0.34, 0.1, 0.5),
    region('RU-AL', 'Республика Алтай', 'СФО', 0.21, 0.07, 0.5),

    // Дальневосточный федеральный округ
    region('RU-PRI', 'Приморский край', 'ДФО', 1.8, 1.7, 1.0),
    region('RU-KHA', 'Хабаровский край', 'ДФО', 1.3, 1.3, 1.0),
    region('RU-SA', 'Республика Саха (Якутия)', 'ДФО', 1.0, 2.0, 1.1),
    region('RU-ZAB', 'Забайкальский край', 'ДФО', 0.98, 0.55, 0.7),
    region('RU-BU', 'Республика Бурятия', 'ДФО', 0.97, 0.4, 0.7),
    region('RU-AMU', 'Амурская область', 'ДФО', 0.75, 0.6, 0.8),
    region('RU-SAK', 'Сахалинская область', 'ДФО', 0.46, 1.6, 1.1),
    region('RU-KAM', 'Камчатский край', 'ДФО', 0.29, 0.35, 0.8),
    region('RU-YEV', 'Еврейская автономная область', 'ДФО', 0.15, 0.08, 0.5),
    region('RU-MAG', 'Магаданская область', 'ДФО', 0.14, 0.4, 0.8),
    region('RU-CHU', 'Чукотский автономный округ', 'ДФО', 0.05, 0.15, 0.6),

    // Служебный типовой регион для расчётов (на витрине не показывается)
    region('RU-REG', 'Типовой регион РФ (до 1 млн чел.)', 'РФ', 1.0, 0.9, 0.5, { hidden: true, activeEnterprises: 25_000 }),
]);

/**
 * Программа обучения и сертификации специалистов партнёров ODANT-WORK.
 */
export const PARTNER_TRAINING_TRACKS = Object.freeze([
    {
        id: 'pak-ai-engineer',
        title: 'Сертифицированный инженер ПАК и локального ИИ ODANT-WORK',
        code: 'WORK-CERT-ENG',
        hours: 40,
        passScore: 80,
        requiredForFranchise: true,
        topics: [
            'Архитектура ПАК на AMD Ryzen™ AI Max+ PRO 495 и Radeon™ 8065S (192 ГБ Unified RAM, SSD 4 ТБ) и профилирование памяти',
            'Администрирование предустановленных типов моделей: большая языковая модель (LLM), голосовая модель (ASR/TTS), генерация изображений и векторный поиск (Embedding)',
            'Сборка корпоративных датасетов и дообучение моделей в контуре предприятия',
            'Аппаратная привязка лицензий (HWID + #system/node-key.json) и закрытый контур безопасности',
        ],
    },
    {
        id: 'accounting-architect',
        title: 'Сертифицированный архитектор систем учёта, документооборота и процессов ODANT-WORK',
        code: 'WORK-CERT-ACC',
        hours: 48,
        passScore: 80,
        requiredForFranchise: true,
        topics: [
            'Встроенная система учёта (/PLUGINS/Accounting): справочники $catalog, виртуальные справочники $virtual, план счетов $account',
            'Явная двойная запись, проведение операций $operation, сторно и двухэтапные субаналитики',
            'Отчётность корпоративного стандарта: Оборотно-сальдовая ведомость, Анализ счёта, Обороты счёта, Журнал проводок',
            'Построение сквозного документооборота, управления процессами и перенос исторических данных в изолированные БД организаций',
        ],
    },
    {
        id: 'platform-developer',
        title: 'Сертифицированный разработчик модулей и ИИ-агентов ODANT-WORK',
        code: 'WORK-CERT-DEV',
        hours: 36,
        passScore: 75,
        requiredForFranchise: false,
        topics: [
            'Трёхосевое наследование метаданных ODANT-WORK (Types → Ancestor → Parent → Class)',
            'Разработка представлений work-form на компонентах ODA и серверных методов шлюза',
            'Создание прикладных навыков (skills), инструментов и триггеров для ИИ-консультанта',
            'Федерация серверов NODES и подключение периферии через LAN / MCP',
        ],
    },
    {
        id: 'sales-sla-manager',
        title: 'Сертифицированный эксперт по продажам и сопровождению ODANT-WORK',
        code: 'WORK-CERT-SLS',
        hours: 24,
        passScore: 75,
        requiredForFranchise: true,
        topics: [
            'Экономическое обоснование внедрения ODANT-WORK (10 вечных лицензий + 1 год поддержки Enterprise + локальный ИИ в собственном контуре)',
            'Лицензионная политика: расчёт конкурентных сессий со скидками от объёма и подбор тарифов SLA (Start / Business / Enterprise)',
            'Регламент первой и второй линии поддержки через боты MAX, Telegram и VK',
        ],
    },
]);

/**
 * Рассчитать максимальное число франшиз (квоту партнёров) для региона пропорционально численности населения.
 */
export function calculateRegionPartnerQuota(populationMillions = 1.0) {
    const pop = Math.max(0.1, Number(populationMillions || 1.0));
    return Math.max(1, Math.round(pop * FRANCHISE_PROGRAM.partnersPerMillionPopulation));
}

/**
 * Рассчитать фиксированную стоимость региональной франшизы пропорционально экономическим характеристикам региона,
 * невозвратный залог резервирования (100 000 ₽) и квоту франшиз пропорционально населению региона.
 */
export function calculateFranchiseFee(regionCodeOrIndex = 'RU-SVE', customPopulationMillions = null) {
    let region = null;
    let economicIndex = 1.0;
    let populationMillions = 1.0;

    if (typeof regionCodeOrIndex === 'number') {
        economicIndex = Math.max(0.2, regionCodeOrIndex);
        populationMillions = customPopulationMillions != null ? Math.max(0.1, Number(customPopulationMillions)) : 1.0;
    }
    else {
        region = REGIONS_CATALOG.find(r => r.code === regionCodeOrIndex || r.name.toLowerCase() === String(regionCodeOrIndex).toLowerCase())
            || REGIONS_CATALOG[0];
        economicIndex = region.economicIndex;
        populationMillions = customPopulationMillions != null ? Math.max(0.1, Number(customPopulationMillions)) : region.populationMillions;
    }

    const franchiseFeeRub = Math.round(FRANCHISE_PROGRAM.baseFranchiseFeeRub * economicIndex);
    const reservationDepositRub = FRANCHISE_PROGRAM.reservationDepositRub;
    const maxPartnersQuota = calculateRegionPartnerQuota(populationMillions);

    return {
        regionCode: region?.code || 'CUSTOM',
        regionName: region?.name || 'Выбранный регион',
        district: region?.district || 'РФ',
        hidden: !!region?.hidden,
        headquarters: !!region?.headquarters,
        populationMillions,
        maxPartnersQuota,
        grpTrillionRub: region?.grpTrillionRub ?? null,
        activeEnterprises: region?.activeEnterprises ?? null,
        economicIndex,
        baseFranchiseFeeRub: FRANCHISE_PROGRAM.baseFranchiseFeeRub,
        franchiseFeeRub,
        reservationDepositRub,
        remainingAfterDepositRub: Math.max(0, franchiseFeeRub - reservationDepositRub),
        fullPaymentPeriodMonths: FRANCHISE_PROGRAM.fullPaymentPeriodMonths,
        fullPaymentPeriodYears: FRANCHISE_PROGRAM.fullPaymentPeriodYears,
    };
}

/**
 * Рассчитать партнёрскую скидку пропорционально годовому объёму продаж:
 * - Начальная скидка (при 0 ₽ продаж) = 10%
 * - Максимальная скидка (при >= maxDiscountAnnualSalesRub) = 50%
 * - Между ними — прямая пропорция от годового объёма продаж.
 */
export function calculatePartnerDiscount(annualSalesRub = 0) {
    const sales = Math.max(0, Number(annualSalesRub || 0));
    const { minDiscountPercent, maxDiscountPercent, maxDiscountAnnualSalesRub } = FRANCHISE_PROGRAM;
    const ratio = Math.min(1, sales / maxDiscountAnnualSalesRub);
    const rawDiscount = minDiscountPercent + ratio * (maxDiscountPercent - minDiscountPercent);
    const discountPercent = Math.round(rawDiscount * 10) / 10;

    let statusLevel = 'Start Partner (10%+)';
    if (discountPercent >= 50)
        statusLevel = 'Diamond Franchise (50%)';
    else if (discountPercent >= 40)
        statusLevel = 'Platinum Franchise (40%+)';
    else if (discountPercent >= 30)
        statusLevel = 'Gold Franchise (30%+)';
    else if (discountPercent >= 20)
        statusLevel = 'Silver Franchise (20%+)';

    return {
        annualSalesRub: sales,
        discountPercent,
        statusLevel,
        minDiscountPercent,
        maxDiscountPercent,
        maxDiscountAnnualSalesRub,
        nextTargetSalesRub: sales >= maxDiscountAnnualSalesRub ? 0 : maxDiscountAnnualSalesRub - sales,
    };
}

/**
 * Полный расчёт экономики партнёра-франчайзи.
 * dealRetailAmountRub — сумма лицензий на места (по умолчанию базовая лицензия «Бизнес» 4 млн ₽):
 * партнёрская скидка применяется только к лицензиям; железо и услуги — 100% доход партнёра.
 */
export function calculatePartnerEconomics({
    regionCode = 'RU-SVE',
    annualSalesRub = 0,
    dealRetailAmountRub = BASE_LICENSE_PRODUCT.priceRub,
    extraServices = {},
} = {}) {
    const franchise = calculateFranchiseFee(regionCode);
    const discount = calculatePartnerDiscount(annualSalesRub);
    const retailRub = Math.max(0, Number(dealRetailAmountRub || 0));
    const partnerMarginRub = Math.round(retailRub * (discount.discountPercent / 100));
    const netToVendorRub = retailRub - partnerMarginRub;

    const nasBackupRub = Math.max(0, Number(extraServices.nasBackupRub ?? 350_000));
    const inferenceHardwareRub = Math.max(0, Number(extraServices.inferenceHardwareRub ?? 0));
    const modelApiAnnualRub = Math.max(0, Number(extraServices.modelApiAnnualRub ?? 360_000));
    const techSupportRub = Math.max(0, Number(extraServices.techSupportRub ?? 240_000));
    const agentTrainingSkillsRub = Math.max(0, Number(extraServices.agentTrainingSkillsRub ?? 600_000));

    const totalExtraRevenueRub = nasBackupRub + inferenceHardwareRub + modelApiAnnualRub + techSupportRub + agentTrainingSkillsRub;
    const totalPartnerIncomePerClientRub = partnerMarginRub + totalExtraRevenueRub;

    return {
        franchise,
        discount,
        deal: {
            retailAmountRub: retailRub,
            discountPercent: discount.discountPercent,
            partnerMarginRub,
            netToVendorRub,
        },
        extraRevenue: {
            nasBackupRub,
            inferenceHardwareRub,
            modelApiAnnualRub,
            techSupportRub,
            agentTrainingSkillsRub,
            totalExtraRevenueRub,
        },
        totalPartnerIncomePerClientRub,
        revenueStreamsCatalog: FRANCHISE_PROGRAM.partnerRevenueStreams,
        operationsModel: FRANCHISE_PROGRAM.partnerOperationsModel,
    };
}

/**
 * Публичный договор-оферта ODANT-WORK (ст. 435, 437, 1286 ГК РФ и ФЗ № 63-ФЗ «Об электронной подписи»).
 * Подписание оферты простой электронной подписью (ПЭП) в личном кабинете обязательно перед оформлением
 * любого заказа комплекса, докупкой годовых лицензий, оплатой или резервированием региональной франшизы.
 */
export const PUBLIC_OFERTA = Object.freeze({
    version: 'ODANT-WORK-OFERTA-2026.2',
    updatedAt: '29.12.2026',
    title: 'Публичный договор-оферта на поставку ПАК ODANT-WORK, предоставление неисключительных лицензий, техническую поддержку (SLA) и резервирование региональной франшизы',
    vendor: VENDOR_CONTACTS,
    sections: Object.freeze([
        {
            number: '1',
            title: 'Общие положения и предмет Договора-оферты',
            text: 'Настоящий документ является официальным публичным предложением (офертой) ООО «БИС» (ИНН 6234049193, ОГРН 1076234013712, г. Рязань, ул. Ленина, 47), именуемого далее «Правообладатель», заключить договор на поставку программно-аппаратного комплекса ODANT-WORK, предоставление права использования ПО (простой неисключительной лицензии), сопровождение по уровню SLA и/или резервирование и активацию региональной партнёрской франшизы с любым юридическим лицом или индивидуальным предпринимателем («Заказчик / Партнёр»).',
        },
        {
            number: '2',
            title: 'Атомарные единицы ценообразования, комплектация паков и инсталляция',
            text: 'Цена формируется из атомарных единиц: годовая лицензия на 1 конкурентное место — 16 000 ₽ (ИИ-система включена); вечное конкурентное место — 400 000 ₽ (25 годовых лицензий; право использования бессрочно, привязано к HWID оборудования и криптографическому ключу узла #system/node-key.json); годовая поддержка на 1 место — Start 5 000 ₽, Business 10 000 ₽, Enterprise 15 000 ₽; инсталляция — 100 000 ₽ (развёртывание, установка и настройка моделей, привязка лицензии, обучение администратора, гарантия работ 1 год). Железо поставляется по рыночной цене из прайса Правообладателя на дату заказа (прайс обновляется ежемесячно) + инсталляция. Паки: «Старт» (AMD Ryzen™ AI Max+ 395, 128 ГБ, SSD 2 ТБ, 3 вечных места), «Бизнес» (AMD Ryzen™ AI Max+ PRO 495, 192 ГБ, SSD 4 ТБ, 10 вечных мест), «Корпорация» (топ-платформа, 20 вечных мест, под заказ); в каждый пак входит 1-й год поддержки Enterprise на места лота. Цены паков публикуются «от» и определяются как железо + инсталляция + лот вечных мест. Цена заказа фиксируется в счёте/заказе на дату оформления; ввиду рыночной волатильности цен на оборудование Правообладатель вправе пересматривать прайс ежемесячно. По истечении первого года поддержки вечные лицензии продолжают работать бессрочно; продление поддержки и докупка мест осуществляются по желанию Заказчика.',
        },
        {
            number: '3',
            title: 'Годовые и вечные места, продление поддержки (SLA) и скидки от объёма',
            text: 'Годовое конкурентное место предоставляется сроком от 1 до 5 лет и состоит из лицензии 16 000 ₽/год и поддержки выбранного уровня: Start — 5 000 ₽ (всего 21 000 ₽/место/год; до 12 обращений, реакция до 8 раб. ч.), Business — 10 000 ₽ (всего 26 000 ₽/место/год; до 48 обращений, реакция до 2 ч., каналы хаба), Enterprise — 15 000 ₽ (всего 31 000 ₽/место/год; безлимит обращений, реакция до 15 мин 24/7, выделенный инженер, каналы хаба). Продление поддержки — N мест × тариф × годы. Вечные места докупаются по 400 000 ₽/место. При единовременной докупке мест (годовых и/или вечных) сверх лота пака применяется объёмная скидка 5–25% (от 5 мест); лот пака идёт по прайсу без скидки. Выпуск и продление лицензий удостоверяются цифровым сертификатом Ed25519 (протокол WORK-LIC-v1). Коды входа через хаб бесплатны для всех тарифов.',
        },
        {
            number: '4',
            title: 'Региональная франшиза, сервер поддержки (10 вечных лицензий) и невозвратный залог',
            text: 'Квота региональных партнёров-франчайзи в каждом субъекте РФ пропорциональна численности населения региона (не более 1 франшизы в одном субъекте РФ на одну компанию). Фиксированный паушальный взнос равен 500 000 ₽, умноженным на экономический индекс выбранного субъекта РФ. При оформлении заявки на резервирование франшизы Партнёр оплачивает невозвратный залог в размере 100 000 ₽ через ЮKassa (срок оплаты резерва — 15 минут). После поступления оплаты невозвратного залога за Партнёром закрепляется региональная квота, автоматически активируется статус партнёра-франчайзера (стартовая скидка 10%), автоматически выпускается базовая вечная лицензия на 10 рабочих мест для развёртывания регионального сервера поддержки Партнёра в сети WORK (/NODES), а сумма 100 000 ₽ засчитывается в счёт паушального взноса. Партнёрская скидка 10%→50% растёт пропорционально годовому объёму продаж лицензий на конкурентные места (50% при объёме 50 млн ₽/год) и применяется только к стоимости лицензий (вечных и годовых); железо, услуги, поддержка и хаб-подписки реализуются Партнёром клиенту самостоятельно по его ценам и в скидке Правообладателя не участвуют. Оставшаяся часть паушального взноса погашается по помесячному графику в течение 12 (двенадцати) месяцев с даты оплаты залога. При отказе Партнёра от франшизы или просрочке оплаты графика квота в регионе освобождается, а уплаченный залог 100 000 ₽ является невозвратным и возврату не подлежит.',
        },
        {
            number: '5',
            title: 'Порядок расчётов и фискализация (ЮKassa · 54-ФЗ)',
            text: 'Все расчёты по настоящему Договору производятся в рублях РФ через авторизованный платёжный шлюз ЮKassa (API v3) с формированием кассового чека в соответствии с 54-ФЗ либо по безналичному счёту для юридических лиц. Исполнение обязательств по выпуску/обновлению сертификата лицензии или закреплению квоты франшизы происходит автоматически в момент подтверждения оплаты. Рыночная цена оборудования и цены пакетов «от» могут пересматриваться ежемесячно; итоговая цена фиксируется в счёте-договоре на дату оформления заказа.',
        },
        {
            number: '6',
            title: 'Акцепт оферты простой электронной подписью (ПЭП)',
            text: 'В соответствии со ст. 438 ГК РФ и ст. 6 ФЗ № 63-ФЗ «Об электронной подписи», регистрация Заказчика в личном кабинете на сайте license.odant.org с указанием реквизитов организации (наименование, ИНН, корпоративный email, ФИО представителя) и установка отметки о согласии с условиями настоящей Оферты признаются полным и безоговорочным акцептом Договора-оферты простой электронной подписью (ПЭП), равнозначным договору, подписанному собственноручно.',
        },
        {
            number: '7',
            title: 'Реквизиты Правообладателя',
            text: 'ООО «БИС» · ИНН 6234049193 · ОГРН 1076234013712 · Адрес: 390000, г. Рязань, ул. Ленина, 47 · Тел.: +7 (4912) 77-70-21, +7 (4912) 77-70-22 · Сайт: https://www.odant.ru',
        },
    ]),
});

