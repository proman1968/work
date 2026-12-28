/**
 * Единая точка применения темы интерфейса из настроек пользователя.
 *
 * Канон значений — `WORK.userSettings.themeMode/themeAccent` (поле `settings` в личном
 * `class.js`, запись через `WORK.saveUserSettings` → `writeOwnSettings`: универсальная
 * ветка скалярных ключей + WS-синхронизация). `localStorage` (`oda.theme`) — только кэш
 * для быстрого старта, его пишет `ODAStyles.setTheme`; прямая запись в LS без сервера запрещена.
 *
 * Валидация в древесном слое: mode ∈ light/dark/system, accent ∈ THEME_ACCENTS;
 * невалидные значения игнорируются, отсутствие ключей НЕ сбрасывает локальную тему.
 * Синхронизация между вкладками/устройствами — существующий канал `work-user-settings`
 * (client.js `_applyUserSettings` → событие `user-settings` на `WORK.authEvents`).
 */
import ODAStyles from '/oda/tools/styles/styles.js';

const THEME_MODES = ['light', 'dark', 'system'];

/**
 * Валидные themeMode/themeAccent из settings (только валидные ключи).
 * Отсутствие ключей или обоих невалидных значений → null (не сброс).
 */
export function normalizeUserTheme(settings) {
    if (!settings || typeof settings !== 'object')
        return null;
    const out = {};
    if (typeof settings.themeMode === 'string' && THEME_MODES.includes(settings.themeMode))
        out.themeMode = settings.themeMode;
    if (typeof settings.themeAccent === 'string' && Object.hasOwn(ODAStyles.THEME_ACCENTS, settings.themeAccent))
        out.themeAccent = settings.themeAccent;
    return Object.keys(out).length ? out : null;
}

/** Применить серверную тему: сервер → кэш LS через ODAStyles.setTheme. Невалидное/отсутствующее — no-op. */
export function applyUserTheme(settings) {
    const t = normalizeUserTheme(settings);
    if (!t)
        return null;
    return ODAStyles.setTheme({ mode: t.themeMode, accent: t.themeAccent });
}

/** Singleton-подписка на синхронизацию настроек: одна на контекст, без дублей. */
let _themeSyncStarted = false;
export function initUserThemeSync() {
    if (_themeSyncStarted)
        return;
    const events = globalThis.WORK?.authEvents;
    if (typeof events?.addEventListener !== 'function')
        return;
    _themeSyncStarted = true;
    events.addEventListener('user-settings', (e) => {
        applyUserTheme(e?.detail || globalThis.WORK?.userSettings);
    });
}
