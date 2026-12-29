/**
 * Форма «Пользователи» (form/system/users): центральный список — только учётные записи людей
 * (метаданные isUser), без классов и плагинов контейнера /USERS — как в главном дереве под /USERS.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const HANDLER = path.resolve(import.meta.dirname, '../$server/$folder/$class/$structure/$user/handlers/pages/form/system/users/$handler/class.js');
const mod = await import(pathToFileURL(HANDLER).href);
const component = mod.default.component;

const makeItem = (id, type, DATA = {}) => ({
    id,
    type,
    DATA,
    label: DATA.label || id,
    async init() {},
});

describe('форма «Пользователи»: фильтр реестра', () => {
    it('показывает только $user-аккаунты, отсекая классы, папки и контейнер /USERS', async () => {
        const prevWork = globalThis.WORK;
        globalThis.WORK = { DEV_MODE: true, uid: 'u1', isBoss: Promise.resolve(true) };
        try {
            const ctx = {
                $item: {
                    items: Promise.resolve([
                        makeItem('u1', '$user', { isUser: true, label: 'Перепелкин Роман', email: 'r@example.test' }),
                        makeItem('u2', '$user', { isUser: true, label: 'Юдинцев Аркадий', disabled: true }),
                        makeItem('CATALOGS', '$data', { label: 'Справочники' }),
                        makeItem('REGISTER', '$register', { label: 'Бухгалтерский журнал' }),
                        makeItem('Заказы', '$folder', { label: 'Заказы' }),
                        makeItem('USERS', '$user', { usersContainer: true, label: 'Пользователи' }),
                        makeItem('$service', '$class', { label: 'Служебный' }),
                    ]),
                },
                loading: false,
                users: [],
                canToggle: false,
            };
            await component.reload.call(ctx);
            assert.deepEqual(ctx.users.map(u => u.id), ['u1', 'u2'], 'в реестре только пользователи');
            assert.equal(ctx.users[0].label, 'Перепелкин Роман');
            assert.equal(ctx.users[1].enabled, false, 'отключённый пользователь остаётся в реестре с флагом');
            assert.equal(ctx.loading, false);
        }
        finally {
            if (prevWork === undefined)
                delete globalThis.WORK;
            else
                globalThis.WORK = prevWork;
        }
    });

    it('неизвестный тип без метаданных isUser в реестр не попадает', async () => {
        const prevWork = globalThis.WORK;
        globalThis.WORK = { DEV_MODE: true, uid: 'u1', isBoss: Promise.resolve(true) };
        try {
            const ctx = {
                $item: { items: Promise.resolve([makeItem('PLUGIN_X', '$plugin', { label: 'Плагин' })]) },
                loading: false,
                users: [],
                canToggle: false,
            };
            await component.reload.call(ctx);
            assert.deepEqual(ctx.users, []);
        }
        finally {
            if (prevWork === undefined)
                delete globalThis.WORK;
            else
                globalThis.WORK = prevWork;
        }
    });
});
