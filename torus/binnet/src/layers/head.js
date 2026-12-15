import { BinNet, RUNTIME_SLOTS } from '../core/bin-net.js';
import { PreNormBit } from './prenorm-bit.js';

// Head v2:
// 1) Снимает битовый срез x_final = PreNormBit(R_final) in {0, 1}
// 2) Считает логиты строго по формуле {0, 1} × {-1, +1} с кэшированием x в var<workgroup>
//    (разделяет матрицу W_emb с Embedding при weightTying)
// 3) Для обучения: Softmax + CrossEntropy + STE backward (обновляет W_emb и PreNormBit)
// 4) Для инференса (forwardRuntime): единый GPU-сэмплер внутри сквозного ComputePass
//    (температура + Min-P + Gumbel-Max + repetition penalty + запись в outTokens и runtime.curToken)

export class Head extends BinNet {
    constructor(config = {}) {
        super(config);
        this.vocabSize = config.vocabSize || 16384;
        this.embSize = config.embSize || 8;
        this.dim = this.embSize * 32;
        this.steLrHead = config.steLrHead ?? (config.steLr ?? 8);
        this.steInit = config.steInitHead ?? this.steInit;
        this.temp = config.headTemp ?? Math.sqrt(this.dim * 0.5);

        this.sharedWeights = config.sharedWeights ?? null;
        this.params = {
            weights: this.sharedWeights || (this.vocabSize * this.embSize),
        };

        this.norm = new PreNormBit(Object.assign({}, config, { embSize: this.embSize, id: `${this.id}_norm` }));
        this.logits = this.write(new Int32Array(this.vocabSize), 'logits');
        this.vars = this.write(new Uint32Array(6), 'vars');
        this.errorCount = this.write(new Uint32Array(1), 'error_count');

        this.gLogits = this.write(new Float32Array(this.vocabSize), 'grad_logits');
        this.gBits = this.write(new Float32Array(this.dim), 'grad_bits');

        // Буфер параметров GPU-сэмплера: [temp(f32), repPenalty(f32), repWindow(u32), eosId(u32), minPCut(f32), pad...]
        this.samplerParams = new ArrayBuffer(32);
        this.samplerF32 = new Float32Array(this.samplerParams);
        this.samplerU32 = new Uint32Array(this.samplerParams);
        this.samplerGpu = this.gpu.createUniformBuffer(32, this.id + '_sampler');
    }

    get paramCount() {
        return (this.sharedWeights ? 0 : this.vocabSize * this.embSize * 32) + this.norm.paramCount;
    }

    async load() {
        await this.norm.load();
        if (this.sharedWeights) {
            this.params.weights = this.sharedWeights;
            return;
        }
        await super.load();
    }

    async save(cfg) {
        await this.norm.save(cfg);
        if (!this.sharedWeights) await super.save(cfg);
    }

    ensureSharedCounters(sharedCounters) {
        if (sharedCounters) {
            this.counters = sharedCounters;
            return this.counters;
        }
        return this.ensureCounters(this.params.weights);
    }

    _ensureForwardShaders() {
        if (this._logitsShader) return;
        const V = this.vocabSize;
        const E = this.embSize;
        const shCap = Math.min(512, Math.max(32, E));
        const useShared = E <= 512;

        // 1 workgroup = 64 токена словаря, кэширующих x в sh_x
        this._logitsShader = this.gpu.compile(`
            // Head LOGITS v2: x in {0,1}, w in {-1,+1}
            @group(0) @binding(0) var<storage, read> inputs: array<u32>;
            @group(0) @binding(1) var<storage, read> weights: array<u32>;
            @group(0) @binding(2) var<storage, read_write> logits: array<i32>;

            ${useShared ? `var<workgroup> sh_x: array<u32, ${shCap}>;` : ''}

            @compute @workgroup_size(64)
            fn main(
                @builtin(workgroup_id) wid: vec3<u32>,
                @builtin(local_invocation_id) lid: vec3<u32>
            ) {
                let v = wid.x * 64u + lid.x;
                ${useShared ? `
                for (var i = lid.x; i < ${E}u; i += 64u) {
                    sh_x[i] = inputs[i];
                }
                workgroupBarrier();
                ` : ''}
                if (v >= ${V}u) { return; }

                let w_start = v * ${E}u;
                var sum: i32 = 0;
                for (var i = 0u; i < ${E}u; i++) {
                    let x = ${useShared ? 'sh_x[i]' : 'inputs[i]'};
                    let w = weights[w_start + i];
                    sum += i32(countOneBits(x & w)) - i32(countOneBits(x & ~w));
                }
                logits[v] = sum;
            }
        `, this.id + ':LOGITS');

        // Точный детерминированный argmax за 1 проход (1 workgroup × 256)
        this._argmaxShader = this.gpu.compile(`
            struct Vars { max_logit: i32, errors: u32, predict: u32, target_idx: u32, loss: f32, random: f32 };
            @group(0) @binding(0) var<storage, read> logits: array<i32>;
            @group(0) @binding(1) var<storage, read_write> vars: Vars;
            @group(0) @binding(2) var<storage, read_write> err_count: array<u32>;

            var<workgroup> sh_val: array<i32, 256>;
            var<workgroup> sh_idx: array<u32, 256>;

            @compute @workgroup_size(256)
            fn main(@builtin(local_invocation_id) lid: vec3<u32>) {
                let t = lid.x;
                var bestV = -2147483648;
                var bestI = 0xFFFFFFFFu;
                for (var v = t; v < ${V}u; v += 256u) {
                    let val = logits[v];
                    if (val > bestV || (val == bestV && v < bestI)) {
                        bestV = val;
                        bestI = v;
                    }
                }
                sh_val[t] = bestV;
                sh_idx[t] = bestI;
                workgroupBarrier();
                for (var off = 128u; off > 0u; off >>= 1u) {
                    if (t < off) {
                        let ov = sh_val[t + off];
                        let oi = sh_idx[t + off];
                        if (ov > sh_val[t] || (ov == sh_val[t] && oi < sh_idx[t])) {
                            sh_val[t] = ov;
                            sh_idx[t] = oi;
                        }
                    }
                    workgroupBarrier();
                }
                if (t == 0u) {
                    vars.max_logit = sh_val[0];
                    vars.predict = sh_idx[0];
                    if (sh_idx[0] != vars.target_idx) {
                        err_count[0] = err_count[0] + 1u;
                    }
                }
            }
        `, this.id + ':ARGMAX');
    }

    _ensureRuntimeShaders() {
        if (this._rtLogitsShader) return;
        const V = this.vocabSize;
        const E = this.embSize;
        const shCap = Math.min(512, Math.max(32, E));
        const useShared = E <= 512;

        this._rtLogitsShader = this.gpu.compile(`
            // Head LOGITS RUNTIME: при eosHit != 0 сразу return
            @group(0) @binding(0) var<storage, read> inputs: array<u32>;
            @group(0) @binding(1) var<storage, read> weights: array<u32>;
            @group(0) @binding(2) var<storage, read_write> logits: array<i32>;
            @group(0) @binding(3) var<storage, read> runtime: array<u32>;

            ${useShared ? `var<workgroup> sh_x: array<u32, ${shCap}>;` : ''}

            @compute @workgroup_size(64)
            fn main(
                @builtin(workgroup_id) wid: vec3<u32>,
                @builtin(local_invocation_id) lid: vec3<u32>
            ) {
                let eos = runtime[${RUNTIME_SLOTS.EOS_HIT}u] != 0u;
                let v = wid.x * 64u + lid.x;
                ${useShared ? `
                for (var i = lid.x; i < ${E}u; i += 64u) {
                    sh_x[i] = inputs[i];
                }
                workgroupBarrier();
                ` : ''}
                if (eos || v >= ${V}u) { return; }

                let w_start = v * ${E}u;
                var sum: i32 = 0;
                for (var i = 0u; i < ${E}u; i++) {
                    let x = ${useShared ? 'sh_x[i]' : 'inputs[i]'};
                    let w = weights[w_start + i];
                    sum += i32(countOneBits(x & w)) - i32(countOneBits(x & ~w));
                }
                logits[v] = sum;
            }
        `, this.id + ':RT_LOGITS');

        // GPU-сэмплер: Repetition Penalty + Min-P фильтр + Gumbel-Max (или argmax при temp==0)
        // Записывает nextToken в out_tokens[outPos], rep_ring[repHead % win], runtime.curToken и runtime.eosHit
        this._rtSampleShader = this.gpu.compile(`
            struct Sampler {
                temp: f32,
                rep_penalty: f32,
                rep_window: u32,
                eos_id: u32,
                min_p_cut: f32,
                _p1: u32,
                _p2: u32,
                _p3: u32,
            };
            @group(0) @binding(0) var<storage, read> logits: array<i32>;
            @group(0) @binding(1) var<storage, read_write> runtime: array<u32>;
            @group(0) @binding(2) var<storage, read_write> out_tokens: array<u32>;
            @group(0) @binding(3) var<storage, read_write> rep_ring: array<u32>;
            @group(0) @binding(4) var<uniform> sp: Sampler;

            var<workgroup> sh_score: array<f32, 256>;
            var<workgroup> sh_idx: array<u32, 256>;
            var<workgroup> sh_max: array<f32, 256>;
            var<workgroup> sh_rep: array<u32, 128>;

            ${BinNet.STE_WGSL}

            @compute @workgroup_size(256)
            fn main(@builtin(local_invocation_id) lid: vec3<u32>) {
                let t = lid.x;
                let eos = runtime[${RUNTIME_SLOTS.EOS_HIT}u] != 0u;
                let seed = runtime[${RUNTIME_SLOTS.STEP_SEED}u];
                let rep_len = min(128u, min(sp.rep_window, runtime[${RUNTIME_SLOTS.REP_HEAD}u]));
                if (t < rep_len) { sh_rep[t] = rep_ring[t]; }
                workgroupBarrier();

                // Шаг 1: ищем максимум логитов (с учётом repetition penalty)
                var local_max = -1.0e30;
                for (var v = t; v < ${V}u; v += 256u) {
                    var sc = f32(logits[v]);
                    if (sp.rep_penalty > 0.0 && rep_len > 0u) {
                        for (var r = 0u; r < rep_len; r++) {
                            if (sh_rep[r] == v) { sc -= sp.rep_penalty; break; }
                        }
                    }
                    if (sc > local_max) { local_max = sc; }
                }
                sh_max[t] = local_max;
                workgroupBarrier();
                for (var off = 128u; off > 0u; off >>= 1u) {
                    if (t < off) { sh_max[t] = max(sh_max[t], sh_max[t + off]); }
                    workgroupBarrier();
                }
                let global_max = sh_max[0];
                workgroupBarrier();

                // Шаг 2: Gumbel-Max (при temp > 0) с отсечением по min_p_cut, либо чистый argmax (temp == 0)
                var best_sc = -1.0e30;
                var best_v = 0xFFFFFFFFu;
                for (var v = t; v < ${V}u; v += 256u) {
                    var sc = f32(logits[v]);
                    if (sp.rep_penalty > 0.0 && rep_len > 0u) {
                        for (var r = 0u; r < rep_len; r++) {
                            if (sh_rep[r] == v) { sc -= sp.rep_penalty; break; }
                        }
                    }
                    var final_sc = sc;
                    if (sp.temp > 0.0001) {
                        if ((global_max - sc) > sp.min_p_cut * sp.temp) {
                            final_sc = -1.0e30;
                        } else {
                            let h = ste_hash(seed ^ (v * 0x9e3779b9u + 1u));
                            let u = clamp(f32(h >> 8u) / 16777216.0, 1e-6, 0.999999);
                            let gumbel = -log(-log(u));
                            final_sc = sc / sp.temp + gumbel;
                        }
                    }
                    if (final_sc > best_sc || (final_sc == best_sc && v < best_v)) {
                        best_sc = final_sc;
                        best_v = v;
                    }
                }
                sh_score[t] = best_sc;
                sh_idx[t] = best_v;
                workgroupBarrier();

                for (var off = 128u; off > 0u; off >>= 1u) {
                    if (t < off) {
                        let os = sh_score[t + off];
                        let oi = sh_idx[t + off];
                        if (os > sh_score[t] || (os == sh_score[t] && oi < sh_idx[t])) {
                            sh_score[t] = os;
                            sh_idx[t] = oi;
                        }
                    }
                    workgroupBarrier();
                }

                if (t == 0u && !eos) {
                    let chosen = sh_idx[0];
                    let pos = runtime[${RUNTIME_SLOTS.OUT_POS}u];
                    out_tokens[pos] = chosen;
                    runtime[${RUNTIME_SLOTS.OUT_POS}u] = pos + 1u;
                    if (sp.rep_window > 0u) {
                        let rh = runtime[${RUNTIME_SLOTS.REP_HEAD}u];
                        rep_ring[rh % sp.rep_window] = chosen;
                        runtime[${RUNTIME_SLOTS.REP_HEAD}u] = rh + 1u;
                    }
                    runtime[${RUNTIME_SLOTS.PREDICT_IDX}u] = chosen;
                    runtime[${RUNTIME_SLOTS.CUR_TOKEN}u] = chosen;
                    runtime[${RUNTIME_SLOTS.STEP_SEED}u] = ste_hash(seed ^ chosen ^ (pos + 17u));
                    if (chosen == sp.eos_id) {
                        runtime[${RUNTIME_SLOTS.EOS_HIT}u] = 1u;
                    }
                }
            }
        `, this.id + ':RT_SAMPLE');
    }

    // Одиночный проход (для accuracy / пошагового train / unit-тестов)
    async forward(input = {}) {
        this._ensureForwardShaders();
        this.input = input;
        const residualOrBits = input.residual ?? input.data;
        this.lastResidual = residualOrBits;

        const bitInput = input.isBits
            ? residualOrBits
            : this.norm.forward(residualOrBits).data;
        this.lastBitInput = bitInput;

        const view = new DataView(this.vars.buffer, this.vars.byteOffset);
        view.setInt32(0, -2147483648, true);
        view.setUint32(4, 0, true);
        view.setUint32(8, 0xFFFFFFFF, true);
        view.setUint32(12, input.targetIdx ?? 0, true);
        view.setFloat32(16, 1.0, true);
        view.setFloat32(20, Math.random(), true);
        this.write(this.vars);

        const wgCount = Math.ceil(this.vocabSize / 64);
        this.gpu.compute(this._logitsShader, [bitInput, this.params.weights, this.logits], [wgCount, 1, 1]);
        this.gpu.compute(this._argmaxShader, [this.logits, this.vars, this.errorCount], [1, 1, 1]);

        if (input.noRead) {
            return { predictIdx: -1, loss: undefined, src: input.src };
        }
        await this.read(this.vars);
        const predictIdx = view.getUint32(8, true);
        const loss = (predictIdx === (input.targetIdx ?? 0)) ? 0.0 : 1.0;
        return { predictIdx, loss, src: input.src };
    }

    // Сквозной GPU-проход для чанка авторегрессии (0 writeBuffer, 0 readData!)
    configureSampler({ temperature = 0.7, repPenalty = 3.0, repWindow = 64, eosId = 0, minPCut = 5.0 } = {}) {
        this.samplerF32[0] = temperature;
        this.samplerF32[1] = repPenalty;
        this.samplerU32[2] = repWindow;
        this.samplerU32[3] = eosId;
        this.samplerF32[4] = minPCut;
        this.gpu.writeBufferRaw(this.samplerGpu, this.samplerParams);
    }

    forwardRuntime(residualBuf, runtimeBuf, outTokensBuf, repRingBuf) {
        this._ensureRuntimeShaders();
        const bitInput = this.norm.forward(residualBuf).data;
        const wgCount = Math.ceil(this.vocabSize / 64);
        this.gpu.compute(this._rtLogitsShader, [bitInput, this.params.weights, this.logits, runtimeBuf], [wgCount, 1, 1]);
        this.gpu.compute(this._rtSampleShader, [this.logits, runtimeBuf, outTokensBuf, repRingBuf, this.samplerGpu], [1, 1, 1]);
    }

    // Пакетный forward логитов/ошибок на обучении по ленте targetsBuf[stepIdx] без CPU writeBuffer на каждом шаге
    forwardTrainingStep(residualBuf, targetsBuf, stepIdxBuf) {
        this._ensureForwardShaders();
        this.lastResidual = residualBuf;
        const bitInput = this.norm.forward(residualBuf).data;
        this.lastBitInput = bitInput;

        if (!this._trainArgmaxShader) {
            const V = this.vocabSize;
            this._trainArgmaxShader = this.gpu.compile(`
                struct Vars { max_logit: i32, errors: u32, predict: u32, target_idx: u32, loss: f32, random: f32 };
                @group(0) @binding(0) var<storage, read> logits: array<i32>;
                @group(0) @binding(1) var<storage, read_write> vars: Vars;
                @group(0) @binding(2) var<storage, read_write> err_count: array<u32>;
                @group(0) @binding(3) var<storage, read> targets: array<u32>;
                @group(0) @binding(4) var<storage, read> step_buf: array<u32>;

                var<workgroup> sh_val: array<i32, 256>;
                var<workgroup> sh_idx: array<u32, 256>;

                @compute @workgroup_size(256)
                fn main(@builtin(local_invocation_id) lid: vec3<u32>) {
                    let t = lid.x;
                    var bestV = -2147483648;
                    var bestI = 0xFFFFFFFFu;
                    for (var v = t; v < ${V}u; v += 256u) {
                        let val = logits[v];
                        if (val > bestV || (val == bestV && v < bestI)) {
                            bestV = val;
                            bestI = v;
                        }
                    }
                    sh_val[t] = bestV;
                    sh_idx[t] = bestI;
                    workgroupBarrier();
                    for (var off = 128u; off > 0u; off >>= 1u) {
                        if (t < off) {
                            let ov = sh_val[t + off];
                            let oi = sh_idx[t + off];
                            if (ov > sh_val[t] || (ov == sh_val[t] && oi < sh_idx[t])) {
                                sh_val[t] = ov;
                                sh_idx[t] = oi;
                            }
                        }
                        workgroupBarrier();
                    }
                    if (t == 0u) {
                        let tgt = targets[step_buf[0]];
                        vars.max_logit = sh_val[0];
                        vars.predict = sh_idx[0];
                        vars.target_idx = tgt;
                        if (sh_idx[0] != tgt) {
                            err_count[0] = err_count[0] + 1u;
                        }
                    }
                }
            `, this.id + ':TRAIN_ARGMAX');
        }

        const wgCount = Math.ceil(this.vocabSize / 64);
        this.gpu.compute(this._logitsShader, [bitInput, this.params.weights, this.logits], [wgCount, 1, 1]);
        this.gpu.compute(this._trainArgmaxShader, [this.logits, this.vars, this.errorCount, targetsBuf, stepIdxBuf], [1, 1, 1]);
    }

    // Softmax + Cross-Entropy backward STE -> обновляет W_emb и возвращает grad по R_final (или битам при isBits)
    back(data = {}) {
        const target = data.back_target;
        const invT = BinNet.fmt(1 / this.temp);
        const V = this.vocabSize, E = this.embSize;
        this.ensureCounters(this.params.weights);

        if (!this._softmaxShader) {
            this._softmaxShader = this.gpu.compile(`
                struct Vars { max_logit: i32, errors: u32, predict: u32, target_idx: u32, loss: f32, random: f32 };
                @group(0) @binding(0) var<storage, read> logits: array<i32>;
                @group(0) @binding(1) var<storage, read> vars: Vars;
                @group(0) @binding(2) var<storage, read_write> gl: array<f32>;
                var<workgroup> sh: array<f32, 256>;
                @compute @workgroup_size(256)
                fn main(@builtin(local_invocation_id) lid: vec3<u32>) {
                    let t = lid.x;
                    var m = -3.0e38;
                    for (var v = t; v < ${V}u; v += 256u) { m = max(m, f32(logits[v])); }
                    sh[t] = m;
                    workgroupBarrier();
                    for (var off = 128u; off > 0u; off >>= 1u) {
                        if (t < off) { sh[t] = max(sh[t], sh[t + off]); }
                        workgroupBarrier();
                    }
                    let mx = sh[0];
                    workgroupBarrier();
                    var s = 0.0;
                    for (var v = t; v < ${V}u; v += 256u) { s += exp((f32(logits[v]) - mx) * ${invT}); }
                    sh[t] = s;
                    workgroupBarrier();
                    for (var off = 128u; off > 0u; off >>= 1u) {
                        if (t < off) { sh[t] = sh[t] + sh[t + off]; }
                        workgroupBarrier();
                    }
                    let total = sh[0];
                    for (var v = t; v < ${V}u; v += 256u) {
                        let p = exp((f32(logits[v]) - mx) * ${invT}) / total;
                        gl[v] = p - select(0.0, 1.0, v == vars.target_idx);
                    }
                }
            `, this.id + ':SOFTMAX');

            const wx = this.gpu.compute_info(this.dim);
            this._backXShader = wx;
            wx.compile(`
                // BACK_X Head v2: dL/dx_k = sum_v gl_v * w_vk / T
                @group(0) @binding(0) var<storage, read> weights: array<u32>;
                @group(0) @binding(1) var<storage, read> gl: array<f32>;
                @group(0) @binding(2) var<storage, read_write> gin: array<f32>;
                @compute @workgroup_size(${wx.workgroup_size})
                fn main(@builtin(global_invocation_id) id: vec3<u32>) {
                    ${wx.idx_code_gen}
                    let i = idx / 32u;
                    let b = idx % 32u;
                    var sum = 0.0;
                    for (var v = 0u; v < ${V}u; v++) {
                        sum += gl[v] * ste_w_sign(weights[v * ${E}u + i], b);
                    }
                    gin[idx] = sum * ${invT};
                }
                ${BinNet.STE_WGSL}
            `, this.id + ':BACK_X');

            const wu = this.gpu.compute_info(V * E);
            this._updateShader = wu;
            wu.compile(`
                // UPDATE Head v2 STE: x in {0, 1} -> обновляем только где x_b == 1
                @group(0) @binding(0) var<storage, read> inputs: array<u32>;
                @group(0) @binding(1) var<storage, read_write> weights: array<u32>;
                @group(0) @binding(2) var<storage, read_write> counters: array<i32>;
                @group(0) @binding(3) var<storage, read> gl: array<f32>;
                @group(0) @binding(4) var<uniform> seed: u32;
                @compute @workgroup_size(${wu.workgroup_size})
                fn main(@builtin(global_invocation_id) id: vec3<u32>) {
                    ${wu.idx_code_gen}
                    let widx = idx;
                    let g = gl[widx / ${E}u] * ${invT};
                    if (abs(g) < 1e-9) { return; }
                    let x = inputs[widx % ${E}u];
                    if (x == 0u) { return; }
                    ${BinNet.steWordUpdate({ lr: this.steLrHead, cmax: this.steCmax, grad: 'g * ste_x_bit(x, b)', salt: this.steSalt, momDecay: this.momDecay })}
                    weights[widx] = word;
                }
                ${BinNet.STE_WGSL}
            `, this.id + ':UPDATE_STE');
        }

        if (target !== undefined && this.input?.targetIdx !== target) {
            const view = new DataView(this.vars.buffer, this.vars.byteOffset);
            view.setUint32(12, target, true);
            this.write(this.vars);
        }

        const xBits = this.lastBitInput;
        this.gpu.compute(this._softmaxShader, [this.logits, this.vars, this.gLogits], [1, 1, 1]);
        this._backXShader.compute([this.params.weights, this.gLogits, this.gBits]);
        this._updateShader.compute([xBits, this.params.weights, this.counters, this.gLogits, this.steSeed()]);

        if (this.input?.isBits) return { grad: this.gBits };
        return this.norm.back({ grad: this.gBits, residual: this.lastResidual });
    }
}
