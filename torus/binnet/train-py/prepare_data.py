"""
Подготовка русскоязычного датасета и токенизатора для BinNet v2 (poc-29m и main-130m).

Режимы:
  1. --mode poc  (для poc-29m, ~4 МБ .binnet):
     Качает русскую Википедию (+ опционально FineWeb-2 ru) в потоковом режиме,
     обучает компактный Byte-BPE словарь на 16 384 токена и пакует ~150M токенов в train.bin / val.bin.

  2. --mode main (для main-130m, ~17 МБ .binnet + Logit-дистилляция):
     Обрезает словарь учителя (--teacher Qwen/Qwen2.5-7B-Instruct или Qwen/Qwen3-8B)
     до 32 768 RU+EN+код токенов (сохраняет tokenizer.json + keep_ids.npy)
     и пакует ~1.5B токенов из FineWeb-2 (rus_Cyrl) + русской Википедии в train.bin / val.bin.

Пример:
  python prepare_data.py --mode poc  --out ./data_poc  --target-tokens 150000000
  python prepare_data.py --mode main --out ./data_main --teacher Qwen/Qwen2.5-7B-Instruct --target-tokens 1500000000
"""
from __future__ import annotations

import argparse
import json
import os
import re
import time
from typing import Iterator, List

import numpy as np

from bpe_codec import ByteBPECodec, prune_hf_bpe_tokenizer


CYR_RE = re.compile(r"[А-Яа-яЁё]")
WS_RE = re.compile(r"[ \t]{3,}")
NL_RE = re.compile(r"\n{3,}")


def clean_russian_text(text: str, min_chars: int = 120, min_cyr_ratio: float = 0.45) -> str:
    if not text:
        return ""
    text = text.replace("\r\n", "\n").replace("\r", "\n").strip()
    if len(text) < min_chars:
        return ""
    # Отсеиваем мусорные списки/таблицы и не-русские страницы
    cyr_count = len(CYR_RE.findall(text))
    if cyr_count / max(1, len(text)) < min_cyr_ratio:
        return ""
    text = WS_RE.sub(" ", text)
    text = NL_RE.sub("\n\n", text)
    return text


def iter_local_files(paths: List[str]) -> Iterator[str]:
    for p in paths:
        if not p or not os.path.exists(p):
            continue
        if p.endswith(".jsonl"):
            with open(p, "r", encoding="utf-8") as f:
                for line in f:
                    line = line.strip()
                    if not line:
                        continue
                    obj = json.loads(line)
                    if "text" in obj:
                        yield str(obj["text"])
                    elif "messages" in obj:
                        parts = []
                        for m in obj["messages"]:
                            parts.append(f"<|im_start|>{m['role']}\n{m['content']}<|im_end|>")
                        yield "\n".join(parts)
        else:
            with open(p, "r", encoding="utf-8") as f:
                buf = []
                for line in f:
                    buf.append(line)
                    if len(buf) >= 200:
                        yield "".join(buf)
                        buf = []
                if buf:
                    yield "".join(buf)


def iter_hf_russian_stream(mode: str, max_docs: int = 5_000_000) -> Iterator[str]:
    """
    Потоковая загрузка чистых русских текстов с HuggingFace без выкачивания терабайтов.
    В режиме poc: сначала русская Википедия (чистый энциклопедический язык), затем FineWeb-2 ru.
    В режиме main: чередуем русскую Википедию и FineWeb-2 (rus_Cyrl) для разнообразия стиля.
    """
    from datasets import load_dataset

    streams = []
    # 1. Русская Википедия — очень чистый литературный/энциклопедический русский
    try:
        ds_wiki = load_dataset("wikimedia/wikipedia", "20231101.ru", split="train", streaming=True)
        streams.append(("wikipedia-ru", iter(ds_wiki)))
        print("[Data] Подключён поток: wikimedia/wikipedia (20231101.ru)")
    except Exception as e:
        print(f"[Data] Предупреждение: не удалось открыть wikimedia/wikipedia: {e}")

    # 2. FineWeb-2 (rus_Cyrl) — огромный чистый русский веб-корпус
    try:
        ds_fw = load_dataset("HuggingFaceFW/fineweb-2", name="rus_Cyrl", split="train", streaming=True)
        streams.append(("fineweb2-ru", iter(ds_fw)))
        print("[Data] Подключён поток: HuggingFaceFW/fineweb-2 (rus_Cyrl)")
    except Exception as e:
        print(f"[Data] Предупреждение: не удалось открыть FineWeb-2 rus_Cyrl: {e}")

    if not streams:
        raise RuntimeError(
            "Не удалось подключить ни один HuggingFace датасет. "
            "Проверьте интернет/HF_ENDPOINT или передайте локальные файлы через --local-files."
        )

    # В режиме poc отдаём приоритет Википедии (70/30), в main — FineWeb-2 + Википедия (20/80)
    weights = [2, 1] if mode == "poc" and len(streams) == 2 else ([1, 4] if len(streams) == 2 else [1])
    schedule = []
    for idx, w in enumerate(weights):
        schedule.extend([idx] * w)

    yielded = 0
    step = 0
    alive = [True] * len(streams)
    while yielded < max_docs and any(alive):
        s_idx = schedule[step % len(schedule)]
        step += 1
        if not alive[s_idx]:
            continue
        name, it = streams[s_idx]
        try:
            row = next(it)
        except StopIteration:
            alive[s_idx] = False
            continue
        except Exception as e:
            print(f"[Data] Ошибка чтения из {name}: {e}")
            alive[s_idx] = False
            continue

        raw = row.get("text") or ""
        title = row.get("title") or ""
        if title and not raw.startswith(title):
            raw = f"{title}\n{raw}"
        cleaned = clean_russian_text(raw)
        if cleaned:
            yield cleaned
            yielded += 1


def write_split_tokens(
    codec: ByteBPECodec,
    text_iter: Iterator[str],
    out_dir: str,
    target_tokens: int,
    val_ratio: float = 0.015,
) -> dict:
    assert codec.vocab_size <= 65535, "uint16 поддерживает vocab_size <= 65535"
    train_path = os.path.join(out_dir, "train.bin")
    val_path = os.path.join(out_dir, "val.bin")

    eos = codec.eos_id
    train_count = 0
    val_count = 0
    doc_count = 0
    t0 = time.time()

    # Детерминированное разбиение документов на train / val (~val_ratio в val)
    val_mod = max(10, int(round(1.0 / max(1e-4, val_ratio))))

    train_buf: List[int] = []
    val_buf: List[int] = []
    FLUSH_AT = 256_000

    with open(train_path, "wb") as f_tr, open(val_path, "wb") as f_va:
        for doc in text_iter:
            ids = codec.encode(doc, allow_special=True)
            if not ids:
                continue
            ids.append(eos)
            doc_count += 1
            if (doc_count % val_mod) == 0:
                val_buf.extend(ids)
                val_count += len(ids)
                if len(val_buf) >= FLUSH_AT:
                    np.asarray(val_buf, dtype=np.uint16).tofile(f_va)
                    val_buf.clear()
            else:
                train_buf.extend(ids)
                train_count += len(ids)
                if len(train_buf) >= FLUSH_AT:
                    np.asarray(train_buf, dtype=np.uint16).tofile(f_tr)
                    train_buf.clear()

            total = train_count + val_count
            if doc_count % 2000 == 0 or total >= target_tokens:
                dt = max(0.1, time.time() - t0)
                print(
                    f"[Pack] docs={doc_count:,} | total={total / 1e6:.2f}M / {target_tokens / 1e6:.2f}M "
                    f"(train={train_count / 1e6:.2f}M, val={val_count / 1e6:.2f}M) | {total / dt / 1e6:.2f}M tok/s"
                )
            if total >= target_tokens:
                break

        if train_buf:
            np.asarray(train_buf, dtype=np.uint16).tofile(f_tr)
        if val_buf:
            np.asarray(val_buf, dtype=np.uint16).tofile(f_va)

    return {
        "docs": doc_count,
        "train_tokens": train_count,
        "val_tokens": val_count,
        "train_bin": os.path.abspath(train_path),
        "val_bin": os.path.abspath(val_path),
    }


def main():
    ap = argparse.ArgumentParser(description="Подготовка русского датасета и токенизатора BinNet v2")
    ap.add_argument("--mode", choices=["poc", "main"], default="poc")
    ap.add_argument("--out", default="./data_poc", help="Выходная папка для train.bin, val.bin, tokenizer.json")
    ap.add_argument("--vocab", type=int, default=0, help="Размер словаря (0 = 16384 для poc, 32768 для main)")
    ap.add_argument("--target-tokens", type=int, default=0, help="Сколько токенов упаковать (0 = 150M для poc, 1.5B для main)")
    ap.add_argument("--teacher", default="Qwen/Qwen2.5-7B-Instruct", help="Учитель HuggingFace для обрезки словаря в режиме main")
    ap.add_argument("--local-files", nargs="*", default=[], help="Дополнительные локальные .txt / .jsonl файлы")
    ap.add_argument("--local-only", action="store_true", help="Не качать с HuggingFace, использовать только --local-files")
    ap.add_argument("--bpe-sample-mb", type=float, default=25.0, help="Сколько МБ текста собрать для обучения/обрезки BPE")
    ap.add_argument("--val-ratio", type=float, default=0.015)
    args = ap.parse_args()

    os.makedirs(args.out, exist_ok=True)
    vocab_size = args.vocab or (16384 if args.mode == "poc" else 32768)
    target_tokens = args.target_tokens or (150_000_000 if args.mode == "poc" else 1_500_000_000)

    def make_stream() -> Iterator[str]:
        if args.local_files:
            yield from iter_local_files(args.local_files)
        if not args.local_only:
            yield from iter_hf_russian_stream(args.mode)

    tok_path = os.path.join(args.out, "tokenizer.json")
    keep_ids_path = os.path.join(args.out, "keep_ids.npy")

    # Шаг 1: обучаем (poc) или обрезаем словарь учителя (main)
    if os.path.exists(tok_path) and (args.mode == "poc" or os.path.exists(keep_ids_path)):
        print(f"[Prep] Найден готовый токенизатор: {tok_path}")
        codec = ByteBPECodec.load(tok_path)
    else:
        sample_texts: List[str] = []
        sample_bytes = 0
        limit_bytes = int(args.bpe_sample_mb * 1024 * 1024)
        print(f"[Prep] Собираем ~{args.bpe_sample_mb:.1f} МБ текста для настройки словаря ({vocab_size:,} токенов)...")
        for doc in make_stream():
            sample_texts.append(doc)
            sample_bytes += len(doc.encode("utf-8"))
            if sample_bytes >= limit_bytes:
                break
        print(f"[Prep] Собрано {len(sample_texts):,} документов ({sample_bytes / 1e6:.2f} МБ)")

        if args.mode == "poc":
            codec = ByteBPECodec.train_from_texts(sample_texts, vocab_size=vocab_size, min_freq=2, verbose=True)
            codec.save(tok_path)
        else:
            codec, keep_ids = prune_hf_bpe_tokenizer(args.teacher, sample_texts, target_vocab=vocab_size, verbose=True)
            codec.save(tok_path)
            np.save(keep_ids_path, np.asarray(keep_ids, dtype=np.int64))
            print(f"[Prep] Сохранена таблица соответствия учителя: {keep_ids_path} ({len(keep_ids):,} ID)")

    # Быстрая самопроверка токенизатора
    probe = "Квантовая механика описывает движение микрочастиц в 2026 году!"
    ids = codec.encode(probe)
    dec = codec.decode(ids)
    print(f"[Prep] Самопроверка BPE: {len(probe)} символов -> {len(ids)} токенов ({len(probe) / max(1, len(ids)):.2f} симв/ток) | decode OK={dec == probe}")

    # Шаг 2: упаковка корпуса в train.bin / val.bin
    stats = write_split_tokens(codec, make_stream(), args.out, target_tokens=target_tokens, val_ratio=args.val_ratio)
    meta = {
        "mode": args.mode,
        "vocab_size": codec.vocab_size,
        "eos_id": codec.eos_id,
        "bos_id": codec.bos_id,
        "tokenizer_path": os.path.abspath(tok_path),
        "teacher": args.teacher if args.mode == "main" else "",
        "keep_ids_path": os.path.abspath(keep_ids_path) if os.path.exists(keep_ids_path) else "",
        **stats,
    }
    meta_path = os.path.join(args.out, "meta.json")
    with open(meta_path, "w", encoding="utf-8") as f:
        json.dump(meta, f, ensure_ascii=False, indent=2)
    print(f"\n[Prep] Готово! Метаданные: {meta_path}")
    print(json.dumps(meta, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
