"""
Проверка bit-exact parity: загружает .binnet, прогоняет токены через целочисленный int_forward()
и сравнивает логиты с эталоном из Node.js WebGPU.
"""
import argparse
import json
import numpy as np
import torch
from binnet_format import load_binnet, unpack_bits_u32, unpack_i8x4_i32
from binnet_v2 import BinLLM


def load_model_from_binnet(path: str) -> BinLLM:
    arch, tok, tensors = load_binnet(path)
    m = BinLLM(
        vocab_size=arch["vocabSize"],
        emb_size=arch["embSize"],
        layers_count=arch["layersCount"],
        ffn_mult=arch.get("ffnMult", 3),
        emb_amp=arch.get("embAmp", 16),
        weight_tying=arch.get("weightTying", False),
    )

    def set_w(param, t_name):
        bits = unpack_bits_u32(tensors[t_name]).astype(np.float32)
        param.data.copy_(torch.from_numpy(np.where(bits > 0, 1.0, -1.0)))

    def set_tau(param, t_name):
        t = unpack_i8x4_i32(tensors[t_name]).astype(np.float32)
        param.data.copy_(torch.from_numpy(t))

    if arch.get("weightTying", False):
        set_w(m.emb_weight, "w_emb")
    else:
        set_w(m.emb_weight, "emb.weights")
        set_w(m.head_weight, "head.weights")
    set_tau(m.head_norm.tau, "head.norm.tau")

    for l, B in enumerate(m.layers):
        p = f"L{l}"
        set_tau(B.norm_time.tau, f"{p}.normT.tau")
        tw = unpack_bits_u32(tensors[f"{p}.shortConv.w"]).reshape(B.dim, 4).astype(np.float32)
        B.short_conv.tap_weights.data.copy_(torch.from_numpy(np.where(tw > 0, 1.0, -1.0)))
        set_w(B.proj_q.weight, f"{p}.projQ.w")
        B.proj_q.bias.data.copy_(torch.from_numpy(tensors[f"{p}.projQ.bias"].astype(np.float32)))
        set_w(B.proj_k.weight, f"{p}.projK.w")
        B.proj_k.bias.data.copy_(torch.from_numpy(tensors[f"{p}.projK.bias"].astype(np.float32)))
        set_w(B.proj_v.weight, f"{p}.projV.w")
        set_w(B.proj_d.weight, f"{p}.projDecay.w")
        B.proj_d.bias.data.copy_(torch.from_numpy(tensors[f"{p}.projDecay.bias"].astype(np.float32)))
        set_w(B.proj_out.weight, f"{p}.projOut.w")
        set_tau(B.norm_ffn.tau, f"{p}.ffn.norm.tau")
        set_w(B.ffn_up.weight, f"{p}.ffn.up.w")
        set_w(B.ffn_gate.weight, f"{p}.ffn.gate.w")
        set_w(B.ffn_down.weight, f"{p}.ffn.down.w")

    return m


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--binnet", required=True)
    ap.add_argument("--ref", required=True, help="JSON с { tokens: [...], logits: [...] } от WebGPU")
    args = ap.parse_args()

    model = load_model_from_binnet(args.binnet)
    ref = json.load(open(args.ref, "r", encoding="utf-8"))
    toks = torch.tensor([ref["tokens"]], dtype=torch.long)
    logits = model.int_forward(toks)[0, -1].tolist()
    assert logits == ref["logits"], f"Parity mismatch!\nPyTorch: {logits[:10]}\nWebGPU:  {ref['logits'][:10]}"
    print(f"BIT-EXACT PARITY PASS ({len(logits)} logits identical)")
