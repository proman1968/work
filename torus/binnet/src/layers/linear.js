import { BinNet } from '../core/bin-net.js';

// Linear v2:
// Строгая однобитная алгебра {0, 1} × {-1, +1} без умножений:
//   vote = popcount(x & w) - popcount(x & ~w)
// Режимы выхода:
//   'bits'     — бинарный выход {0, 1} в u32[] (sum + bias > 0)
//   'residual' — целочисленный сдвиговый вклад в шину R: R[o] = clamp(R[o] + (sum >> outShift), -32768, 32767)
//   'votes'    — сырой i32-массив вотумов

export class Linear extends BinNet {
    _shaders = {};

    constructor(config = {}) {
        super(config);
        this.in_size = config.in_size || 1;   // в u32-словах
        this.out_size = config.out_size || 1; // в u32-словах
        this.divider = config.divider || 1;
        this.outMode = config.outMode || 'bits'; // 'bits' | 'residual' | 'votes'
        this.outShift = Math.trunc(config.outShift ?? 0);

        if (this.in_size % this.divider) {
            throw new Error(`Linear "${config.id ?? ''}": in_size=${this.in_size} не кратен divider=${this.divider}`);
        }
        if (this.out_size % this.divider) {
            throw new Error(`Linear "${config.id ?? ''}": out_size=${this.out_size} не кратен divider=${this.divider}`);
        }

        this.all_weights_size = (this.in_size / this.divider) * this.out_size * 32;
        this.weight_size = this.all_weights_size / (this.out_size * 32); // u32-слов входа на 1 нейрон
        this.nBits = this.weight_size * 32;
        this.outBits = this.out_size * 32;

        this.params = { weights: this.all_weights_size };

        if (this.outMode === 'bits') {
            this.output = this.write(BinNet.create_zeros_vector(this.out_size), 'output');
        } else if (this.outMode === 'votes') {
            this.output = this.write(new Int32Array(this.outBits), 'votes');
        }

        this.preact = this.write(new Int32Array(this.outBits), 'preact');
        this.gA = this.write(new Float32Array(this.outBits), 'grad_preact');
        this.gIn = this.write(new Float32Array(this.in_size * 32), 'grad_in');

        this.useBias = !!config.useBias;
        if (this.useBias) {
            const b0 = Math.round((config.biasInit ?? 0) * Math.sqrt(this.nBits));
            this.bias = this.write(new Int32Array(this.outBits).fill(b0), 'bias');
            this.biasLr = config.biasLr ?? 16;
        }
    }

    _bindInput(input) {
        const incoming = input?.data ?? input;
        if (!this.input) {
            this.input = incoming;
            if (!this.gpu.buffers.has(this.input)) {
                this.write(this.input, 'input: ' + this.id);
            }
        } else if (this.input !== incoming) {
            if (this.input instanceof GPUBuffer || incoming instanceof GPUBuffer) {
                this.input = incoming;
            } else {
                this.input.set(incoming);
                this.write(this.input);
            }
        }
    }

    // Одиночный проход (Decode): 1 workgroup из 32 потоков на 1 выходное слово (32 нейрона),
    // вход x кэшируется в var<workgroup> sh_x.
    // Если outMode === 'residual', вторым аргументом передаётся targetBuf (шина R).
    forward(input, residualBuf = null) {
        this._bindInput(input);
        const W = this.weight_size;
        const outPer = this.out_size / this.divider;
        const mode = this.outMode;
        const shCap = Math.min(512, Math.max(32, W));

        if (!this._shaders.FWD) {
            const useShared = W <= 512;
            const bBias = this.useBias ? `@group(0) @binding(4) var<storage, read> bias: array<i32>;` : '';
            const outBinding = mode === 'bits'
                ? '@group(0) @binding(2) var<storage, read_write> outputs: array<u32>;'
                : '@group(0) @binding(2) var<storage, read_write> outputs: array<i32>;';

            const code = `
                // FORWARD Linear v2 (${mode}): x in {0,1}, w in {-1,+1}
                @group(0) @binding(0) var<storage, read> inputs: array<u32>;
                @group(0) @binding(1) var<storage, read> weights: array<u32>;
                ${outBinding}
                @group(0) @binding(3) var<storage, read_write> preact: array<i32>;
                ${bBias}

                ${useShared ? `var<workgroup> sh_x: array<u32, ${shCap}>;` : ''}
                ${mode === 'bits' ? 'var<workgroup> sh_bits: array<u32, 32>;' : ''}

                @compute @workgroup_size(32)
                fn main(
                    @builtin(workgroup_id) wid: vec3<u32>,
                    @builtin(local_invocation_id) lid: vec3<u32>
                ) {
                    let wordIdx = wid.x;
                    let o = lid.x;
                    let neuron = wordIdx * 32u + o;
                    const w_size = ${W}u;
                    let input_start = (wordIdx / ${outPer}u) * w_size;

                    ${useShared ? `
                    for (var i = o; i < w_size; i += 32u) {
                        sh_x[i] = inputs[input_start + i];
                    }
                    workgroupBarrier();
                    ` : ''}

                    let w_start = neuron * w_size;
                    var sum: i32 = 0;
                    for (var i = 0u; i < w_size; i++) {
                        let x = ${useShared ? 'sh_x[i]' : 'inputs[input_start + i]'};
                        let w = weights[w_start + i];
                        sum += i32(countOneBits(x & w)) - i32(countOneBits(x & ~w));
                    }
                    ${this.useBias ? 'sum += bias[neuron];' : ''}
                    preact[neuron] = sum;

                    ${mode === 'bits' ? `
                    sh_bits[o] = select(0u, 1u << o, sum > 0);
                    workgroupBarrier();
                    if (o == 0u) {
                        var out_val = 0u;
                        for (var k = 0u; k < 32u; k++) { out_val |= sh_bits[k]; }
                        outputs[wordIdx] = out_val;
                    }` : mode === 'residual' ? `
                    let delta = sum >> ${this.outShift}u;
                    outputs[neuron] = clamp(outputs[neuron] + delta, -32768, 32767);
                    ` : `
                    outputs[neuron] = sum;
                    `}
                }
            `;
            this._shaders.FWD = this.gpu.compile(code, this.id + ':FWD');
        }

        const dst = mode === 'residual' ? (residualBuf ?? input?.residual) : this.output;
        const bufs = [this.input, this.params.weights, dst, this.preact];
        if (this.useBias) bufs.push(this.bias);
        this.gpu.compute(this._shaders.FWD, bufs, [this.out_size, 1, 1]);
        return { data: dst, src: this };
    }

    // Тайловый пакетный проход (Prefill): одновременно считает T токенов [T × in_size] → [T × out_size]
    // Загружает тайл весов [16 нейронов × 16 слов] и тайл входов [16 токенов × 16 слов] в var<workgroup>,
    // читая веса из глобальной VRAM в 16 раз реже!
    forwardBatch(inputsBuf, dstBuf, T) {
        if (this.divider !== 1) {
            throw new Error(`Linear.forwardBatch поддерживает только divider=1`);
        }
        const W = this.weight_size;
        const N = this.outBits;
        const mode = this.outMode;
        const outWords = this.out_size;

        if (!this._shaders.FWD_BATCH) {
            this._batchUniform = this.write(new Uint32Array(4), 'batch_info', 'uniform');
            const bBias = this.useBias ? `@group(0) @binding(4) var<storage, read> bias: array<i32>;` : '';
            const outBinding = mode === 'bits'
                ? '@group(0) @binding(2) var<storage, read_write> outputs: array<u32>;'
                : '@group(0) @binding(2) var<storage, read_write> outputs: array<i32>;';

            // Для режима 'bits' удобнее 16 токенов (lid.y) × 32 нейрона (= 1 целое u32-слово!)
            // чтобы без гонок собрать 32-битный word на выходе
            const code = mode === 'bits' ? `
                struct BatchInfo { T: u32, _p1: u32, _p2: u32, _p3: u32 };
                @group(0) @binding(0) var<storage, read> inputs: array<u32>;
                @group(0) @binding(1) var<storage, read> weights: array<u32>;
                ${outBinding}
                @group(0) @binding(3) var<uniform> info: BatchInfo;
                ${bBias}

                // Тайл 8 токенов × 32 нейрона (256 потоков в workgroup), шаг K = 16 слов
                var<workgroup> sh_x: array<u32, 8 * 16>;
                var<workgroup> sh_w: array<u32, 32 * 16>;
                var<workgroup> sh_bits: array<u32, 8 * 32>;

                @compute @workgroup_size(32, 8, 1)
                fn main(
                    @builtin(workgroup_id) wid: vec3<u32>,
                    @builtin(local_invocation_id) lid: vec3<u32>
                ) {
                    let wordIdx = wid.x;
                    let tTile = wid.y * 8u;
                    let o = lid.x; // 0..31
                    let ty = lid.y; // 0..7
                    let t = tTile + ty;
                    let neuron = wordIdx * 32u + o;
                    const w_size = ${W}u;

                    var sum: i32 = 0;
                    for (var k0 = 0u; k0 < w_size; k0 += 16u) {
                        // Загрузка sh_x: потоки o < 16 грузят слово k0 + o для токена ty
                        if (o < 16u) {
                            let k = k0 + o;
                            sh_x[ty * 16u + o] = select(0u, inputs[t * w_size + k], t < info.T && k < w_size);
                        }
                        // Загрузка sh_w: ty=0..7, o=0..31 -> грузим по 2 слова на поток из 16
                        for (var r = ty; r < 16u; r += 8u) {
                            let k = k0 + r;
                            sh_w[o * 16u + r] = select(0u, weights[neuron * w_size + k], k < w_size);
                        }
                        workgroupBarrier();

                        let kend = min(16u, w_size - k0);
                        for (var kk = 0u; kk < kend; kk++) {
                            let x = sh_x[ty * 16u + kk];
                            let w = sh_w[o * 16u + kk];
                            sum += i32(countOneBits(x & w)) - i32(countOneBits(x & ~w));
                        }
                        workgroupBarrier();
                    }

                    ${this.useBias ? 'sum += bias[neuron];' : ''}
                    sh_bits[ty * 32u + o] = select(0u, 1u << o, sum > 0);
                    workgroupBarrier();

                    if (o == 0u && t < info.T) {
                        var out_val = 0u;
                        let base = ty * 32u;
                        for (var b = 0u; b < 32u; b++) { out_val |= sh_bits[base + b]; }
                        outputs[t * ${outWords}u + wordIdx] = out_val;
                    }
                }
            ` : `
                struct BatchInfo { T: u32, _p1: u32, _p2: u32, _p3: u32 };
                @group(0) @binding(0) var<storage, read> inputs: array<u32>;
                @group(0) @binding(1) var<storage, read> weights: array<u32>;
                ${outBinding}
                @group(0) @binding(3) var<uniform> info: BatchInfo;
                ${bBias}

                var<workgroup> sh_x: array<u32, 16 * 16>;
                var<workgroup> sh_w: array<u32, 16 * 16>;

                @compute @workgroup_size(16, 16, 1)
                fn main(
                    @builtin(workgroup_id) wid: vec3<u32>,
                    @builtin(local_invocation_id) lid: vec3<u32>
                ) {
                    let neuron = wid.x * 16u + lid.x;
                    let t = wid.y * 16u + lid.y;
                    const w_size = ${W}u;

                    var sum: i32 = 0;
                    for (var k0 = 0u; k0 < w_size; k0 += 16u) {
                        let kx = k0 + lid.x;
                        sh_x[lid.y * 16u + lid.x] = select(0u, inputs[t * w_size + kx], t < info.T && kx < w_size);
                        let kw = k0 + lid.y;
                        sh_w[lid.x * 16u + lid.y] = select(0u, weights[neuron * w_size + kw], neuron < ${N}u && kw < w_size);
                        workgroupBarrier();

                        let kend = min(16u, w_size - k0);
                        for (var kk = 0u; kk < kend; kk++) {
                            let x = sh_x[lid.y * 16u + kk];
                            let w = sh_w[lid.x * 16u + kk];
                            sum += i32(countOneBits(x & w)) - i32(countOneBits(x & ~w));
                        }
                        workgroupBarrier();
                    }

                    if (t < info.T && neuron < ${N}u) {
                        ${this.useBias ? 'sum += bias[neuron];' : ''}
                        let idxOut = t * ${N}u + neuron;
                        ${mode === 'residual' ? `
                        outputs[idxOut] = clamp(outputs[idxOut] + (sum >> ${this.outShift}u), -32768, 32767);
                        ` : `
                        outputs[idxOut] = sum;
                        `}
                    }
                }
            `;
            this._shaders.FWD_BATCH = this.gpu.compile(code, this.id + ':FWD_BATCH');
        }

        this._batchUniform[0] = T;
        this.write(this._batchUniform);
        const bufs = [inputsBuf, this.params.weights, dstBuf, this._batchUniform];
        if (this.useBias) bufs.push(this.bias);
        if (mode === 'bits') {
            this.gpu.compute(this._shaders.FWD_BATCH, bufs, [this.out_size, Math.ceil(T / 8), 1]);
        } else {
            this.gpu.compute(this._shaders.FWD_BATCH, bufs, [Math.ceil(N / 16), Math.ceil(T / 16), 1]);
        }
        return dstBuf;
    }

    // Обратный проход (STE + SignMomentum):
    // grad — Float32Array(outBits)
    back(data = {}) {
        const gOut = data.grad;
        this.ensureCounters(this.params.weights);
        const invSqrt = BinNet.fmt(1 / Math.sqrt(this.nBits));
        const W = this.weight_size;
        const outPer = this.out_size / this.divider;
        const isRes = this.outMode === 'residual';
        const resScale = isRes ? BinNet.fmt(1 / (1 << this.outShift)) : '1.0';

        if (!this._shaders.GRAD_A) {
            const wg = this.gpu.compute_info(this.outBits);
            this._shaders.GRAD_A = wg;
            const nb = this.nBits;
            const gaBind = isRes ? 1 : 2;
            const biasBind = isRes ? 2 : 3;
            const seedBind = isRes ? 3 : 4;
            wg.compile(`
                // STE-маска Linear v2
                @group(0) @binding(0) var<storage, read> gout: array<f32>;
                ${isRes ? '' : '@group(0) @binding(1) var<storage, read> preact: array<i32>;'}
                @group(0) @binding(${gaBind}) var<storage, read_write> ga: array<f32>;
                ${this.useBias ? `
                @group(0) @binding(${biasBind}) var<storage, read_write> bias: array<i32>;
                @group(0) @binding(${seedBind}) var<uniform> seed: u32;` : ''}
                @compute @workgroup_size(${wg.workgroup_size})
                fn main(@builtin(global_invocation_id) id: vec3<u32>) {
                    ${wg.idx_code_gen}
                    ${isRes ? `
                    let g = gout[idx] * ${resScale};
                    ` : `
                    let a = abs(f32(preact[idx])) * ${invSqrt};
                    let g = select(0.0, gout[idx], a <= ${BinNet.fmt(this.steClip)});
                    `}
                    ga[idx] = g;
                    ${this.useBias ? `
                    if (g != 0.0) {
                        let d = -${BinNet.fmt(this.biasLr)} * g;
                        let r = ste_hash(ste_hash(seed ^ ${(this.steSalt ^ 0x9e3779b9) >>> 0}u) ^ ste_hash(idx + 1u));
                        bias[idx] = clamp(bias[idx] + ste_round(d, r), -${nb}, ${nb});
                    }` : ''}
                }
                ${this.useBias ? BinNet.STE_WGSL : ''}
            `, this.id + ':GRAD_A');

            const wx = this.gpu.compute_info(this.in_size * 32);
            this._shaders.BACK_X = wx;
            wx.compile(`
                // BACK_X Linear v2: dL/dx_i = sum_o ga_o * w_oi / sqrt(n)
                @group(0) @binding(0) var<storage, read> weights: array<u32>;
                @group(0) @binding(1) var<storage, read> ga: array<f32>;
                @group(0) @binding(2) var<storage, read_write> gin: array<f32>;
                @compute @workgroup_size(${wx.workgroup_size})
                fn main(@builtin(global_invocation_id) id: vec3<u32>) {
                    ${wx.idx_code_gen}
                    let j = idx / 32u;
                    let b = idx % 32u;
                    let subnet = j / ${W}u;
                    let jj = j % ${W}u;
                    let n0 = subnet * ${outPer}u * 32u;
                    var sum = 0.0;
                    for (var k = 0u; k < ${outPer * 32}u; k++) {
                        let n = n0 + k;
                        let g = ga[n];
                        if (g != 0.0) {
                            sum += g * ste_w_sign(weights[n * ${W}u + jj], b);
                        }
                    }
                    gin[idx] = sum * ${invSqrt};
                }
                ${BinNet.STE_WGSL}
            `, this.id + ':BACK_X');

            const wu = this.gpu.compute_info(this.all_weights_size);
            this._shaders.UPDATE_STE = wu;
            wu.compile(`
                // UPDATE Linear v2: x in {0, 1} -> обновляем только активные x_i == 1!
                @group(0) @binding(0) var<storage, read> inputs: array<u32>;
                @group(0) @binding(1) var<storage, read_write> weights: array<u32>;
                @group(0) @binding(2) var<storage, read_write> counters: array<i32>;
                @group(0) @binding(3) var<storage, read> ga: array<f32>;
                @group(0) @binding(4) var<uniform> seed: u32;
                @compute @workgroup_size(${wu.workgroup_size})
                fn main(@builtin(global_invocation_id) id: vec3<u32>) {
                    ${wu.idx_code_gen}
                    let widx = idx;
                    let n = widx / ${W}u;
                    let i = widx % ${W}u;
                    let g = ga[n];
                    if (g == 0.0) { return; }
                    let input_start = ((n / 32u) / ${outPer}u) * ${W}u;
                    let x = inputs[input_start + i];
                    if (x == 0u) { return; }
                    ${BinNet.steWordUpdate({ lr: this.steLr, cmax: this.steCmax, grad: 'g * ste_x_bit(x, b)', salt: this.steSalt, momDecay: this.momDecay })}
                    weights[widx] = word;
                }
                ${BinNet.STE_WGSL}
            `, this.id + ':UPDATE_STE');
        }

        const gradBufs = isRes ? [gOut, this.gA] : [gOut, this.preact, this.gA];
        if (this.useBias) gradBufs.push(this.bias, this.steSeed());
        this._shaders.GRAD_A.compute(gradBufs);
        this._shaders.BACK_X.compute([this.params.weights, this.gA, this.gIn]);
        this._shaders.UPDATE_STE.compute([this.input, this.params.weights, this.counters, this.gA, this.steSeed()]);
        return { grad: this.gIn };
    }

    get paramCount() { return this.all_weights_size; }
}
