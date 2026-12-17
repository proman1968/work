#!/usr/bin/env bash
# Быстрая установка окружения обучения BinNet v2 на Linux-сервере с NVIDIA A100.
# Запуск: bash setup.sh
set -euo pipefail

PYTHON_BIN="${PYTHON_BIN:-python3}"
VENV_DIR="${VENV_DIR:-.venv}"

echo "=== [1/4] Проверка NVIDIA GPU ==="
nvidia-smi --query-gpu=index,name,memory.total,memory.free --format=csv

echo "=== [2/4] Создание виртуального окружения ${VENV_DIR} ==="
${PYTHON_BIN} -m venv "${VENV_DIR}"
source "${VENV_DIR}/bin/activate"
pip install --upgrade pip

echo "=== [3/4] Установка PyTorch (CUDA 12.1) + Triton + HuggingFace ==="
pip install --index-url https://download.pytorch.org/whl/cu132 torch
pip install -r requirements.txt

echo "=== [4/4] Проверка CUDA и Triton ==="
python -c "
import torch
from triton_memory import HAS_TRITON
print('PyTorch:', torch.__version__)
print('CUDA available:', torch.cuda.is_available(), '| GPUs:', torch.cuda.device_count())
for i in range(torch.cuda.device_count()):
    p = torch.cuda.get_device_properties(i)
    print(f'  GPU {i}: {p.name} ({p.total_memory / 1e9:.1f} GB)')
print('Triton MatrixMemory:', HAS_TRITON)
"
echo "Готово! Активируйте окружение командой: source ${VENV_DIR}/bin/activate"
