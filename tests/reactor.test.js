/** Reactor: зависимости, отключение/возврат читателя (без потери своих связей), утечки, invalidate, equal. */
import '../sources/reactor.js';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

/** Реактивный класс как у ODA/сервера: свойства и геттеры — на прототипе (proto2props), не полями экземпляра. */
function make(proto) {
    class C extends Reactor {}
    Object.defineProperties(C.prototype, Object.getOwnPropertyDescriptors(proto));
    void C[R];
    return new C();
}
const Box = function () { return make({ a: 1, get double() { return this.a * 2; } }); };
const View = function () { return make({ src: null, k: 10, get sum() { return this.src.a + this.k; }, get own() { return this.k + 1; } }); };
describe('Reactor', () => {
    it('геттер пересчитывается при изменении своего свойства', () => {
        const b = Box();
        assert.equal(b.double, 2);
        b.a = 5;
        assert.equal(b.double, 10);
    });

    it('отключение читателя: свои связи живы, подписка на чужие данные снята, после возврата — снова', () => {
        const box = Box();
        const v = View();
        v.src = box;
        assert.equal(v.sum, 11);
        assert.equal(v.own, 11);
        assert.ok(box[R].deps.a.has(v), 'подписан на box.a');
        Reactor.cleanupDeps(v);
        assert.ok(!box[R].deps.a?.has(v), 'после отключения box не держит v');
        // свои связи: k → own/sum
        v.k = 20;
        assert.equal(v.own, 21, 'собственный геттер обновляется и после отключения');
        box.a = 5;
        Reactor.reattach(v);
        assert.equal(v.sum, 25, 'после возврата — актуальное значение чужих данных');
        assert.ok(box[R].deps.a.has(v), 'подписка восстановлена');
        box.a = 7;
        assert.equal(v.sum, 27);
    });

    it('100 циклов отключение/возврат не копят подписки и hosts', () => {
        const shared = Reactor.activate({ x: 1 });
        const views = [];
        for (let i = 0; i < 100; i++) {
            const v = View();
            v.src = shared;
            shared.a = i;
            void v.sum;
            Reactor.cleanupDeps(v);
            views.push(v);
        }
        assert.equal(shared[R].deps.a?.size || 0, 0);
        assert.equal(shared[R].hosts.length, 0);
    });

    it('пересчёт геттера не копит старые источники (фикс OOM: data/streams прошлых перечитов)', () => {
        const v = make({ src: null, get val() { return this.src?.a ?? 0; } });
        const olds = [];
        for (let i = 0; i < 50; i++) {
            if (v.src) olds.push(v.src);
            v.src = Reactor.activate({ a: i }); // новый объект-источник на каждый перечит
            assert.equal(v.val, i); // пересчёт геттера
        }
        assert.equal(v[R].sources.size, 1, 'sources держит только актуальный источник, не 50 старых');
        for (const o of olds)
            assert.ok(!o[R].deps.a?.has(v), 'старый источник не удерживает читателя');
    });

    it('два геттера на одном ключе источника: пересчёт одного не лишает уведомлений второй', () => {
        const data = Reactor.activate({ a: 1, b: 1 });
        const v = make({ get total() { return data.a + data.b; }, get double() { return data.a * 2; } });
        assert.equal(v.total, 2);
        assert.equal(v.double, 2);
        data.b = 10; // будит total (пересчёт), double не зависит от b
        assert.equal(v.total, 11);
        data.a = 5; // будит ОБА: total и double (подписка double сохранена)
        assert.equal(v.total, 15);
        assert.equal(v.double, 10, 'double обновился после пересчёта total (подписка не потеряна)');
        assert.ok(data[R].deps.a.get(v)?.has('double'), 'подписка double на data.a жива');
        assert.ok(data[R].deps.a.get(v)?.has('total'), 'подписка total жива');
    });

    it('srcKeys refcount: пересчёт геттера не снимает общий с другим геттером ключ и снимает уникальный', () => {
        const s1 = Reactor.activate({ a: 1, b: 1, c: 1 });
        const s2 = Reactor.activate({ d: 1 });
        const raw = (x) => x?.[R]?.target || x; // ключи sources/srcKeys — сырые цели прокси
        let useS2 = true;
        const v = make({
            get g1() { return useS2 ? s1.a + s1.b + s2.d : s1.a; },
            get g2() { return s1.a; },
            get g3() { return s1.c; },
        });
        assert.equal(v.g1, 3);
        assert.equal(v.g2, 1);
        assert.equal(v.g3, 1);
        assert.deepEqual([...v[R].srcKeys.get(raw(s1)).get('a')].sort(), ['g1', 'g2']);
        // Пересчёт g1: теперь читает только s1.a — уникальные s1.b и s2.d снимаются, общий s1.a остаётся.
        useS2 = false;
        v.invalidate('g1');
        assert.equal(v.g1, 1);
        assert.deepEqual([...v[R].srcKeys.get(raw(s1)).get('a')].sort(), ['g1', 'g2'], 'общий ключ a не потерян для g2');
        assert.ok(!v[R].srcKeys.get(raw(s1)).has('b'), 'уникальный ключ b снят');
        assert.ok(!v[R].srcKeys.has(raw(s2)), 'источник s2 снят целиком');
        assert.ok(v[R].sources.get(raw(s1)).has('a'), 's1.a остаётся в sources');
        assert.ok(!v[R].sources.get(raw(s1)).has('b'), 's1.b удалён из sources');
        assert.deepEqual([...v[R].srcKeys.get(raw(s1)).get('c')], ['g3']);
        // Уведомления работают: g1 и g2 живы на s1.a, g3 — на s1.c.
        s1.a = 10;
        assert.equal(v.g2, 10);
        assert.equal(v.g1, 10);
        assert.equal(v.g3, 1);
        s1.c = 2;
        assert.equal(v.g3, 2);
        assert.ok(!raw(s2)[R].deps.d?.has(v), 'источник s2 больше не держит читателя v');
        s2.d = 100;
        assert.equal(v.g1, 10, 'g1 больше не зависит от s2.d');
        Reactor.cleanupDeps(v);
        assert.equal(v[R].srcKeys?.size || 0, 0, 'cleanupDeps очищает srcKeys');
        assert.equal(v[R].sources?.size || 0, 0, 'cleanupDeps очищает sources');
    });

    it('dispose: снимает уничтожаемого читателя из deps источников и hosts значений кэша', () => {
        const box = Reactor.activate({ a: 1, b: 1 });
        let lastObj = null;
        const v = make({
            get sum() { return box.a + box.b; },
            get fresh() { return (lastObj = Reactor.activate({ k: Math.random() })); },
        });
        assert.equal(v.sum, 2);
        void v.fresh;
        assert.ok(box[R].deps.a.has(v), 'читатель зарегистрирован в deps источника');
        assert.ok(box[R].deps.b.has(v));
        assert.ok(lastObj[R].hosts.includes(v), 'читатель — host своего значения');
        Reactor.dispose(v);
        assert.ok(!box[R].deps.a?.has(v), 'dispose снял читателя с box.a');
        assert.ok(!box[R].deps.b?.has(v), 'dispose снял читателя с box.b');
        assert.ok(!lastObj[R].hosts.includes(v), 'dispose снял host с общего значения');
        assert.deepEqual(v[R].cache, {}, 'кэш очищен');
        assert.equal(v[R].sources, null);
        // источник больше не тянет старого читателя (даже при новом изменении),
        const v2 = make({ get sum() { return box.a + box.b; } });
        box.a = 5;
        assert.equal(v2.sum, 6);
        assert.ok(!box[R].deps.a?.has(v), 'диспознутый узел не висит в deps после изменения источника');
        // а если к нему всё же обратиться — он пересчитается и подпишется заново, как новый
        assert.equal(v.sum, 6);
        assert.ok(box[R].deps.a.has(v), 'после нового чтения подписка восстановлена');
    });

    it('dispose: снимает узел-ИСТОЧНИК из обратных индексов живых читателей; идемпотентен', () => {
        const v = make({ x: 1, y: 2 });
        const w = make({ get sum() { return v.x + v.y; }, get only() { return v.x; } });
        assert.equal(w.sum, 3);
        assert.equal(w.only, 1);
        assert.ok(v[R].deps.x.has(w) && v[R].deps.y.has(w));
        Reactor.dispose(v);
        assert.equal(v[R].deps.x, undefined, 'deps источника очищены');
        assert.ok(!w[R].sources?.has(v), 'живой читатель больше не держит источник в sources');
        assert.ok(!w[R].srcLinks || [...w[R].srcLinks.values()].every(m => !m.has(v)), 'srcLinks без v');
        assert.ok(!w[R].srcKeys?.has(v), 'srcKeys без v');
        assert.equal(w[R].external?.has('sum') || false, false, 'внешние ключи читателя очищены');
        Reactor.dispose(v); // повторно — без ошибок
        assert.equal(w.sum, 3, 'кэш живого читателя сохранён');
    });

    it('invalidate: геттер с внешним источником пересчитывается, зависимые — тоже', () => {
        let ext = 1;
        const g = make({ get val() { return ext; }, get plus() { return this.val + 1; } });
        assert.equal(g.plus, 2);
        ext = 5;
        assert.equal(g.plus, 2, 'без invalidate — кэш');
        g.invalidate('val');
        assert.equal(g.plus, 6);
    });

    it('toLocalDay: день по местному времени (папки журнала), не по UTC', () => {
        const prev = process.env.TZ;
        process.env.TZ = 'Europe/Moscow';
        try {
            const d = new Date('2026-09-27T21:30:00Z'); // 00:30 МСК 28-го
            assert.equal(d.toISOString().slice(0, 10), '2026-09-27');
            assert.equal(d.toLocalDay(), '2026-09-28');
        }
        finally {
            if (prev === undefined)
                delete process.env.TZ;
            else
                process.env.TZ = prev;
        }
    });

    it('equal: верхний уровень поэлементно, Date/NaN/циклы', () => {
        assert.ok(Reactor.equal({ a: 1 }, { a: 1, b: undefined }));
        assert.ok(!Reactor.equal({ a: 1 }, { a: 2 }));
        assert.ok(Reactor.equal({ d: new Date(5) }, { d: new Date(5) }));
        assert.ok(Reactor.equal(NaN, NaN));
        assert.ok(!Reactor.equal([1, 2], { 0: 1, 1: 2 }));
        const c = { x: 1 };
        c.self = c;
        assert.ok(Reactor.equal(c, c));
        assert.ok(!Reactor.equal({ o: { a: 1 } }, { o: { a: 1 } }), 'вложенные объекты — по ссылке (глубина 1)');
        assert.ok(Reactor.equal({ o: { a: 1 } }, { o: { a: 1 } }, 2));
    });

    it('перезапись кэша или invalidate отцепляет старый hosts без накопления', () => {
        const a = Reactor.activate({ x: 1 });
        const b = Reactor.activate({ x: 2 });
        const v = View();
        v.src = a;
        void v.sum;
        assert.equal(a[R].hosts.length, 1);
        v.src = b;
        assert.equal(a[R].hosts.length, 0, 'после замены src на b объект a больше не держит v');
        assert.equal(b[R].hosts.length, 1);
        v.src = null;
        assert.equal(b[R].hosts.length, 0, 'после сброса в null объект b больше не держит v');
    });

    it('$folder._onEmpty не ходит на сервер за произвольными свойствами (color/subTitle/allowCheck)', async () => {
        const { $folder } = await import('../sources/client/folder.js');
        const { $item } = await import('../sources/core.js');
        const prevWork = globalThis.WORK;
        const fetches = [];
        globalThis.WORK = {
            fetch: async (url) => { fetches.push(url); return []; },
            __bind: (d) => d,
        };
        globalThis.CORE ??= { $item };
        try {
            const f = Reactor.activate(new $folder({ path: '/T_EMPTY', id: 'T_EMPTY', type: '$folder' }));
            assert.equal(f.color, '');
            assert.equal(f.iconFill, '');
            assert.equal(f.allowCheck, false);
            assert.equal(f.subTitle, '');
            assert.equal(f.nonExistentProp, undefined);
            assert.equal(fetches.length, 0, 'произвольные свойства не триггерят WORK.fetch: ' + fetches.join(', '));
        }
        finally {
            globalThis.WORK = prevWork;
        }
    });
});
