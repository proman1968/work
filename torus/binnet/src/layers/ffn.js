import { BinNet } from '../core/bin-net.js';
import { PreNormBit } from './prenorm-bit.js';
import { Linear } from './linear.js';

// ChannelMix (1-bit Gated FFN):
//   x = PreNormBit(R)
//   u = Up(x)   in {0, 1}^D_ffn
//   g = Gate(x) in {0, 1}^D_ffn
//   h = u & g   (побитовый нелинейный гейт)
//   R = clamp(R + (Down(h) >> outShift), -32768, 32767)

export class GatedFFN extends BinNet {
    constructor(config = {}) {
        super(config);
        this.embSize = config.embSize || 8; // в u32-словах
        this.ffnMult = config.ffnMult ?? 3;
        this.ffnSize = config.ffnSize || (this.embSize * this.ffnMult);
        this.divider = config.divider || 1;
        this.dim = this.embSize * 32;
        const ffnBits = this.ffnSize * 32;
        const defaultShift = Math.max(0, Math.round(Math.log2(Math.max(1, Math.sqrt(ffnBits * 0.25) / 12))));
        const outShift = config.ffnOutShift ?? config.outShift ?? defaultShift;

        this.norm = new PreNormBit(Object.assign({}, config, { embSize: this.embSize, id: `${this.id}_norm` }));
        this.projUp = new Linear(Object.assign({}, config, {
            in_size: this.embSize, out_size: this.ffnSize, divider: this.divider,
            outMode: 'bits', id: `${this.id}_up`
        }));
        this.projGate = new Linear(Object.assign({}, config, {
            in_size: this.embSize, out_size: this.ffnSize, divider: this.divider,
            outMode: 'bits', id: `${this.id}_gate`
        }));
        this.projDown = new Linear(Object.assign({}, config, {
            in_size: this.ffnSize, out_size: this.embSize, divider: this.divider,
            outMode: 'residual', outShift, id: `${this.id}_down`
        }));

        this.pipeline = [this.norm, this.projUp, this.projGate, this.projDown];
        this.gated = this.write(new Uint32Array(this.ffnSize), 'ffn_gated');

        this.gUp = this.write(new Float32Array(ffnBits), 'ffn_g_up');
        this.gGate = this.write(new Float32Array(ffnBits), 'ffn_g_gate');
        this.gSumX = this.write(new Float32Array(this.dim), 'ffn_g_sum_x');
        this.gOut = this.write(new Float32Array(this.dim), 'ffn_g_out');
    }

    get paramCount() {
        return this.pipeline.reduce((s, l) => s + l.paramCount, 0);
    }

    async load() {
        await Promise.all(this.pipeline.map(l => l.load()));
    }

    async save(cfg) {
        await Promise.all(this.pipeline.map(l => l.save(cfg)));
    }

    _stepBuffers() {
        return [
            this.norm.output, this.norm.stats,
            this.projUp.output, this.projUp.preact,
            this.projGate.output, this.projGate.preact,
            this.gated,
        ];
    }

    forward(residualBuf) {
        this.lastResidual = residualBuf;
        const x = this.norm.forward(residualBuf);
        const u = this.projUp.forward(x);
        const g = this.projGate.forward(x);

        if (!this._andShader) {
            const wg = this.gpu.compute_info(this.ffnSize);
            this._andShader = wg;
            wg.compile(`
                @group(0) @binding(0) var<storage, read> u: array<u32>;
                @group(0) @binding(1) var<storage, read> g: array<u32>;
                @group(0) @binding(2) var<storage, read_write> out: array<u32>;
                @compute @workgroup_size(${wg.workgroup_size})
                fn main(@builtin(global_invocation_id) id: vec3<u32>) {
                    ${wg.idx_code_gen}
                    out[idx] = u[idx] & g[idx];
                }
            `, this.id + ':AND');
        }
        this._andShader.compute([u.data, g.data, this.gated]);
        this.projDown.forward({ data: this.gated }, residualBuf);
        return residualBuf;
    }

    // Принимает gR_above (Float32Array[dim]), возвращает суммарный градиент по шине R (gR_above + gNorm)
    back(gR_above, residualBuf = this.lastResidual) {
        const gH = this.projDown.back({ grad: gR_above });

        if (!this._backAndShader) {
            const n = this.ffnSize * 32;
            const wg = this.gpu.compute_info(n);
            this._backAndShader = wg;
            wg.compile(`
                @group(0) @binding(0) var<storage, read> gh: array<f32>;
                @group(0) @binding(1) var<storage, read> u: array<u32>;
                @group(0) @binding(2) var<storage, read> g: array<u32>;
                @group(0) @binding(3) var<storage, read_write> gu: array<f32>;
                @group(0) @binding(4) var<storage, read_write> gg: array<f32>;
                @compute @workgroup_size(${wg.workgroup_size})
                fn main(@builtin(global_invocation_id) id: vec3<u32>) {
                    ${wg.idx_code_gen}
                    let w = idx / 32u;
                    let b = idx % 32u;
                    let ub = f32((u[w] >> b) & 1u);
                    let gb = f32((g[w] >> b) & 1u);
                    let gv = gh[idx];
                    gu[idx] = gv * gb;
                    gg[idx] = gv * ub;
                }
            `, this.id + ':BACK_AND');

            const ws = this.gpu.compute_info(this.dim);
            this._sumAddShader = ws;
            ws.compile(`
                @group(0) @binding(0) var<storage, read> a: array<f32>;
                @group(0) @binding(1) var<storage, read> b: array<f32>;
                @group(0) @binding(2) var<storage, read_write> out: array<f32>;
                @compute @workgroup_size(${ws.workgroup_size})
                fn main(@builtin(global_invocation_id) id: vec3<u32>) {
                    ${ws.idx_code_gen}
                    out[idx] = a[idx] + b[idx];
                }
            `, this.id + ':ADD_F32');
        }

        this._backAndShader.compute([gH.grad, this.projUp.output, this.projGate.output, this.gUp, this.gGate]);
        const gXu = this.projUp.back({ grad: this.gUp });
        const gXg = this.projGate.back({ grad: this.gGate });
        this._sumAddShader.compute([gXu.grad, gXg.grad, this.gSumX]);
        const gR_norm = this.norm.back({ grad: this.gSumX, residual: residualBuf });
        this._sumAddShader.compute([gR_above, gR_norm.grad, this.gOut]);
        return { grad: this.gOut };
    }
}
