"""
Двухфазный претрейн и дистилляция BinNet v2 в PyTorch с экспортом в .binnet.
Пример запуска:
  python distill.py --corpus ../dataset/text_corpus.txt --out model.binnet --steps 2000 --dim 256 --layers 4
  python distill.py --teacher Qwen/Qwen2.5-0.5B-Instruct --prompts prompts.txt --out qwen-bin.binnet
"""
import argparse
import os
import torch
import torch.nn.functional as F
from binnet_v2 import BinLLM


def build_byte_bpe_vocab(text: str, vocab_size: int = 16384):
    # Простой совместимый byte-level словарь для быстрого претрейна (полные merges можно взять из JS TokenizerCore)
    return {"vocabSize": vocab_size, "maxTokenLength": 32, "eosId": 0, "bosId": 1, "merges": {}}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--corpus", default="../dataset/sample.txt")
    ap.add_argument("--teacher", default="", help="Опциональная HuggingFace модель-учитель для генерации дистилляционного корпуса")
    ap.add_argument("--out", default="binnet-v2.binnet")
    ap.add_argument("--vocab", type=int, default=1024)
    ap.add_argument("--emb", type=int, default=8, help="Ширина в u32-словах (8 => 256 бит)")
    ap.add_argument("--layers", type=int, default=4)
    ap.add_argument("--seq", type=int, default=128)
    ap.add_argument("--batch", type=int, default=16)
    ap.add_argument("--steps", type=int, default=500)
    ap.add_argument("--lr", type=float, default=3e-3)
    args = ap.parse_args()

    device = "cuda" if torch.cuda.is_available() else "cpu"
    print(f"Device: {device}")

    text = open(args.corpus, "r", encoding="utf-8").read()
    if args.teacher:
        from transformers import AutoTokenizer, AutoModelForCausalLM
        print(f"Генерация дистилляционных траекторий учителем {args.teacher}...")
        t_tok = AutoTokenizer.from_pretrained(args.teacher)
        t_mod = AutoModelForCausalLM.from_pretrained(args.teacher).to(device).eval()
        # Дополняем корпус синтетическими продолжениями от учителя
        seeds = [line.strip() for line in text.splitlines() if len(line.strip()) > 20][:64]
        gen_texts = []
        with torch.no_grad():
            for s in seeds:
                inp = t_tok(s[:80], return_tensors="pt").to(device)
                out = t_mod.generate(**inp, max_new_tokens=96, do_sample=True, temperature=0.8)
                gen_texts.append(t_tok.decode(out[0], skip_special_tokens=True))
        text = text + "\n" + "\n".join(gen_texts)

    raw_bytes = list(text.encode("utf-8"))
    data = torch.tensor(raw_bytes, dtype=torch.long)
    model = BinLLM(vocab_size=args.vocab, emb_size=args.emb, layers_count=args.layers).to(device)
    opt = torch.optim.AdamW(model.parameters(), lr=args.lr, weight_decay=0.0)

    for step in range(1, args.steps + 1):
        ix = torch.randint(0, len(data) - args.seq - 1, (args.batch,))
        x = torch.stack([data[i:i + args.seq] for i in ix]).to(device)
        y = torch.stack([data[i + 1:i + 1 + args.seq] for i in ix]).to(device)

        logits = model(x)
        loss = F.cross_entropy(logits.view(-1, args.vocab), y.view(-1))
        opt.zero_grad()
        loss.backward()
        torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
        opt.step()

        if step % 50 == 0 or step == 1:
            acc = (logits.argmax(dim=-1) == y).float().mean().item()
            print(f"step {step}/{args.steps}: loss={loss.item():.4f}, acc={acc:.4f}")

    model.export_binnet(args.out, build_byte_bpe_vocab(text, args.vocab))
    print(f"Экспортировано в {args.out}")


if __name__ == "__main__":
    main()
