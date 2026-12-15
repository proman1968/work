import { BinNet } from '../core/bin-net.js';

// PreNormBit:
// Вход:  residual (array<i32>, длина dim = embSize * 32)
// Параметр: tau (array<i32>, упакованы по 4 x i8 в одном i32, длина dim/4 = embSize * 8)
// Выход: bitOut (array<u32>, длина embSize) — битовый срез {0, 1}
//        stats  (array<i32>, [mean, mad]) — сохраняется для backward STE
//
// Формула (bit-exact с PyTorch):
//   mean = sum(R) / D (целочисленное деление к нулю)
//   mad  = max(1, sum(|R - mean|) / D)
//   thresh[i] = mean + (((tau_base + tau_i8[i]) * mad) >> tau_shift)
//   bit[i] = 1 если R[i] > thresh[i], иначе 0

export class PreNormBit extends BinNet {
    constructor(config = {}) {
        super(config);
        this.embSize = config.embSize || 8; // в u32-словах
        this.dim = this.embSize * 32;
        this.tauBase = Math.trunc(config.tauBase ?? 16); // по умолчанию 16/64 = +0.25*mad -> ~35% активных единиц
        this.tauShift = Math.trunc(config.tauShift ?? 6);
        this.tauLr = config.tauLr ?? 8;

        // По-канальный порог tau_i8[0..dim-1], упакован в i32 по 4 байта
        this.params = {
            tau: new Int32Array(this.embSize * 8), // 8 * 4 = 32 канала на 1 u32 слово
        };
        this.output = this.write(new Uint32Array(this.embSize), 'output');
        this.stats = this.write(new Int32Array(2), 'stats'); // [mean, mad]
        this.gIn = this.write(new Float32Array(this.dim), 'grad_in');
    }

    async load() {
        // tau уже инициализировано нулями
    }

    get paramCount() {
        return this.dim * 8; // 8 бит на канал
    }

    _ensureShaders() {
        if (this._fwdShader) return;
        const D = this.dim;
        const E = this.embSize;
        const tauBase = this.tauBase;
        const tauShift = this.tauShift;

        // 1 workgroup из 256 потоков на весь вектор размерности D
        this._fwdShader = this.gpu.compile(`
            // PreNormBit FORWARD: R(i32[D]) + tau(i8[D]) -> bits(u32[E])
            @group(0) @binding(0) var<storage, read> residual: array<i32>;
            @group(0) @binding(1) var<storage, read> tau_packed: array<i32>;
            @group(0) @binding(2) var<storage, read_write> bit_out: array<u32>;
            @group(0) @binding(3) var<storage, read_write> stats_out: array<i32>;

            var<workgroup> sh_sum: array<i32, 256>;
            var<workgroup> sh_words: array<u32, ${E}>;

            fn unpack_i8(word: i32, lane: u32) -> i32 {
                let shift = (3u - lane) * 8u;
                return (word << shift) >> 24;
            }

            @compute @workgroup_size(256)
            fn main(@builtin(local_invocation_id) lid: vec3<u32>) {
                let t = lid.x;
                var s: i32 = 0;
                for (var i = t; i < ${D}u; i += 256u) {
                    s += residual[i];
                }
                sh_sum[t] = s;
                workgroupBarrier();
                for (var off = 128u; off > 0u; off >>= 1u) {
                    if (t < off) { sh_sum[t] += sh_sum[t + off]; }
                    workgroupBarrier();
                }
                let mean = sh_sum[0] / ${D};
                workgroupBarrier();

                var md: i32 = 0;
                for (var i = t; i < ${D}u; i += 256u) {
                    md += abs(residual[i] - mean);
                }
                sh_sum[t] = md;
                workgroupBarrier();
                for (var off = 128u; off > 0u; off >>= 1u) {
                    if (t < off) { sh_sum[t] += sh_sum[t + off]; }
                    workgroupBarrier();
                }
                let mad = max(1, sh_sum[0] / ${D});
                if (t == 0u) {
                    stats_out[0] = mean;
                    stats_out[1] = mad;
                }
                workgroupBarrier();

                // Каждый поток отвечает за u32-слово (при E <= 256 — за 1 слово, иначе цикл)
                for (var w = t; w < ${E}u; w += 256u) {
                    var word = 0u;
                    for (var b = 0u; b < 32u; b++) {
                        let ch = w * 32u + b;
                        let tau_i = unpack_i8(tau_packed[ch >> 2u], ch & 3u);
                        let thr = mean + (((${tauBase} + tau_i) * mad) >> ${tauShift}u);
                        if (residual[ch] > thr) {
                            word |= (1u << b);
                        }
                    }
                    bit_out[w] = word;
                }
            }
        `, this.id + ':FWD');
    }

    forward(residualBuf) {
        this._ensureShaders();
        this.lastResidual = residualBuf;
        this.gpu.compute(this._fwdShader, [residualBuf, this.params.tau, this.output, this.stats], [1, 1, 1]);
        return { data: this.output, stats: this.stats, src: this };
    }

    // STE backward: градиент от битового среза x_bit идёт к R и к порогу tau.
    // d(step(R - thr))/dR ~ 1/|mad| в окне |R - thr| <= steClip * mad.
    // d(step(R - thr))/dtau_i ~ -g_bit[i] * mad / 2^tauShift.
    back(data = {}) {
        const gOut = data.grad;
        const residualBuf = data.residual ?? this.lastResidual;
        const D = this.dim;
        const tauBase = this.tauBase;
        const tauShift = this.tauShift;

        if (!this._backShader) {
            this._tauAcc = this.write(new Int32Array(D), 'tau_acc');
            const wg = this.gpu.compute_info(D);
            this._backShader = wg;
            wg.compile(`
                // PreNormBit BACKWARD STE
                @group(0) @binding(0) var<storage, read> gout: array<f32>;
                @group(0) @binding(1) var<storage, read> residual: array<i32>;
                @group(0) @binding(2) var<storage, read> stats: array<i32>;
                @group(0) @binding(3) var<storage, read_write> tau_packed: array<i32>;
                @group(0) @binding(4) var<storage, read_write> tau_acc: array<i32>;
                @group(0) @binding(5) var<storage, read_write> gin: array<f32>;
                @group(0) @binding(6) var<uniform> seed: u32;

                fn unpack_i8(word: i32, lane: u32) -> i32 {
                    let shift = (3u - lane) * 8u;
                    return (word << shift) >> 24;
                }

                @compute @workgroup_size(${wg.workgroup_size})
                fn main(@builtin(global_invocation_id) id: vec3<u32>) {
                    ${wg.idx_code_gen}
                    let mean = stats[0];
                    let mad = max(1, stats[1]);
                    let ch = idx;
                    let widx = ch >> 2u;
                    let lane = ch & 3u;
                    let tau_i = unpack_i8(tau_packed[widx], lane);
                    let thr = mean + (((${tauBase} + tau_i) * mad) >> ${tauShift}u);
                    let diff = abs(f32(residual[ch] - thr));
                    let fmad = f32(mad);
                    let is_active = diff <= ${BinNet.fmt(this.steClip)} * fmad;
                    let g = select(0.0, gout[ch], is_active);
                    gin[ch] = g / max(1.0, fmad * 0.25);

                    if (g != 0.0) {
                        // Обновляем дробный аккумулятор tau_acc (Q8): dL/dtau = -g
                        let d = ${BinNet.fmt(this.tauLr)} * g;
                        let r = ste_hash(seed ^ ste_hash(ch + 7717u));
                        let step = ste_round(d, r);
                        tau_acc[ch] = clamp(tau_acc[ch] + step, -127 * 16, 127 * 16);
                    }
                }
                ${BinNet.STE_WGSL}
            `, this.id + ':BACK');

            // Отдельная сборка 4 каналов в i32 без гонок между потоками
            const wp = this.gpu.compute_info(this.embSize * 8);
            this._packTauShader = wp;
            wp.compile(`
                @group(0) @binding(0) var<storage, read> tau_acc: array<i32>;
                @group(0) @binding(1) var<storage, read_write> tau_packed: array<i32>;
                @compute @workgroup_size(${wp.workgroup_size})
                fn main(@builtin(global_invocation_id) id: vec3<u32>) {
                    ${wp.idx_code_gen}
                    var w = 0u;
                    for (var l = 0u; l < 4u; l++) {
                        let t = clamp(tau_acc[idx * 4u + l] / 16, -127, 127);
                        w |= (u32(t & 0xFF) << (l * 8u));
                    }
                    tau_packed[idx] = bitcast<i32>(w);
                }
            `, this.id + ':PACK_TAU');
        }

        this._backShader.compute([
            gOut, residualBuf, this.stats,
            this.params.tau, this._tauAcc, this.gIn, this.steSeed()
        ]);
        this._packTauShader.compute([this._tauAcc, this.params.tau]);
        return { grad: this.gIn };
    }
}
