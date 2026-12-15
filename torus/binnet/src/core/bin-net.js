import fs from "fs";
import fsp from "node:fs/promises";
import path from "path";

// RuntimeState indices (Uint32Array[16] в GPU storage buffer, меняется на GPU без выныриваний на CPU):
// 0: curToken      (u32) — текущий входной токен
// 1: targetToken   (u32) — целевой токен для лосса/обучения
// 2: stepSeed      (u32) — текущее зерно PRNG (обновляется на GPU или перед чанком)
// 3: eosHit        (u32) — 1 если встречен EOS, иначе 0
// 4: maxLogit      (i32) — максимум логита текущего шага
// 5: predictIdx    (u32) — выбранный токен на текущем шаге
// 6: repHead       (u32) — указатель в кольцевом буфере повторов
// 7: outPos        (u32) — позиция записи в ленту outTokens
// 8: errorCount    (u32) — счётчик ошибок argmax
// 9: lossSumQ16    (u32) — накопленный лосс (fixed-point)
// 10..15: резерв / параметры шага

export const RUNTIME_SLOTS = {
    CUR_TOKEN: 0,
    TARGET_TOKEN: 1,
    STEP_SEED: 2,
    EOS_HIT: 3,
    MAX_LOGIT: 4,
    PREDICT_IDX: 5,
    REP_HEAD: 6,
    OUT_POS: 7,
    ERROR_COUNT: 8,
    LOSS_SUM_Q16: 9,
};

export class BinNet extends EventTarget {
    static max32 = 4294967295; // 2^32 - 1

    static fmt(x) { return Number(x).toFixed(8); }

    // Единый WGSL-модуль: PRNG, стохастическое округление и SignSGD с целочисленным моментом.
    // Латентное состояние на один бит веса упаковано в 32 бита:
    //   нижние 16 бит (i16) = счётчик знака c (вес w = c >= 0 ? 1 : 0)
    //   верхние 16 бит (i16) = целочисленный момент m (EMA градиента)
    static STE_WGSL = `
        fn ste_hash(x: u32) -> u32 {
            var v = x;
            v = ((v >> 16u) ^ v) * 0x45d9f3bu;
            v = ((v >> 16u) ^ v) * 0x45d9f3bu;
            return (v >> 16u) ^ v;
        }
        fn ste_round(d: f32, r: u32) -> i32 {
            let fl = floor(d);
            let u = f32(r >> 8u) / 16777216.0;
            return i32(fl) + select(0, 1, u < (d - fl));
        }
        // Знак веса {0 -> -1.0, 1 -> +1.0}
        fn ste_w_sign(word: u32, b: u32) -> f32 {
            return f32(i32((word >> b) & 1u) * 2 - 1);
        }
        // Вход строго {0.0, 1.0} (0 молчит, 1 голосует)
        fn ste_x_bit(word: u32, b: u32) -> f32 {
            return f32((word >> b) & 1u);
        }
        // Распаковка/упаковка (counter: i16, momentum: i16) в i32
        fn unpack_c(packed: i32) -> i32 {
            return (packed << 16) >> 16;
        }
        fn unpack_m(packed: i32) -> i32 {
            return packed >> 16;
        }
        fn pack_cm(c: i32, m: i32) -> i32 {
            let cc = clamp(c, -32767, 32767);
            let mm = clamp(m, -32767, 32767);
            return (mm << 16) | (cc & 0xFFFF);
        }
    `;

    // Обновление 32 упакованных счётчиков [momentum:16 | counter:16] одного u32-слова весов.
    // betaMom = коэффициент затухания момента (например 0.75 → m = 0.75*m + 0.25*grad_scaled)
    static steWordUpdate({ lr, cmax, grad, salt = 0, momDecay = 0.5 }) {
        const gScale = 2048.0;
        const momD = momDecay.toFixed(4);
        const oneMinus = (1 - momDecay).toFixed(4);
        return `
            var word = 0u;
            let seed_s = ste_hash(seed ^ ${salt >>> 0}u);
            for (var b = 0u; b < 32u; b++) {
                let ci = widx * 32u + b;
                let g_raw = ${grad};
                let packed = counters[ci];
                var c = unpack_c(packed);
                let m_prev = f32(unpack_m(packed)) / ${gScale.toFixed(1)};
                let m_next = clamp(m_prev * ${momD} + g_raw * ${oneMinus}, -15.0, 15.0);
                let m_i = clamp(ste_round(m_next * ${gScale.toFixed(1)}, ste_hash(seed_s ^ ste_hash(ci + 1009u))), -32767, 32767);
                let eff_g = 0.5 * g_raw + 0.5 * m_next;
                let d = -${BinNet.fmt(lr)} * eff_g;
                c = clamp(c + ste_round(d, ste_hash(seed_s ^ ste_hash(ci + 1u))), -${cmax}, ${cmax - 1});
                counters[ci] = pack_cm(c, m_i);
                if (c >= 0) { word |= (1u << b); }
            }`;
    }

    get steSalt() {
        let h = 2166136261;
        for (const ch of this.id) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
        return h >>> 0;
    }

    steSeed() {
        if (this.gpu.stepSeed) return this.gpu.stepSeed;
        this._seed ??= this.write(new Uint32Array(1), 'seed', 'uniform');
        this._seed[0] = Math.trunc(BinNet.max32 * Math.random());
        this.write(this._seed);
        return this._seed;
    }

    // Инициализация упакованного [momentum=0 | counter=±init] из битовых весов
    static countersFromWeights(weights, init = 8) {
        const c = new Int32Array(weights.length * 32);
        for (let w = 0; w < weights.length; w++) {
            const word = weights[w];
            for (let b = 0; b < 32; b++) {
                const val = ((word >>> b) & 1) ? init : -init - 1;
                c[w * 32 + b] = val & 0xFFFF; // momentum = 0, counter = val (знаковое расширение через (x<<16)>>16)
            }
        }
        return c;
    }

    constructor(config = {}) {
        super();
        this.steLr = config.steLr ?? 8;
        this.steCmax = config.steCmax ?? 64;
        this.steInit = config.steInit ?? 8;
        this.steClip = config.steClip ?? 2.0;
        this.momDecay = config.momDecay ?? 0.5;
        this.gpu = config.gpu;
        this.id = this.constructor.name + (config.id !== undefined && config.id !== '' ? '_' + config.id : '');
        this.folder = config.folder || '.models';
        this.params = {};
        this.pipeline = [];
        if (this.folder !== 'browser-test' && !fs.existsSync(this.folder)) {
            try { fs.mkdirSync(this.folder, { recursive: true }); } catch (_) {}
        }
    }

    get paramCount() {
        return Object.values(this.params).reduce((sum, v) => {
            if (!v) return sum;
            if (v instanceof Uint32Array) return sum + v.length * 32;
            if (v instanceof Int32Array) return sum + v.length;
            return sum + (Number(v) || 0) * 32;
        }, 0);
    }

    readFile(filename) {
        return fsp.readFile(path.join(this.folder, filename));
    }

    writeFile(filename, data) {
        return fsp.writeFile(path.join(this.folder, filename), data);
    }

    async forward(x) {
        for (const step of this.pipeline) x = await step.forward(x);
        return x;
    }

    async back(x) {
        for (let i = this.pipeline.length - 1; i >= 0; i--) {
            x = await this.pipeline[i].back(x);
        }
        return x;
    }

    async read(CpuBufferArrayOrName) {
        let context = this;
        if (typeof CpuBufferArrayOrName === 'string') {
            for (const prop of CpuBufferArrayOrName.split('.')) context = context[prop];
        } else {
            context = CpuBufferArrayOrName;
        }
        return context && this.gpu.readData(context);
    }

    write(CpuBufferArray, label = '', type = 'storage', options = {}) {
        options.label ??= this.id + (label ? ' ' + label : '');
        options.type ??= type;
        this.gpu.writeData(CpuBufferArray, options);
        return CpuBufferArray;
    }

    // Ленивая аллокация STE-счётчиков: 0 байт при обычном инференсе
    ensureCounters(weights, init = this.steInit) {
        if (!this.counters) {
            let c = this._savedCounters;
            if (!c || c.length !== weights.length * 32) {
                c = BinNet.countersFromWeights(weights, init);
            }
            this._savedCounters = null;
            this.counters = this.write(c, 'counters');
        }
        return this.counters;
    }

    async load() {
        for (const p in this.params) {
            if (this.params[p] instanceof Uint32Array || this.params[p] instanceof Int32Array) continue;
            const size = this.params[p];
            const name = `${this.id} - ${p}.bin`;
            try {
                const buffer = await this.readFile(name);
                this.params[p] = new Uint32Array(buffer.buffer, buffer.byteOffset, buffer.byteLength / 4);
            } catch (_) {
                this.params[p] = BinNet.create_random_vector(size);
            }
        }
    }

    async save(config = { readGpu: true }) {
        for (const p in this.params) {
            const arr = this.params[p];
            if (!(arr instanceof Uint32Array || arr instanceof Int32Array)) continue;
            const name = `${this.id} - ${p}.bin`;
            try {
                if (config.readGpu && this.gpu?.buffers?.has(arr)) await this.gpu.readData(arr);
                await this.writeFile(name, arr);
            } catch (e) {
                console.error(name + '\n' + e.message);
            }
        }
    }

    static create_random_vector(size) {
        const out = new Uint32Array(size);
        for (let i = 0; i < size; i++) out[i] = Math.trunc(this.max32 * Math.random()) >>> 0;
        return out;
    }

    static create_zeros_vector(size) {
        return new Uint32Array(size);
    }

    static create_ones_vector(size) {
        return new Uint32Array(size).fill(this.max32);
    }

    static popcount32(v) {
        let x = v >>> 0;
        x = x - ((x >>> 1) & 0x55555555);
        x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
        x = (x + (x >>> 4)) & 0x0F0F0F0F;
        return ((x * 0x01010101) >>> 24);
    }
}
