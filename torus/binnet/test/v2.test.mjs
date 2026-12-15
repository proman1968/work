import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fsp from 'node:fs/promises';
import { WebGpu } from '../src/core/web-gpu.js';
import { BinNet } from '../src/core/bin-net.js';
import { PreNormBit } from '../src/layers/prenorm-bit.js';
import { Linear } from '../src/layers/linear.js';
import { ShortConv } from '../src/layers/short-conv.js';
import { MatrixMemory } from '../src/layers/matrix-memory.js';
import { BinBlock } from '../src/layers/mamba-layer.js';
import { LLM } from '../src/core/llm.js';

const tmpDir = path.join(os.tmpdir(), 'binnet-v2-test-' + process.pid);
const gpu = await WebGpu.create();
console.log('GPU:', gpu.info.info.device || gpu.info.info.description);

function pop32(v) {
    v >>>= 0;
    v = v - ((v >>> 1) & 0x55555555);
    v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
    v = (v + (v >>> 4)) & 0x0F0F0F0F;
    return ((v * 0x01010101) >>> 24);
}

// 1. PreNormBit: точный целочисленный референс
{
    const E = 4, D = E * 32;
    const pn = new PreNormBit({ gpu, embSize: E, tauBase: 16, tauShift: 6, folder: tmpDir });
    const R = new Int32Array(D);
    for (let i = 0; i < D; i++) R[i] = ((i * 73) % 200) - 90;
    gpu.writeData(R);
    // Ставим пару ненулевых порогов tau
    const taus = new Int8Array(D);
    taus[0] = 30; taus[5] = -40; taus[D - 1] = 20;
    for (let i = 0; i < D; i += 4) {
        pn.params.tau[i >> 2] = (taus[i] & 0xFF) | ((taus[i + 1] & 0xFF) << 8) | ((taus[i + 2] & 0xFF) << 16) | ((taus[i + 3] & 0xFF) << 24);
    }
    gpu.writeData(pn.params.tau);
    pn.forward(R);
    const gotBits = await gpu.readData(pn.output);
    const gotStats = await gpu.readData(pn.stats);

    const sum = R.reduce((a, b) => a + b, 0);
    const mean = Math.trunc(sum / D);
    const sumAbs = R.reduce((a, b) => a + Math.abs(b - mean), 0);
    const mad = Math.max(1, Math.trunc(sumAbs / D));
    assert.equal(gotStats[0], mean, 'PreNormBit mean mismatch');
    assert.equal(gotStats[1], mad, 'PreNormBit mad mismatch');

    const refBits = new Uint32Array(E);
    for (let i = 0; i < D; i++) {
        const thr = mean + (((16 + taus[i]) * mad) >> 6);
        if (R[i] > thr) refBits[i >> 5] |= (1 << (i & 31));
    }
    assert.deepEqual(Array.from(gotBits), Array.from(refBits), 'PreNormBit bit output mismatch');
    console.log('✓ 1. PreNormBit bit-exact parity PASS');
}

// 2. Linear v2: {0,1} × {-1,+1} + forwardBatch parity
{
    const IN = 4, OUT = 4;
    const lin = new Linear({ gpu, in_size: IN, out_size: OUT, outMode: 'bits', folder: tmpDir });
    await lin.load();
    // При x == 0 голос обязан быть строго 0 (0 молчит, в отличие от XNOR!)
    const zeroX = new Uint32Array(IN);
    lin.forward({ data: zeroX });
    const preZero = await gpu.readData(lin.preact);
    assert.ok(Array.from(preZero).every(v => v === 0), 'Linear {0,1}: нулевой вход должен давать preact=0');

    // Референс на случайном батче из 10 токенов: forwardBatch == пошаговый forward
    const T = 10;
    const Xbatch = new Uint32Array(T * IN);
    for (let i = 0; i < Xbatch.length; i++) Xbatch[i] = (i * 2654435761 + 17) >>> 0;
    gpu.writeData(Xbatch);
    const outBatchBuf = gpu.createStorageBuffer(T * OUT * 4, 'test_batch_out');
    lin.forwardBatch(Xbatch, outBatchBuf, T);
    const batchOut = new Uint32Array(await gpu.readData(outBatchBuf));

    for (let t = 0; t < T; t++) {
        const xt = Xbatch.slice(t * IN, (t + 1) * IN);
        lin.forward({ data: xt });
        const single = await gpu.readData(lin.output);
        const row = batchOut.slice(t * OUT, (t + 1) * OUT);
        assert.deepEqual(Array.from(row), Array.from(single), `Linear batch mismatch at t=${t}`);
    }
    console.log('✓ 2. Linear v2 {0,1}×{-1,+1} & Prefill forwardBatch bit-exact PASS');
}

// 3. ShortConv: 4-шаговая свёртка + forwardBatch parity
{
    const E = 4, T = 12;
    const sc1 = new ShortConv({ gpu, embSize: E, folder: tmpDir });
    const sc2 = new ShortConv({ gpu, embSize: E, folder: tmpDir });
    const seq = new Uint32Array(T * E);
    for (let i = 0; i < seq.length; i++) seq[i] = (i * 1103515245 + 12345) >>> 0;
    gpu.writeData(seq);

    const stepOuts = [];
    for (let t = 0; t < T; t++) {
        sc1.forward({ data: seq.slice(t * E, (t + 1) * E) });
        stepOuts.push(Array.from(await gpu.readData(sc1.output)));
    }
    const batchOutBuf = gpu.createStorageBuffer(T * E * 4, 'sc_batch_out');
    sc2.forwardBatch(seq, batchOutBuf, T);
    const batchOut = new Uint32Array(await gpu.readData(batchOutBuf));
    for (let t = 0; t < T; t++) {
        assert.deepEqual(Array.from(batchOut.slice(t * E, (t + 1) * E)), stepOuts[t], `ShortConv batch mismatch at t=${t}`);
    }
    console.log('✓ 3. ShortConv 4-tap in-place & forwardBatch bit-exact PASS');
}

// 4. MatrixMemory: ассоциативная запись/чтение & forwardBatch parity
{
    const H = 4, T = 8;
    const m1 = new MatrixMemory({ gpu, numHeads: H, folder: tmpDir });
    const m2 = new MatrixMemory({ gpu, numHeads: H, folder: tmpDir });
    const qSeq = new Uint32Array(T * H), kSeq = new Uint32Array(T * H), vSeq = new Uint32Array(T * H), dSeq = new Uint32Array(T * H);
    for (let i = 0; i < T * H; i++) {
        qSeq[i] = (i * 997 + 13) & 0x0F0F0F0F;
        kSeq[i] = (i * 313 + 7) & 0x0F0F0F0F;
        vSeq[i] = (i * 77777 + 1) >>> 0;
        dSeq[i] = 0x01010101;
    }
    gpu.writeData(qSeq); gpu.writeData(kSeq); gpu.writeData(vSeq); gpu.writeData(dSeq);

    const stepOuts = [];
    for (let t = 0; t < T; t++) {
        const s = t * H, e = s + H;
        const q = qSeq.slice(s, e), k = kSeq.slice(s, e), v = vSeq.slice(s, e), d = dSeq.slice(s, e);
        gpu.writeData(q); gpu.writeData(k); gpu.writeData(v); gpu.writeData(d);
        m1.forward({ q, k, v, decay: d });
        stepOuts.push(Array.from(await gpu.readData(m1.output)));
    }
    const batchOutBuf = gpu.createStorageBuffer(T * H * 4, 'mem_batch_out');
    m2.forwardBatch(qSeq, kSeq, vSeq, dSeq, batchOutBuf, T);
    const batchOut = new Uint32Array(await gpu.readData(batchOutBuf));
    for (let t = 0; t < T; t++) {
        assert.deepEqual(Array.from(batchOut.slice(t * H, (t + 1) * H)), stepOuts[t], `MatrixMemory batch mismatch at t=${t}`);
    }
    const st1 = await gpu.readData(m1.state);
    const st2 = await gpu.readData(m2.state);
    assert.deepEqual(Array.from(st1), Array.from(st2), 'MatrixMemory final state mismatch');
    console.log('✓ 4. MatrixMemory i8 outer-product & forwardBatch bit-exact PASS');
}

// 5. Сквозной ComputePass generate() (0 CPU выныриваний на чанк) vs пошаговый forward + .binnet roundtrip
{
    const llm = new LLM({ gpu, vocabSize: 512, embSize: 4, layersCount: 2, ffnMult: 3, folder: tmpDir });
    await llm.load();
    const prompt = 'Квантовая механика';
    const len = 24;

    // Генерация сквозным чанковым ComputePass (temp=0 -> детерминированно)
    const genFast = await llm.generate(prompt, len, { temperature: 0, chunkSize: 16 });

    // Пошаговая проверка: вручную повторяем Prefill + Decode
    const toks = Array.from(llm.tokenizer.encode(prompt));
    llm.resetState();
    let ctx;
    for (const tok of toks) ctx = await llm.forward({ tokenIdx: tok, targetIdx: 0 });
    const refToks = [];
    let cur = ctx.predictIdx;
    for (let i = 0; i < len && cur && cur < llm.vocabSize; i++) {
        refToks.push(cur);
        ctx = await llm.forward({ tokenIdx: cur, targetIdx: 0 });
        cur = ctx.predictIdx;
    }
    const genRef = llm.tokenizer.decode(refToks);
    assert.equal(genFast, genRef, 'Сквозной GPU-пайплайн generate() должен бит-в-бит совпадать с пошаговым forward()');

    // .binnet контейнер save -> load
    const binnetPath = path.join(tmpDir, 'test.binnet');
    const sizeBytes = await llm.saveBinnet(binnetPath);
    const llm2 = await LLM.fromBinnet(binnetPath, { gpu, folder: tmpDir });
    const genReloaded = await llm2.generate(prompt, len, { temperature: 0, chunkSize: 16 });
    assert.equal(genReloaded, genFast, '.binnet reload должен давать идентичную генерацию');

    // Замер скорости сквозного Decode на более крупной модели (vocab=16384, emb=8 -> 256 бит, 6 слоёв)
    const big = new LLM({ gpu, vocabSize: 16384, embSize: 8, layersCount: 6, ffnMult: 3, folder: tmpDir });
    await big.load();
    await big.generate('Тест', 8, { temperature: 0.7, chunkSize: 32 }); // прогрев компиляции шейдеров
    const t0 = performance.now();
    await big.generate('Квантовая механика и бинарная нейросеть', 64, { temperature: 0.7, chunkSize: 32 });
    const sec = (performance.now() - t0) / 1000;
    const tps = 64 / sec;
    console.log(`✓ 5. Zero-bubble GPU Decode & .binnet (${sizeBytes} байт) PASS | 6L-256d-16kV (${(big.paramCount / 1e6).toFixed(2)}M бит): ${Math.round(tps)} ток/с`);
}

await fsp.rm(tmpDir, { recursive: true, force: true });
process.exit(0);
