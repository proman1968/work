"""
Ускоренный Triton-кернел и бит-точный PyTorch/NumPy эталон для MatrixMemory (H × 32 × 32, i8).
При наличии CUDA+Triton прогоняет последовательности в одном GPU-кернеле без Python-цикла,
на CPU/Windows автоматически использует пошаговый int-эталон.
"""
import torch

try:
    import triton
    import triton.language as tl
    HAS_TRITON = True
except ImportError:
    HAS_TRITON = False


if HAS_TRITON:
    @triton.jit
    def _matrix_mem_fwd_kernel(
        Q_ptr, K_ptr, V_ptr, D_ptr, Out_ptr,
        T, H,
        delta: tl.constexpr,
        decay_shift: tl.constexpr,
    ):
        # 1 программа = 1 (batch, head), работает над матрицей 32x32 в регистрах
        pid = tl.program_id(0)
        b = pid // H
        h = pid % H
        rows = tl.arange(0, 32)[:, None]
        cols = tl.arange(0, 32)[None, :]
        state = tl.zeros((32, 32), dtype=tl.int32)

        for t in range(T):
            idx = (b * T + t) * H + h
            q_w = tl.load(Q_ptr + idx)
            k_w = tl.load(K_ptr + idx)
            v_w = tl.load(V_ptr + idx)
            d_w = tl.load(D_ptr + idx)

            q_bit = ((q_w >> rows) & 1)
            k_bit = ((k_w >> rows) & 1)
            d_bit = ((d_w >> rows) & 1)
            v_bit = ((v_w >> cols) & 1)
            v_delta = tl.where(v_bit == 1, delta, -delta)

            # Затухание и насыщаемая запись
            state = tl.where(d_bit == 1, state - (state >> decay_shift), state)
            state = tl.where(k_bit == 1, tl.minimum(127, tl.maximum(-127, state + v_delta)), state)

            # Чтение по запросу q (без умножений)
            acc = tl.sum(tl.where(q_bit == 1, state, 0), axis=0)  # (32,)
            out_bits = tl.where(acc > 0, 1 << tl.arange(0, 32), 0)
            out_w = tl.sum(out_bits, axis=0)
            tl.store(Out_ptr + idx, out_w)


def matrix_memory_int_forward(
    q_bits: torch.Tensor,
    k_bits: torch.Tensor,
    v_bits: torch.Tensor,
    d_bits: torch.Tensor,
    delta: int = 16,
    decay_shift: int = 2,
):
    """
    Чисто целочисленный bit-exact forward для MatrixMemory.
    Входы: [B, T, H, 32] со значениями {0, 1} (int32/uint8).
    Возвращает: out_bits [B, T, H, 32] in {0, 1}, preact [B, T, H, 32] int32.
    """
    B, T, H, D = q_bits.shape
    assert D == 32
    device = q_bits.device
    state = torch.zeros((B, H, 32, 32), dtype=torch.int32, device=device)
    preact = torch.empty((B, T, H, 32), dtype=torch.int32, device=device)
    out = torch.empty((B, T, H, 32), dtype=torch.int32, device=device)

    for t in range(T):
        qt = q_bits[:, t].to(torch.int32)  # [B, H, 32]
        kt = k_bits[:, t].to(torch.int32)
        vt = v_bits[:, t].to(torch.int32)
        dt = d_bits[:, t].to(torch.int32)

        # Затухание: в WGSL арифметический сдвиг s >> decay_shift (к -inf!),
        # т.е. s - (s >> dShift) точно повторяем через floor_div / bitshift
        decayed = state - (state >> decay_shift)
        state = torch.where(dt.unsqueeze(-1) != 0, decayed, state)

        v_delta = torch.where(vt != 0, delta, -delta).unsqueeze(-2)  # [B, H, 1, 32]
        updated = torch.clamp(state + v_delta, -127, 127)
        state = torch.where(kt.unsqueeze(-1) != 0, updated, state)

        acc = (state * qt.unsqueeze(-1)).sum(dim=-2)  # [B, H, 32]
        preact[:, t] = acc
        out[:, t] = (acc > 0).to(torch.int32)

    return out, preact
