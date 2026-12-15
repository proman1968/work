"""
Единый побитово-совместимый с JS (src/tokenizer/tokenizer-core.js) Byte-Level BPE кодек (формат byte-bpe-v2).

Поддерживает:
  1. Обучение компактного русского Byte-BPE словаря (например, 16 384 токена для poc-29m).
  2. Обрезку (Vocabulary Pruning) словаря HuggingFace-учителя (Qwen2.5 / Qwen3) до 32 768 RU+EN+код токенов
     с сохранением таблицы keep_ids для онлайн Logit-дистилляции (KL-divergence) без потерь.
  3. 100% идентичный с JS TokenizerCore encode/decode (одинаковая посимвольная пре-токенизация + BPE-ранги).
"""
from __future__ import annotations

import base64
import heapq
import json
from collections import Counter, defaultdict
from typing import Dict, Iterable, List, Optional, Tuple


DEFAULT_SPECIAL_TOKENS = [
    "<|endoftext|>",
    "<|bos|>",
    "<|im_start|>",
    "<|im_end|>",
]


def _char_class(cp: int) -> int:
    if (0x41 <= cp <= 0x5A) or (0x61 <= cp <= 0x7A) or (0x0400 <= cp <= 0x04FF) or (0x00C0 <= cp <= 0x024F):
        return 1  # LETTER
    if 0x30 <= cp <= 0x39:
        return 2  # DIGIT
    if cp == 0x0A or cp == 0x0D:
        return 3  # NL
    if cp == 0x20 or cp == 0x09:
        return 4  # SPACE
    return 5  # OTHER


def pretokenize(text: str) -> List[str]:
    """Детерминированная пре-токенизация по Unicode code points (1-в-1 с JS TokenizerCore.pretokenize)."""
    n = len(text)
    chunks: List[str] = []
    i = 0
    while i < n:
        ch = text[i]
        cp = ord(ch)
        cls = _char_class(cp)

        if ch == " " and i + 1 < n and _char_class(ord(text[i + 1])) == 1:
            j = i + 2
            limit = min(n, i + 33)
            while j < limit and _char_class(ord(text[j])) == 1:
                j += 1
            chunks.append(text[i:j])
            i = j
        elif cls == 1:
            j = i + 1
            limit = min(n, i + 32)
            while j < limit and _char_class(ord(text[j])) == 1:
                j += 1
            chunks.append(text[i:j])
            i = j
        elif cls == 2:
            j = i + 1
            limit = min(n, i + 3)
            while j < limit and _char_class(ord(text[j])) == 2:
                j += 1
            chunks.append(text[i:j])
            i = j
        elif cls == 3:
            j = i + 1
            limit = min(n, i + 4)
            while j < limit and _char_class(ord(text[j])) == 3:
                j += 1
            chunks.append(text[i:j])
            i = j
        elif cls == 4:
            j = i + 1
            limit = min(n, i + 16)
            while j < limit and _char_class(ord(text[j])) == 4:
                j += 1
            if j - i > 1 and text[j - 1] == " " and j < n and _char_class(ord(text[j])) == 1:
                j -= 1
            chunks.append(text[i:j])
            i = j
        else:
            chunks.append(ch)
            i += 1
    return chunks


def _gpt2_bytes_to_unicode() -> Dict[int, str]:
    """Стандартная таблица byte->unicode из GPT-2 / Qwen2.5 / Qwen3 ByteLevel BPE."""
    bs = (
        list(range(ord("!"), ord("~") + 1))
        + list(range(ord("¡"), ord("¬") + 1))
        + list(range(ord("®"), ord("ÿ") + 1))
    )
    cs = bs[:]
    n = 0
    for b in range(256):
        if b not in bs:
            bs.append(b)
            cs.append(256 + n)
            n += 1
    return {b: chr(c) for b, c in zip(bs, cs)}


class ByteBPECodec:
    """Кодек формата byte-bpe-v2, побитово совпадающий с JS TokenizerCore."""

    def __init__(
        self,
        vocab_size: int,
        byte_to_id: List[int],
        id_to_bytes: List[bytes],
        merges: List[Tuple[int, int, int]],
        special_tokens: Dict[str, int],
        eos_id: int = 0,
        bos_id: int = 1,
        pad_id: int = 0,
    ):
        assert len(byte_to_id) == 256
        self.vocab_size = int(vocab_size)
        self.byte_to_id = [int(x) for x in byte_to_id]
        self.id_to_bytes = list(id_to_bytes)
        if len(self.id_to_bytes) < self.vocab_size:
            self.id_to_bytes.extend([b""] * (self.vocab_size - len(self.id_to_bytes)))
        self.merges = [(int(a), int(b), int(o)) for (a, b, o) in merges]
        self.special_tokens = {str(k): int(v) for k, v in special_tokens.items()}
        self.special_id_to_str = {int(v): str(k) for k, v in self.special_tokens.items()}
        self._special_list = sorted(self.special_tokens.items(), key=lambda kv: -len(kv[0]))
        self.eos_id = int(eos_id)
        self.bos_id = int(bos_id)
        self.pad_id = int(pad_id)

        self._rank_map: Dict[Tuple[int, int], Tuple[int, int]] = {}
        for rank, (a, b, out) in enumerate(self.merges):
            if (a, b) not in self._rank_map:
                self._rank_map[(a, b)] = (rank, out)
        self._chunk_cache: Dict[str, List[int]] = {}

    def _encode_chunk(self, chunk: str) -> List[int]:
        cached = self._chunk_cache.get(chunk)
        if cached is not None:
            return cached
        raw = chunk.encode("utf-8")
        if not raw:
            return []
        ids = [self.byte_to_id[b] for b in raw]
        if len(ids) >= 2 and self._rank_map:
            rank_map = self._rank_map
            while len(ids) >= 2:
                best_rank = 1 << 30
                best_pair = None
                best_out = -1
                for i in range(len(ids) - 1):
                    entry = rank_map.get((ids[i], ids[i + 1]))
                    if entry is not None and entry[0] < best_rank:
                        best_rank = entry[0]
                        best_pair = (ids[i], ids[i + 1])
                        best_out = entry[1]
                if best_pair is None:
                    break
                a, b = best_pair
                nxt: List[int] = []
                i = 0
                n = len(ids)
                while i < n:
                    if i < n - 1 and ids[i] == a and ids[i + 1] == b:
                        nxt.append(best_out)
                        i += 2
                    else:
                        nxt.append(ids[i])
                        i += 1
                ids = nxt
        if len(self._chunk_cache) < 200_000:
            self._chunk_cache[chunk] = ids
        return ids

    def encode(self, text: str, allow_special: bool = True) -> List[int]:
        if not text:
            return []
        out: List[int] = []
        segments: List[Tuple[bool, object]] = []
        if allow_special and self._special_list:
            pos = 0
            tlen = len(text)
            while pos < tlen:
                earliest = -1
                matched = None
                for sp_str, sp_id in self._special_list:
                    idx = text.find(sp_str, pos)
                    if idx != -1 and (earliest == -1 or idx < earliest):
                        earliest = idx
                        matched = (sp_str, sp_id)
                if earliest == -1:
                    segments.append((False, text[pos:]))
                    break
                if earliest > pos:
                    segments.append((False, text[pos:earliest]))
                segments.append((True, matched[1]))
                pos = earliest + len(matched[0])
        else:
            segments.append((False, text))

        for is_sp, payload in segments:
            if is_sp:
                out.append(int(payload))
                continue
            for ch in pretokenize(str(payload)):
                out.extend(self._encode_chunk(ch))
        return out

    def decode(self, ids: Iterable[int], skip_special: bool = True) -> str:
        buf = bytearray()
        for tid in ids:
            tid = int(tid)
            if tid in self.special_id_to_str:
                if not skip_special:
                    buf.extend(self.special_id_to_str[tid].encode("utf-8"))
                continue
            if 0 <= tid < len(self.id_to_bytes):
                buf.extend(self.id_to_bytes[tid])
        return bytes(buf).decode("utf-8", errors="replace")

    def to_binnet_json(self) -> dict:
        tokens_b64 = [base64.b64encode(b).decode("ascii") if b else "" for b in self.id_to_bytes[: self.vocab_size]]
        merges_str = "\n".join(f"{a} {b} {o}" for (a, b, o) in self.merges)
        return {
            "format": "byte-bpe-v2",
            "vocabSize": self.vocab_size,
            "eosId": self.eos_id,
            "bosId": self.bos_id,
            "padId": self.pad_id,
            "byteToId": list(self.byte_to_id),
            "tokensB64": tokens_b64,
            "merges": merges_str,
            "specialTokens": dict(self.special_tokens),
        }

    @classmethod
    def from_binnet_json(cls, data: dict) -> "ByteBPECodec":
        assert data.get("format") == "byte-bpe-v2", f"Неверный формат токенизатора: {data.get('format')}"
        tokens_b64 = data["tokensB64"]
        id_to_bytes = [base64.b64decode(s) if s else b"" for s in tokens_b64]
        raw_merges = data.get("merges", "")
        merges: List[Tuple[int, int, int]] = []
        if isinstance(raw_merges, str):
            for line in raw_merges.splitlines():
                line = line.strip()
                if not line:
                    continue
                a, b, o = line.split(" ")
                merges.append((int(a), int(b), int(o)))
        elif isinstance(raw_merges, list):
            for a, b, o in raw_merges:
                merges.append((int(a), int(b), int(o)))
        return cls(
            vocab_size=int(data["vocabSize"]),
            byte_to_id=list(data["byteToId"]),
            id_to_bytes=id_to_bytes,
            merges=merges,
            special_tokens=data.get("specialTokens", {}),
            eos_id=int(data.get("eosId", 0)),
            bos_id=int(data.get("bosId", 1)),
            pad_id=int(data.get("padId", 0)),
        )

    def save(self, path: str) -> None:
        with open(path, "w", encoding="utf-8") as f:
            json.dump(self.to_binnet_json(), f, ensure_ascii=False)

    @classmethod
    def load(cls, path: str) -> "ByteBPECodec":
        with open(path, "r", encoding="utf-8") as f:
            return cls.from_binnet_json(json.load(f))

    @classmethod
    def train_from_texts(
        cls,
        texts: Iterable[str],
        vocab_size: int = 16384,
        min_freq: int = 2,
        special_tokens: Optional[List[str]] = None,
        verbose: bool = True,
    ) -> "ByteBPECodec":
        """
        Быстрое обучение Byte-Level BPE на потоке текстов через частотный словарь чанков + кучу пар.
        Без внешних зависимостей (не нужен даже rust tokenizers); 16k слияний на 20-50 МБ строятся за секунды.
        """
        specials = list(special_tokens or DEFAULT_SPECIAL_TOKENS)
        special_map = {tok: idx for idx, tok in enumerate(specials)}
        byte_offset = len(specials)
        byte_to_id = [byte_offset + b for b in range(256)]

        id_to_bytes: List[bytes] = [b""] * byte_offset + [bytes([b]) for b in range(256)]
        next_id = byte_offset + 256
        assert vocab_size >= next_id, f"vocab_size ({vocab_size}) должен быть >= {next_id}"

        # Шаг 1: подсчитываем частоты уникальных пре-токенизированных чанков
        chunk_counts: Counter = Counter()
        for t in texts:
            if not t:
                continue
            chunk_counts.update(pretokenize(t))

        # Конвертируем уникальные чанки в списки ID
        words: List[List[int]] = []
        freqs: List[int] = []
        for ch, cnt in chunk_counts.items():
            raw = ch.encode("utf-8")
            if len(raw) < 2:
                continue
            words.append([byte_to_id[b] for b in raw])
            freqs.append(cnt)

        if verbose:
            print(f"[BPE] Уникальных чанков >=2 байт: {len(words):,}, целевой словарь: {vocab_size:,}")

        # Шаг 2: индексируем пары и строим max-heap (через отрицательные частоты)
        pair_counts: Dict[Tuple[int, int], int] = defaultdict(int)
        pair_to_words: Dict[Tuple[int, int], set] = defaultdict(set)
        for wi, w in enumerate(words):
            f = freqs[wi]
            for i in range(len(w) - 1):
                p = (w[i], w[i + 1])
                pair_counts[p] += f
                pair_to_words[p].add(wi)

        heap = [(-cnt, p) for p, cnt in pair_counts.items() if cnt >= min_freq]
        heapq.heapify(heap)

        merges: List[Tuple[int, int, int]] = []
        target_merges = vocab_size - next_id

        while len(merges) < target_merges and heap:
            neg_cnt, pair = heapq.heappop(heap)
            cur_cnt = pair_counts.get(pair, 0)
            if cur_cnt != -neg_cnt:
                continue  # устаревшая запись в куче
            if cur_cnt < min_freq:
                break

            a, b = pair
            out_id = next_id
            next_id += 1
            merges.append((a, b, out_id))
            id_to_bytes.append(id_to_bytes[a] + id_to_bytes[b])

            affected = list(pair_to_words.pop(pair, ()))
            pair_counts[pair] = 0
            dirty_pairs = set()

            for wi in affected:
                w = words[wi]
                f = freqs[wi]
                if len(w) < 2:
                    continue
                # Быстро проверяем, есть ли пара в слове
                has_pair = False
                for i in range(len(w) - 1):
                    if w[i] == a and w[i + 1] == b:
                        has_pair = True
                        break
                if not has_pair:
                    continue

                # Вычитаем старые пары слова
                for i in range(len(w) - 1):
                    op = (w[i], w[i + 1])
                    if op != pair:
                        pair_counts[op] -= f
                        dirty_pairs.add(op)

                # Выполняем слияние (a, b) -> out_id
                nw: List[int] = []
                i = 0
                n = len(w)
                while i < n:
                    if i < n - 1 and w[i] == a and w[i + 1] == b:
                        nw.append(out_id)
                        i += 2
                    else:
                        nw.append(w[i])
                        i += 1
                words[wi] = nw

                # Добавляем новые пары слова
                for i in range(len(nw) - 1):
                    np_ = (nw[i], nw[i + 1])
                    pair_counts[np_] += f
                    pair_to_words[np_].add(wi)
                    dirty_pairs.add(np_)

            for dp in dirty_pairs:
                c = pair_counts.get(dp, 0)
                if c >= min_freq:
                    heapq.heappush(heap, (-c, dp))

            if verbose and (len(merges) % 2000 == 0 or len(merges) == target_merges):
                sample_str = id_to_bytes[out_id].decode("utf-8", errors="replace")
                print(f"[BPE] {len(merges):,}/{target_merges:,} слияний | последний: {sample_str!r} (freq={cur_cnt:,})")

        # Если слияний не хватило до vocab_size (на крошечном корпусе), дополняем пустыми слотами
        while len(id_to_bytes) < vocab_size:
            id_to_bytes.append(b"")

        return cls(
            vocab_size=vocab_size,
            byte_to_id=byte_to_id,
            id_to_bytes=id_to_bytes,
            merges=merges,
            special_tokens=special_map,
            eos_id=special_map.get("<|endoftext|>", 0),
            bos_id=special_map.get("<|bos|>", 1),
            pad_id=special_map.get("<|endoftext|>", 0),
        )


def prune_hf_bpe_tokenizer(
    teacher_name_or_path: str,
    sample_texts: Iterable[str],
    target_vocab: int = 32768,
    verbose: bool = True,
) -> Tuple[ByteBPECodec, List[int]]:
    """
    Обрезает ByteLevel BPE токенизатор HuggingFace-учителя (Qwen2.5 / Qwen3) до target_vocab токенов
    с сохранением 100% валидного BPE-дерева (замыкание родителей) и таблицы keep_ids[new_id] = old_id.

    Возвращает: (codec: ByteBPECodec, keep_ids: List[int])
    """
    from transformers import AutoTokenizer

    tok = AutoTokenizer.from_pretrained(teacher_name_or_path, use_fast=True)
    raw_json = json.loads(tok.backend_tokenizer.to_str())
    model = raw_json["model"]
    assert model.get("type") == "BPE", f"Ожидается ByteLevel BPE модель учителя, получено: {model.get('type')}"

    b2u = _gpt2_bytes_to_unicode()
    u2b = {v: k for k, v in b2u.items()}

    old_vocab: Dict[str, int] = model["vocab"]
    old_id_to_str: Dict[int, str] = {vid: s for s, vid in old_vocab.items()}

    # Разбираем слияния учителя в (old_a, old_b, old_out, rank)
    parent_of: Dict[int, Tuple[int, int, int]] = {}
    old_merges: List[Tuple[int, int, int]] = []
    for rank, m in enumerate(model["merges"]):
        if isinstance(m, str):
            sa, sb = m.split(" ", 1)
        else:
            sa, sb = m[0], m[1]
        a = old_vocab.get(sa)
        b = old_vocab.get(sb)
        out = old_vocab.get(sa + sb)
        if a is not None and b is not None and out is not None:
            old_merges.append((a, b, out))
            if out not in parent_of:
                parent_of[out] = (a, b, rank)

    # Обязательные токены: все 256 байт + ключевые спецтокены учителя
    must_keep: List[int] = []
    must_set = set()

    def add_must(oid: Optional[int]):
        if oid is not None and oid >= 0 and oid not in must_set:
            must_set.add(oid)
            must_keep.append(int(oid))

    # Спецтокены учителя
    special_old_map: Dict[str, int] = {}
    for sp_name in ["<|endoftext|>", "<|im_start|>", "<|im_end|>"]:
        sp_id = tok.convert_tokens_to_ids(sp_name)
        if isinstance(sp_id, int) and sp_id >= 0:
            add_must(sp_id)
            special_old_map[sp_name] = sp_id
    if tok.eos_token and tok.eos_token_id is not None:
        add_must(tok.eos_token_id)
        special_old_map.setdefault(tok.eos_token, int(tok.eos_token_id))
    if tok.bos_token and tok.bos_token_id is not None:
        add_must(tok.bos_token_id)
        special_old_map.setdefault(tok.bos_token, int(tok.bos_token_id))

    # Все 256 базовых байт
    old_byte_ids: List[int] = []
    for b in range(256):
        ch = b2u[b]
        oid = old_vocab[ch]
        old_byte_ids.append(oid)
        add_must(oid)

    # Считаем частоты токенов на нашем целевом корпусе (RU + EN + код)
    counts: Counter = Counter()
    total_docs = 0
    for text in sample_texts:
        if not text:
            continue
        counts.update(tok.encode(text, add_special_tokens=False))
        total_docs += 1

    if verbose:
        print(f"[Prune] Проанализировано {total_docs:,} документов, встречено {len(counts):,} уникальных токенов учителя")

    def closure_chain(oid: int) -> List[int]:
        """Возвращает недостающих предков (a, b) + сам oid, чтобы BPE-дерево оставалось замкнутым."""
        needed: List[int] = []
        stack = [oid]
        seen = set()
        while stack:
            cur = stack.pop()
            if cur in must_set or cur in seen:
                continue
            seen.add(cur)
            needed.append(cur)
            par = parent_of.get(cur)
            if par is not None:
                a, b, _ = par
                if a not in must_set and a not in seen:
                    stack.append(a)
                if b not in must_set and b not in seen:
                    stack.append(b)
        return needed

    # Добавляем самые частотные токены с замыканием предков
    for oid, _freq in counts.most_common():
        if len(must_keep) >= target_vocab:
            break
        if oid in must_set:
            continue
        chain = closure_chain(oid)
        if len(must_keep) + len(chain) <= target_vocab:
            for cid in chain:
                add_must(cid)

    # Если корпус был мал и осталось место — добираем ранние базовые слияния учителя (сначала кириллица/латиница)
    if len(must_keep) < target_vocab:
        for a, b, out in old_merges:
            if len(must_keep) >= target_vocab:
                break
            if out in must_set:
                continue
            if a in must_set and b in must_set:
                add_must(out)

    # На случай совсем экзотических словарей — добираем любые оставшиеся old_id
    if len(must_keep) < target_vocab:
        for oid in range(len(old_vocab)):
            if len(must_keep) >= target_vocab:
                break
            add_must(oid)

    keep_ids = must_keep[:target_vocab]
    old_to_new = {oid: nid for nid, oid in enumerate(keep_ids)}

    # Перекодируем байты каждого оставленного токена
    special_old_ids = set(special_old_map.values())
    id_to_bytes: List[bytes] = []
    for oid in keep_ids:
        if oid in special_old_ids:
            id_to_bytes.append(b"")
            continue
        s = old_id_to_str.get(oid, "")
        try:
            id_to_bytes.append(bytes([u2b[c] for c in s]))
        except KeyError:
            id_to_bytes.append(s.encode("utf-8", errors="ignore"))

    new_byte_to_id = [old_to_new[oid] for oid in old_byte_ids]
    new_merges: List[Tuple[int, int, int]] = []
    for a, b, out in old_merges:
        na = old_to_new.get(a)
        nb = old_to_new.get(b)
        no = old_to_new.get(out)
        if na is not None and nb is not None and no is not None:
            new_merges.append((na, nb, no))

    new_specials = {name: old_to_new[oid] for name, oid in special_old_map.items() if oid in old_to_new}
    eos_id = new_specials.get("<|im_end|>", new_specials.get("<|endoftext|>", old_to_new.get(tok.eos_token_id, 0)))
    bos_id = new_specials.get("<|im_start|>", new_specials.get("<|endoftext|>", 0))
    pad_id = new_specials.get("<|endoftext|>", eos_id)

    codec = ByteBPECodec(
        vocab_size=len(keep_ids),
        byte_to_id=new_byte_to_id,
        id_to_bytes=id_to_bytes,
        merges=new_merges,
        special_tokens=new_specials,
        eos_id=eos_id,
        bos_id=bos_id,
        pad_id=pad_id,
    )
    if verbose:
        print(f"[Prune] Готово: vocab={codec.vocab_size:,}, слияний={len(new_merges):,}, спецтокенов={len(new_specials)}")
    return codec, keep_ids
