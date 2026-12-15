"""
Упаковка/распаковка единого бинарного формата .binnet (v2) на Python/NumPy.
Полная бинарная совместимость с src/core/binnet-format.js.
"""
import json
import struct
import numpy as np

MAGIC = 0x4E4E4942  # "BINN" LE
VERSION = 2


def align16(n: int) -> int:
    return ((n + 15) // 16) * 16


def pack_bits_u32(bits_01: np.ndarray) -> np.ndarray:
    """
    Упаковывает последнюю ось бит {0, 1} (кратную 32) в uint32 (LSB = bit 0).
    bits_01: shape (..., K*32), значения 0 или 1.
    Возвращает uint32 shape (..., K).
    """
    assert bits_01.shape[-1] % 32 == 0
    orig_shape = bits_01.shape[:-1]
    k = bits_01.shape[-1] // 32
    b = bits_01.reshape(*orig_shape, k, 32).astype(np.uint32)
    shifts = np.arange(32, dtype=np.uint32)
    packed = np.bitwise_or.reduce(b << shifts, axis=-1)
    return np.ascontiguousarray(packed, dtype=np.uint32)


def unpack_bits_u32(packed: np.ndarray) -> np.ndarray:
    """Распаковывает uint32 (..., K) -> uint8 (..., K*32) со значениями {0, 1}."""
    shifts = np.arange(32, dtype=np.uint32)
    bits = ((packed[..., None] >> shifts) & 1).astype(np.uint8)
    return bits.reshape(*packed.shape[:-1], packed.shape[-1] * 32)


def pack_i8x4_i32(arr_i8: np.ndarray) -> np.ndarray:
    """Упаковывает int8 (..., D) кратный 4 в int32 (..., D//4) little-endian."""
    assert arr_i8.shape[-1] % 4 == 0
    u8 = arr_i8.astype(np.int8).view(np.uint8).reshape(-1, 4).astype(np.uint32)
    packed = u8[:, 0] | (u8[:, 1] << 8) | (u8[:, 2] << 16) | (u8[:, 3] << 24)
    return np.ascontiguousarray(packed.view(np.int32))


def unpack_i8x4_i32(packed_i32: np.ndarray) -> np.ndarray:
    """Распаковывает int32 -> int8 длины *4."""
    u32 = packed_i32.astype(np.int32).view(np.uint32).reshape(-1)
    out = np.stack([
        (u32 >> 0) & 0xFF,
        (u32 >> 8) & 0xFF,
        (u32 >> 16) & 0xFF,
        (u32 >> 24) & 0xFF,
    ], axis=-1).astype(np.uint8).view(np.int8)
    return out.reshape(-1)


def save_binnet(path: str, arch: dict, tokenizer: dict, tensors: list[tuple[str, np.ndarray]]):
    entries = []
    offset = 0
    raw_arrays = []
    for name, arr in tensors:
        if arr.dtype == np.int32:
            dtype = "i32"
            c_arr = np.ascontiguousarray(arr, dtype="<i4")
        else:
            dtype = "u32"
            c_arr = np.ascontiguousarray(arr, dtype="<u4")
        byte_len = c_arr.nbytes
        entries.append({
            "name": name,
            "dtype": dtype,
            "length": int(c_arr.size),
            "offset": offset,
            "byteLength": int(byte_len),
        })
        offset += align16(byte_len)
        raw_arrays.append((c_arr, byte_len))

    header_json = json.dumps({"arch": arch, "tokenizer": tokenizer, "tensors": entries}, ensure_ascii=False).encode("utf-8")
    header_len = align16(len(header_json))
    pad_header = header_json + b" " * (header_len - len(header_json))

    with open(path, "wb") as f:
        f.write(struct.pack("<IIII", MAGIC, VERSION, header_len, 0))
        f.write(pad_header)
        for c_arr, byte_len in raw_arrays:
            f.write(c_arr.tobytes())
            pad = align16(byte_len) - byte_len
            if pad:
                f.write(b"\x00" * pad)


def load_binnet(path: str):
    with open(path, "rb") as f:
        data = f.read()
    magic, version, header_len, _ = struct.unpack("<IIII", data[:16])
    if magic != MAGIC or version != VERSION:
        raise ValueError(f"Неверный формат .binnet: magic={magic:#x}, version={version}")
    header = json.loads(data[16:16 + header_len].decode("utf-8").strip())
    blob_base = 16 + header_len
    tensors = {}
    for meta in header["tensors"]:
        s = blob_base + meta["offset"]
        e = s + meta["byteLength"]
        dt = np.dtype("<i4") if meta["dtype"] == "i32" else np.dtype("<u4")
        tensors[meta["name"]] = np.frombuffer(data[s:e], dtype=dt).copy()
    return header["arch"], header["tokenizer"], tensors
