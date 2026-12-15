# BinNet v2 — 1-битная LLM на WebGPU и PyTorch

Автономный движок однобитной языковой модели (`вход ∈ {0, 1}`, `вес ∈ {-1, +1}`) без матричных умножений:
- **Синапс без умножений:** `popcount(x & w) - popcount(x & ~w)`
- **Целочисленная Residual-шина (`i16`) + `PreNormBit`:** вычисление `mean + mad + по-канальный порог τ_i`
- **Двухтактный блок `BinBlock`:**
  - `TimeMix`: `ShortConv(4)` (in-place shift) → разреженные `Q/K/Decay`, `V` → многоголовая матричная память `MatrixMemory` (`H × 32 × 32` на насыщаемых `i8`-счётчиках)
  - `ChannelMix`: `1-bit Gated FFN` (`(Up(x) & Gate(x)) → Down`)
- **Сквозной GPU-конвейер:** единый `ComputePass` на чанк токенов без выныриваний на CPU (`writeBuffer`/`mapAsync` между токенами отсутствуют), GPU-сэмплер (`Temperature + Min-P + Gumbel-Max + Repetition Penalty`), тайловое `var<workgroup>` кэширование и `Prefill` батчем.
- **Единый контейнер `.binnet`:** JSON-заголовок со словарём BPE и выровненный блоб весов.

Полная спецификация: [`ARCHITECTURE.md`](./ARCHITECTURE.md).

## Быстрый старт (Node.js + WebGPU)

```bash
# Проверка ядер, сквозного Decode без выныриваний и .binnet контейнера
npm run test:v2

# Побитовое совпадение (bit-exact parity) WebGPU vs целочисленный CPU-эталон
npm run test:parity

# Набор экспериментов (S1..S7, R1, R2, M1, M2, G1)
node test/bench.mjs --only=S1,S2,S6,S7,R1 --ste

# Обучение на корпусе, сохранение .binnet и генерация
node run.mjs --emb=8 --layers=2 --vocab=16384 --corpus=./dataset/sample.txt --epochs=5 --prompt="Квантовая" --saveBinnet=./models/v2.binnet

# Инференс из .binnet файла
node run.mjs --loadBinnet=./models/v2.binnet --prompt="Квантовая механика" --len=64 --temp=0.7
```

## PyTorch / Triton претрейн и дистилляция (`train-py/`)

```bash
cd train-py
pip install -r requirements.txt

# Претрейн (или дистилляция с модели-учителя HuggingFace) и экспорт в .binnet
python distill.py --corpus ../dataset/text_corpus.txt --vocab 16384 --emb 8 --layers 4 --steps 5000 --out ../models/distilled.binnet
```

## Браузерный стенд (`test-ui/`)

Откройте `test-ui/index.html` через локальный HTTP-сервер в Chrome/Edge с WebGPU.
