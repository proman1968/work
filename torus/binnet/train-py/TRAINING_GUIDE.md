# Пошаговый гид: обучение и дистилляция BinNet v2 на 2× NVIDIA A100

Этот гид рассчитан на пошаговый запуск без предварительного опыта обучения LLM.
У нас выделены **2 свободные карты A100 40GB** (допустим, это индексы `2,3` — обязательно проверь `nvidia-smi`, на каких двух картах живёт `Qwen3.8-27B`, чтобы не занять их!).

---

## Шаг 0. Подготовка сервера (один раз, ~3 минуты)

1. Скопируй папку `torus/binnet/train-py/` на сервер (или сделай `git pull` репозитория на сервере).
2. Перейди в папку и проверь, какие 2 карты свободны:
   ```bash
   cd torus/binnet/train-py
   nvidia-smi
   ```
   Запомни номера **двух свободных** GPU (например `2,3` — далее будем писать `export GPUS=2,3`).
3. Установи окружение:
   ```bash
   bash setup.sh
   source .venv/bin/activate
   export GPUS=2,3
   ```

---

## Ступень 1. Быстрый PoC (`poc-29m`, ~4 МБ `.binnet`, 20–30 минут)

**Цель:** пройти весь цикл от сырого текста до живой русскоязычной модели в браузере, проверить графики и убедиться, что `WebGPU` даёт точно те же ответы, что и `A100`.

### 1.1. Подготовка данных и 16k русского BPE-словаря (~5–10 минут)
Скрипт в потоковом режиме скачает русскую Википедию и FineWeb-2 (ru), отфильтрует мусор, обучит компактный словарь на `16 384` токена и упакует `150M` токенов в `train.bin` и `val.bin`:

```bash
python prepare_data.py \
  --mode poc \
  --out ./data_poc \
  --target-tokens 150000000
```

> Если на сервере нет прямого выхода на HuggingFace или нужна скорость, можно задать зеркало: `export HF_ENDPOINT=https://hf-mirror.com`.

### 1.2. Обучение `poc-29m` на 2× A100 (~20 минут)
```bash
CUDA_VISIBLE_DEVICES=$GPUS torchrun --nproc_per_node=2 train.py \
  --preset poc-29m \
  --data-dir ./data_poc \
  --out-dir ./runs/poc-29m \
  --batch 16 \
  --grad-accum 2 \
  --max-steps 5000 \
  --lr 3e-3 \
  --warmup-steps 200 \
  --eval-every 250
```

**На что смотреть в консоли (и потом в WORK → `Монитор обучения`):**
- `step 1`: `loss ≈ 9.7` (`ppl ≈ 16 384` — модель гадает вслепую из 16k слов).
- `step 500`: `loss ≈ 5.5` (`ppl ≈ 240`) — появляются частые русские слова и пробелы.
- `step 2000`: `loss ≈ 4.0` (`ppl ≈ 55`) — грамматически верные куски предложений.
- `step 5000`: `loss ≈ 3.2–3.6` (`ppl ≈ 25–38`) — связные русские фразы!
- **`val_int_loss` vs `val_loss`:** должны быть почти равны (разница ≤ 0.05–0.15). Это гарантия того, что 1-битная модель в браузере на WebGPU ведёт себя точно так же, как при обучении!

### 1.3. Проверка модели в WORK
Скопируй с сервера два крошечных файла:
- `runs/poc-29m/best.binnet` (~4 МБ) → положи в `torus/binnet/models/poc-29m.binnet`
- `runs/poc-29m/metrics.jsonl` (~100 КБ)

Открой в WORK: **`SYSTEM → torus → binnet → index.html`**:
- На вкладке **«Монитор обучения»** загрузи `metrics.jsonl` и посмотри графики + ленту генерации по шагам.
- На вкладке **«Плейграунд .binnet»** выбери `poc-29m.binnet` и пообщайся с моделью прямо в браузере на WebGPU!

---

## Ступень 2. Основная модель (`main-130m`, ~17 МБ `.binnet`) + Logit-дистилляция + SFT

Когда Ступень 1 прошла успешно и ты увидел живую речь — запускаем тяжёлую артиллерию.

### 2.1. Словарь учителя (`Qwen2.5-7B-Instruct` → 32 768 RU+EN токенов) и 1.5B токенов
```bash
python prepare_data.py \
  --mode main \
  --out ./data_main \
  --teacher Qwen/Qwen2.5-7B-Instruct \
  --target-tokens 1500000000
```
Создаст `data_main/tokenizer.json`, `data_main/keep_ids.npy` (таблица среза головы учителя), `train.bin` (~3 ГБ) и `val.bin`.

### 2.2. Претрейн + онлайн Logit-дистилляция (KL + CE) на 2× A100 (запуск на ночь, ~6–10 часов)
На каждой A100 40GB одновременно живут:
- замороженный учитель `Qwen2.5-7B-Instruct` в `bf16` (~15 ГБ VRAM) с урезанной головой `32 768` токенов;
- наша 1-битная `BinNet 130M` с `gradient_checkpointing` (~6 ГБ VRAM).

```bash
CUDA_VISIBLE_DEVICES=$GPUS torchrun --nproc_per_node=2 train.py \
  --preset main-130m \
  --data-dir ./data_main \
  --out-dir ./runs/main-130m \
  --teacher Qwen/Qwen2.5-7B-Instruct \
  --keep-ids ./data_main/keep_ids.npy \
  --kd-alpha 0.5 \
  --kd-temp 2.0 \
  --batch 4 \
  --grad-accum 8 \
  --max-steps 20000 \
  --lr 2.5e-3 \
  --warmup-steps 500 \
  --eval-every 500 \
  --grad-ckpt
```
> **Совет:** запускай внутри `tmux` или `screen`, чтобы при обрыве SSH обучение не прервалось! Если вдруг нужно продолжить с места остановки — добавь `--resume ./runs/main-130m/last.pt`.

### 2.3. Генерация чистых русских диалогов от твоего `Qwen3.8-27B` (~15–30 минут)
Пока (или после того как) идёт претрейн, генерируем 5 000 качественных русских диалогов через твой локальный `models.odant.org`:
```bash
export ODANT_API_KEY="ТВОЙ_КЛЮЧ_ОТ_ODANT"
python gen_synth.py \
  --out ./data_main/synth_dialogs.jsonl \
  --count 5000 \
  --workers 8
```

### 2.4. Финальное SFT-дообучение в режим ассистента (~15 минут)
```bash
CUDA_VISIBLE_DEVICES=$GPUS torchrun --nproc_per_node=2 train.py \
  --preset main-130m \
  --data-dir ./data_main \
  --sft-jsonl ./data_main/synth_dialogs.jsonl \
  --init-ckpt ./runs/main-130m/best.pt \
  --out-dir ./runs/main-130m-chat \
  --batch 4 \
  --grad-accum 4 \
  --max-steps 1000 \
  --lr 6e-4 \
  --warmup-steps 50 \
  --eval-every 100 \
  --grad-ckpt
```

Итоговый файл **`runs/main-130m-chat/best.binnet`** (~17 МБ) готов! Копируй его в `torus/binnet/models/` и запускай в WORK (`SYSTEM → torus → binnet → index.html`)!

---

## Быстрая диагностика (шпаргалка по метрикам)

| Симптом | Что значит | Что делать |
|---|---|---|
| `val_loss` падает вместе с `train_loss` | Всё идёт идеально | Не мешать, ждать сходимости |
| `train_loss` падает, а `val_loss` начал **расти** | Переобучение (модель начала зубрить) | Взять `best.binnet` (он уже сохранён на минимуме `val_loss`) или добавить данных |
| `loss` застрял на ~10 и не падает | Слишком большой `lr` или битый датасет | Проверить `tokenizer.json` и снизить `--lr` в 2 раза |
| `val_int_loss` сильно выше `val_loss` (> +0.5) | STE-веса слишком близко к 0 | Уменьшить `--lr` в конце обучения или увеличить `--max-steps` |
| CUDA OOM (не хватило VRAM) | Слишком большой `--batch` | Уменьшить `--batch` вдвое, а `--grad-accum` увеличить вдвое (эффективный батч не изменится!) |
