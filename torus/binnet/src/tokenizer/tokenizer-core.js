// Чистое BPE-ядро без Node-зависимостей (fs/BinNet).
// Поддерживает два формата:
//   1. legacy ('legacy'): merges = { "id1,id2": newId } — обратная совместимость со старыми тестами/чекпоинтами.
//   2. byte-bpe-v2 ('byte-bpe-v2'): единый побитово-совместимый с Python (train-py/bpe_codec.py) Byte-Level BPE
//      с детерминированной пре-токенизацией, спецтокенами и поддержкой обрезанных словарей Qwen (16k/32k).

function bytesToB64(bytes) {
    if (!bytes || bytes.length === 0) return '';
    let s = '';
    for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    return btoa(s);
}

function b64ToBytes(b64) {
    if (!b64) return [];
    const s = atob(b64);
    const out = new Array(s.length);
    for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
    return out;
}

function charClass(cp) {
    if ((cp >= 0x41 && cp <= 0x5A) || (cp >= 0x61 && cp <= 0x7A) ||
        (cp >= 0x0400 && cp <= 0x04FF) || (cp >= 0x00C0 && cp <= 0x024F)) return 1; // LETTER
    if (cp >= 0x30 && cp <= 0x39) return 2; // DIGIT
    if (cp === 0x0A || cp === 0x0D) return 3; // NL
    if (cp === 0x20 || cp === 0x09) return 4; // SPACE
    return 5; // OTHER
}

/**
 * Детерминированная пре-токенизация по Unicode code points (1-в-1 совпадает с train-py/bpe_codec.py).
 */
export function pretokenize(text) {
    const chars = Array.from(text);
    const n = chars.length;
    const chunks = [];
    let i = 0;
    while (i < n) {
        const ch = chars[i];
        const cp = ch.codePointAt(0);
        const cls = charClass(cp);

        if (ch === ' ' && i + 1 < n && charClass(chars[i + 1].codePointAt(0)) === 1) {
            let j = i + 2;
            const limit = Math.min(n, i + 33);
            while (j < limit && charClass(chars[j].codePointAt(0)) === 1) j++;
            chunks.push(chars.slice(i, j).join(''));
            i = j;
        } else if (cls === 1) {
            let j = i + 1;
            const limit = Math.min(n, i + 32);
            while (j < limit && charClass(chars[j].codePointAt(0)) === 1) j++;
            chunks.push(chars.slice(i, j).join(''));
            i = j;
        } else if (cls === 2) {
            let j = i + 1;
            const limit = Math.min(n, i + 3);
            while (j < limit && charClass(chars[j].codePointAt(0)) === 2) j++;
            chunks.push(chars.slice(i, j).join(''));
            i = j;
        } else if (cls === 3) {
            let j = i + 1;
            const limit = Math.min(n, i + 4);
            while (j < limit && charClass(chars[j].codePointAt(0)) === 3) j++;
            chunks.push(chars.slice(i, j).join(''));
            i = j;
        } else if (cls === 4) {
            let j = i + 1;
            const limit = Math.min(n, i + 16);
            while (j < limit && charClass(chars[j].codePointAt(0)) === 4) j++;
            // Оставляем одиночный пробел перед буквой для склейки со следующим словом
            if (j - i > 1 && chars[j - 1] === ' ' && j < n && charClass(chars[j].codePointAt(0)) === 1) {
                j -= 1;
            }
            chunks.push(chars.slice(i, j).join(''));
            i = j;
        } else {
            chunks.push(ch);
            i += 1;
        }
    }
    return chunks;
}

export class TokenizerCore {
    textEncoder = new TextEncoder();
    textDecoder = new TextDecoder('utf-8', { fatal: false });

    constructor(config = {}) {
        this.format = config.format || 'legacy';
        this.vocabSize = config.vocabSize || 16384;
        this.halfLifeSymbols = config.halfLifeSymbols || 100000;
        this.maxTokenLength = config.maxTokenLength ?? 32;
        this.eosId = config.eosId ?? 0;
        this.bosId = config.bosId ?? 1;
        this.padId = config.padId ?? 0;

        this.merges = {};
        this.singleCounts = {};
        this.pairCounts = {};

        this.vocab = {};
        this.inverseVocab = {};
        this.tokenLengths = {};

        // Поля формата byte-bpe-v2
        this.byteToId = new Uint32Array(256);
        this.specialTokens = {};
        this.specialIdToStr = new Map();
        this._specialList = [];
        this._bpeMergesList = []; // [ [a, b, out], ... ]
        this._bpeRankMap = new Map(); // (a * 65536 + b) -> { rank, out }

        for (let i = 0; i < 256; i++) {
            this.byteToId[i] = i;
            this.vocab[i.toString()] = i;
            this.inverseVocab[i] = [i];
            this.tokenLengths[i] = this.textDecoder.decode(new Uint8Array([i])).length;
        }
    }

    get model() {
        return {
            merges: this.merges,
            singleCounts: this.getPrunedStats(this.singleCounts, 5),
            pairCounts: this.getPrunedStats(this.pairCounts, 5)
        };
    }

    getPrunedStats(sourceObject, minCount = 5) {
        const cleanObject = {};
        for (let key in sourceObject) {
            const count = Math.floor(Number(sourceObject[key]));
            if (count >= minCount) cleanObject[key] = count;
        }
        return cleanObject;
    }

    // Восстановление словарей из сохраненных legacy merges (порядок — по возрастанию newId)
    restoreFromMerges(merges = {}, singleCounts = {}, pairCounts = {}) {
        this.format = 'legacy';
        this.merges = merges || {};
        this.singleCounts = singleCounts || {};
        this.pairCounts = pairCounts || {};
        this.vocab = {};
        this.inverseVocab = {};
        this.tokenLengths = {};
        for (let i = 0; i < 256; i++) {
            this.byteToId[i] = i;
            this.vocab[i.toString()] = i;
            this.inverseVocab[i] = [i];
            this.tokenLengths[i] = this.textDecoder.decode(new Uint8Array([i])).length;
        }
        const sortedMerges = Object.entries(this.merges).sort((a, b) => Number(a[1]) - Number(b[1]));
        for (let [pair, newIdStr] of sortedMerges) {
            const newId = Number(newIdStr);
            const [id1, id2] = pair.split(',').map(Number);
            const combinedBytes = [...(this.inverseVocab[id1] || []), ...(this.inverseVocab[id2] || [])];
            this.vocab[combinedBytes.toString()] = newId;
            this.inverseVocab[newId] = combinedBytes;
            this.tokenLengths[newId] = this.textDecoder.decode(new Uint8Array(combinedBytes)).length;
        }
    }

    _loadByteBpeV2(data) {
        this.format = 'byte-bpe-v2';
        this.vocabSize = data.vocabSize || (data.tokensB64 ? data.tokensB64.length : this.vocabSize);
        this.eosId = data.eosId ?? 0;
        this.bosId = data.bosId ?? 1;
        this.padId = data.padId ?? this.eosId;

        this.byteToId = new Uint32Array(256);
        if (Array.isArray(data.byteToId) && data.byteToId.length === 256) {
            for (let b = 0; b < 256; b++) this.byteToId[b] = data.byteToId[b] >>> 0;
        } else {
            for (let b = 0; b < 256; b++) this.byteToId[b] = b;
        }

        this.vocab = {};
        this.inverseVocab = {};
        this.tokenLengths = {};

        const tokensB64 = data.tokensB64 || [];
        for (let id = 0; id < tokensB64.length; id++) {
            const bytes = b64ToBytes(tokensB64[id]);
            this.inverseVocab[id] = bytes;
            this.tokenLengths[id] = bytes.length;
        }

        this.specialTokens = Object.assign({}, data.specialTokens || {});
        this.specialIdToStr = new Map();
        for (const [tok, id] of Object.entries(this.specialTokens)) {
            this.specialIdToStr.set(Number(id), tok);
        }
        // Сортируем спецтокены по убыванию длины, чтобы длинный префикс матчился раньше короткого
        this._specialList = Object.entries(this.specialTokens)
            .map(([str, id]) => ({ str, id: Number(id) }))
            .sort((a, b) => b.str.length - a.str.length);

        this._bpeMergesList = [];
        this._bpeRankMap = new Map();
        const rawMerges = data.merges;
        if (typeof rawMerges === 'string' && rawMerges.length > 0) {
            const lines = rawMerges.split('\n');
            let rank = 0;
            for (let i = 0; i < lines.length; i++) {
                const line = lines[i].trim();
                if (!line) continue;
                const parts = line.split(' ');
                const a = Number(parts[0]);
                const b = Number(parts[1]);
                const out = Number(parts[2]);
                this._bpeMergesList.push([a, b, out]);
                const key = a * 1048576 + b;
                if (!this._bpeRankMap.has(key)) {
                    this._bpeRankMap.set(key, { rank, out });
                }
                rank++;
            }
        } else if (Array.isArray(rawMerges)) {
            for (let rank = 0; rank < rawMerges.length; rank++) {
                const [a, b, out] = rawMerges[rank];
                this._bpeMergesList.push([a, b, out]);
                const key = a * 1048576 + b;
                if (!this._bpeRankMap.has(key)) {
                    this._bpeRankMap.set(key, { rank, out });
                }
            }
        }
    }

    toJSON() {
        if (this.format === 'byte-bpe-v2') {
            const tokensB64 = new Array(this.vocabSize);
            for (let id = 0; id < this.vocabSize; id++) {
                tokensB64[id] = bytesToB64(this.inverseVocab[id] || []);
            }
            const mergesStr = this._bpeMergesList.map(([a, b, out]) => `${a} ${b} ${out}`).join('\n');
            return {
                format: 'byte-bpe-v2',
                vocabSize: this.vocabSize,
                eosId: this.eosId,
                bosId: this.bosId,
                padId: this.padId,
                byteToId: Array.from(this.byteToId),
                tokensB64,
                merges: mergesStr,
                specialTokens: this.specialTokens,
            };
        }
        return {
            format: 'legacy',
            vocabSize: this.vocabSize,
            maxTokenLength: this.maxTokenLength,
            eosId: this.eosId,
            bosId: this.bosId,
            merges: this.merges,
        };
    }

    fromJSON(data = {}) {
        if (data && data.format === 'byte-bpe-v2') {
            this._loadByteBpeV2(data);
            return;
        }
        if (data.vocabSize) this.vocabSize = data.vocabSize;
        if (data.maxTokenLength) this.maxTokenLength = data.maxTokenLength;
        if (data.eosId !== undefined) this.eosId = data.eosId;
        if (data.bosId !== undefined) this.bosId = data.bosId;
        if (data.padId !== undefined) this.padId = data.padId;
        this.restoreFromMerges(data.merges || {}, data.singleCounts || {}, data.pairCounts || {});
    }

    _encodeBpeChunk(chunkStr) {
        const bytes = this.textEncoder.encode(chunkStr);
        if (bytes.length === 0) return [];
        let ids = new Array(bytes.length);
        for (let i = 0; i < bytes.length; i++) ids[i] = this.byteToId[bytes[i]];
        if (ids.length < 2 || this._bpeRankMap.size === 0) return ids;

        while (ids.length >= 2) {
            let bestRank = Infinity;
            let bestA = -1;
            let bestB = -1;
            let bestOut = -1;
            for (let i = 0; i < ids.length - 1; i++) {
                const entry = this._bpeRankMap.get(ids[i] * 1048576 + ids[i + 1]);
                if (entry !== undefined && entry.rank < bestRank) {
                    bestRank = entry.rank;
                    bestA = ids[i];
                    bestB = ids[i + 1];
                    bestOut = entry.out;
                }
            }
            if (bestRank === Infinity) break;
            const next = [];
            let i = 0;
            while (i < ids.length) {
                if (i < ids.length - 1 && ids[i] === bestA && ids[i + 1] === bestB) {
                    next.push(bestOut);
                    i += 2;
                } else {
                    next.push(ids[i]);
                    i += 1;
                }
            }
            ids = next;
        }
        return ids;
    }

    _encodeByteBpeV2(text, allowSpecial = true) {
        if (!text) return new Uint32Array(0);
        const out = [];

        // Разбивка по спецтокенам (если включено и они заданы)
        const segments = [];
        if (allowSpecial && this._specialList.length > 0) {
            let pos = 0;
            while (pos < text.length) {
                let earliestIdx = -1;
                let matched = null;
                for (let s = 0; s < this._specialList.length; s++) {
                    const sp = this._specialList[s];
                    const idx = text.indexOf(sp.str, pos);
                    if (idx !== -1 && (earliestIdx === -1 || idx < earliestIdx)) {
                        earliestIdx = idx;
                        matched = sp;
                    }
                }
                if (earliestIdx === -1) {
                    segments.push({ special: false, text: text.slice(pos) });
                    break;
                }
                if (earliestIdx > pos) {
                    segments.push({ special: false, text: text.slice(pos, earliestIdx) });
                }
                segments.push({ special: true, id: matched.id });
                pos = earliestIdx + matched.str.length;
            }
        } else {
            segments.push({ special: false, text });
        }

        for (let s = 0; s < segments.length; s++) {
            const seg = segments[s];
            if (seg.special) {
                out.push(seg.id);
                continue;
            }
            const chunks = pretokenize(seg.text);
            for (let c = 0; c < chunks.length; c++) {
                const ids = this._encodeBpeChunk(chunks[c]);
                for (let k = 0; k < ids.length; k++) out.push(ids[k]);
            }
        }
        return new Uint32Array(out);
    }

    encode(text, opts = {}) {
        if (this.format === 'byte-bpe-v2') {
            return this._encodeByteBpeV2(String(text ?? ''), opts.allowSpecial !== false);
        }
        let ids = Array.from(this.textEncoder.encode(text));
        if (ids.length < 2) return new Uint32Array(ids);

        let changed = true;
        while (changed) {
            changed = false;
            let targetPair = null;
            let minMergeId = Infinity;
            for (let i = 0; i < ids.length - 1; i++) {
                const pair = `${ids[i]},${ids[i + 1]}`;
                const mergeId = this.merges[pair];
                if (mergeId !== undefined && mergeId < minMergeId) {
                    minMergeId = mergeId;
                    targetPair = pair;
                }
            }
            if (!targetPair) break;
            let newIds = [];
            let i = 0;
            while (i < ids.length) {
                if (i < ids.length - 1) {
                    const currentPair = `${ids[i]},${ids[i + 1]}`;
                    if (currentPair === targetPair) {
                        newIds.push(minMergeId);
                        i += 2;
                        changed = true;
                        continue;
                    }
                }
                newIds.push(ids[i]);
                i += 1;
            }
            ids = newIds;
        }
        return new Uint32Array(ids);
    }

    decode(tokens_array, opts = {}) {
        const skipSpecial = opts.skipSpecial !== false;
        const bytes = [];
        for (let i = 0; i < tokens_array.length; i++) {
            const id = Number(tokens_array[i]);
            if (this.format === 'byte-bpe-v2' && this.specialIdToStr.has(id)) {
                if (!skipSpecial) {
                    const spBytes = this.textEncoder.encode(this.specialIdToStr.get(id));
                    for (let b = 0; b < spBytes.length; b++) bytes.push(spBytes[b]);
                }
                continue;
            }
            const chunk = this.inverseVocab[id];
            if (chunk) {
                for (let j = 0; j < chunk.length; j++) bytes.push(chunk[j]);
            }
        }
        return this.textDecoder.decode(new Uint8Array(bytes));
    }

    train(text) {
        let currentVocabSize = Object.keys(this.inverseVocab).length;
        if (currentVocabSize >= this.vocabSize)
            return 0;

        let tokens = Array.from(this.encode(text));
        if (tokens.length < 2)
            return 0;

        const fastCheck = {};
        let hasCandidates = false;
        for (let i = 0; i < tokens.length - 1; i++) {
            const p = `${tokens[i]},${tokens[i + 1]}`;
            fastCheck[p] = (fastCheck[p] || 0) + 1;
            if (fastCheck[p] > 1) {
                hasCandidates = true;
                break;
            }
        }
        if (!hasCandidates) {
            return 0;
        }

        const len = tokens.length;
        const next = new Int32Array(len);
        const prev = new Int32Array(len);
        for (let i = 0; i < len; i++) {
            next[i] = i + 1;
            prev[i] = i - 1;
        }
        next[len - 1] = -1;

        const localPairCounts = {};
        for (let i = 0; i < len; i++) {
            let id = tokens[i];
            this.singleCounts[id] = (this.singleCounts[id] || 0) + 1;
            if (next[i] !== -1) {
                const pair = `${tokens[i]},${tokens[next[i]]}`;
                localPairCounts[pair] = (localPairCounts[pair] || 0) + 1;
                this.pairCounts[pair] = (this.pairCounts[pair] || 0) + 1;
            }
        }

        let addedTokensCount = 0;

        while (currentVocabSize < this.vocabSize) {
            let bestPair = null;
            let maxScore = -1.0;

            let idx = 0;
            while (~idx) {
                let nidx = next[idx];
                if (~nidx) {
                    const id1 = tokens[idx];
                    const id2 = tokens[nidx];
                    const pair = id1 + ',' + id2;
                    const count = this.pairCounts[pair];
                    if (count > 1 && localPairCounts[pair] > 0) {
                        const len1 = this.tokenLengths[id1] || 1;
                        const len2 = this.tokenLengths[id2] || 1;
                        if ((len1 + len2) <= this.maxTokenLength) {
                            const count1 = this.singleCounts[id1] || 0;
                            const count2 = this.singleCounts[id2] || 0;
                            const score = (count / (count1 + count2 - count)) * Math.log2(count);
                            if (score > maxScore) {
                                maxScore = score;
                                bestPair = pair;
                            }
                        }
                    }
                }
                idx = nidx;
            }

            if (!bestPair) break;

            const [id1, id2] = bestPair.split(',').map(Number);
            const combinedBytes = [...(this.inverseVocab[id1] || []), ...(this.inverseVocab[id2] || [])];
            const newId = currentVocabSize;

            this.merges[bestPair] = newId;
            this.vocab[combinedBytes.toString()] = newId;
            this.inverseVocab[newId] = combinedBytes;
            this.tokenLengths[newId] = this.textDecoder.decode(new Uint8Array(combinedBytes)).length;

            delete localPairCounts[bestPair];

            idx = 0;
            while (~idx) {
                let nidx = next[idx];
                if (~nidx && tokens[idx] === id1 && tokens[nidx] === id2) {
                    let nnidx = next[nidx];
                    this.singleCounts[newId] = (this.singleCounts[newId] || 0) + 1;
                    tokens[idx] = newId;
                    next[idx] = nnidx;
                    if (~nnidx) prev[nnidx] = idx;

                    let pidx = prev[idx];
                    if (~pidx) {
                        const newLeftPair = `${tokens[pidx]},${newId}`;
                        this.pairCounts[newLeftPair] = (this.pairCounts[newLeftPair] || 0) + 1;
                        localPairCounts[newLeftPair] = (localPairCounts[newLeftPair] || 0) + 1;
                    }
                    if (~nnidx) {
                        const newRightPair = `${newId},${tokens[nnidx]}`;
                        this.pairCounts[newRightPair] = (this.pairCounts[newRightPair] || 0) + 1;
                        localPairCounts[newRightPair] = (localPairCounts[newRightPair] || 0) + 1;
                    }
                    nidx = nnidx;
                }
                idx = nidx;
            }
            currentVocabSize++;
            addedTokensCount++;
        }
        return addedTokensCount;
    }
}
