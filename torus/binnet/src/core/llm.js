import fsp from 'node:fs/promises';
import { BinNet, RUNTIME_SLOTS } from './bin-net.js';
import { Tokenizer } from '../tokenizer/tokenizer.js';
import { Embedding } from '../layers/embedding.js';
import { BinBlock } from '../layers/mamba-layer.js';
import { Head } from '../layers/head.js';
import { encodeBinnet, decodeBinnet } from './binnet-format.js';

export class LLM extends BinNet {
    constructor(config = {}) {
        super(config);
        this.vocabSize = config.vocabSize || 16384;
        this.embSize = config.embSize || 8; // в u32-словах (dim = embSize * 32)
        this.dim = this.embSize * 32;
        this.layersCount = config.layersCount ?? 2;
        this.expansionFactor = config.expansionFactor ?? 1;
        this.ffnMult = config.ffnMult ?? 3;
        this.useFfn = config.useFfn ?? true;
        this.weightTying = config.weightTying ?? false;

        this.tokenizer = new Tokenizer(config);

        if (this.weightTying) {
            this.sharedWeights = BinNet.create_random_vector(this.vocabSize * this.embSize);
        }

        const layerCfg = Object.assign({}, config, {
            vocabSize: this.vocabSize,
            embSize: this.embSize,
            expansionFactor: this.expansionFactor,
            ffnMult: this.ffnMult,
            useFfn: this.useFfn,
        });

        this.embedding = new Embedding(Object.assign({}, layerCfg, { sharedWeights: this.sharedWeights }));
        this.layers = Array(this.layersCount).fill().map((_, id) =>
            new BinBlock(Object.assign({}, layerCfg, { id }))
        );
        this.head = new Head(Object.assign({}, layerCfg, { sharedWeights: this.sharedWeights }));

        this.pipeline = [this.embedding, ...this.layers, this.head];
    }

    get paramCount() {
        return this.pipeline.reduce((sum, layer) => sum + layer.paramCount, 0);
    }

    resetState() {
        for (const layer of this.layers) layer.resetState?.();
    }

    async load(folder = this.folder) {
        await this.tokenizer.load(folder);
        if (this.weightTying) {
            this.write(this.sharedWeights, 'shared_W_emb');
        }
        for (const layer of this.pipeline) {
            await layer.load(folder);
        }
    }

    async save(folder = this.folder) {
        await this.tokenizer.save(folder);
        if (this.weightTying && this.gpu.buffers.has(this.sharedWeights)) {
            await this.gpu.readData(this.sharedWeights);
        }
        for (const layer of this.pipeline) {
            await layer.save({ readGpu: true });
        }
    }

    // Сбор и выгрузка единого бинарного контейнера .binnet
    async exportBinnet() {
        const tensors = [];
        const addTensor = async (name, arr) => {
            if (this.gpu.buffers.has(arr)) await this.gpu.readData(arr);
            tensors.push({ name, data: arr });
        };

        if (this.weightTying) {
            await addTensor('w_emb', this.sharedWeights);
        } else {
            await addTensor('emb.weights', this.embedding.params.embeddings);
            await addTensor('head.weights', this.head.params.weights);
        }
        await addTensor('head.norm.tau', this.head.norm.params.tau);

        for (let l = 0; l < this.layers.length; l++) {
            const B = this.layers[l];
            const p = `L${l}`;
            await addTensor(`${p}.normT.tau`, B.normTime.params.tau);
            if (B.projIn) await addTensor(`${p}.projIn.w`, B.projIn.params.weights);
            await addTensor(`${p}.shortConv.w`, B.shortConv.params.tapWeights);
            await addTensor(`${p}.projQ.w`, B.projQ.params.weights);
            if (B.projQ.bias) await addTensor(`${p}.projQ.bias`, B.projQ.bias);
            await addTensor(`${p}.projK.w`, B.projK.params.weights);
            if (B.projK.bias) await addTensor(`${p}.projK.bias`, B.projK.bias);
            await addTensor(`${p}.projV.w`, B.projV.params.weights);
            await addTensor(`${p}.projDecay.w`, B.projDecay.params.weights);
            if (B.projDecay.bias) await addTensor(`${p}.projDecay.bias`, B.projDecay.bias);
            await addTensor(`${p}.projOut.w`, B.projOut.params.weights);
            if (B.ffn) {
                await addTensor(`${p}.ffn.norm.tau`, B.ffn.norm.params.tau);
                await addTensor(`${p}.ffn.up.w`, B.ffn.projUp.params.weights);
                await addTensor(`${p}.ffn.gate.w`, B.ffn.projGate.params.weights);
                await addTensor(`${p}.ffn.down.w`, B.ffn.projDown.params.weights);
            }
        }

        const arch = {
            vocabSize: this.vocabSize,
            embSize: this.embSize,
            dim: this.dim,
            layersCount: this.layersCount,
            expansionFactor: this.expansionFactor,
            ffnMult: this.ffnMult,
            useFfn: this.useFfn,
            weightTying: this.weightTying,
            embAmp: this.embedding.embAmp,
            tauBase: this.head.norm.tauBase,
            tauShift: this.head.norm.tauShift,
            memDelta: this.layers[0]?.memory.delta ?? 16,
            memDecayShift: this.layers[0]?.memory.decayShift ?? 2,
            timeOutShift: this.layers[0]?.projOut.outShift ?? 0,
            ffnOutShift: this.layers[0]?.ffn?.projDown.outShift ?? 0,
        };
        return encodeBinnet({ arch, tokenizer: this.tokenizer.toJSON(), tensors });
    }

    async saveBinnet(filePath) {
        const bytes = await this.exportBinnet();
        await fsp.writeFile(filePath, bytes);
        return bytes.byteLength;
    }

    importBinnet(arrayBufferOrUint8) {
        const { arch, tokenizer, tensors } = decodeBinnet(arrayBufferOrUint8);
        if (tokenizer) this.tokenizer.fromJSON(tokenizer);

        const loadInto = (name, targetArr) => {
            const t = tensors.get(name);
            if (!t) return;
            targetArr.set(t.subarray(0, targetArr.length));
            this.write(targetArr);
        };

        if (this.weightTying) {
            loadInto('w_emb', this.sharedWeights);
        } else {
            loadInto('emb.weights', this.embedding.params.embeddings);
            loadInto('head.weights', this.head.params.weights);
        }
        loadInto('head.norm.tau', this.head.norm.params.tau);

        for (let l = 0; l < this.layers.length; l++) {
            const B = this.layers[l];
            const p = `L${l}`;
            loadInto(`${p}.normT.tau`, B.normTime.params.tau);
            if (B.projIn) loadInto(`${p}.projIn.w`, B.projIn.params.weights);
            loadInto(`${p}.shortConv.w`, B.shortConv.params.tapWeights);
            loadInto(`${p}.projQ.w`, B.projQ.params.weights);
            if (B.projQ.bias) loadInto(`${p}.projQ.bias`, B.projQ.bias);
            loadInto(`${p}.projK.w`, B.projK.params.weights);
            if (B.projK.bias) loadInto(`${p}.projK.bias`, B.projK.bias);
            loadInto(`${p}.projV.w`, B.projV.params.weights);
            loadInto(`${p}.projDecay.w`, B.projDecay.params.weights);
            if (B.projDecay.bias) loadInto(`${p}.projDecay.bias`, B.projDecay.bias);
            loadInto(`${p}.projOut.w`, B.projOut.params.weights);
            if (B.ffn) {
                loadInto(`${p}.ffn.norm.tau`, B.ffn.norm.params.tau);
                loadInto(`${p}.ffn.up.w`, B.ffn.projUp.params.weights);
                loadInto(`${p}.ffn.gate.w`, B.ffn.projGate.params.weights);
                loadInto(`${p}.ffn.down.w`, B.ffn.projDown.params.weights);
            }
        }
        return arch;
    }

    static async fromBinnet(filePathOrBuffer, config = {}) {
        const raw = typeof filePathOrBuffer === 'string'
            ? await fsp.readFile(filePathOrBuffer)
            : filePathOrBuffer;
        const { arch } = decodeBinnet(raw);
        const llm = new LLM(Object.assign({}, arch, config));
        await llm.load();
        llm.importBinnet(raw);
        return llm;
    }

    _ensureSharedCounters() {
        if (!this.weightTying) return;
        const c = this.head.ensureCounters(this.sharedWeights);
        this.embedding.ensureSharedCounters(c);
    }

    _ensureRuntimeBuffers(chunkSize = 32, repWindow = 64) {
        if (!this._rtBuf) {
            this._rtState = new Uint32Array(16);
            this._rtBuf = this.write(this._rtState, 'llm_runtime');
            this._repRing = new Uint32Array(Math.max(16, repWindow));
            this._repRingBuf = this.write(this._repRing, 'llm_rep_ring');
        }
        if (!this._outChunk || this._outChunk.length < chunkSize) {
            this._outChunk = new Uint32Array(chunkSize);
            this._outChunkBuf = this.write(this._outChunk, 'llm_out_chunk');
        }
        if (!this._stepIncShader) {
            this._stepIncShader = this.gpu.compile(`
                @group(0) @binding(0) var<storage, read_write> step_buf: array<u32>;
                @compute @workgroup_size(1)
                fn main() { step_buf[0] = step_buf[0] + 1u; }
            `, 'LLM:STEP_INC');
        }
    }

    // Одиночный проход (совместим со старыми тестами и accuracy)
    async forward({ tokenIdx = 0, targetIdx = 0, noRead = false, saveSnapshots = false } = {}) {
        let r = this.embedding.forward({ tokenIdx }).residual;
        for (const layer of this.layers) {
            r = layer.forward(r, { saveSnapshots }).residual;
        }
        return this.head.forward({ residual: r, targetIdx, noRead });
    }

    async back({ back_target } = {}) {
        this._ensureSharedCounters();
        let g = this.head.back({ back_target }).grad;
        for (let l = this.layers.length - 1; l >= 0; l--) {
            g = this.layers[l].back({ grad: g }, { bptt: false }).grad;
        }
        this.embedding.back({ grad: g });
    }

    // Сквозное обучение на последовательности (BPTT окнами по bpttK)
    // Загружает tokens и targets на GPU один раз на окно — ноль writeData на шагах forward!
    async trainSequence(tokens, opts = {}) {
        const K = opts.bpttK ?? this.bpttK ?? 64;
        const mask = opts.mask;
        const T = tokens.length - 1;
        if (T < 1) return;

        this._ensureSharedCounters();
        this._ensureRuntimeBuffers(32, 64);

        const gpu = this.gpu;
        const seed = gpu.stepSeed ??= this.write(new Uint32Array(1), 'step_seed', 'uniform');

        if (!this._seqBufs || this._seqK < K) {
            this._seqK = K;
            const bytes = this.dim * 4;
            this._seqBufs = {
                hist: gpu.createStorageBuffer(bytes * K, 'LLM grad history'),
                zero: this.write(new Float32Array(this.dim), 'grad_zero'),
                top: this.write(new Float32Array(this.dim), 'grad_top'),
                tokensTape: this.write(new Uint32Array(K), 'tokens_tape'),
                targetsTape: this.write(new Uint32Array(K), 'targets_tape'),
                stepIdx: this.write(new Uint32Array(1), 'tape_step_idx'),
            };
        }
        const { hist, zero, top, tokensTape, targetsTape, stepIdx } = this._seqBufs;
        const bytes = this.dim * 4;
        const E = this.embedding;

        this.resetState();
        for (let w = 0; w < T; w += K) {
            const n = Math.min(K, T - w);
            for (let i = 0; i < n; i++) {
                tokensTape[i] = tokens[w + i];
                targetsTape[i] = tokens[w + i + 1];
            }
            this.write(tokensTape);
            this.write(targetsTape);
            stepIdx[0] = 0;
            this.write(stepIdx);

            seed[0] = Math.trunc(BinNet.max32 * Math.random());
            this.write(seed);

            // Прямой проход по окну (без per-token writeData!)
            for (let i = 0; i < n; i++) {
                let r = E.forwardFromTape(tokensTape, stepIdx).residual;
                for (const layer of this.layers) {
                    r = layer.forward(r, { saveSnapshots: true }).residual;
                }
                for (const layer of this.layers) {
                    layer.saveStep(i, K, r);
                }
                this.head.forwardTrainingStep(r, targetsTape, stepIdx);

                const learn = !mask || mask[w + i];
                if (learn) {
                    const gHead = this.head.back({ back_target: tokens[w + i + 1] }).grad;
                    if (!this.layers.length) {
                        E.back({ grad: gHead, tokenIdx: tokens[w + i] });
                    } else {
                        gpu.copy(gHead, hist, i * bytes, 0, bytes);
                    }
                } else if (this.layers.length) {
                    gpu.copy(zero, hist, i * bytes, 0, bytes);
                }
                gpu.compute(this._stepIncShader, [stepIdx], [1, 1, 1]);
            }

            if (!this.layers.length) continue;

            // Обратный проход по окну (BPTT)
            for (const layer of this.layers) layer.resetCarry();
            for (let i = n - 1; i >= 0; i--) {
                seed[0] = Math.trunc(BinNet.max32 * Math.random());
                this.write(seed);
                gpu.copy(hist, top, 0, i * bytes, bytes);
                let g = top;
                for (let l = this.layers.length - 1; l >= 0; l--) {
                    this.layers[l].restoreStep(i);
                    g = this.layers[l].back({ grad: g }, { bptt: true }).grad;
                }
                E.back({ grad: g, tokenIdx: tokens[w + i] });
            }
        }
    }

    async train(text_corpus, opts = {}) {
        const epochs = opts.epochs ?? 1;
        const headOnlyEpochs = opts.headOnlyEpochs ?? 0;
        const verbose = opts.verbose ?? false;
        const log = (...a) => { if (verbose) console.log(...a); };

        const lines = text_corpus.split('\n').filter(line => line.trim().length > 0);
        let all_add = 0;
        for (const row of lines) all_add += this.tokenizer.train(row);
        log('Добавлено новых токенов в словарь:', all_add);

        this._ensureSharedCounters();
        const seed = this.gpu.stepSeed ??= this.write(new Uint32Array(1), 'step_seed', 'uniform');
        const history = [];

        for (let ep = 0; ep < epochs; ep++) {
            const headOnly = ep < headOnlyEpochs;
            let counter = 0;
            let errors = 0;

            for (let i = 0; i < lines.length; i++) {
                if (i % 10 === 0) {
                    opts.onLine?.(i, lines.length);
                    await opts.yieldNow?.();
                }
                this.resetState();
                const tokens = this.tokenizer.encode(lines[i].trim());
                if (tokens.length < 2) continue;

                if (!headOnly && (opts.bptt ?? true)) {
                    counter += tokens.length - 1;
                    await this.trainSequence(Array.from(tokens), { bpttK: opts.bpttK });
                    const ec = this.head.errorCount;
                    errors += (await this.gpu.readData(ec))[0];
                    ec[0] = 0;
                    this.write(ec);
                    continue;
                }

                // headOnly или пошаговый режим
                for (let t = 0; t < tokens.length - 1; t++) {
                    counter++;
                    seed[0] = Math.trunc(BinNet.max32 * Math.random());
                    this.write(seed);
                    await this.forward({ tokenIdx: tokens[t], targetIdx: tokens[t + 1], noRead: true });
                    if (headOnly) {
                        this.head.back({ back_target: tokens[t + 1] });
                    } else {
                        await this.back({ back_target: tokens[t + 1] });
                    }
                }
                const ec = this.head.errorCount;
                errors += (await this.gpu.readData(ec))[0];
                ec[0] = 0;
                this.write(ec);
            }

            const acc = counter ? 1 - errors / counter : 0;
            history.push({ epoch: ep, tokens: counter, errors, acc, headOnly });
            log(`Эпоха ${ep}${headOnly ? ' [head-only]' : ''}: токенов ${counter}, ошибок ${errors}, acc ${acc.toFixed(4)}`);
        }

        if (opts.save) await this.save();
        return { addedTokens: all_add, history };
    }

    async accuracy(text_corpus) {
        const lines = text_corpus.split('\n').filter(line => line.trim().length > 0);
        let counter = 0;
        let errors = 0;

        this.head.errorCount[0] = 0;
        this.write(this.head.errorCount);

        for (const row of lines) {
            this.resetState();
            const tokens = this.tokenizer.encode(row.trim());
            if (tokens.length < 2) continue;
            for (let t = 0; t < tokens.length - 1; t++) {
                counter++;
                await this.forward({ tokenIdx: tokens[t], targetIdx: tokens[t + 1], noRead: true });
            }
            const ec = this.head.errorCount;
            errors += (await this.gpu.readData(ec))[0];
            ec[0] = 0;
            this.write(ec);
        }
        return { tokens: counter, errors, acc: counter ? 1 - errors / counter : 0 };
    }

    // Сквозная авторегрессионная генерация чанками внутри единого ComputePass БЕЗ выныриваний на CPU!
    async generate(promptText, maxLength = 100, opts = {}) {
        const tokens = Array.from(this.tokenizer.encode(promptText));
        if (tokens.length === 0) return '';

        const chunkSize = Math.max(1, Math.min(128, opts.chunkSize ?? 32));
        const temperature = opts.temperature ?? 0.0; // по умолчанию детерминированно для тестов; в диалоге ставить 0.7
        const repPenalty = opts.repPenalty ?? (temperature > 0 ? 3.0 : 0.0);
        const repWindow = opts.repWindow ?? 64;
        const eosId = opts.eosId ?? this.tokenizer.eosId ?? 0;

        this._ensureRuntimeBuffers(chunkSize, repWindow);
        this.head.configureSampler({
            temperature,
            repPenalty,
            repWindow,
            eosId,
            minPCut: opts.minPCut ?? 5.0,
        });

        if (!opts.keepState) this.resetState();

        // 1. Prefill промпта внутри единого сквозного ComputePass!
        const P = tokens.length;
        if (!this._prefillTape || this._prefillTape.length < P) {
            this._prefillTape = new Uint32Array(Math.max(64, P));
            this._prefillTapeBuf = this.write(this._prefillTape, 'prefill_tape');
            this._prefillStep = new Uint32Array(1);
            this._prefillStepBuf = this.write(this._prefillStep, 'prefill_step');
        }
        this._prefillTape.set(tokens);
        this.write(this._prefillTape);
        this._prefillStep[0] = 0;
        this.write(this._prefillStep);

        // Заполняем ring-историю последними токенами промпта
        this._repRing.fill(0);
        const repInitLen = Math.min(P, repWindow);
        for (let i = 0; i < repInitLen; i++) {
            this._repRing[i] = tokens[P - repInitLen + i];
        }
        this.write(this._repRing);

        this._rtState.fill(0);
        this._rtState[RUNTIME_SLOTS.STEP_SEED] = Math.trunc(BinNet.max32 * Math.random()) >>> 0;
        this._rtState[RUNTIME_SLOTS.REP_HEAD] = repInitLen;
        this.write(this._rtState);

        // Единый ComputePass на весь Prefill + выбор первого нового токена
        this.gpu.beginPass();
        for (let t = 0; t < P; t++) {
            const r = this.embedding.forwardFromTape(this._prefillTape, this._prefillStep).residual;
            for (const layer of this.layers) {
                layer.forward(r, { saveSnapshots: false });
            }
            if (t === P - 1) {
                this.head.forwardRuntime(r, this._rtState, this._outChunk, this._repRing);
            } else {
                this.gpu.compute(this._stepIncShader, [this._prefillStep], [1, 1, 1]);
            }
        }
        this.gpu.endPass();

        await this.gpu.readData(this._outChunk);
        await this.gpu.readData(this._rtState);

        const resultTokens = [];
        const firstTok = this._outChunk[0];
        if (firstTok >= this.vocabSize || firstTok === eosId || this._rtState[RUNTIME_SLOTS.EOS_HIT]) {
            return '';
        }
        resultTokens.push(firstTok);
        opts.onChunk?.(this.tokenizer.decode(resultTokens), resultTokens.length);

        // 2. Decode чанками по chunkSize токенов в 1 ComputePass на чанк (0 CPU writeBuffer между токенами!)
        let remaining = maxLength - 1;
        while (remaining > 0 && !opts.signal?.aborted) {
            const n = Math.min(chunkSize, remaining);
            this._rtState[RUNTIME_SLOTS.OUT_POS] = 0;
            this._rtState[RUNTIME_SLOTS.EOS_HIT] = 0;
            this.write(this._rtState);

            this.gpu.beginPass();
            for (let s = 0; s < n; s++) {
                const r = this.embedding.forwardRuntime(this._rtState).residual;
                for (const layer of this.layers) {
                    layer.forward(r, { saveSnapshots: false });
                }
                this.head.forwardRuntime(r, this._rtState, this._outChunk, this._repRing);
            }
            this.gpu.endPass();

            await this.gpu.readData(this._outChunk);
            await this.gpu.readData(this._rtState);

            const produced = Math.min(n, this._rtState[RUNTIME_SLOTS.OUT_POS]);
            let stopped = false;
            for (let i = 0; i < produced; i++) {
                const tok = this._outChunk[i];
                if (tok >= this.vocabSize || tok === eosId) {
                    stopped = true;
                    break;
                }
                resultTokens.push(tok);
            }
            opts.onChunk?.(this.tokenizer.decode(resultTokens), resultTokens.length);
            if (stopped || this._rtState[RUNTIME_SLOTS.EOS_HIT]) break;
            remaining -= n;
        }

        return this.tokenizer.decode(resultTokens);
    }
}
