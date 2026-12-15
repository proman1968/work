// Кросс-проверка bit-exact parity: независимый целочисленный CPU-референс BinNet v2 vs WebGPU.
// Повторяет точную формулу ARCHITECTURE.md (то же, что train-py/binnet_v2.py::int_forward).
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fsp from 'node:fs/promises';
import { WebGpu } from '../src/core/web-gpu.js';
import { LLM } from '../src/core/llm.js';
import { decodeBinnet } from '../src/core/binnet-format.js';

function unpackBits(u32Arr) {
    const out = new Int32Array(u32Arr.length * 32);
    for (let w = 0; w < u32Arr.length; w++) {
        const v = u32Arr[w] >>> 0;
        for (let b = 0; b < 32; b++) out[w * 32 + b] = (v >>> b) & 1;
    }
    return out;
}

function unpackI8x4(i32Arr) {
    const out = new Int32Array(i32Arr.length * 4);
    for (let i = 0; i < i32Arr.length; i++) {
        const w = i32Arr[i] | 0;
        for (let l = 0; l < 4; l++) {
            const shift = (3 - l) * 8;
            out[i * 4 + l] = ((w << shift) >> 24);
        }
    }
    return out;
}

function preNormBitRef(R, tauPacked, tauBase, tauShift) {
    const D = R.length;
    const tau = unpackI8x4(tauPacked);
    let s = 0;
    for (let i = 0; i < D; i++) s += R[i];
    const mean = Math.trunc(s / D);
    let md = 0;
    for (let i = 0; i < D; i++) md += Math.abs(R[i] - mean);
    const mad = Math.max(1, Math.trunc(md / D));
    const bits = new Int32Array(D);
    for (let i = 0; i < D; i++) {
        const thr = mean + (((tauBase + tau[i]) * mad) >> tauShift);
        bits[i] = R[i] > thr ? 1 : 0;
    }
    return bits;
}

function linearRef(xBits, wPacked, outDim, inDim, bias = null, mode = 'bits', outShift = 0) {
    const wBits = unpackBits(wPacked);
    const out = new Int32Array(outDim);
    for (let o = 0; o < outDim; o++) {
        let sum = 0;
        const base = o * inDim;
        for (let i = 0; i < inDim; i++) {
            if (xBits[i]) sum += wBits[base + i] ? 1 : -1;
        }
        if (bias) sum += bias[o];
        if (mode === 'bits') out[o] = sum > 0 ? 1 : 0;
        else if (mode === 'residual') out[o] = sum >> outShift;
        else out[o] = sum;
    }
    return out;
}

function cpuIntForward(binnetBuf, tokens) {
    const { arch, tensors } = decodeBinnet(binnetBuf);
    const D = arch.dim;
    const V = arch.vocabSize;
    const H = D / 32;
    const ffnDim = D * arch.ffnMult;
    const embW = unpackBits(tensors.get(arch.weightTying ? 'w_emb' : 'emb.weights'));
    const headW = unpackBits(tensors.get(arch.weightTying ? 'w_emb' : 'head.weights'));

    // Состояния слоёв
    const convHist = Array(arch.layersCount).fill().map(() => Array(D).fill().map(() => [0, 0, 0, 0]));
    const memState = Array(arch.layersCount).fill().map(() => Array(H).fill().map(() => new Int32Array(32 * 32)));

    let finalLogits = null;
    for (const tok of tokens) {
        let R = new Int32Array(D);
        for (let i = 0; i < D; i++) R[i] = embW[tok * D + i] ? arch.embAmp : -arch.embAmp;

        for (let l = 0; l < arch.layersCount; l++) {
            const p = `L${l}`;
            // 1. TimeMix
            const x = preNormBitRef(R, tensors.get(`${p}.normT.tau`), arch.tauBase, arch.tauShift);
            const tw = unpackBits(tensors.get(`${p}.shortConv.w`));
            const xc = new Int32Array(D);
            for (let c = 0; c < D; c++) {
                const h = convHist[l][c];
                const taps = [x[c], h[0], h[1], h[2]];
                convHist[l][c] = taps;
                let s = 0;
                for (let k = 0; k < 4; k++) {
                    if (taps[k]) s += tw[c * 4 + k] ? 1 : -1;
                }
                xc[c] = s > 0 ? 1 : 0;
            }
            const q = linearRef(xc, tensors.get(`${p}.projQ.w`), D, D, tensors.get(`${p}.projQ.bias`), 'bits');
            const k = linearRef(xc, tensors.get(`${p}.projK.w`), D, D, tensors.get(`${p}.projK.bias`), 'bits');
            const v = linearRef(xc, tensors.get(`${p}.projV.w`), D, D, null, 'bits');
            const d = linearRef(xc, tensors.get(`${p}.projDecay.w`), D, D, tensors.get(`${p}.projDecay.bias`), 'bits');

            const memOut = new Int32Array(D);
            for (let h = 0; h < H; h++) {
                const st = memState[l][h];
                for (let r = 0; r < 32; r++) {
                    const doDecay = d[h * 32 + r] !== 0;
                    const doWrite = k[h * 32 + r] !== 0;
                    for (let c = 0; c < 32; c++) {
                        let val = st[r * 32 + c];
                        if (doDecay) val = val - (val >> arch.memDecayShift);
                        if (doWrite) {
                            const vd = v[h * 32 + c] ? arch.memDelta : -arch.memDelta;
                            val = Math.max(-127, Math.min(127, val + vd));
                        }
                        st[r * 32 + c] = val;
                    }
                }
                for (let c = 0; c < 32; c++) {
                    let acc = 0;
                    for (let r = 0; r < 32; r++) {
                        if (q[h * 32 + r]) acc += st[r * 32 + c];
                    }
                    memOut[h * 32 + c] = acc > 0 ? 1 : 0;
                }
            }
            const dRTime = linearRef(memOut, tensors.get(`${p}.projOut.w`), D, D, null, 'residual', arch.timeOutShift);
            for (let i = 0; i < D; i++) R[i] = Math.max(-32768, Math.min(32767, R[i] + dRTime[i]));

            // 2. ChannelMix (GatedFFN)
            const xf = preNormBitRef(R, tensors.get(`${p}.ffn.norm.tau`), arch.tauBase, arch.tauShift);
            const u = linearRef(xf, tensors.get(`${p}.ffn.up.w`), ffnDim, D, null, 'bits');
            const g = linearRef(xf, tensors.get(`${p}.ffn.gate.w`), ffnDim, D, null, 'bits');
            const gated = new Int32Array(ffnDim);
            for (let i = 0; i < ffnDim; i++) gated[i] = u[i] & g[i];
            const dRFfn = linearRef(gated, tensors.get(`${p}.ffn.down.w`), D, ffnDim, null, 'residual', arch.ffnOutShift);
            for (let i = 0; i < D; i++) R[i] = Math.max(-32768, Math.min(32767, R[i] + dRFfn[i]));
        }

        const xFinal = preNormBitRef(R, tensors.get('head.norm.tau'), arch.tauBase, arch.tauShift);
        finalLogits = new Int32Array(V);
        for (let v = 0; v < V; v++) {
            let sum = 0;
            const base = v * D;
            for (let i = 0; i < D; i++) {
                if (xFinal[i]) sum += headW[base + i] ? 1 : -1;
            }
            finalLogits[v] = sum;
        }
    }
    return Array.from(finalLogits);
}

const tmpDir = path.join(os.tmpdir(), 'binnet-parity-' + process.pid);
const gpu = await WebGpu.create();
const llm = new LLM({ gpu, vocabSize: 256, embSize: 4, layersCount: 2, ffnMult: 3, folder: tmpDir });
await llm.load();
// Ставим ненулевой tau в head для проверки упаковки i8x4
llm.head.norm.params.tau[0] = (15 & 0xFF) | ((-20 & 0xFF) << 8) | ((7 & 0xFF) << 16) | ((-5 & 0xFF) << 24);
llm.write(llm.head.norm.params.tau);

const binnetBytes = await llm.exportBinnet();
const tokens = [42, 108, 200, 17, 99, 13];

// Прогон WebGPU
llm.resetState();
for (const tok of tokens) await llm.forward({ tokenIdx: tok, targetIdx: 0 });
const gpuLogits = Array.from(await gpu.readData(llm.head.logits));

// Прогон независимого целочисленного эталона
const cpuLogits = cpuIntForward(binnetBytes, tokens);
assert.deepEqual(gpuLogits, cpuLogits, 'WebGPU логиты должны побитово совпадать с целочисленным эталоном');
console.log(`✓ Bit-exact parity PASS: ${gpuLogits.length} логитов после ${tokens.length} шагов через 2 слоя совпали до бита!`);

await fsp.rm(tmpDir, { recursive: true, force: true });
process.exit(0);
