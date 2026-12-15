import { BinNet } from '../core/bin-net.js';

// ShortConv: 4-шаговая по-канальная битовая свёртка (kernel_size = 4).
// Вход: x_t (u32[embSize]), Выход: convOut (u32[embSize])
// История: 4 бита на канал (8 каналов в одном u32), всего embSize * 4 слов.
// Веса:    4 бита на канал (w0..w3 in {-1, +1}), инициализация 0x33333333 (+1,+1,-1,-1).
// Обновление сдвигового регистра происходит на месте внутри compute-шейдера (0 copyBuffer).

export class ShortConv extends BinNet {
    constructor(config = {}) {
        super(config);
        this.embSize = config.embSize || 8; // в u32-словах
        this.dim = this.embSize * 32;
        this.words4 = this.embSize * 4;     // по 8 каналов в u32
        this.convLr = config.convLr ?? (config.steLr ?? 8);

        this.params = {
            tapWeights: new Uint32Array(this.words4).fill(0x33333333),
        };
        this.history = this.write(new Uint32Array(this.words4), 'conv_history');
        this.prevHistory = this.write(new Uint32Array(this.words4), 'conv_prev_history');
        this.output = this.write(new Uint32Array(this.embSize), 'conv_output');
        this.preact = this.write(new Int32Array(this.dim), 'conv_preact');

        // Буферы обучения
        this.gIn = this.write(new Float32Array(this.dim), 'conv_grad_in');
        this.gDelay = this.write(new Float32Array(this.dim * 3), 'conv_grad_delay');
    }

    async load() {
        // tapWeights инициализированы 0x33333333
    }

    get paramCount() {
        return this.words4 * 32; // 4 бита на канал
    }

    resetState() {
        this.history.fill(0);
        this.write(this.history, 'conv_history');
        this.prevHistory.fill(0);
        this.write(this.prevHistory, 'conv_prev_history');
    }

    resetCarry() {
        this.gDelay.fill(0);
        this.write(this.gDelay, 'conv_grad_delay');
    }

    _ensureShaders() {
        if (this._fwdShader) return;
        const E = this.embSize;
        const W4 = this.words4;

        // 1 поток на 1 u32-слово входа (32 канала, 4 слова истории/весов)
        // Сохраняет prev_history внутри того же шейдера до сдвига — ноль copyBuffer!
        const wg = this.gpu.compute_info(E);
        this._fwdShader = wg;
        wg.compile(`
            // ShortConv FORWARD (in-place shift, 0 copy)
            @group(0) @binding(0) var<storage, read> x_in: array<u32>;
            @group(0) @binding(1) var<storage, read> tap_w: array<u32>;
            @group(0) @binding(2) var<storage, read_write> history: array<u32>;
            @group(0) @binding(3) var<storage, read_write> prev_history: array<u32>;
            @group(0) @binding(4) var<storage, read_write> conv_out: array<u32>;
            @group(0) @binding(5) var<storage, read_write> preact: array<i32>;

            @compute @workgroup_size(${wg.workgroup_size})
            fn main(@builtin(global_invocation_id) id: vec3<u32>) {
                ${wg.idx_code_gen}
                let xw = x_in[idx];
                var out_word = 0u;

                for (var g = 0u; g < 4u; g++) {
                    let hw_idx = idx * 4u + g;
                    let h_old = history[hw_idx];
                    prev_history[hw_idx] = h_old;
                    let w_word = tap_w[hw_idx];
                    var h_new = 0u;

                    for (var l = 0u; l < 8u; l++) {
                        let b = g * 8u + l;
                        let shift = l * 4u;
                        let x0 = (xw >> b) & 1u;
                        let h_nib = (h_old >> shift) & 0xFu;
                        let w_nib = (w_word >> shift) & 0xFu;
                        // 4 бита: b0=x_t, b1=x_{t-1}, b2=x_{t-2}, b3=x_{t-3}
                        let taps = ((h_nib << 1u) & 0xEu) | x0;
                        var sum: i32 = 0;
                        for (var k = 0u; k < 4u; k++) {
                            let xb = (taps >> k) & 1u;
                            if (xb == 1u) {
                                let wb = (w_nib >> k) & 1u;
                                sum += select(-1, 1, wb == 1u);
                            }
                        }
                        preact[idx * 32u + b] = sum;
                        if (sum > 0) { out_word |= (1u << b); }
                        h_new |= (taps << shift);
                    }
                    history[hw_idx] = h_new;
                }
                conv_out[idx] = out_word;
            }
        `, this.id + ':FWD');
    }

    forward(input) {
        this._ensureShaders();
        const xBuf = input?.data ?? input;
        if (!this.gpu.buffers.has(xBuf) && !(xBuf instanceof GPUBuffer)) {
            this.write(xBuf, 'conv_in');
        }
        this.lastInput = xBuf;
        this._fwdShader.compute([
            xBuf,
            this.params.tapWeights,
            this.history,
            this.prevHistory,
            this.output,
            this.preact
        ]);
        return { data: this.output, src: this };
    }

    // Пакетный проход Prefill для последовательности длины T:
    // Один поток обрабатывает 8 каналов (1 слово history) через все T шагов в регистрах!
    // xSeq: [T × embSize], outSeq: [T × embSize]
    forwardBatch(xSeqBuf, outSeqBuf, T) {
        const E = this.embSize;
        const W4 = this.words4;
        if (!this._batchShader) {
            this._batchUniform = this.write(new Uint32Array(4), 'conv_batch_info', 'uniform');
            const wg = this.gpu.compute_info(W4);
            this._batchShader = wg;
            // Обрабатываем каждый поток = 1 слово history (8 бит) по всем T шагам
            // Используем atomicOr на outSeqBuf? Нет! 1 поток = 1 u32? У нас E слов на шаг,
            // лучше 1 поток = 1 слово x_in (32 канала = 4 слова history), тогда 0 атомиков!
            const wge = this.gpu.compute_info(E);
            this._batchShader = wge;
            wge.compile(`
                struct Info { T: u32, _p1: u32, _p2: u32, _p3: u32 };
                @group(0) @binding(0) var<storage, read> x_seq: array<u32>;
                @group(0) @binding(1) var<storage, read> tap_w: array<u32>;
                @group(0) @binding(2) var<storage, read_write> history: array<u32>;
                @group(0) @binding(3) var<storage, read_write> out_seq: array<u32>;
                @group(0) @binding(4) var<uniform> info: Info;

                @compute @workgroup_size(${wge.workgroup_size})
                fn main(@builtin(global_invocation_id) id: vec3<u32>) {
                    ${wge.idx_code_gen}
                    var h0 = history[idx * 4u + 0u];
                    var h1 = history[idx * 4u + 1u];
                    var h2 = history[idx * 4u + 2u];
                    var h3 = history[idx * 4u + 3u];
                    let w0 = tap_w[idx * 4u + 0u];
                    let w1 = tap_w[idx * 4u + 1u];
                    let w2 = tap_w[idx * 4u + 2u];
                    let w3 = tap_w[idx * 4u + 3u];
                    var h_arr = array<u32, 4>(h0, h1, h2, h3);
                    let w_arr = array<u32, 4>(w0, w1, w2, w3);

                    for (var t = 0u; t < info.T; t++) {
                        let xw = x_seq[t * ${E}u + idx];
                        var out_word = 0u;
                        for (var g = 0u; g < 4u; g++) {
                            let h_old = h_arr[g];
                            let w_word = w_arr[g];
                            var h_new = 0u;
                            for (var l = 0u; l < 8u; l++) {
                                let b = g * 8u + l;
                                let shift = l * 4u;
                                let x0 = (xw >> b) & 1u;
                                let h_nib = (h_old >> shift) & 0xFu;
                                let w_nib = (w_word >> shift) & 0xFu;
                                let taps = ((h_nib << 1u) & 0xEu) | x0;
                                var sum: i32 = 0;
                                for (var k = 0u; k < 4u; k++) {
                                    if (((taps >> k) & 1u) == 1u) {
                                        sum += select(-1, 1, ((w_nib >> k) & 1u) == 1u);
                                    }
                                }
                                if (sum > 0) { out_word |= (1u << b); }
                                h_new |= (taps << shift);
                            }
                            h_arr[g] = h_new;
                        }
                        out_seq[t * ${E}u + idx] = out_word;
                    }
                    history[idx * 4u + 0u] = h_arr[0];
                    history[idx * 4u + 1u] = h_arr[1];
                    history[idx * 4u + 2u] = h_arr[2];
                    history[idx * 4u + 3u] = h_arr[3];
                }
            `, this.id + ':FWD_BATCH');
        }
        this._batchUniform[0] = T;
        this.write(this._batchUniform);
        this._batchShader.compute([xSeqBuf, this.params.tapWeights, this.history, outSeqBuf, this._batchUniform]);
        return outSeqBuf;
    }

    back(data = {}) {
        const gOut = data.grad;
        const xBuf = data.x ?? this.lastInput;
        this.ensureCounters(this.params.tapWeights);

        if (!this._backShader) {
            const wg = this.gpu.compute_info(this.words4);
            this._backShader = wg;
            const D = this.dim;
            wg.compile(`
                // ShortConv BACKWARD STE + BPTT по 4 шагам (1 поток = 8 каналов = 1 слово tapWeights)
                @group(0) @binding(0) var<storage, read> gout: array<f32>;
                @group(0) @binding(1) var<storage, read> x_in: array<u32>;
                @group(0) @binding(2) var<storage, read> prev_history: array<u32>;
                @group(0) @binding(3) var<storage, read> preact: array<i32>;
                @group(0) @binding(4) var<storage, read_write> tap_w: array<u32>;
                @group(0) @binding(5) var<storage, read_write> counters: array<i32>;
                @group(0) @binding(6) var<storage, read_write> gin: array<f32>;
                @group(0) @binding(7) var<storage, read_write> gdelay: array<f32>;
                @group(0) @binding(8) var<uniform> seed: u32;

                @compute @workgroup_size(${wg.workgroup_size})
                fn main(@builtin(global_invocation_id) id: vec3<u32>) {
                    ${wg.idx_code_gen}
                    let widx = idx;
                    let e_idx = widx / 4u;
                    let g = widx % 4u;
                    let xw = x_in[e_idx];
                    let h_old = prev_history[widx];
                    var w_word = tap_w[widx];
                    var new_w = 0u;
                    let seed_s = ste_hash(seed ^ ${this.steSalt >>> 0}u);

                    for (var l = 0u; l < 8u; l++) {
                        let ch = e_idx * 32u + g * 8u + l;
                        let b = g * 8u + l;
                        let shift = l * 4u;
                        let x0 = (xw >> b) & 1u;
                        let h_nib = (h_old >> shift) & 0xFu;
                        let w_nib = (w_word >> shift) & 0xFu;
                        let taps = ((h_nib << 1u) & 0xEu) | x0;

                        let pa = abs(f32(preact[ch])) * 0.5;
                        let ga = select(0.0, gout[ch], pa <= ${BinNet.fmt(this.steClip)});

                        let ws0 = select(-1.0, 1.0, (w_nib & 1u) == 1u);
                        let ws1 = select(-1.0, 1.0, ((w_nib >> 1u) & 1u) == 1u);
                        let ws2 = select(-1.0, 1.0, ((w_nib >> 2u) & 1u) == 1u);
                        let ws3 = select(-1.0, 1.0, ((w_nib >> 3u) & 1u) == 1u);

                        let gd0 = gdelay[ch];
                        let gd1 = gdelay[${D}u + ch];
                        let gd2 = gdelay[${D * 2}u + ch];

                        gin[ch] = ga * ws0 * 0.5 + gd0;
                        gdelay[ch]          = ga * ws1 * 0.5 + gd1;
                        gdelay[${D}u + ch]  = ga * ws2 * 0.5 + gd2;
                        gdelay[${D * 2}u + ch] = ga * ws3 * 0.5;

                        // Обновление 4 весов канала
                        for (var k = 0u; k < 4u; k++) {
                            let bit_idx = shift + k;
                            let ci = widx * 32u + bit_idx;
                            let tap_bit = f32((taps >> k) & 1u);
                            let g_raw = ga * 0.5 * tap_bit;
                            let packed = counters[ci];
                            var c = unpack_c(packed);
                            let m_f = f32(unpack_m(packed)) * ${this.momDecay.toFixed(4)} + g_raw * ${(256 * (1 - this.momDecay)).toFixed(4)};
                            let m_i = clamp(ste_round(m_f, ste_hash(seed_s ^ ste_hash(ci + 1009u))), -32767, 32767);
                            if (g_raw != 0.0 || abs(m_f) > 1.0) {
                                let d = -${BinNet.fmt(this.convLr)} * (m_f / 256.0);
                                c = clamp(c + ste_round(d, ste_hash(seed_s ^ ste_hash(ci + 1u))), -${this.steCmax}, ${this.steCmax - 1});
                            }
                            counters[ci] = pack_cm(c, m_i);
                            if (c >= 0) { new_w |= (1u << bit_idx); }
                        }
                    }
                    tap_w[widx] = new_w;
                }
                ${BinNet.STE_WGSL}
            `, this.id + ':BACK');
        }

        // Важное ограничение WebGPU: maxStorageBuffersPerShaderStage = 8!
        // У нас 8 storage + 1 uniform = ок (uniform не считается storage, но проверим лимит!).
        // Проверим: bindings 0..7 — ровно 8 storage buffers! binding 8 — uniform!
        // Всё помещается ровно в лимит 8 storage buffers!
        this._backShader.compute([
            gOut, xBuf, this.prevHistory, this.preact,
            this.params.tapWeights, this.counters, this.gIn, this.gDelay,
            this.steSeed()
        ]);
        return { grad: this.gIn };
    }
}
