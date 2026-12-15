import fsp from 'node:fs/promises';
import { WebGpu } from './src/core/web-gpu.js';
import { LLM } from './src/core/llm.js';

if (process.stdout.setEncoding) process.stdout.setEncoding('utf-8');

// Пример запуска:
// node run.mjs --emb=8 --layers=2 --vocab=16384 --corpus=./dataset/sample.txt --epochs=4 --prompt="Квантовая" --saveBinnet=./models/v2.binnet
const args = Object.fromEntries(process.argv.slice(2).map(a => {
    const [k, ...v] = a.replace(/^--/, '').split('=');
    return [k, v.length ? v.join('=') : true];
}));

const gpu = await WebGpu.create();
let model;

if (args.loadBinnet) {
    model = await LLM.fromBinnet(String(args.loadBinnet), { gpu });
} else {
    const config = {
        gpu,
        embSize: Number(args.emb ?? 8),
        layersCount: Number(args.layers ?? 2),
        vocabSize: Number(args.vocab ?? 16384),
        ffnMult: Number(args.ffnMult ?? 3),
        steLr: Number(args.steLr ?? 4),
        steInit: Number(args.steInit ?? 8),
        steLrHead: Number(args.steLrHead ?? 16),
        steInitHead: Number(args.steInitHead ?? 4),
        steLrEmb: Number(args.steLrEmb ?? 8),
        steInitEmb: Number(args.steInitEmb ?? 4),
    };
    config.folder = args.folder ?? `./models/binnet-v2/${config.embSize}-${config.layersCount}-${config.vocabSize}`;
    model = new LLM(config);
    await model.load();
}

console.log('paramCount:', model.paramCount.toLocaleString());

const epochs = Number(args.epochs ?? (args.loadBinnet ? 0 : 1));
if (epochs > 0) {
    const corpus = await fsp.readFile(args.corpus ?? './dataset/sample.txt', 'utf-8');
    for (let e = 0; e < epochs; e++) {
        const t0 = performance.now();
        const r = await model.train(corpus, { epochs: 1 });
        const h = r.history[0];
        const sec = (performance.now() - t0) / 1000;
        console.log(`эпоха ${e + 1}/${epochs}: acc ${h.acc.toFixed(4)}, токенов ${h.tokens}, ${Math.round(h.tokens / sec)} ток/с`);
    }
    await model.save();
}

if (args.saveBinnet) {
    const sz = await model.saveBinnet(String(args.saveBinnet));
    console.log(`Сохранено в .binnet: ${args.saveBinnet} (${(sz / 1024).toFixed(1)} КБ)`);
}

if (args.prompt) {
    const t0 = performance.now();
    const len = Number(args.len ?? 50);
    const temp = Number(args.temp ?? 0.7);
    const generated = await model.generate(String(args.prompt), len, {
        temperature: temp,
        chunkSize: Number(args.chunk ?? 32),
    });
    const sec = (performance.now() - t0) / 1000;
    console.log(`«${args.prompt}» → «${generated}» (${sec.toFixed(2)}с)`);
}

process.exit(0);
