// Диагностика BinNet v2: плотность единиц, переключения бит и масштаб градиентов по слоям.
import os from 'node:os';
import path from 'node:path';
import fsp from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { WebGpu } from '../src/core/web-gpu.js';
import { LLM } from '../src/core/llm.js';
import { DEFAULT_STE } from './experiments.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
let s = 1;
Math.random = () => { s |= 0; s = s + 0x6D2B79F5 | 0; let t = Math.imul(s ^ s >>> 15, 1 | s); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };

const gpu = await WebGpu.create();
const tmpDir = path.join(os.tmpdir(), 'binnet-diag-v2');
const llm = new LLM(Object.assign({ gpu, vocabSize: 1024, embSize: 8, layersCount: 1, folder: tmpDir }, DEFAULT_STE));
await llm.load();
await llm.forward({ tokenIdx: 1, targetIdx: 1 });
const text = (await fsp.readFile(path.join(__dirname, '../dataset/sample.txt'), 'utf-8')).split('\n').filter(l => l.trim());
const train = text.slice(0, Math.floor(text.length * 0.8)).join('\n');

const L = llm.layers[0];
const mats = {
    emb: llm.embedding.params.embeddings,
    q: L.projQ.params.weights,
    k: L.projK.params.weights,
    v: L.projV.params.weights,
    d: L.projDecay.params.weights,
    out: L.projOut.params.weights,
    up: L.ffn.projUp.params.weights,
    down: L.ffn.projDown.params.weights,
    head: llm.head.params.weights,
};
const pop = (x) => { x >>>= 0; let c = 0; while (x) { c++; x &= x - 1; } return c; };
async function snap() { const r = {}; for (const [k, v] of Object.entries(mats)) r[k] = Uint32Array.from(await gpu.readData(v)); return r; }
async function density(buf) { const a = await gpu.readData(buf); let c = 0; for (const x of a) c += pop(x); return (c / (a.length * 32)).toFixed(2); }
async function absMean(buf) { const a = await gpu.readData(buf); let sm = 0; for (const x of a) sm += Math.abs(x); return (sm / a.length).toExponential(2); }

for (let ep = 0; ep < 4; ep++) {
    const headOnly = ep < 2;
    const before = await snap();
    const r = await llm.train(train, { epochs: 1, headOnlyEpochs: headOnly ? 1 : 0 });
    const after = await snap();
    const flips = Object.fromEntries(Object.keys(mats).map(k => {
        let d = 0; for (let i = 0; i < before[k].length; i++) d += pop(before[k][i] ^ after[k][i]);
        return [k, (d / (before[k].length * 32) * 100).toFixed(2) + '%'];
    }));
    console.log(`ep${ep} ${headOnly ? 'head' : 'full'} acc=${r.history[0].acc.toFixed(3)} tokens=${r.history[0].tokens}`, flips);
}
console.log('плотность: normT', await density(L.normTime.output), 'conv', await density(L.shortConv.output), 'q', await density(L.projQ.output), 'k', await density(L.projK.output), 'd', await density(L.projDecay.output), 'mem', await density(L.memory.output), 'headNorm', await density(llm.head.norm.output));
console.log('|grad|: head.norm', await absMean(llm.head.norm.gIn), 'ffn.down', await absMean(L.ffn.projDown.gIn), 'mem.gQ', await absMean(L.memory.gQ), 'mem.gK', await absMean(L.memory.gK), 'mem.gV', await absMean(L.memory.gV), 'shortConv', await absMean(L.shortConv.gIn));

await fsp.rm(tmpDir, { recursive: true, force: true });
process.exit(0);
