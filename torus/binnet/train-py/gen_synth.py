"""
Генератор чистых русских диалогов и объяснений с помощью учителя Qwen3.8-27B (models.odant.org)
для дистилляции данными и финального SFT-дообучения BinNet v2.

Ключ API передаётся ТОЛЬКО через переменную окружения ODANT_API_KEY (в код не зашивается).
Поддерживает многопоточность (--workers) и автоматическое возобновление при перезапуске (--resume).

Пример:
  export ODANT_API_KEY="ваш_ключ"
  python gen_synth.py --out ./data_main/synth_dialogs.jsonl --count 5000 --workers 8
"""
from __future__ import annotations

import argparse
import concurrent.futures
import json
import os
import random
import threading
import time
import urllib.error
import urllib.request
from typing import List, Optional


TOPIC_SEEDS = [
    # Наука и природа
    "почему небо голубое, а закат красный",
    "как работает фотосинтез простыми словами",
    "что такое квантовая запутанность без сложных формул",
    "как устроена Солнечная система",
    "почему самолёты летают и не падают",
    "как работает человеческая память",
    "зачем людям нужен сон и что происходит во сне",
    "как образуются молнии и гром",
    "что такое ДНК и гены простыми словами",
    "почему океан солёный, а реки пресные",
    # Технологии и программирование
    "как работает интернет и DNS на простом примере",
    "в чём разница между процессором и видеокартой",
    "что такое нейронная сеть и как она учится",
    "как написать функцию сортировки на Python",
    "зачем нужны базы данных и индексы в SQL",
    "как устроен шифр и HTTPS в браузере",
    "что такое Git и зачем нужны ветки",
    "как работает сжатие файлов ZIP",
    "чем отличается оперативная память от SSD",
    "как создать простой веб-сервер на JavaScript",
    # Повседневные задачи и навыки
    "как составить план на день и ничего не забыть",
    "как быстро выучить стихотворение или текст",
    "как приготовить вкусный борщ по шагам",
    "как вести личный бюджет без сложных таблиц",
    "как написать вежливое деловое письмо клиенту",
    "как подготовиться к важному собеседованию",
    "что делать, если пролил воду на ноутбук",
    "как выбрать хороший велосипед для города",
    "как правильно заваривать зелёный чай",
    "как навести порядок в документах и файлах на компьютере",
    # Логика, объяснения, рассказы
    "короткий добрый рассказ про любопытного кота в библиотеке",
    "короткая сказка про маленького робота, который учился рисовать",
    "логическая задача про три двери и два стражника с подробным разбором",
    "математическая задача на скорость и время с пошаговым решением",
    "объяснение, почему важно проверять источники информации",
    "история изобретения книгопечатания",
    "как в древности мореплаватели находили путь по звёздам",
    "сравнение плюсов и минусов удалённой работы",
    "как объяснить ребёнку, что такое инфляция",
    "короткий диалог в книжном магазине о выборе научной фантастики",
]

STYLES = [
    ("Ответь кратко, ясно и дружелюбно на русском языке (3–6 предложений).", "короткий вопрос"),
    ("Объясни подробно, по шагам и с живым примером из жизни. Пиши грамотно по-русски.", "подробное объяснение"),
    ("Сначала сформулируй вопрос пользователя, а затем дай чёткий структурированный ответ. Без лишней воды.", "структурированный ответ"),
    ("Ответь так, чтобы понял школьник: просто, образно, но без искажения фактов.", "простое объяснение"),
]

QUESTION_PREFIXES = [
    "Расскажи, ",
    "Объясни простыми словами: ",
    "Подскажи, пожалуйста, ",
    "Помоги разобраться: ",
    "Напиши про ",
    "Привет! Можешь объяснить ",
]


def call_openai_chat(
    base_url: str,
    api_key: str,
    model: str,
    messages: List[dict],
    temperature: float = 0.8,
    max_tokens: int = 512,
    timeout: int = 90,
) -> Optional[str]:
    payload = json.dumps({
        "model": model,
        "messages": messages,
        "temperature": temperature,
        "max_tokens": max_tokens,
    }).encode("utf-8")

    headers = {"Content-Type": "application/json"}
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"

    req = urllib.request.Request(base_url, data=payload, headers=headers, method="POST")
    for attempt in range(3):
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                data = json.loads(resp.read().decode("utf-8"))
            choices = data.get("choices") or []
            if not choices:
                return None
            content = (choices[0].get("message") or {}).get("content") or ""
            # Очищаем возможные <think>...</think> блоки у reasoning-моделей
            if "</think>" in content:
                content = content.split("</think>", 1)[1]
            return content.strip()
        except (urllib.error.URLError, urllib.error.HTTPError, TimeoutError, json.JSONDecodeError) as e:
            if attempt == 2:
                print(f"[Synth] Ошибка API после 3 попыток: {e}")
                return None
            time.sleep(1.5 * (attempt + 1))
    return None


def build_prompt_pair(rng: random.Random, topics: List[str]) -> tuple[str, str]:
    topic = rng.choice(topics)
    sys_prompt, _style_name = rng.choice(STYLES)
    prefix = rng.choice(QUESTION_PREFIXES)
    user_q = f"{prefix}{topic}?" if not topic.endswith(("?", ".", "!")) else topic
    return sys_prompt, user_q


def main():
    ap = argparse.ArgumentParser(description="Генерация русских SFT-диалогов через OpenAI-совместимый API учителя")
    ap.add_argument("--base-url", default=os.environ.get("ODANT_BASE_URL", "https://models.odant.org/v1/chat/completions"))
    ap.add_argument("--model", default=os.environ.get("ODANT_MODEL", "Qwen3.8 27b"))
    ap.add_argument("--out", default="./data_main/synth_dialogs.jsonl")
    ap.add_argument("--seeds", default="", help="Опциональный txt-файл со своими темами (по 1 теме на строку)")
    ap.add_argument("--count", type=int, default=2000, help="Сколько диалогов сгенерировать всего")
    ap.add_argument("--workers", type=int, default=6, help="Параллельные запросы к серверу учителя")
    ap.add_argument("--max-tokens", type=int, default=400)
    ap.add_argument("--temp", type=float, default=0.8)
    ap.add_argument("--seed", type=int, default=42)
    args = ap.parse_args()

    api_key = os.environ.get("ODANT_API_KEY", "").strip()
    if not api_key:
        print("[Synth] ВНИМАНИЕ: переменная окружения ODANT_API_KEY пуста. Запрос пойдёт без заголовка Authorization.")

    topics = list(TOPIC_SEEDS)
    if args.seeds and os.path.exists(args.seeds):
        with open(args.seeds, "r", encoding="utf-8") as f:
            extra = [line.strip() for line in f if line.strip()]
        topics.extend(extra)
        print(f"[Synth] Загружено {len(extra)} дополнительных тем из {args.seeds}")

    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    done = 0
    if os.path.exists(args.out):
        with open(args.out, "r", encoding="utf-8") as f:
            done = sum(1 for line in f if line.strip())
        print(f"[Synth] Возобновление: уже есть {done:,} диалогов в {args.out}")

    remaining = max(0, args.count - done)
    if remaining == 0:
        print("[Synth] Целевое количество уже собрано!")
        return

    lock = threading.Lock()
    t0 = time.time()
    saved = 0
    failed = 0

    def worker(idx: int) -> Optional[dict]:
        rng = random.Random(args.seed + done + idx * 997)
        sys_prompt, user_q = build_prompt_pair(rng, topics)
        answer = call_openai_chat(
            base_url=args.base_url,
            api_key=api_key,
            model=args.model,
            messages=[
                {"role": "system", "content": sys_prompt},
                {"role": "user", "content": user_q},
            ],
            temperature=args.temp,
            max_tokens=args.max_tokens,
        )
        if not answer or len(answer) < 30:
            return None
        return {
            "messages": [
                {"role": "user", "content": user_q},
                {"role": "assistant", "content": answer},
            ]
        }

    with open(args.out, "a", encoding="utf-8") as f_out:
        with concurrent.futures.ThreadPoolExecutor(max_workers=args.workers) as pool:
            futs = [pool.submit(worker, i) for i in range(remaining)]
            for fut in concurrent.futures.as_completed(futs):
                res = fut.result()
                with lock:
                    if res is None:
                        failed += 1
                    else:
                        f_out.write(json.dumps(res, ensure_ascii=False) + "\n")
                        f_out.flush()
                        saved += 1
                    if (saved + failed) % 25 == 0 or (saved + failed) == remaining:
                        dt = max(0.1, time.time() - t0)
                        print(
                            f"[Synth] {done + saved:,}/{args.count:,} готово "
                            f"(+{saved}, ошибок={failed}) | {saved / dt:.2f} диалогов/с"
                        )

    print(f"[Synth] Завершено! Всего в {args.out}: {done + saved:,} диалогов.")


if __name__ == "__main__":
    main()
