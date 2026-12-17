"""
Боевой скрипт претрейна, Logit-дистилляции (KL+CE) и SFT для BinNet v2 на 1–2× NVIDIA A100 40GB.

Поддерживает:
  - DDP на 2× A100:  CUDA_VISIBLE_DEVICES=2,3 torchrun --nproc_per_node=2 train.py ...
  - 1 GPU:           CUDA_VISIBLE_DEVICES=2 python train.py ...
  - Пресеты:         --preset poc-29m (~4 МБ .binnet) и --preset main-130m (~17 МБ .binnet)
  - Logit-KD:        --teacher Qwen/Qwen2.5-7B-Instruct --keep-ids ./data_main/keep_ids.npy
  - SFT на диалогах: --sft-jsonl ./data_main/synth_dialogs.jsonl --init-ckpt ./runs/main/best.pt
  - Живой мониторинг: пишет metrics.jsonl (графики + примеры int_forward генерации) для torus/binnet/index.html
"""
from __future__ import annotations

import argparse
import json
import math
import os
import signal
import time
from typing import List, Optional, Tuple

import numpy as np
import torch
import torch.distributed as dist
import torch.nn.functional as F
from torch.nn.parallel import DistributedDataParallel as DDP

from binnet_v2 import BinLLM, PRESETS
from bpe_codec import ByteBPECodec
from triton_memory import HAS_TRITON


EVAL_PROMPTS_PRETRAIN = [
    "Квантовая механика описывает",
    "В древние времена люди",
    "Искусственный интеллект позволяет",
]

EVAL_PROMPTS_SFT = [
    "<|im_start|>user\nОбъясни простыми словами, почему небо голубое?<|im_end|>\n<|im_start|>assistant\n",
    "<|im_start|>user\nРасскажи короткую историю про кота.<|im_end|>\n<|im_start|>assistant\n",
    "<|im_start|>user\nЧто такое нейронная сеть?<|im_end|>\n<|im_start|>assistant\n",
]


def setup_ddp() -> Tuple[int, int, int, torch.device]:
    if "RANK" in os.environ and "WORLD_SIZE" in os.environ:
        rank = int(os.environ["RANK"])
        world_size = int(os.environ["WORLD_SIZE"])
        local_rank = int(os.environ.get("LOCAL_RANK", 0))
        torch.cuda.set_device(local_rank)
        dist.init_process_group(backend="nccl")
        device = torch.device(f"cuda:{local_rank}")
        return rank, local_rank, world_size, device
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    return 0, 0, 1, device


def cleanup_ddp(world_size: int) -> None:
    if world_size > 1 and dist.is_initialized():
        dist.destroy_process_group()


def get_lr(step: int, max_steps: int, base_lr: float, warmup_steps: int, min_lr_ratio: float = 0.1) -> float:
    if step < warmup_steps:
        return base_lr * float(step + 1) / float(max(1, warmup_steps))
    if step >= max_steps:
        return base_lr * min_lr_ratio
    progress = float(step - warmup_steps) / float(max(1, max_steps - warmup_steps))
    coeff = 0.5 * (1.0 + math.cos(math.pi * progress))
    return base_lr * (min_lr_ratio + (1.0 - min_lr_ratio) * coeff)


class MemmapBatcher:
    """Быстрая выборка батчей [B, T] из uint16 memmap без загрузки файла в RAM."""

    def __init__(self, bin_path: str, seq_len: int, seed: int = 42):
        self.data = np.memmap(bin_path, dtype=np.uint16, mode="r")
        self.n = len(self.data)
        self.seq_len = seq_len
        if self.n <= seq_len + 2:
            raise ValueError(f"Файл {bin_path} слишком короткий ({self.n} токенов) для seq_len={seq_len}")
        self.rng = np.random.default_rng(seed)

    def next_batch(self, batch_size: int, device: torch.device) -> Tuple[torch.Tensor, torch.Tensor]:
        starts = self.rng.integers(0, self.n - self.seq_len - 1, size=(batch_size,))
        x_np = np.stack([self.data[s : s + self.seq_len] for s in starts]).astype(np.int64)
        y_np = np.stack([self.data[s + 1 : s + 1 + self.seq_len] for s in starts]).astype(np.int64)
        x = torch.from_numpy(x_np).to(device, non_blocking=True)
        y = torch.from_numpy(y_np).to(device, non_blocking=True)
        return x, y


class SFTDataset:
    """Датасет диалогов JSONL с маскированием пользовательского промпта (labels = -100)."""

    def __init__(self, jsonl_path: str, codec: ByteBPECodec, seq_len: int, seed: int = 42):
        self.seq_len = seq_len
        self.pad_id = codec.pad_id
        self.samples: List[Tuple[np.ndarray, np.ndarray]] = []
        self.rng = np.random.default_rng(seed)

        with open(jsonl_path, "r", encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if not line:
                    continue
                obj = json.loads(line)
                msgs = obj.get("messages") or []
                if not msgs:
                    continue
                tokens: List[int] = []
                mask_train: List[bool] = []
                for m in msgs:
                    role = m.get("role", "user")
                    content = str(m.get("content", "")).strip()
                    prefix = codec.encode(f"<|im_start|>{role}\n", allow_special=True)
                    body = codec.encode(f"{content}<|im_end|>\n", allow_special=True)
                    tokens.extend(prefix)
                    mask_train.extend([False] * len(prefix))
                    tokens.extend(body)
                    mask_train.extend([role == "assistant"] * len(body))

                if len(tokens) < 4:
                    continue
                tokens = tokens[: seq_len + 1]
                mask_train = mask_train[: seq_len + 1]
                x = np.full(seq_len, self.pad_id, dtype=np.int64)
                y = np.full(seq_len, -100, dtype=np.int64)
                L = len(tokens) - 1
                x[:L] = tokens[:L]
                for i in range(L):
                    if mask_train[i + 1]:
                        y[i] = tokens[i + 1]
                if np.any(y != -100):
                    self.samples.append((x, y))

        if not self.samples:
            raise ValueError(f"В {jsonl_path} не найдено валидных диалогов для SFT")

        # 5% откладываем на val
        n_val = max(1, min(200, len(self.samples) // 20))
        self.val_samples = self.samples[:n_val]
        self.train_samples = self.samples[n_val:] or self.samples

    def next_batch(self, batch_size: int, device: torch.device, split: str = "train") -> Tuple[torch.Tensor, torch.Tensor]:
        pool = self.train_samples if split == "train" else self.val_samples
        idxs = self.rng.integers(0, len(pool), size=(batch_size,))
        x = torch.from_numpy(np.stack([pool[i][0] for i in idxs])).to(device, non_blocking=True)
        y = torch.from_numpy(np.stack([pool[i][1] for i in idxs])).to(device, non_blocking=True)
        return x, y


class PrunedTeacherWrapper:
    """
    Замороженный HuggingFace учитель (например, Qwen2.5-7B-Instruct в bf16 на A100)
    с урезанной выходной матрицей lm_head под наш 32k словарь.
    Не вычисляет гигантскую 152k матрицу — быстро и экономично по VRAM.
    """

    def __init__(self, teacher_name: str, keep_ids_path: str, device: torch.device):
        from transformers import AutoModelForCausalLM

        self.device = device
        keep_ids_np = np.load(keep_ids_path).astype(np.int64)
        self.keep_ids = torch.from_numpy(keep_ids_np).to(device)
        self.vocab_size = int(len(keep_ids_np))

        model = AutoModelForCausalLM.from_pretrained(
            teacher_name,
            torch_dtype=torch.bfloat16,
            attn_implementation="sdpa",
        ).to(device)
        model.eval()
        for p in model.parameters():
            p.requires_grad_(False)

        self.backbone = model.model
        # Берём срез только нужных 32 768 строк выходной головы учителя
        self.pruned_head = model.lm_head.weight[self.keep_ids].detach().clone()
        # Освобождаем исходную полную голову (экономим ~1 ГБ VRAM)
        model.lm_head = None
        torch.cuda.empty_cache()

    @torch.no_grad()
    def hidden_states(self, x_new: torch.Tensor) -> torch.Tensor:
        x_old = self.keep_ids[x_new]
        with torch.amp.autocast("cuda", dtype=torch.bfloat16):
            out = self.backbone(input_ids=x_old, use_cache=False)
            return out.last_hidden_state  # [B, T, H_teacher] bf16

    @torch.no_grad()
    def logits_from_hidden(self, h_chunk: torch.Tensor) -> torch.Tensor:
        with torch.amp.autocast("cuda", dtype=torch.bfloat16):
            return F.linear(h_chunk, self.pruned_head)


def compute_loss_chunked(
    student_logits: torch.Tensor,
    targets: torch.Tensor,
    teacher: Optional[PrunedTeacherWrapper] = None,
    teacher_hidden: Optional[torch.Tensor] = None,
    kd_alpha: float = 0.5,
    kd_temp: float = 2.0,
    chunk_t: int = 256,
) -> Tuple[torch.Tensor, float, float]:
    """
    Чанковый расчёт Cross-Entropy (+ опционально KL-дистилляция от учителя) по временной оси,
    чтобы не раздувать VRAM гигантским [B, T, V] softmax-тензором при T=1024, V=32768.
    """
    B, T, V = student_logits.shape
    total_valid = (targets != -100).sum().clamp(min=1)

    total_loss = torch.zeros((), dtype=torch.float32, device=student_logits.device)
    ce_sum = 0.0
    kl_sum = 0.0

    for t0 in range(0, T, chunk_t):
        t1 = min(T, t0 + chunk_t)
        s_c = student_logits[:, t0:t1, :].reshape(-1, V)
        y_c = targets[:, t0:t1].reshape(-1)
        valid_mask = y_c != -100
        n_val = int(valid_mask.sum().item())
        if n_val == 0:
            continue

        ce_c = F.cross_entropy(s_c, y_c, ignore_index=-100, reduction="sum") / total_valid
        ce_sum += float(ce_c.detach().item())

        if teacher is not None and teacher_hidden is not None and kd_alpha > 0.0:
            h_c = teacher_hidden[:, t0:t1, :].reshape(-1, teacher_hidden.shape[-1])
            t_c = teacher.logits_from_hidden(h_c).float()
            s_v = s_c[valid_mask]
            t_v = t_c[valid_mask]
            log_p_s = F.log_softmax(s_v / kd_temp, dim=-1)
            p_t = F.softmax(t_v / kd_temp, dim=-1)
            kl_c = F.kl_div(log_p_s, p_t, reduction="sum") * (kd_temp * kd_temp) / total_valid
            kl_sum += float(kl_c.detach().item())
            total_loss = total_loss + (1.0 - kd_alpha) * ce_c + kd_alpha * kl_c
        else:
            total_loss = total_loss + ce_c

    return total_loss, ce_sum, kl_sum


@torch.no_grad()
def evaluate(
    raw_model: BinLLM,
    val_batcher,
    batch_size: int,
    eval_batches: int,
    device: torch.device,
    is_sft: bool,
    world_size: int,
) -> dict:
    raw_model.eval()
    ste_loss_sum = 0.0
    int_loss_sum = 0.0
    acc_sum = 0.0
    int_acc_sum = 0.0
    steps = 0

    for i in range(eval_batches):
        if is_sft:
            x, y = val_batcher.next_batch(batch_size, device, split="val")
        else:
            x, y = val_batcher.next_batch(batch_size, device)

        with torch.amp.autocast("cuda", dtype=torch.bfloat16, enabled=(device.type == "cuda")):
            s_logits = raw_model(x)
        loss_ste = F.cross_entropy(s_logits.view(-1, s_logits.size(-1)), y.view(-1), ignore_index=-100)
        valid = y != -100
        acc_ste = ((s_logits.argmax(dim=-1) == y) & valid).float().sum() / valid.sum().clamp(min=1)

        ste_loss_sum += float(loss_ste.item())
        acc_sum += float(acc_ste.item())

        # На 2 батчах проверяем строго целочисленный int_forward (как в WebGPU!)
        if i < min(2, eval_batches):
            i_logits = raw_model.int_forward(x).float() / raw_model.temp
            loss_int = F.cross_entropy(i_logits.view(-1, i_logits.size(-1)), y.view(-1), ignore_index=-100)
            acc_int = ((i_logits.argmax(dim=-1) == y) & valid).float().sum() / valid.sum().clamp(min=1)
            int_loss_sum += float(loss_int.item())
            int_acc_sum += float(acc_int.item())
        steps += 1

    int_steps = max(1, min(2, eval_batches))
    vec = torch.tensor(
        [ste_loss_sum / steps, int_loss_sum / int_steps, acc_sum / steps, int_acc_sum / int_steps],
        dtype=torch.float64,
        device=device,
    )
    if world_size > 1:
        dist.all_reduce(vec, op=dist.ReduceOp.AVG)

    val_loss = float(vec[0].item())
    val_int_loss = float(vec[1].item())
    val_acc = float(vec[2].item())
    val_int_acc = float(vec[3].item())
    ppl = math.exp(min(20.0, val_loss))
    int_ppl = math.exp(min(20.0, val_int_loss))
    raw_model.train()
    return {
        "val_loss": val_loss,
        "val_int_loss": val_int_loss,
        "perplexity": ppl,
        "int_perplexity": int_ppl,
        "val_acc": val_acc,
        "val_int_acc": val_int_acc,
    }


def save_checkpoint(
    path: str,
    raw_model: BinLLM,
    optimizer: torch.optim.Optimizer,
    step: int,
    best_val: float,
    args_dict: dict,
) -> None:
    tmp = path + ".tmp"
    torch.save(
        {
            "step": step,
            "best_val": best_val,
            "model": raw_model.state_dict(),
            "optimizer": optimizer.state_dict(),
            "args": args_dict,
        },
        tmp,
    )
    os.replace(tmp, path)


def main():
    ap = argparse.ArgumentParser(description="Обучение и Logit-дистилляция BinNet v2 на 1–2× A100")
    ap.add_argument("--preset", choices=list(PRESETS.keys()), default="poc-29m")
    ap.add_argument("--data-dir", default="./data_poc", help="Папка с train.bin, val.bin, tokenizer.json")
    ap.add_argument("--sft-jsonl", default="", help="Если задан — запуск в режиме SFT-дообучения на диалогах")
    ap.add_argument("--out-dir", default="./runs/poc-29m", help="Папка для чекпоинтов, metrics.jsonl и .binnet")

    # Переопределения архитектуры (0 = взять из пресета)
    ap.add_argument("--emb", type=int, default=0)
    ap.add_argument("--layers", type=int, default=0)
    ap.add_argument("--ffn-mult", type=int, default=0)
    ap.add_argument("--seq", type=int, default=0)

    # Параметры обучения
    ap.add_argument("--batch", type=int, default=8, help="Micro-batch на одну GPU")
    ap.add_argument("--grad-accum", type=int, default=4, help="Шагов накопления градиента")
    ap.add_argument("--max-steps", type=int, default=4000)
    ap.add_argument("--lr", type=float, default=3e-3)
    ap.add_argument("--warmup-steps", type=int, default=200)
    ap.add_argument("--clamp-limit", type=float, default=1.5, help="Ограничение латентных STE-весов")
    ap.add_argument("--grad-ckpt", action="store_true", help="Включить gradient checkpointing (экономит VRAM для main-130m)")

    # Logit-дистилляция (Ступень 2)
    ap.add_argument("--teacher", default="", help="HuggingFace учитель (напр. Qwen/Qwen2.5-7B-Instruct)")
    ap.add_argument("--keep-ids", default="", help="Путь к keep_ids.npy от prepare_data.py --mode main")
    ap.add_argument("--kd-alpha", type=float, default=0.5, help="Доля KL-лосса учителя (0.5 = 50%% KL + 50%% CE)")
    ap.add_argument("--kd-temp", type=float, default=2.0, help="Температура дистилляции логитов")

    # Чекпоинты и мониторинг
    ap.add_argument("--resume", default="", help="Продолжить обучение из чекпоинта last.pt")
    ap.add_argument("--init-ckpt", default="", help="Загрузить только веса (например, для старта SFT после претрейна)")
    ap.add_argument("--eval-every", type=int, default=250)
    ap.add_argument("--eval-batches", type=int, default=16)
    ap.add_argument("--log-every", type=int, default=20)
    ap.add_argument("--seed", type=int, default=42)
    args = ap.parse_args()

    rank, local_rank, world_size, device = setup_ddp()
    is_master = rank == 0

    torch.manual_seed(args.seed + rank)
    if device.type == "cuda":
        torch.backends.cuda.matmul.allow_tf32 = True
        torch.backends.cudnn.allow_tf32 = True

    os.makedirs(args.out_dir, exist_ok=True)

    # 1. Загружаем токенизатор и метаданные
    tok_path = os.path.join(args.data_dir, "tokenizer.json")
    codec = ByteBPECodec.load(tok_path)
    tok_json = codec.to_binnet_json()

    preset_cfg = PRESETS[args.preset]
    emb_size = args.emb or preset_cfg["emb_size"]
    layers_count = args.layers or preset_cfg["layers_count"]
    ffn_mult = args.ffn_mult or preset_cfg["ffn_mult"]
    seq_len = args.seq or preset_cfg["seq_len"]
    vocab_size = codec.vocab_size

    # Для main-130m включаем grad_checkpointing автоматически, если пользователь не указал явно
    use_grad_ckpt = args.grad_ckpt or (emb_size >= 32 and layers_count >= 10)

    # 2. Создаём модель BinNet v2
    raw_model = BinLLM(
        vocab_size=vocab_size,
        emb_size=emb_size,
        layers_count=layers_count,
        ffn_mult=ffn_mult,
        grad_checkpointing=use_grad_ckpt,
    ).to(device)

    if is_master:
        n_bits = raw_model.binary_param_count()
        est_mb = n_bits / 8 / 1e6
        eff_batch_toks = args.batch * args.grad_accum * world_size * seq_len
        print("=" * 72)
        print(f"BinNet v2 Trainer | preset={args.preset} | world_size={world_size} | device={device}")
        print(f"Архитектура: dim={raw_model.dim} ({emb_size}×32), layers={layers_count}, ffn={ffn_mult}×, vocab={vocab_size:,}, seq={seq_len}")
        print(f"1-битных параметров: {n_bits / 1e6:.2f}M (~{est_mb:.2f} МБ в .binnet) | Triton={HAS_TRITON} | GradCkpt={use_grad_ckpt}")
        print(f"Эффективный батч: {eff_batch_toks:,} токенов/шаг | max_steps={args.max_steps:,} (~{eff_batch_toks * args.max_steps / 1e6:.1f}M токенов)")
        if args.teacher:
            print(f"Logit-дистилляция (KL+CE): teacher={args.teacher}, alpha={args.kd_alpha}, T={args.kd_temp}")
        if args.sft_jsonl:
            print(f"Режим SFT на диалогах: {args.sft_jsonl}")
        print("=" * 72)

    # 3. Инициализация / возобновление весов
    start_step = 0
    best_val = float("inf")
    if args.init_ckpt and os.path.exists(args.init_ckpt):
        ckpt = torch.load(args.init_ckpt, map_location="cpu", weights_only=False)
        raw_model.load_state_dict(ckpt["model"], strict=True)
        if is_master:
            print(f"[Init] Загружены стартовые веса из {args.init_ckpt} (шаг {ckpt.get('step', '?')})")

    model: torch.nn.Module = raw_model
    if world_size > 1:
        model = DDP(raw_model, device_ids=[local_rank], output_device=local_rank, find_unused_parameters=False)

    optimizer = torch.optim.AdamW(model.parameters(), lr=args.lr, betas=(0.9, 0.95), weight_decay=0.0)

    if args.resume and os.path.exists(args.resume):
        ckpt = torch.load(args.resume, map_location="cpu", weights_only=False)
        raw_model.load_state_dict(ckpt["model"], strict=True)
        optimizer.load_state_dict(ckpt["optimizer"])
        start_step = int(ckpt.get("step", 0))
        best_val = float(ckpt.get("best_val", float("inf")))
        if is_master:
            print(f"[Resume] Продолжаем с шага {start_step}, best_val={best_val:.4f}")

    # 4. Загружаем учителя (если включена Logit-дистилляция)
    teacher: Optional[PrunedTeacherWrapper] = None
    if args.teacher:
        keep_path = args.keep_ids or os.path.join(args.data_dir, "keep_ids.npy")
        if not os.path.exists(keep_path):
            raise FileNotFoundError(
                f"Для Logit-дистилляции нужен файл keep_ids.npy ({keep_path}). "
                f"Сначала запустите prepare_data.py --mode main --teacher {args.teacher}."
            )
        if is_master:
            print(f"[Teacher] Загружаем {args.teacher} в bf16 (срез lm_head до {vocab_size:,} токенов)...")
        teacher = PrunedTeacherWrapper(args.teacher, keep_path, device)
        if is_master and device.type == "cuda":
            vram_gb = torch.cuda.memory_allocated(device) / 1e9
            print(f"[Teacher] Готов! Текущая память GPU: {vram_gb:.2f} ГБ")

    # 5. Загружаем данные
    is_sft = bool(args.sft_jsonl)
    if is_sft:
        sft_ds = SFTDataset(args.sft_jsonl, codec, seq_len=seq_len, seed=args.seed + rank * 13)
        train_batcher = sft_ds
        val_batcher = sft_ds
        if is_master:
            print(f"[Data] SFT загружен: train={len(sft_ds.train_samples):,}, val={len(sft_ds.val_samples):,} диалогов")
    else:
        train_batcher = MemmapBatcher(os.path.join(args.data_dir, "train.bin"), seq_len=seq_len, seed=args.seed + rank * 17)
        val_batcher = MemmapBatcher(os.path.join(args.data_dir, "val.bin"), seq_len=seq_len, seed=args.seed + 999 + rank * 17)
        if is_master:
            print(f"[Data] Memmap готов: train={train_batcher.n / 1e6:.2f}M, val={val_batcher.n / 1e6:.2f}M токенов")

    # 6. Обработчик аккуратной остановки (Ctrl+C / SIGTERM)
    stop_flag = [False]

    def _on_signal(_sig, _frame):
        if is_master:
            print("\n[Signal] Получен сигнал остановки — завершаем шаг и сохраняем чекпоинт...")
        stop_flag[0] = True

    signal.signal(signal.SIGINT, _on_signal)
    signal.signal(signal.SIGTERM, _on_signal)

    metrics_path = os.path.join(args.out_dir, "metrics.jsonl")
    t_log = time.time()
    tokens_since_log = 0
    model.train()

    for step in range(start_step + 1, args.max_steps + 1):
        lr = get_lr(step - 1, args.max_steps, args.lr, args.warmup_steps)
        for pg in optimizer.param_groups:
            pg["lr"] = lr

        optimizer.zero_grad(set_to_none=True)
        loss_accum = 0.0
        ce_accum = 0.0
        kl_accum = 0.0

        for micro in range(args.grad_accum):
            if is_sft:
                x, y = train_batcher.next_batch(args.batch, device, split="train")
            else:
                x, y = train_batcher.next_batch(args.batch, device)

            t_hidden = teacher.hidden_states(x) if teacher is not None else None

            # В DDP синхронизируем градиенты только на последнем micro-шаге
            sync_ctx = model.no_sync() if (world_size > 1 and micro < args.grad_accum - 1) else torch.enable_grad()
            with sync_ctx:
                with torch.amp.autocast("cuda", dtype=torch.bfloat16, enabled=(device.type == "cuda")):
                    logits = model(x)
                loss, ce_v, kl_v = compute_loss_chunked(
                    logits, y, teacher=teacher, teacher_hidden=t_hidden,
                    kd_alpha=args.kd_alpha, kd_temp=args.kd_temp,
                )
                (loss / args.grad_accum).backward()

            loss_accum += float(loss.detach().item()) / args.grad_accum
            ce_accum += ce_v / args.grad_accum
            kl_accum += kl_v / args.grad_accum
            tokens_since_log += args.batch * seq_len * world_size

        torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
        optimizer.step()
        raw_model.clamp_latent_weights_(args.clamp_limit)

        if is_master and (step % args.log_every == 0 or step == 1):
            dt = max(1e-3, time.time() - t_log)
            tps = tokens_since_log / dt
            t_log = time.time()
            tokens_since_log = 0
            extra = f" | ce={ce_accum:.3f} kl={kl_accum:.3f}" if teacher is not None else ""
            print(
                f"step {step:6d}/{args.max_steps} | loss={loss_accum:.4f}{extra} "
                f"| ppl={math.exp(min(20.0, ce_accum)):6.1f} | lr={lr:.2e} | {tps / 1e3:6.1f}k tok/s"
            )
            with open(metrics_path, "a", encoding="utf-8") as fm:
                fm.write(json.dumps({
                    "step": step,
                    "ts": time.time(),
                    "train_loss": round(loss_accum, 5),
                    "ce_loss": round(ce_accum, 5),
                    "kl_loss": round(kl_accum, 5),
                    "lr": lr,
                    "tok_per_sec": round(tps, 1),
                }, ensure_ascii=False) + "\n")

        do_eval = (step % args.eval_every == 0) or (step == args.max_steps) or stop_flag[0]
        if do_eval:
            ev = evaluate(raw_model, val_batcher, args.batch, args.eval_batches, device, is_sft, world_size)
            if is_master:
                prompts = EVAL_PROMPTS_SFT if is_sft else EVAL_PROMPTS_PRETRAIN
                samples = []
                raw_model.eval()
                for pr in prompts:
                    p_ids = codec.encode(pr, allow_special=True)
                    gen_ids = raw_model.generate_int(
                        p_ids, max_new_tokens=48, temperature=0.7, min_p=0.05, rep_penalty=1.8, eos_id=codec.eos_id
                    )
                    samples.append({"prompt": pr, "output": codec.decode(gen_ids, skip_special=True)})
                raw_model.train()

                print("-" * 72)
                print(
                    f"[EVAL step {step}] val_loss={ev['val_loss']:.4f} (ppl={ev['perplexity']:.2f}, acc={ev['val_acc']:.3f}) | "
                    f"INT(WebGPU): loss={ev['val_int_loss']:.4f} (ppl={ev['int_perplexity']:.2f}, acc={ev['val_int_acc']:.3f})"
                )
                for s in samples:
                    clean_p = s["prompt"].replace("\n", " ")[:60]
                    clean_o = s["output"].replace("\n", " ")[:140]
                    print(f"  » {clean_p} → {clean_o}")
                print("-" * 72)

                with open(metrics_path, "a", encoding="utf-8") as fm:
                    fm.write(json.dumps({
                        "step": step,
                        "ts": time.time(),
                        "train_loss": round(loss_accum, 5),
                        "val_loss": round(ev["val_loss"], 5),
                        "val_int_loss": round(ev["val_int_loss"], 5),
                        "perplexity": round(ev["perplexity"], 3),
                        "int_perplexity": round(ev["int_perplexity"], 3),
                        "val_acc": round(ev["val_acc"], 4),
                        "val_int_acc": round(ev["val_int_acc"], 4),
                        "lr": lr,
                        "samples": samples,
                    }, ensure_ascii=False) + "\n")

                save_checkpoint(os.path.join(args.out_dir, "last.pt"), raw_model, optimizer, step, best_val, vars(args))
                raw_model.export_binnet(os.path.join(args.out_dir, "latest.binnet"), tok_json)

                if ev["val_int_loss"] < best_val:
                    best_val = ev["val_int_loss"]
                    save_checkpoint(os.path.join(args.out_dir, "best.pt"), raw_model, optimizer, step, best_val, vars(args))
                    raw_model.export_binnet(os.path.join(args.out_dir, "best.binnet"), tok_json)
                    print(f"[Save] Новый рекорд INT val_loss={best_val:.4f} → сохранено best.binnet и best.pt")

        if stop_flag[0]:
            break

    if is_master:
        print(f"\n[Done] Обучение завершено! Готовые файлы лежат в: {os.path.abspath(args.out_dir)}")
        print("  - best.binnet    (лучшая модель для загрузки в WORK / браузер)")
        print("  - metrics.jsonl  (графики и примеры для вкладки «Монитор обучения» в WORK)")
    cleanup_ddp(world_size)


if __name__ == "__main__":
    main()
