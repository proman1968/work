/**
 * Счётчик эпохи кэшей производных прав: увеличивается при любом изменении прав/ролей/замещений
 * (`bumpSecurityCacheEpoch`). Нейтральный модуль без импортов — его читают и `server/class/security.js`,
 * и кэши других подсистем (`findUserPoints` в notify), чтобы инвалидация была немедленной и без циклов.
 */
let _epoch = 1;

export function bumpSecurityCacheEpoch() {
    _epoch++;
}

export function securityCacheEpoch() {
    return _epoch;
}
