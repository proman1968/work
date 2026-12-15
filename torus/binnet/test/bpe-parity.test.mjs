import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TokenizerCore } from '../src/tokenizer/tokenizer-core.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

const pyScript = `
import json, sys
sys.path.insert(0, r'${path.join(rootDir, 'train-py').replace(/\\/g, '\\\\')}')
from bpe_codec import ByteBPECodec

corpus = [
    "Квантовая механика описывает движение микрочастиц и волновую функцию.",
    "Квантовая физика и нейросети на 1-битных весах работают быстро в браузере!",
    "Привет, мир! 2026 год: 1234567890, функции def foo(x): return x + 1",
    "  Двойной пробел перед словом и\\nпереносы\\n\\nстрок, а также эмодзи 🚀🔥🧠 и спецтокены.",
] * 10

codec = ByteBPECodec.train_from_texts(corpus, vocab_size=512, min_freq=2, verbose=False)
samples = [
    "Квантовая механика 2026 года: работает на 100%!",
    "<|im_start|>user\\nПривет, расскажи про нейросети 🚀<|im_end|>\\n<|im_start|>assistant\\n",
    "  Много   пробелов  слово\\tтаб\\n\\nконец 1234567",
    "Неизвестный символ こんにちは世界 и редкий байт ёЁъЪ",
    "",
]
encoded = [codec.encode(s) for s in samples]
decoded = [codec.decode(ids) for ids in encoded]
decoded_raw = [codec.decode(ids, skip_special=False) for ids in encoded]
print(json.dumps({
    "tokenizer": codec.to_binnet_json(),
    "samples": samples,
    "encoded": encoded,
    "decoded": decoded,
    "decoded_raw": decoded_raw,
}, ensure_ascii=False))
`;

const pyOut = execFileSync('python', ['-X', 'utf8', '-c', pyScript], {
    encoding: 'utf-8',
    maxBuffer: 16 * 1024 * 1024,
});
const payload = JSON.parse(pyOut);

const jsTok = new TokenizerCore();
jsTok.fromJSON(payload.tokenizer);

// Проверяем roundtrip JSON в JS
const roundtrip = new TokenizerCore();
roundtrip.fromJSON(jsTok.toJSON());

for (let i = 0; i < payload.samples.length; i++) {
    const text = payload.samples[i];
    const pyIds = payload.encoded[i];
    const jsIds = Array.from(jsTok.encode(text));
    const rtIds = Array.from(roundtrip.encode(text));

    assert.deepEqual(jsIds, pyIds, `Расхождение encode на примере #${i}: ${JSON.stringify(text)}`);
    assert.deepEqual(rtIds, pyIds, `Расхождение encode после toJSON/fromJSON на примере #${i}`);

    const jsDec = jsTok.decode(jsIds);
    const jsDecRaw = jsTok.decode(jsIds, { skipSpecial: false });
    assert.equal(jsDec, payload.decoded[i], `Расхождение decode на примере #${i}`);
    assert.equal(jsDecRaw, payload.decoded_raw[i], `Расхождение decode(skipSpecial=false) на примере #${i}`);
    assert.equal(jsDecRaw, text, `Потеря информации при roundtrip encode->decode на примере #${i}`);
}

console.log(`✓ Byte-BPE parity PASS: Python ↔ JS совпали до токена на ${payload.samples.length} тестовых строках (vocab=${jsTok.vocabSize}, merges=${jsTok._bpeMergesList.length})`);
