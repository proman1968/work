import { BinNet, RUNTIME_SLOTS } from '../core/bin-net.js';

// Embedding v2:
// Хранит 1-битную матрицу W_emb [vocabSize × embSize] (или разделяет её с Head при weightTying).
// Инициализирует сквозную целочисленную шину R_0[ch] = ±embAmp в зависимости от бита токена.
// Поддерживает сквозной GPU-режим forwardRuntime(runtimeBuf, residualBuf) без CPU writeBuffer.

export class Embedding extends BinNet {
    constructor(config = {}) {
        super(config);
        this.vocabSize = config.vocabSize || 16384;
        this.embSize = config.embSize || 8; // в u32-словах (dim = embSize * 32)
        this.dim = this.embSize * 32;
        this.embAmp = Math.trunc(config.embAmp ?? 16);
        this.steLrEmb = config.steLrEmb ?? (config.steLr ?? 8);
        this.steInit = config.steInitEmb ?? this.steInit;

        this.sharedWeights = config.sharedWeights ?? null;
        this.params = {
            embeddings: this.sharedWeights || (this.vocabSize * this.embSize),
        };
        this.output = this.write(new Int32Array(this.dim), 'residual_0');
        this._offsets = this.write(new Uint32Array(4), 'emb_offsets', 'uniform');
    }

    async load() {
        if (this.sharedWeights) {
            this.params.embeddings = this.sharedWeights;
            return;
        }
        await super.load();
    }

    ensureSharedCounters(sharedCounters) {
        if (sharedCounters) {
            this.counters = sharedCounters;
            return this.counters;
        }
        return this.ensureCounters(this.params.embeddings);
    }

    // Одиночный проход (для тестов или step-by-step обучения)
    forward(input = {}) {
        const { tokenIdx = 0, residualBuf = this.output } = input;
        this.input = input;
        this.lastResidual = residualBuf;

        if (!this._fwdOffsetShader) {
            const wg = this.gpu.compute_info(this.embSize);
            this._fwdOffsetShader = wg;
            wg.compile(`
                struct Offsets { token_idx: u32, _p1: u32, _p2: u32, _p3: u32 };
                @group(0) @binding(0) var<storage, read> embeddings: array<u32>;
                @group(0) @binding(1) var<uniform> off: Offsets;
                @group(0) @binding(2) var<storage, read_write> r_out: array<i32>;
                @compute @workgroup_size(${wg.workgroup_size})
                fn main(@builtin(global_invocation_id) id: vec3<u32>) {
                    ${wg.idx_code_gen}
                    let word = embeddings[off.token_idx * ${this.embSize}u + idx];
                    let base = idx * 32u;
                    for (var b = 0u; b < 32u; b++) {
                        r_out[base + b] = select(-${this.embAmp}, ${this.embAmp}, ((word >> b) & 1u) == 1u);
                    }
                }
            `, this.id + ':FWD');
        }

        this._offsets[0] = tokenIdx;
        this.write(this._offsets);
        this._fwdOffsetShader.compute([this.params.embeddings, this._offsets, residualBuf]);
        return { residual: residualBuf, data: residualBuf, tokenIdx, src: this };
    }

    // Сквозной GPU-режим (без CPU writeBuffer): читает curToken и eosHit прямо из runtimeBuf
    forwardRuntime(runtimeBuf, residualBuf = this.output) {
        this.lastResidual = residualBuf;
        if (!this._fwdRuntimeShader) {
            const wg = this.gpu.compute_info(this.embSize);
            this._fwdRuntimeShader = wg;
            wg.compile(`
                // Embedding RUNTIME: читает curToken из GPU runtime[0], при eosHit!=0 выходит
                @group(0) @binding(0) var<storage, read> embeddings: array<u32>;
                @group(0) @binding(1) var<storage, read> runtime: array<u32>;
                @group(0) @binding(2) var<storage, read_write> r_out: array<i32>;
                @compute @workgroup_size(${wg.workgroup_size})
                fn main(@builtin(global_invocation_id) id: vec3<u32>) {
                    ${wg.idx_code_gen}
                    if (runtime[${RUNTIME_SLOTS.EOS_HIT}u] != 0u) { return; }
                    let tok = runtime[${RUNTIME_SLOTS.CUR_TOKEN}u];
                    let word = embeddings[tok * ${this.embSize}u + idx];
                    let base = idx * 32u;
                    for (var b = 0u; b < 32u; b++) {
                        r_out[base + b] = select(-${this.embAmp}, ${this.embAmp}, ((word >> b) & 1u) == 1u);
                    }
                }
            `, this.id + ':FWD_RT');
        }
        this._fwdRuntimeShader.compute([this.params.embeddings, runtimeBuf, residualBuf]);
        return { residual: residualBuf, data: residualBuf, src: this };
    }

    // Обучающий проход с ленты tokensBuf[stepIdx] без CPU writeBuffer на каждом шаге
    forwardFromTape(tokensBuf, stepIdxBuf, residualBuf = this.output) {
        this.lastResidual = residualBuf;
        if (!this._fwdTapeShader) {
            const wg = this.gpu.compute_info(this.embSize);
            this._fwdTapeShader = wg;
            wg.compile(`
                @group(0) @binding(0) var<storage, read> embeddings: array<u32>;
                @group(0) @binding(1) var<storage, read> tokens: array<u32>;
                @group(0) @binding(2) var<storage, read> step_buf: array<u32>;
                @group(0) @binding(3) var<storage, read_write> r_out: array<i32>;
                @compute @workgroup_size(${wg.workgroup_size})
                fn main(@builtin(global_invocation_id) id: vec3<u32>) {
                    ${wg.idx_code_gen}
                    let tok = tokens[step_buf[0]];
                    let word = embeddings[tok * ${this.embSize}u + idx];
                    let base = idx * 32u;
                    for (var b = 0u; b < 32u; b++) {
                        r_out[base + b] = select(-${this.embAmp}, ${this.embAmp}, ((word >> b) & 1u) == 1u);
                    }
                }
            `, this.id + ':FWD_TAPE');
        }
        this._fwdTapeShader.compute([this.params.embeddings, tokensBuf, stepIdxBuf, residualBuf]);
        return { residual: residualBuf, data: residualBuf, src: this };
    }

    // Обратный проход STE по строке tokenIdx (через _offsets[0])
    back(data = {}) {
        const gOut = data.grad;
        const tokenIdx = data.tokenIdx ?? this.input?.tokenIdx;
        if (tokenIdx !== undefined && this._offsets) {
            this._offsets[0] = tokenIdx;
            this.write(this._offsets);
        }
        this.ensureCounters(this.params.embeddings);

        if (!this._backShader) {
            const wg = this.gpu.compute_info(this.embSize);
            this._backShader = wg;
            wg.compile(`
                // BACK Embedding v2 STE: обновляет строку token_idx матрицы W_emb
                struct Offsets { token_idx: u32, _p1: u32, _p2: u32, _p3: u32 };
                @group(0) @binding(0) var<storage, read> grad: array<f32>;
                @group(0) @binding(1) var<storage, read_write> weights: array<u32>;
                @group(0) @binding(2) var<storage, read_write> counters: array<i32>;
                @group(0) @binding(3) var<uniform> off: Offsets;
                @group(0) @binding(4) var<uniform> seed: u32;
                @compute @workgroup_size(${wg.workgroup_size})
                fn main(@builtin(global_invocation_id) id: vec3<u32>) {
                    ${wg.idx_code_gen}
                    let k = idx;
                    let widx = off.token_idx * ${this.embSize}u + idx;
                    ${BinNet.steWordUpdate({ lr: this.steLrEmb, cmax: this.steCmax, grad: 'grad[k * 32u + b] * 8.0', salt: this.steSalt, momDecay: this.momDecay })}
                    weights[widx] = word;
                }
                ${BinNet.STE_WGSL}
            `, this.id + ':BACK_STE');
        }
        this._backShader.compute([gOut, this.params.embeddings, this.counters, this._offsets, this.steSeed()]);
    }
}
