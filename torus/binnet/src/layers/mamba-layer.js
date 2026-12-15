import { BinNet } from '../core/bin-net.js';
import { PreNormBit } from './prenorm-bit.js';
import { Linear } from './linear.js';
import { ShortConv } from './short-conv.js';
import { MatrixMemory } from './matrix-memory.js';
import { GatedFFN } from './ffn.js';

// BinBlock (экспортируется также как MambaLayer для совместимости):
// Двухтактный макро-слой BinNet v2 поверх сквозной i16-шины R:
//   Такт 1 (TimeMix): PreNormBit(R) -> [projIn] -> ShortConv(4) -> Q,K,V,Decay -> MatrixMemory(H×32×32 i8) -> projOut(+R)
//   Такт 2 (ChannelMix): GatedFFN(R) -> +R

export class BinBlock extends BinNet {
    constructor(config = {}) {
        super(config);
        this.layerId = config.id ?? 0;
        this.id = `BinBlock_${this.layerId}`;
        this.hSize = config.embSize || 8; // в u32-словах (dim = hSize * 32)
        this.expansionFactor = config.expansionFactor ?? 1;
        this.dSize = this.hSize * this.expansionFactor;
        this.divider = config.divider || 1;
        this.dim = this.hSize * 32;
        this.dDim = this.dSize * 32;
        this.useFfn = config.useFfn ?? true;

        const defaultShift = Math.max(0, Math.round(Math.log2(Math.max(1, Math.sqrt(this.dDim * 0.25) / 12))));
        const outShift = config.timeOutShift ?? config.outShift ?? defaultShift;

        // Такт 1: TimeMix
        this.normTime = new PreNormBit(Object.assign({}, config, { embSize: this.hSize, id: `${this.id}_normT` }));

        if (this.expansionFactor > 1) {
            this.projIn = new Linear(Object.assign({}, config, {
                in_size: this.hSize, out_size: this.dSize, divider: this.divider,
                outMode: 'bits', id: `${this.id}_in`
            }));
        }

        this.shortConv = new ShortConv(Object.assign({}, config, {
            embSize: this.dSize, id: `${this.id}_conv`
        }));

        // Разреженные ключи/запросы (biasInit = -0.65) и редкое забывание (biasInit = -1.2)
        this.projQ = new Linear(Object.assign({}, config, {
            in_size: this.dSize, out_size: this.dSize, divider: this.divider,
            outMode: 'bits', useBias: true, biasInit: config.qBiasInit ?? -0.65, id: `${this.id}_q`
        }));
        this.projK = new Linear(Object.assign({}, config, {
            in_size: this.dSize, out_size: this.dSize, divider: this.divider,
            outMode: 'bits', useBias: true, biasInit: config.kBiasInit ?? -0.65, id: `${this.id}_k`
        }));
        this.projV = new Linear(Object.assign({}, config, {
            in_size: this.dSize, out_size: this.dSize, divider: this.divider,
            outMode: 'bits', useBias: false, id: `${this.id}_v`
        }));
        this.projDecay = new Linear(Object.assign({}, config, {
            in_size: this.dSize, out_size: this.dSize, divider: this.divider,
            outMode: 'bits', useBias: true, biasInit: config.decayBiasInit ?? -1.2, id: `${this.id}_decay`
        }));

        this.memory = new MatrixMemory(Object.assign({}, config, {
            numHeads: this.dSize, id: `${this.id}_mem`
        }));

        this.projOut = new Linear(Object.assign({}, config, {
            in_size: this.dSize, out_size: this.hSize, divider: this.divider,
            outMode: 'residual', outShift, id: `${this.id}_out`
        }));

        this.timePipeline = [
            this.normTime,
            ...(this.projIn ? [this.projIn] : []),
            this.shortConv,
            this.projQ, this.projK, this.projV, this.projDecay,
            this.memory,
            this.projOut
        ];

        // Такт 2: ChannelMix
        if (this.useFfn) {
            this.ffn = new GatedFFN(Object.assign({}, config, {
                embSize: this.hSize, divider: this.divider, id: `${this.id}_ffn`
            }));
        }

        this.pipeline = [
            ...this.timePipeline,
            ...(this.ffn ? [this.ffn] : [])
        ];

        // Буферы для BPTT
        this.rBeforeTime = this.write(new Int32Array(this.dim), 'r_before_time');
        this.rAfterTime = this.write(new Int32Array(this.dim), 'r_after_time');
        this.gTimeBranch = this.write(new Float32Array(this.dim), 'g_time_branch');
        this.gQKVDSum = this.write(new Float32Array(this.dDim), 'g_qkvd_sum');
        this.gRTotal = this.write(new Float32Array(this.dim), 'g_r_total');
    }

    get paramCount() {
        return this.pipeline.reduce((sum, l) => sum + l.paramCount, 0);
    }

    async load() {
        await Promise.all(this.pipeline.map(l => l.load()));
    }

    async save(cfg) {
        await Promise.all(this.pipeline.map(l => l.save(cfg)));
    }

    resetState() {
        this.shortConv.resetState();
        this.memory.resetState();
    }

    resetCarry() {
        this.shortConv.resetCarry();
        this.memory.resetCarry();
    }

    // Снимки для усечённого BPTT по окну K
    _stepBuffers(residualBuf) {
        const bufs = [
            residualBuf,
            this.rBeforeTime, this.rAfterTime,
            this.normTime.output, this.normTime.stats,
            ...(this.projIn ? [this.projIn.output, this.projIn.preact] : []),
            this.shortConv.prevHistory, this.shortConv.output, this.shortConv.preact,
            this.projQ.output, this.projQ.preact,
            this.projK.output, this.projK.preact,
            this.projV.output, this.projV.preact,
            this.projDecay.output, this.projDecay.preact,
            this.memory.prevState, this.memory.state, this.memory.output, this.memory.preact,
            this.projOut.preact,
            ...(this.ffn ? this.ffn._stepBuffers() : [])
        ];
        return bufs;
    }

    saveStep(i, K, residualBuf) {
        if (!this._hist || this._histK < K) {
            this._histK = K;
            this._hist = this._stepBuffers(residualBuf).map(arr => {
                const src = arr instanceof GPUBuffer ? arr : this.gpu.buffers.get(arr);
                const buf = this.gpu.createStorageBuffer(src.size * K, this.id + ' history');
                return { src, buf, size: src.size };
            });
        }
        for (const h of this._hist) this.gpu.copy(h.src, h.buf, i * h.size, 0, h.size);
    }

    restoreStep(i) {
        for (const h of this._hist) this.gpu.copy(h.buf, h.src, 0, i * h.size, h.size);
    }

    // forward(residualBuf, opts):
    // Если opts.saveSnapshots === false (инференс / Decode), НЕ делает copyBuffer ->
    // 100% исполняется внутри единого сквозного ComputePass без единого разрыва!
    forward(input, opts = {}) {
        const residualBuf = input?.residual ?? input?.data ?? input;
        const saveSnap = opts.saveSnapshots ?? false;
        this.lastResidual = residualBuf;

        if (saveSnap) {
            this.gpu.copy(residualBuf, this.rBeforeTime, 0, 0, this.dim * 4);
        }

        // Такт 1: TimeMix
        let x = this.normTime.forward(residualBuf);
        if (this.projIn) x = this.projIn.forward(x);
        const xc = this.shortConv.forward(x);
        const q = this.projQ.forward(xc);
        const k = this.projK.forward(xc);
        const v = this.projV.forward(xc);
        const d = this.projDecay.forward(xc);
        const memOut = this.memory.forward({ q: q.data, k: k.data, v: v.data, decay: d.data });
        this.projOut.forward(memOut, residualBuf);

        if (saveSnap) {
            this.gpu.copy(residualBuf, this.rAfterTime, 0, 0, this.dim * 4);
        }

        // Такт 2: ChannelMix (Gated FFN)
        if (this.ffn) {
            this.ffn.forward(residualBuf);
        }

        return { residual: residualBuf, data: residualBuf, src: this };
    }

    _ensureGradSumShaders() {
        if (this._add4Shader) return;
        const wd = this.gpu.compute_info(this.dDim);
        this._add4Shader = wd;
        wd.compile(`
            @group(0) @binding(0) var<storage, read> a: array<f32>;
            @group(0) @binding(1) var<storage, read> b: array<f32>;
            @group(0) @binding(2) var<storage, read> c: array<f32>;
            @group(0) @binding(3) var<storage, read> d: array<f32>;
            @group(0) @binding(4) var<storage, read_write> out: array<f32>;
            @compute @workgroup_size(${wd.workgroup_size})
            fn main(@builtin(global_invocation_id) id: vec3<u32>) {
                ${wd.idx_code_gen}
                out[idx] = a[idx] + b[idx] + c[idx] + d[idx];
            }
        `, this.id + ':ADD4');

        const wr = this.gpu.compute_info(this.dim);
        this._add2Shader = wr;
        wr.compile(`
            @group(0) @binding(0) var<storage, read> a: array<f32>;
            @group(0) @binding(1) var<storage, read> b: array<f32>;
            @group(0) @binding(2) var<storage, read_write> out: array<f32>;
            @compute @workgroup_size(${wr.workgroup_size})
            fn main(@builtin(global_invocation_id) id: vec3<u32>) {
                ${wr.idx_code_gen}
                out[idx] = a[idx] + b[idx];
            }
        `, this.id + ':ADD2');
    }

    back(data = {}, opts = {}) {
        this._ensureGradSumShaders();
        let gR = data.grad;

        // 1. Обратно через ChannelMix (FFN)
        if (this.ffn) {
            gR = this.ffn.back(gR, this.rAfterTime).grad;
        }

        // 2. Обратно через TimeMix
        const gMemOut = this.projOut.back({ grad: gR });
        const { gQ, gK, gV, gD } = this.memory.back({
            grad: gMemOut.grad,
            inputs: {
                q: this.projQ.output,
                k: this.projK.output,
                v: this.projV.output,
                decay: this.projDecay.output,
            }
        }, { bptt: opts.bptt, afterState: this.memory.state });

        const gxQ = this.projQ.back({ grad: gQ });
        const gxK = this.projK.back({ grad: gK });
        const gxV = this.projV.back({ grad: gV });
        const gxD = this.projDecay.back({ grad: gD });

        this._add4Shader.compute([gxQ.grad, gxK.grad, gxV.grad, gxD.grad, this.gQKVDSum]);
        const gxConv = this.shortConv.back({ grad: this.gQKVDSum, x: this.projIn ? this.projIn.output : this.normTime.output });
        const gxNorm = this.projIn ? this.projIn.back({ grad: gxConv.grad }) : gxConv;
        const gR_time = this.normTime.back({ grad: gxNorm.grad, residual: this.rBeforeTime });

        // Суммируем skip-connection gR + градиент ветки TimeMix
        this._add2Shader.compute([gR, gR_time.grad, this.gRTotal]);
        return { grad: this.gRTotal };
    }
}

export const MambaLayer = BinBlock;
