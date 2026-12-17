"""
PyTorch-реализация BinNet v2 с бит-точным целочисленным int_forward(),
ускоренным Triton MatrixMemory и STE-обучением под 2× A100.
"""
import math
from typing import Dict, List, Optional

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F
from torch.utils.checkpoint import checkpoint as grad_checkpoint

from binnet_format import pack_bits_u32, pack_i8x4_i32, save_binnet
from triton_memory import matrix_memory_int_forward, matrix_memory_ste


PRESETS: Dict[str, dict] = {
    "tiny-4m": dict(vocab_size=4096, emb_size=8, layers_count=4, ffn_mult=3, seq_len=256),
    "poc-29m": dict(vocab_size=16384, emb_size=16, layers_count=8, ffn_mult=3, seq_len=512),
    "main-130m": dict(vocab_size=32768, emb_size=32, layers_count=12, ffn_mult=3, seq_len=1024),
}


class _BinStepFn(torch.autograd.Function):
    @staticmethod
    def forward(ctx, x_float, scale):
        ctx.save_for_backward(x_float)
        ctx.scale = scale
        return (x_float > 0).to(x_float.dtype)

    @staticmethod
    def backward(ctx, grad_output):
        (x_float,) = ctx.saved_tensors
        mask = (x_float.abs() <= ctx.scale).to(grad_output.dtype)
        return grad_output * mask, None


def bin_ste(x, scale=2.0):
    return _BinStepFn.apply(x, scale)


def sign_ste(w):
    """w_bin in {-1, +1}: w >= 0 -> +1, иначе -1, с STE."""
    w_bin = torch.where(w >= 0, torch.ones_like(w), -torch.ones_like(w))
    return w + (w_bin - w).detach()


def trunc_div(a: torch.Tensor, b: int) -> torch.Tensor:
    """Целочисленное деление к нулю (как i32 / D в WGSL)."""
    return torch.trunc(a.to(torch.float64) / b).to(torch.int32)


class PreNormBit(nn.Module):
    def __init__(self, dim: int, tau_base: int = 16, tau_shift: int = 6):
        super().__init__()
        self.dim = dim
        self.tau_base = tau_base
        self.tau_shift = tau_shift
        self.tau = nn.Parameter(torch.zeros(dim))

    @torch.no_grad()
    def int_forward(self, residual: torch.Tensor) -> torch.Tensor:
        """Целочисленный bit-exact срез (совпадает с PreNormBit.wgsl до бита)."""
        r = residual.to(torch.int32)
        tau_i8 = torch.clamp(torch.round(self.tau), -127, 127).to(torch.int32)
        mean = trunc_div(r.sum(dim=-1, keepdim=True), self.dim)
        mad = torch.clamp(trunc_div((r - mean).abs().sum(dim=-1, keepdim=True), self.dim), min=1)
        thr = mean + (((self.tau_base + tau_i8) * mad) >> self.tau_shift)
        return (r > thr).to(torch.int32)

    def forward(self, r: torch.Tensor) -> torch.Tensor:
        # Считаем статистики в fp32 для устойчивости при bf16 autocast
        rf = r.float()
        mean = rf.mean(dim=-1, keepdim=True)
        mad = torch.clamp((rf - mean).abs().mean(dim=-1, keepdim=True), min=1.0)
        tau_f = self.tau.float()
        tau_q = torch.clamp(torch.round(tau_f), -127.0, 127.0)
        tau_eff = tau_f + (tau_q - tau_f).detach()
        thr = mean + ((self.tau_base + tau_eff) * mad) / float(1 << self.tau_shift)
        normed = (rf - thr) / mad
        return bin_ste(normed, 2.0).to(r.dtype)


class BinLinear(nn.Module):
    def __init__(
        self,
        in_dim: int,
        out_dim: int,
        mode: str = "bits",
        out_shift: int = 0,
        use_bias: bool = False,
        bias_init: float = 0.0,
    ):
        super().__init__()
        self.in_dim = in_dim
        self.out_dim = out_dim
        self.mode = mode
        self.out_shift = out_shift
        self.weight = nn.Parameter(torch.randn(out_dim, in_dim) * 0.1)
        self.use_bias = use_bias
        if use_bias:
            self.bias = nn.Parameter(torch.full((out_dim,), float(round(bias_init * math.sqrt(in_dim)))))
        else:
            self.register_parameter("bias", None)

    @torch.no_grad()
    def int_forward(self, x_bits: torch.Tensor) -> torch.Tensor:
        w_sign = torch.where(self.weight >= 0, 1, -1).to(torch.int32)
        votes = F.linear(x_bits.float(), w_sign.float()).round().to(torch.int32)
        if self.use_bias:
            votes = votes + torch.round(self.bias).to(torch.int32)
        if self.mode == "bits":
            return (votes > 0).to(torch.int32)
        if self.mode == "residual":
            return votes >> self.out_shift
        return votes

    def forward(self, x_bits: torch.Tensor) -> torch.Tensor:
        w_sign = sign_ste(self.weight).to(x_bits.dtype)
        votes = F.linear(x_bits, w_sign)
        if self.use_bias:
            b_q = torch.round(self.bias)
            b_eff = self.bias + (b_q - self.bias).detach()
            votes = votes + b_eff.to(votes.dtype)
        if self.mode == "bits":
            return bin_ste(votes.float() / math.sqrt(self.in_dim), 2.0).to(x_bits.dtype)
        if self.mode == "residual":
            return votes / float(1 << self.out_shift)
        return votes


class ShortConv4(nn.Module):
    def __init__(self, dim: int):
        super().__init__()
        self.dim = dim
        # Начальная инициализация (+1, +1, -1, -1), как 0x33333333
        init_w = torch.tensor([1.0, 1.0, -1.0, -1.0]).repeat(dim, 1)
        self.tap_weights = nn.Parameter(init_w)

    @torch.no_grad()
    def int_forward(self, x_seq: torch.Tensor) -> torch.Tensor:
        B, T, D = x_seq.shape
        w_sign = torch.where(self.tap_weights >= 0, 1, -1).to(torch.int32)  # [D, 4]
        out = torch.empty_like(x_seq, dtype=torch.int32)
        h = torch.zeros((B, D, 4), dtype=torch.int32, device=x_seq.device)
        for t in range(T):
            h_new = torch.cat([x_seq[:, t : t + 1, :].transpose(1, 2), h[:, :, :3]], dim=-1)
            s = (h_new * w_sign.unsqueeze(0)).sum(dim=-1)
            out[:, t, :] = (s > 0).to(torch.int32)
            h = h_new
        return out

    def forward(self, x_seq: torch.Tensor) -> torch.Tensor:
        B, T, D = x_seq.shape
        w_s = sign_ste(self.tap_weights).to(x_seq.dtype)  # [D, 4]
        pad = torch.zeros((B, 3, D), dtype=x_seq.dtype, device=x_seq.device)
        xp = torch.cat([pad, x_seq], dim=1)  # [B, T+3, D]
        s = (
            xp[:, 3:, :] * w_s[:, 0]
            + xp[:, 2:-1, :] * w_s[:, 1]
            + xp[:, 1:-2, :] * w_s[:, 2]
            + xp[:, :-3, :] * w_s[:, 3]
        )
        return bin_ste(s.float() * 0.5, 2.0).to(x_seq.dtype)


class BinBlock(nn.Module):
    def __init__(
        self,
        dim: int,
        ffn_mult: int = 3,
        mem_delta: int = 16,
        mem_decay_shift: int = 2,
        tau_base: int = 16,
        tau_shift: int = 6,
    ):
        super().__init__()
        self.dim = dim
        self.num_heads = dim // 32
        self.mem_delta = mem_delta
        self.mem_decay_shift = mem_decay_shift

        time_shift = max(0, round(math.log2(max(1.0, math.sqrt(dim * 0.25) / 12.0))))
        ffn_dim = dim * ffn_mult
        ffn_shift = max(0, round(math.log2(max(1.0, math.sqrt(ffn_dim * 0.25) / 12.0))))

        self.norm_time = PreNormBit(dim, tau_base, tau_shift)
        self.short_conv = ShortConv4(dim)
        self.proj_q = BinLinear(dim, dim, "bits", use_bias=True, bias_init=-0.65)
        self.proj_k = BinLinear(dim, dim, "bits", use_bias=True, bias_init=-0.65)
        self.proj_v = BinLinear(dim, dim, "bits", use_bias=False)
        self.proj_d = BinLinear(dim, dim, "bits", use_bias=True, bias_init=-1.2)
        self.proj_out = BinLinear(dim, dim, "residual", out_shift=time_shift)

        self.norm_ffn = PreNormBit(dim, tau_base, tau_shift)
        self.ffn_up = BinLinear(dim, ffn_dim, "bits")
        self.ffn_gate = BinLinear(dim, ffn_dim, "bits")
        self.ffn_down = BinLinear(ffn_dim, dim, "residual", out_shift=ffn_shift)

    @torch.no_grad()
    def int_forward(self, residual: torch.Tensor) -> torch.Tensor:
        B, T, D = residual.shape
        H = self.num_heads
        x = self.norm_time.int_forward(residual)
        xc = self.short_conv.int_forward(x)
        q = self.proj_q.int_forward(xc).view(B, T, H, 32)
        k = self.proj_k.int_forward(xc).view(B, T, H, 32)
        v = self.proj_v.int_forward(xc).view(B, T, H, 32)
        d = self.proj_d.int_forward(xc).view(B, T, H, 32)
        mem_out, _ = matrix_memory_int_forward(q, k, v, d, self.mem_delta, self.mem_decay_shift)
        residual = torch.clamp(residual + self.proj_out.int_forward(mem_out.view(B, T, D)), -32768, 32767)

        xf = self.norm_ffn.int_forward(residual)
        h = self.ffn_up.int_forward(xf) & self.ffn_gate.int_forward(xf)
        residual = torch.clamp(residual + self.ffn_down.int_forward(h), -32768, 32767)
        return residual

    def forward(self, residual: torch.Tensor) -> torch.Tensor:
        B, T, D = residual.shape
        H = self.num_heads
        x = self.norm_time(residual)
        xc = self.short_conv(x)
        q = self.proj_q(xc).view(B, T, H, 32)
        k = self.proj_k(xc).view(B, T, H, 32)
        v = self.proj_v(xc).view(B, T, H, 32)
        d = self.proj_d(xc).view(B, T, H, 32)

        mem_out = matrix_memory_ste(q, k, v, d, self.mem_delta, self.mem_decay_shift).view(B, T, D)
        residual = torch.clamp(residual + self.proj_out(mem_out), -32768.0, 32767.0)

        xf = self.norm_ffn(residual)
        h = self.ffn_up(xf) * self.ffn_gate(xf)
        residual = torch.clamp(residual + self.ffn_down(h), -32768.0, 32767.0)
        return residual


class BinLLM(nn.Module):
    def __init__(
        self,
        vocab_size: int = 16384,
        emb_size: int = 16,
        layers_count: int = 8,
        ffn_mult: int = 3,
        emb_amp: int = 16,
        weight_tying: bool = False,
        grad_checkpointing: bool = False,
    ):
        super().__init__()
        self.vocab_size = vocab_size
        self.emb_size = emb_size
        self.dim = emb_size * 32
        self.layers_count = layers_count
        self.ffn_mult = ffn_mult
        self.emb_amp = emb_amp
        self.weight_tying = weight_tying
        self.grad_checkpointing = grad_checkpointing

        self.emb_weight = nn.Parameter(torch.randn(vocab_size, self.dim) * 0.1)
        if weight_tying:
            self.head_weight = self.emb_weight
        else:
            self.head_weight = nn.Parameter(torch.randn(vocab_size, self.dim) * 0.1)

        self.layers = nn.ModuleList([BinBlock(self.dim, ffn_mult=ffn_mult) for _ in range(layers_count)])
        self.head_norm = PreNormBit(self.dim)
        self.temp = math.sqrt(self.dim * 0.5)

    def binary_param_count(self) -> int:
        total = self.emb_weight.numel()
        if not self.weight_tying:
            total += self.head_weight.numel()
        for layer in self.layers:
            total += layer.short_conv.tap_weights.numel()
            for mod in (
                layer.proj_q, layer.proj_k, layer.proj_v, layer.proj_d, layer.proj_out,
                layer.ffn_up, layer.ffn_gate, layer.ffn_down,
            ):
                total += mod.weight.numel()
        return int(total)

    @torch.no_grad()
    def clamp_latent_weights_(self, limit: float = 1.5) -> None:
        """
        Ограничивает латентные fp32 мастер-веса в [-limit, limit] (стандарт BinaryConnect/BitNet STE),
        чтобы веса не улетали слишком далеко от нуля и сохраняли пластичность.
        """
        self.emb_weight.clamp_(-limit, limit)
        if not self.weight_tying:
            self.head_weight.clamp_(-limit, limit)
        self.head_norm.tau.clamp_(-127.0, 127.0)
        for layer in self.layers:
            layer.norm_time.tau.clamp_(-127.0, 127.0)
            layer.norm_ffn.tau.clamp_(-127.0, 127.0)
            layer.short_conv.tap_weights.clamp_(-limit, limit)
            for mod in (
                layer.proj_q, layer.proj_k, layer.proj_v, layer.proj_d, layer.proj_out,
                layer.ffn_up, layer.ffn_gate, layer.ffn_down,
            ):
                mod.weight.clamp_(-limit, limit)
                if mod.bias is not None:
                    mod.bias.clamp_(-128.0, 128.0)

    @torch.no_grad()
    def int_forward(self, tokens: torch.Tensor) -> torch.Tensor:
        """
        Чисто целочисленный forward (побитово совпадает с WebGPU).
        tokens: [B, T] int64 -> logits [B, T, V] int32
        """
        e_sign = torch.where(self.emb_weight >= 0, self.emb_amp, -self.emb_amp).to(torch.int32)
        residual = e_sign[tokens]
        for layer in self.layers:
            residual = layer.int_forward(residual)
        xf = self.head_norm.int_forward(residual)
        h_sign = torch.where(self.head_weight >= 0, 1, -1).to(torch.int32)
        return F.linear(xf.float(), h_sign.float()).round().to(torch.int32)

    def forward(self, tokens: torch.Tensor) -> torch.Tensor:
        e_sign = sign_ste(self.emb_weight) * self.emb_amp
        residual = e_sign[tokens]
        for layer in self.layers:
            if self.grad_checkpointing and self.training:
                residual = grad_checkpoint(layer, residual, use_reentrant=False)
            else:
                residual = layer(residual)
        xf = self.head_norm(residual)
        h_sign = sign_ste(self.head_weight).to(xf.dtype)
        return F.linear(xf, h_sign).float() / self.temp

    @torch.no_grad()
    def generate_int(
        self,
        prompt_ids: List[int],
        max_new_tokens: int = 64,
        temperature: float = 0.7,
        min_p: float = 0.05,
        rep_penalty: float = 1.8,
        eos_id: Optional[int] = 0,
    ) -> List[int]:
        """
        Генерация по точному целочисленному int_forward() — показывает именно то,
        что выдаст браузерный WebGPU движок после экспорта в .binnet.
        """
        device = self.emb_weight.device
        seq = list(prompt_ids)
        generated: List[int] = []
        for _ in range(max_new_tokens):
            inp = torch.tensor([seq], dtype=torch.long, device=device)
            logits = self.int_forward(inp)[0, -1].float() / self.temp
            if rep_penalty > 0 and seq:
                recent = set(seq[-64:])
                for r in recent:
                    if 0 <= r < logits.shape[0]:
                        logits[r] -= rep_penalty
            if temperature <= 0.0:
                nxt = int(torch.argmax(logits).item())
            else:
                probs = torch.softmax(logits / temperature, dim=-1)
                if min_p > 0.0:
                    p_max = probs.max()
                    probs = torch.where(probs >= p_max * min_p, probs, torch.zeros_like(probs))
                    probs = probs / probs.sum().clamp(min=1e-9)
                nxt = int(torch.multinomial(probs, 1).item())
            if eos_id is not None and nxt == eos_id:
                break
            seq.append(nxt)
            generated.append(nxt)
        return generated

    def export_binnet(self, path: str, tokenizer_json: dict):
        tensors = []

        def pack_w(name, param):
            bits = (param.detach().cpu().numpy() >= 0).astype(np.uint8)
            tensors.append((name, pack_bits_u32(bits)))

        def pack_tau(name, param):
            t_i8 = np.clip(np.round(param.detach().cpu().numpy()), -127, 127).astype(np.int8)
            tensors.append((name, pack_i8x4_i32(t_i8)))

        def pack_bias(name, param):
            tensors.append((name, np.round(param.detach().cpu().numpy()).astype(np.int32)))

        if self.weight_tying:
            pack_w("w_emb", self.emb_weight)
        else:
            pack_w("emb.weights", self.emb_weight)
            pack_w("head.weights", self.head_weight)
        pack_tau("head.norm.tau", self.head_norm.tau)

        for l, B in enumerate(self.layers):
            p = f"L{l}"
            pack_tau(f"{p}.normT.tau", B.norm_time.tau)
            tw_bits = (B.short_conv.tap_weights.detach().cpu().numpy() >= 0).astype(np.uint8).reshape(-1)
            tensors.append((f"{p}.shortConv.w", pack_bits_u32(tw_bits)))
            pack_w(f"{p}.projQ.w", B.proj_q.weight)
            pack_bias(f"{p}.projQ.bias", B.proj_q.bias)
            pack_w(f"{p}.projK.w", B.proj_k.weight)
            pack_bias(f"{p}.projK.bias", B.proj_k.bias)
            pack_w(f"{p}.projV.w", B.proj_v.weight)
            pack_w(f"{p}.projDecay.w", B.proj_d.weight)
            pack_bias(f"{p}.projDecay.bias", B.proj_d.bias)
            pack_w(f"{p}.projOut.w", B.proj_out.weight)
            pack_tau(f"{p}.ffn.norm.tau", B.norm_ffn.tau)
            pack_w(f"{p}.ffn.up.w", B.ffn_up.weight)
            pack_w(f"{p}.ffn.gate.w", B.ffn_gate.weight)
            pack_w(f"{p}.ffn.down.w", B.ffn_down.weight)

        arch = {
            "vocabSize": self.vocab_size,
            "embSize": self.emb_size,
            "dim": self.dim,
            "layersCount": self.layers_count,
            "expansionFactor": 1,
            "ffnMult": self.ffn_mult,
            "useFfn": True,
            "weightTying": self.weight_tying,
            "embAmp": self.emb_amp,
            "tauBase": 16,
            "tauShift": 6,
            "memDelta": 16,
            "memDecayShift": 2,
            "timeOutShift": self.layers[0].proj_out.out_shift if self.layers_count else 0,
            "ffnOutShift": self.layers[0].ffn_down.out_shift if self.layers_count else 0,
        }
        save_binnet(path, arch, tokenizer_json, tensors)
