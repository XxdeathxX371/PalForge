#!/usr/bin/env python3
"""
PalForge Save Bridge for Palworld 1.1 (.sav <-> WorldSaveState JSON).
Supports system `palworld-save-tools` or bundled `python/vendor/palworld_save_tools`.
"""
import argparse
import contextlib
import copy
import glob
import json
import os
import re
import sys
import time
import traceback
import uuid
from typing import Any, Dict, List, Optional, Tuple

_CJK_RE = re.compile(r"[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]")

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
VENDOR_DIR = os.path.join(SCRIPT_DIR, "vendor")
if not getattr(sys, "frozen", False) and os.path.isdir(VENDOR_DIR) and VENDOR_DIR not in sys.path:
    sys.path.append(VENDOR_DIR)

ZERO_GUID = "00000000-0000-0000-0000-000000000000"


class SaveFormatError(Exception):
    def __init__(self, code: str, message: str, details: Optional[Dict[str, Any]] = None):
        super().__init__(message)
        self.code = code
        self.details = details or {}


class _NativeLibOoz:
    """Thin ctypes wrapper around compiled python/native/libpalooz.so (GPLv3 libooz)."""

    SAFE_SPACE_PADDING = 128
    KRAKEN = 8
    LEVEL_NORMAL = 4

    def __init__(self, so_path: str):
        import ctypes

        self._ctypes = ctypes
        lib = ctypes.CDLL(so_path)
        lib.Ooz_Decompress.argtypes = [
            ctypes.c_char_p,
            ctypes.c_int,
            ctypes.c_char_p,
            ctypes.c_size_t,
            ctypes.c_int,
            ctypes.c_int,
            ctypes.c_int,
            ctypes.c_char_p,
            ctypes.c_size_t,
            ctypes.c_void_p,
            ctypes.c_void_p,
            ctypes.c_void_p,
            ctypes.c_size_t,
            ctypes.c_int,
        ]
        lib.Ooz_Decompress.restype = ctypes.c_int
        lib.Ooz_Compress.argtypes = [
            ctypes.c_int,
            ctypes.c_char_p,
            ctypes.c_int,
            ctypes.c_char_p,
            ctypes.c_size_t,
            ctypes.c_int,
        ]
        lib.Ooz_Compress.restype = ctypes.c_int
        self._lib = lib

    def decompress(self, payload: bytes, uncompressed_len: int) -> bytes:
        out = self._ctypes.create_string_buffer(uncompressed_len + self.SAFE_SPACE_PADDING)
        rc = self._lib.Ooz_Decompress(
            payload,
            len(payload),
            out,
            uncompressed_len,
            0,
            0,
            0,
            None,
            0,
            None,
            None,
            None,
            0,
            0,
        )
        if rc != uncompressed_len:
            raise RuntimeError(f"Ooz_Decompress failed (expected {uncompressed_len} bytes, got {rc})")
        return out.raw[:uncompressed_len]

    def compress(self, compressor: int, level: int, data: bytes, uncompressed_len: int) -> bytes:
        # Allocate generous scratch buffer matching libooz worst-case expansion
        dst_cap = uncompressed_len + (uncompressed_len // 16) + 65536
        dst = self._ctypes.create_string_buffer(dst_cap)
        clen = self._lib.Ooz_Compress(compressor, data, uncompressed_len, dst, dst_cap, level)
        if clen <= 0:
            raise RuntimeError(f"Ooz_Compress failed (code {clen})")
        return dst.raw[:clen]


_CACHED_OODLE: Tuple[Any, Optional[str]] = (None, None)
_OODLE_PROBED = False
_SAV_MAGIC_REGISTRY: Dict[int, bytes] = {}


def _import_oodle_module() -> Tuple[Any, Optional[str]]:
    """Load ooz, palooz, or bundled python/native/libpalooz.so via ctypes."""
    global _CACHED_OODLE, _OODLE_PROBED
    if _OODLE_PROBED:
        return _CACHED_OODLE
    _OODLE_PROBED = True
    for mod_name in ("ooz", "palooz"):
        try:
            mod = __import__(mod_name)
            if callable(getattr(mod, "decompress", None)):
                _CACHED_OODLE = (mod, mod_name)
                return _CACHED_OODLE
        except Exception:
            continue
    so_candidates = [
        os.path.join(SCRIPT_DIR, "native", "libpalooz.so"),
        os.path.join(SCRIPT_DIR, "libpalooz.so"),
    ]
    for so_path in so_candidates:
        if os.path.isfile(so_path):
            try:
                _CACHED_OODLE = (_NativeLibOoz(so_path), "libpalooz")
                return _CACHED_OODLE
            except Exception:
                continue
    _CACHED_OODLE = (None, None)
    return _CACHED_OODLE


def _inspect_sav_header(raw_bytes: bytes, file_name: str = "Level.sav") -> Dict[str, Any]:
    size = len(raw_bytes)
    if size < 12:
        raise SaveFormatError(
            "CORRUPT_HEADER",
            f"{file_name} is too small ({size} bytes) to be a valid Palworld .sav file.",
            {"fileName": file_name, "fileBytes": size},
        )
    uncompressed_len = int.from_bytes(raw_bytes[0:4], byteorder="little")
    compressed_len = int.from_bytes(raw_bytes[4:8], byteorder="little")
    magic = raw_bytes[8:11]
    save_type = raw_bytes[11]
    data_offset = 12
    is_chunked = False
    if magic == b"CNK":
        if size < 24:
            raise SaveFormatError(
                "CORRUPT_HEADER",
                f"{file_name} has a truncated CNK header ({size} bytes).",
                {"fileName": file_name, "magic": "CNK", "isChunked": True, "fileBytes": size},
            )
        is_chunked = True
        uncompressed_len = int.from_bytes(raw_bytes[12:16], byteorder="little")
        compressed_len = int.from_bytes(raw_bytes[16:20], byteorder="little")
        magic = raw_bytes[20:23]
        save_type = raw_bytes[23]
        data_offset = 24
    magic_str = magic.decode("ascii", errors="replace")
    return {
        "fileName": file_name,
        "magicBytes": magic,
        "magic": magic_str,
        "saveType": save_type,
        "saveTypeHex": f"0x{save_type:02X}",
        "uncompressedBytes": uncompressed_len,
        "compressedBytes": compressed_len,
        "fileBytes": size,
        "dataOffset": data_offset,
        "isChunked": is_chunked,
    }


def check_dependencies() -> Dict[str, Any]:
    py_ver = f"{sys.version_info.major}.{sys.version_info.minor}.{sys.version_info.micro}"
    oodle_mod, oodle_provider = _import_oodle_module()
    oodle_available = oodle_mod is not None
    try:
        import palworld_save_tools  # noqa: F401
        from palworld_save_tools.gvas import GvasFile  # noqa: F401
        from palworld_save_tools.palsav import decompress_sav_to_gvas, compress_gvas_to_sav  # noqa: F401

        supported = ["PlZ", "0x30", "JSON"]
        if oodle_available:
            supported.insert(0, "PlM")

        return {
            "ok": True,
            "pythonVersion": py_ver,
            "saveToolsAvailable": True,
            "oodleAvailable": oodle_available,
            "oodleProvider": oodle_provider,
            "supportedFormats": supported,
            "installHint": None if oodle_available else "Build palooz (PalworldSaveTools) on a local host to open PlM Oodle saves directly, or convert PlM to PlZ zlib.",
        }
    except Exception as exc:
        return {
            "ok": True,
            "pythonVersion": py_ver,
            "saveToolsAvailable": False,
            "oodleAvailable": oodle_available,
            "oodleProvider": oodle_provider,
            "supportedFormats": ["JSON"],
            "error": str(exc),
            "installHint": "pip install palworld-save-tools",
        }


WORK_SUITABILITY_TO_APP = {
    "EPalWorkSuitability::EmitFlame": "Kindling",
    "EPalWorkSuitability::Watering": "Watering",
    "EPalWorkSuitability::Seeding": "Planting",
    "EPalWorkSuitability::GenerateElectricity": "Generating Electricity",
    "EPalWorkSuitability::Handcraft": "Handiwork",
    "EPalWorkSuitability::Collection": "Gathering",
    "EPalWorkSuitability::Deforest": "Lumbering",
    "EPalWorkSuitability::Mining": "Mining",
    "EPalWorkSuitability::OilExtraction": "Oil",
    "EPalWorkSuitability::ProductMedicine": "Medicine",
    "EPalWorkSuitability::Cool": "Cooling",
    "EPalWorkSuitability::Transport": "Transporting",
    "EPalWorkSuitability::MonsterFarm": "Farming",
}
APP_TO_WORK_SUITABILITY = {v: k for k, v in WORK_SUITABILITY_TO_APP.items()}

STATUS_NAME_HP = "最大HP"
STATUS_NAME_SP = "最大SP"
STATUS_NAME_ATK = "攻撃力"
STATUS_NAME_WEIGHT = "所持重量"
STATUS_NAME_WORK = "作業速度"


def _val(prop: Any, default: Any = None) -> Any:
    if prop is None:
        return default
    if isinstance(prop, dict) and "value" in prop:
        v = prop["value"]
        if isinstance(v, dict) and "value" in v and len(v) <= 3:
            return v["value"]
        return v
    return prop


def _get_array_values(prop: Any) -> List[Any]:
    if prop is None:
        return []
    if isinstance(prop, list):
        return prop
    if isinstance(prop, dict):
        v = prop.get("value")
        if isinstance(v, list):
            return v
        if isinstance(v, dict) and isinstance(v.get("values"), list):
            return v["values"]
        if isinstance(prop.get("values"), list):
            return prop["values"]
    return []


def _set_struct_array_values(prop: Any, new_values: List[Any]) -> None:
    if not isinstance(prop, dict):
        return
    v = prop.get("value")
    if isinstance(v, dict):
        v["values"] = new_values
    else:
        prop["value"] = new_values


def _uuid_str(u: Any) -> str:
    if u is None:
        return ""
    if isinstance(u, dict) and "value" in u:
        u = u["value"]
    if isinstance(u, dict) and "InstanceId" in u:
        return _uuid_str(u["InstanceId"])
    if isinstance(u, dict) and "ID" in u:
        return _uuid_str(u["ID"])
    s = str(u).strip().lower()
    return s


def _to_guid(val: str):
    from palworld_save_tools.archive import UUID

    try:
        return UUID.from_str(str(uuid.UUID(val)))
    except Exception:
        return UUID.from_str(ZERO_GUID)


def _normalize_uid(raw_uid: Any) -> str:
    s = str(raw_uid or "").strip()
    try:
        return str(uuid.UUID(s)).lower()
    except Exception:
        # Deterministic UUIDv5 from arbitrary app uid (e.g. pal-123-abc)
        return str(uuid.uuid5(uuid.NAMESPACE_DNS, s or str(uuid.uuid4()))).lower()


_ESSENTIAL_CUSTOM_PROPERTIES = {
    ".worldSaveData.CharacterSaveParameterMap.Value.RawData",
    ".worldSaveData.CharacterContainerSaveData.Value.Slots.Slots.RawData",
    ".worldSaveData.ItemContainerSaveData.Value.RawData",
    ".worldSaveData.BaseCampSaveData.Value.RawData",
    ".worldSaveData.BaseCampSaveData.Value.WorkerDirector.RawData",
}


def _make_safe_custom_codec(prop_path: str, orig_decode: Any, orig_encode: Any):
    def safe_decode(reader: Any, type_name: str, size: int, path: str):
        pos = reader.data.tell()
        try:
            return orig_decode(reader, type_name, size, path)
        except Exception as exc:
            reader.data.seek(pos)
            fallback = reader.property(type_name, size, path, nested_caller_path=path)
            if isinstance(fallback, dict):
                fallback["__raw_fallback"] = True
                fallback["__raw_fallback_reason"] = f"{prop_path}: {exc}"
            return fallback

    def safe_encode(writer: Any, property_type: str, properties: Dict[str, Any]):
        if isinstance(properties, dict) and properties.get("__raw_fallback"):
            clean = {k: v for k, v in properties.items() if k not in ("custom_type", "__raw_fallback", "__raw_fallback_reason")}
            return writer.property_inner(property_type, clean)
        return orig_encode(writer, property_type, properties)

    return (safe_decode, safe_encode)


def _active_custom_properties():
    from palworld_save_tools.paltypes import DISABLED_PROPERTIES, PALWORLD_CUSTOM_PROPERTIES

    # Only decode properties that the 5 editor workflows actually read/edit.
    # Non-essential properties (Foliage, Work, MapObject, GroupSaveDataMap, etc.) stay raw
    # so newer Palworld versions never fail with "Warning: EOF not reached" and round-trip verbatim.
    return {
        k: _make_safe_custom_codec(k, v[0], v[1])
        for k, v in PALWORLD_CUSTOM_PROPERTIES.items()
        if k not in DISABLED_PROPERTIES and k in _ESSENTIAL_CUSTOM_PROPERTIES
    }


def _compression_label(magic: str, save_type_hex: str) -> str:
    if magic == "PlM":
        return f"Oodle (PlM / {save_type_hex})"
    if magic == "PlZ":
        return f"Zlib (PlZ / {save_type_hex})"
    if magic == "GVA":
        return f"Raw GVAS ({save_type_hex})"
    return f"{magic or 'Unknown'} ({save_type_hex})"


def _collect_raw_fallbacks(obj: Any, prefix: str = "", out: Optional[List[str]] = None) -> List[str]:
    if out is None:
        out = []
    if len(out) >= 50:
        return out
    if isinstance(obj, dict):
        if obj.get("__raw_fallback"):
            out.append(str(obj.get("__raw_fallback_reason") or prefix or "unknown_raw_fallback"))
        for k, v in obj.items():
            if k in ("RawData",) and isinstance(v, dict) and isinstance(v.get("values"), (bytes, bytearray, tuple)):
                continue
            _collect_raw_fallbacks(v, f"{prefix}.{k}" if prefix else str(k), out)
    elif isinstance(obj, list):
        for idx, item in enumerate(obj):
            if isinstance(item, (dict, list)):
                _collect_raw_fallbacks(item, f"{prefix}[{idx}]", out)
    return out


def _inspect_file_diagnostic(sav_path: str, rel_path: Optional[str] = None) -> Dict[str, Any]:
    name = os.path.basename(sav_path)
    rel = rel_path or name
    try:
        with open(sav_path, "rb") as f:
            head = f.read(32)
        file_bytes = os.path.getsize(sav_path)
        if file_bytes >= 4 and head[:4] == b"GVAS":
            return {
                "name": name,
                "relativePath": rel,
                "bytes": file_bytes,
                "magic": "GVAS",
                "saveType": "raw",
                "compression": "Raw GVAS",
                "uncompressedBytes": file_bytes,
                "compressedBytes": file_bytes,
                "isChunked": False,
                "status": "ok",
            }
        hdr = _inspect_sav_header(head if len(head) >= 12 else head, name)
        return {
            "name": name,
            "relativePath": rel,
            "bytes": file_bytes,
            "magic": hdr["magic"],
            "saveType": hdr["saveTypeHex"],
            "compression": _compression_label(hdr["magic"], hdr["saveTypeHex"]),
            "uncompressedBytes": hdr["uncompressedBytes"],
            "compressedBytes": hdr["compressedBytes"],
            "isChunked": hdr["isChunked"],
            "status": "ok",
        }
    except Exception as exc:
        return {
            "name": name,
            "relativePath": rel,
            "bytes": os.path.getsize(sav_path) if os.path.isfile(sav_path) else 0,
            "magic": "ERR",
            "saveType": "ERR",
            "compression": "Unknown",
            "status": "error",
            "error": str(exc),
        }


def _load_gvas_with_meta(sav_path: str):
    from palworld_save_tools.gvas import GvasFile
    from palworld_save_tools.palsav import decompress_sav_to_gvas
    from palworld_save_tools.paltypes import PALWORLD_TYPE_HINTS

    file_name = os.path.basename(sav_path)
    with open(sav_path, "rb") as f:
        raw_bytes = f.read()

    if len(raw_bytes) >= 4 and raw_bytes[:4] == b"GVAS":
        gvas = GvasFile.read(raw_bytes, PALWORLD_TYPE_HINTS, _active_custom_properties(), allow_nan=True)
        _SAV_MAGIC_REGISTRY[id(gvas)] = b"GVAS"
        meta = {
            "name": file_name,
            "bytes": len(raw_bytes),
            "magic": "GVAS",
            "saveType": "0x00",
            "compression": "Raw GVAS",
            "uncompressedBytes": len(raw_bytes),
            "compressedBytes": len(raw_bytes),
            "isChunked": False,
            "status": "ok",
        }
        return gvas, 0x30, meta

    header = _inspect_sav_header(raw_bytes, file_name)
    if header["magicBytes"] == b"PlM":
        oodle_mod, provider = _import_oodle_module()
        details = {
            "fileName": header["fileName"],
            "magic": "PlM",
            "saveType": header["saveTypeHex"],
            "compressedBytes": header["compressedBytes"],
            "uncompressedBytes": header["uncompressedBytes"],
            "fileBytes": header["fileBytes"],
            "isChunked": header["isChunked"],
            "requiresOodle": True,
            "oodleProvider": provider,
        }
        if oodle_mod is None:
            raise SaveFormatError(
                "OODLE_UNSUPPORTED",
                f"{file_name} uses Oodle compression (PlM, {header['saveTypeHex']}). Convert it to zlib (PlZ) or open it on a host with palooz/ooz installed.",
                details,
            )
        try:
            payload = raw_bytes[header["dataOffset"]:]
            decompressed = oodle_mod.decompress(payload, header["uncompressedBytes"])
        except Exception as oodle_exc:
            raise SaveFormatError(
                "OODLE_DECOMPRESS_ERROR",
                f"Failed to decompress Oodle stream in {file_name}: {oodle_exc}",
                details,
            )
        try:
            gvas = GvasFile.read(decompressed, PALWORLD_TYPE_HINTS, _active_custom_properties(), allow_nan=True)
        except Exception as gvas_exc:
            tb = traceback.extract_tb(gvas_exc.__traceback__)
            loc = f"{os.path.basename(tb[-1].filename)}:{tb[-1].lineno} ({tb[-1].name})" if tb else "unknown"
            details["trace"] = loc
            raise SaveFormatError(
                "PARSE_ERROR",
                f"Oodle decompression succeeded ({len(decompressed):,} bytes), but GVAS parsing failed in {file_name} at {loc}: {type(gvas_exc).__name__}: {gvas_exc}",
                details,
            )
        _SAV_MAGIC_REGISTRY[id(gvas)] = b"PlM"
        meta = {
            "name": file_name,
            "bytes": header["fileBytes"],
            "magic": "PlM",
            "saveType": header["saveTypeHex"],
            "compression": _compression_label("PlM", header["saveTypeHex"]),
            "uncompressedBytes": len(decompressed),
            "compressedBytes": header["compressedBytes"],
            "isChunked": header["isChunked"],
            "status": "ok",
        }
        return gvas, header["saveType"], meta

    if header["magicBytes"] == b"\x00\x00\x00" and header["uncompressedBytes"] == 0 and header["compressedBytes"] == 0:
        raise SaveFormatError(
            "CORRUPT_HEADER",
            f"{file_name} contains only null bytes in its header and appears corrupted.",
            {
                "fileName": header["fileName"],
                "fileBytes": header["fileBytes"],
            },
        )

    if header["magicBytes"] != b"PlZ":
        raise SaveFormatError(
            "CORRUPT_HEADER",
            f"{file_name} is not a recognized Palworld .sav header (found {header['magic']!r} instead of 'PlZ' or 'PlM').",
            {
                "fileName": header["fileName"],
                "magic": header["magic"],
                "saveType": header["saveTypeHex"],
                "fileBytes": header["fileBytes"],
            },
        )

    raw_gvas, save_type = decompress_sav_to_gvas(raw_bytes)
    try:
        gvas = GvasFile.read(raw_gvas, PALWORLD_TYPE_HINTS, _active_custom_properties(), allow_nan=True)
    except Exception as gvas_exc:
        tb = traceback.extract_tb(gvas_exc.__traceback__)
        loc = f"{os.path.basename(tb[-1].filename)}:{tb[-1].lineno} ({tb[-1].name})" if tb else "unknown"
        raise SaveFormatError(
            "PARSE_ERROR",
            f"GVAS parsing failed in {file_name} at {loc}: {type(gvas_exc).__name__}: {gvas_exc}",
            {
                "fileName": header["fileName"],
                "magic": header["magic"],
                "saveType": header["saveTypeHex"],
                "fileBytes": header["fileBytes"],
                "trace": loc,
            },
        )
    _SAV_MAGIC_REGISTRY[id(gvas)] = b"PlZ"
    meta = {
        "name": file_name,
        "bytes": header["fileBytes"],
        "magic": header["magic"],
        "saveType": header["saveTypeHex"],
        "compression": _compression_label(header["magic"], header["saveTypeHex"]),
        "uncompressedBytes": len(raw_gvas),
        "compressedBytes": header["compressedBytes"],
        "isChunked": header["isChunked"],
        "status": "ok",
    }
    return gvas, save_type, meta


def _load_gvas(sav_path: str):
    gvas, save_type, _ = _load_gvas_with_meta(sav_path)
    return gvas, save_type


def _save_gvas(gvas: Any, save_type: int, out_path: str):
    from palworld_save_tools.palsav import compress_gvas_to_sav

    raw_gvas = gvas.write(_active_custom_properties())
    orig_magic = _SAV_MAGIC_REGISTRY.pop(id(gvas), b"PlZ")
    if orig_magic == b"GVAS":
        sav_bytes = raw_gvas
    elif orig_magic == b"PlM":
        oodle_mod, _ = _import_oodle_module()
        if oodle_mod is not None and callable(getattr(oodle_mod, "compress", None)):
            compressed_data = oodle_mod.compress(8, 4, raw_gvas, len(raw_gvas))
            result = bytearray()
            result.extend(len(raw_gvas).to_bytes(4, byteorder="little"))
            result.extend(len(compressed_data).to_bytes(4, byteorder="little"))
            result.extend(b"PlM")
            result.extend(bytes([save_type]))
            result.extend(compressed_data)
            sav_bytes = bytes(result)
        else:
            # Safe fallback to double-zlib PlZ if host can decompress but not compress Oodle
            sav_bytes = compress_gvas_to_sav(raw_gvas, 0x32)
    else:
        sav_bytes = compress_gvas_to_sav(raw_gvas, save_type)
    os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
    tmp_path = f"{out_path}.tmp.{int(time.time() * 1000)}"
    with open(tmp_path, "wb") as f:
        f.write(sav_bytes)
    os.replace(tmp_path, out_path)


def _set_byte_prop(sp: Dict[str, Any], key: str, value: int):
    clamped = max(0, min(255, int(value)))
    sp[key] = {"id": None, "value": {"type": "None", "value": clamped}, "type": "ByteProperty"}


def _set_prop(sp: Dict[str, Any], key: str, prop_type: str, value: Any):
    if prop_type == "ByteProperty":
        _set_byte_prop(sp, key, int(value))
        return
    if key in sp and isinstance(sp[key], dict):
        cur_type = sp[key].get("type")
        cur_val = sp[key].get("value")
        if cur_type == "ByteProperty":
            if isinstance(cur_val, dict):
                if cur_val.get("type", "None") == "None":
                    cur_val["value"] = max(0, min(255, int(value)))
                else:
                    cur_val["value"] = value
            else:
                sp[key]["value"] = {"type": "None", "value": max(0, min(255, int(value)))}
        else:
            sp[key]["value"] = value
    else:
        sp[key] = {"id": None, "value": value, "type": prop_type}


def _set_bool_prop(sp: Dict[str, Any], key: str, value: bool):
    if key in sp and isinstance(sp[key], dict):
        sp[key]["value"] = bool(value)
    elif value:
        sp[key] = {"id": None, "value": True, "type": "BoolProperty"}


def _set_enum_prop(sp: Dict[str, Any], key: str, enum_type: str, value: str):
    if key in sp and isinstance(sp[key], dict):
        cur = sp[key].get("value")
        if isinstance(cur, dict):
            cur["type"] = enum_type
            cur["value"] = value
            return
    sp[key] = {"id": None, "value": {"type": enum_type, "value": value}, "type": "EnumProperty"}


def _set_array_prop(sp: Dict[str, Any], key: str, array_type: str, values: List[str]):
    if key in sp and isinstance(sp[key], dict):
        val = sp[key].get("value")
        if isinstance(val, dict):
            val["values"] = list(values)
            return
    sp[key] = {
        "array_type": array_type,
        "id": None,
        "value": {"values": list(values)},
        "type": "ArrayProperty",
    }


def _set_fixed_point_hp(sp: Dict[str, Any], key: str, hp_val: int):
    scaled = int(max(1, hp_val) * 1000)
    if key in sp and isinstance(sp[key], dict):
        v = sp[key].get("value")
        if isinstance(v, dict) and isinstance(v.get("Value"), dict):
            v["Value"]["value"] = scaled
            return
        if isinstance(v, int):
            sp[key]["value"] = scaled
            return
    sp[key] = {
        "struct_type": "FixedPoint64",
        "struct_id": _to_guid(ZERO_GUID),
        "id": None,
        "value": {"Value": {"id": None, "value": scaled, "type": "Int64Property"}},
        "type": "StructProperty",
    }


def _parse_status_point_list(raw_list: Any) -> Dict[str, int]:
    out: Dict[str, int] = {}
    vals = raw_list.get("values", []) if isinstance(raw_list, dict) else []
    for item in vals:
        if not isinstance(item, dict):
            continue
        name = str(_val(item.get("StatusName"), ""))
        pts = int(_val(item.get("StatusPoint"), 0) or 0)
        if name:
            out[name] = pts
    return out


def _write_status_point_list(sp: Dict[str, Any], key: str, points: Dict[str, int]):
    entries = []
    for status_name, pt_val in points.items():
        if pt_val <= 0 and key not in sp:
            continue
        entries.append({
            "StatusName": {"id": None, "value": status_name, "type": "NameProperty"},
            "StatusPoint": {"id": None, "value": max(0, int(pt_val)), "type": "IntProperty"},
        })
    if key in sp and isinstance(sp[key], dict):
        v = sp[key].get("value")
        if isinstance(v, dict):
            v["values"] = entries
            return
    if entries:
        sp[key] = {
            "array_type": "StructProperty",
            "id": None,
            "value": {
                "prop_name": key,
                "prop_type": "StructProperty",
                "values": entries,
                "type_name": "PalGotStatusPointInfo",
                "id": _to_guid(ZERO_GUID),
            },
            "type": "ArrayProperty",
        }


def _extract_pal_from_save_param(
    uid: str,
    param_struct: Dict[str, Any],
    container: str,
    slot_index: int,
    owner_player_id: str,
    base_index: Optional[int] = None,
) -> Dict[str, Any]:
    sp = param_struct.get("SaveParameter", {}).get("value", param_struct)
    entity_id = str(_val(sp.get("CharacterID"), "SheepBall"))
    nickname = str(_val(sp.get("NickName"), "") or "")
    level = max(1, min(255, int(_val(sp.get("Level"), 1) or 1)))
    xp = int(_val(sp.get("Exp"), 0) or 0)
    rank = max(0, min(254, int(_val(sp.get("Rank"), 1) or 1) - 1))

    raw_gender = str(_val(sp.get("Gender"), ""))
    gender = "Male" if "Male" in raw_gender else ("Female" if "Female" in raw_gender else "Female")

    is_alpha = bool(_val(sp.get("IsBoss"), False)) or (
        entity_id.upper().startswith("BOSS_")
        and entity_id.lower() not in ("boss_kingwhale_otomo", "boss_worldtreedragon_otomo")
    )
    is_lucky = bool(_val(sp.get("IsRarePal"), False))
    is_awakened = bool(_val(sp.get("bIsAwakening"), _val(sp.get("IsAwakened"), False)))
    is_favorite = int(_val(sp.get("FavoriteIndex"), 0) or 0) > 0

    hp_raw = _val(sp.get("Hp"), {})
    hp_num = int(_val(hp_raw.get("Value"), 500000) if isinstance(hp_raw, dict) else (hp_raw or 500000))
    hp_val = max(1, hp_num // 1000 if hp_num > 10000 else hp_num)
    max_hp_raw = _val(sp.get("MaxHp"), {})
    max_hp_num = int(
        _val(max_hp_raw.get("Value"), hp_num) if isinstance(max_hp_raw, dict) else (max_hp_raw or hp_num)
    )
    max_hp = max(hp_val, max_hp_num // 1000 if max_hp_num > 10000 else max_hp_num)

    hunger = max(0, min(9999, int(float(_val(sp.get("FullStomach"), 100) or 100))))
    san = max(0, min(9999, int(float(_val(sp.get("SanityValue"), 100) or 100))))
    friendship = max(0, min(255, int(_val(sp.get("FriendshipPoint"), 50) or 50)))

    ivs = {
        "hp": max(0, min(255, int(_val(sp.get("Talent_HP"), 50) or 50))),
        "attack": max(0, min(255, int(_val(sp.get("Talent_Shot"), _val(sp.get("Talent_Melee"), 50)) or 50))),
        "defense": max(0, min(255, int(_val(sp.get("Talent_Defense"), 50) or 50))),
    }
    souls = {
        "hp": max(0, min(255, int(_val(sp.get("Rank_HP"), 0) or 0))),
        "attack": max(0, min(255, int(_val(sp.get("Rank_Attack"), 0) or 0))),
        "defense": max(0, min(255, int(_val(sp.get("Rank_Defence"), 0) or 0))),
        "workSpeed": max(0, min(255, int(_val(sp.get("Rank_CraftSpeed"), 0) or 0))),
    }

    passive_raw = _val(sp.get("PassiveSkillList"), {})
    passives = list(passive_raw.get("values", [])) if isinstance(passive_raw, dict) else []

    equip_raw = _val(sp.get("EquipWaza"), {})
    active_skills = list(equip_raw.get("values", [])) if isinstance(equip_raw, dict) else []

    master_raw = _val(sp.get("MasteredWaza"), {})
    learned_skills = list(master_raw.get("values", [])) if isinstance(master_raw, dict) else []

    work_overrides: Dict[str, int] = {}
    work_add_raw = _val(sp.get("GotWorkSuitabilityAddRankList"), {})
    work_entries = work_add_raw.get("values", []) if isinstance(work_add_raw, dict) else []
    catalog_meta = _load_pals_catalog_meta()
    base_meta = catalog_meta.get(entity_id.lower()) or (
        catalog_meta.get(entity_id[5:].lower()) if entity_id.upper().startswith("BOSS_") else None
    )
    base_work = base_meta.get("work", {}) if isinstance(base_meta, dict) else {}
    for entry in work_entries:
        if isinstance(entry, dict):
            w_type = str(_val(entry.get("WorkSuitability"), ""))
            rank_val = int(_val(entry.get("Rank"), 0) or 0)
            app_key = WORK_SUITABILITY_TO_APP.get(w_type)
            if app_key and rank_val > 0:
                work_overrides[app_key] = max(0, min(255, int(base_work.get(app_key, 0)) + rank_val))

    pal_obj: Dict[str, Any] = {
        "uid": uid,
        "entityId": entity_id,
        "nickname": nickname,
        "level": level,
        "xp": xp,
        "rank": rank,
        "gender": gender,
        "isAlpha": is_alpha,
        "isLucky": is_lucky,
        "isAwakened": is_awakened,
        "favorite": is_favorite,
        "hp": hp_val,
        "maxHp": max_hp,
        "hunger": hunger,
        "san": san,
        "friendship": friendship,
        "slotIndex": slot_index,
        "container": container,
        "ownerPlayerId": owner_player_id,
        "ivs": ivs,
        "souls": souls,
        "activeSkills": active_skills[:3],
        "learnedSkills": learned_skills,
        "passives": passives[:4],
        "workOverrides": work_overrides,
        "upsCollectionIds": [],
    }
    if base_index is not None:
        pal_obj["baseIndex"] = base_index
    return pal_obj


def _make_dummy_reader():
    from palworld_save_tools.archive import FArchiveReader
    from palworld_save_tools.paltypes import PALWORLD_TYPE_HINTS

    return FArchiveReader(b"", PALWORLD_TYPE_HINTS, {})


def _decode_item_slot(
    slot: Dict[str, Any],
    idx: int,
    warnings: Optional[List[str]] = None,
    container_label: Optional[str] = None,
) -> Optional[Dict[str, Any]]:
    from palworld_save_tools.rawdata import item_container_slots

    rd_prop = slot.get("RawData")
    if isinstance(rd_prop, dict):
        rd_val = rd_prop.get("value")
        if isinstance(rd_val, dict) and "item" in rd_val:
            slot_idx = int(rd_val.get("slot_index", idx))
            static_id = str(rd_val.get("item", {}).get("static_id", "") or "")
            count = int(rd_val.get("count", 0) or 0)
            if static_id and static_id != "None" and count > 0:
                return {"slotIndex": slot_idx, "itemId": static_id, "quantity": count, "_decoded": rd_val}
            return None
        rd_bytes = rd_val.get("values") if isinstance(rd_val, dict) else rd_val
        if isinstance(rd_bytes, (bytes, bytearray, list, tuple)) and len(rd_bytes) > 0:
            try:
                decoded = item_container_slots.decode_bytes(_make_dummy_reader(), rd_bytes)
                if isinstance(decoded, dict):
                    slot_idx = int(decoded.get("slot_index", idx))
                    static_id = str(decoded.get("item", {}).get("static_id", "") or "")
                    count = int(decoded.get("count", 0) or 0)
                    if static_id and static_id != "None" and count > 0:
                        return {"slotIndex": slot_idx, "itemId": static_id, "quantity": count, "_decoded": decoded}
                    return None
            except Exception as exc:
                if warnings is not None and len(warnings) < 50:
                    path_prefix = container_label or "ItemContainerSaveData"
                    warnings.append(f"{path_prefix}.Slots[{idx}].RawData decode failed: {exc}")

    # Legacy fallback (older Palworld ItemId/StackCount format)
    slot_idx = int(_val(slot.get("SlotIndex"), idx) if slot.get("SlotIndex") is not None else idx)
    item_id_struct = _val(slot.get("ItemId"), {})
    static_id = str(_val(item_id_struct.get("StaticId"), "") if isinstance(item_id_struct, dict) else "")
    stack_count = int(_val(slot.get("StackCount"), 0) or 0)
    if static_id and static_id != "None" and stack_count > 0:
        return {"slotIndex": slot_idx, "itemId": static_id, "quantity": stack_count}
    return None


def _read_item_container(
    item_containers: Dict[str, Dict[str, Any]],
    cid: str,
    warnings: Optional[List[str]] = None,
    container_label: Optional[str] = None,
) -> List[Dict[str, Any]]:
    if not cid or cid == ZERO_GUID:
        return []
    entry = item_containers.get(cid)
    if not entry:
        if warnings is not None and len(warnings) < 50:
            label = container_label or "ItemContainer"
            warnings.append(f"Missing {label} container ({cid}) in Level.sav ItemContainerSaveData.")
        return []
    slots = _get_array_values(entry.get("value", {}).get("Slots"))
    items_out: List[Dict[str, Any]] = []
    path_label = f"{container_label or 'ItemContainer'}[{cid[:8]}]"
    for idx, slot in enumerate(slots):
        if not isinstance(slot, dict):
            continue
        decoded = _decode_item_slot(slot, idx, warnings, path_label)
        if decoded:
            items_out.append({
                "slotIndex": decoded["slotIndex"],
                "itemId": decoded["itemId"],
                "quantity": decoded["quantity"],
            })
    return items_out


def _make_item_slot_struct(slot_index: int, static_id: str, qty: int, template_slot: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    if template_slot:
        slot = copy.deepcopy(template_slot)
    else:
        slot = {
            "SlotIndex": {"id": None, "value": slot_index, "type": "IntProperty"},
            "ItemId": {
                "struct_type": "PalItemId",
                "struct_id": _to_guid(ZERO_GUID),
                "id": None,
                "value": {
                    "StaticId": {"id": None, "value": static_id, "type": "NameProperty"},
                    "DynamicId": {
                        "struct_type": "PalItemDynamicId",
                        "struct_id": _to_guid(ZERO_GUID),
                        "id": None,
                        "value": {
                            "CreatedWorldId": {"struct_type": "Guid", "struct_id": _to_guid(ZERO_GUID), "id": None, "value": _to_guid(ZERO_GUID), "type": "StructProperty"},
                            "LocalIdInCreatedWorld": {"struct_type": "Guid", "struct_id": _to_guid(ZERO_GUID), "id": None, "value": _to_guid(ZERO_GUID), "type": "StructProperty"},
                        },
                        "type": "StructProperty",
                    },
                },
                "type": "StructProperty",
            },
            "StackCount": {"id": None, "value": qty, "type": "IntProperty"},
            "RawData": {"array_type": "ByteProperty", "id": None, "value": {"values": []}, "type": "ArrayProperty"},
        }
    _set_prop(slot, "SlotIndex", "IntProperty", int(slot_index))
    _set_prop(slot, "StackCount", "IntProperty", max(0, int(qty)))
    item_id_val = slot.get("ItemId", {}).get("value", {})
    if isinstance(item_id_val, dict):
        old_id = str(_val(item_id_val.get("StaticId"), ""))
        _set_prop(item_id_val, "StaticId", "NameProperty", static_id or "None")
        if old_id != static_id and isinstance(item_id_val.get("DynamicId"), dict):
            dyn = item_id_val["DynamicId"].get("value", {})
            if isinstance(dyn, dict):
                if "CreatedWorldId" in dyn and isinstance(dyn["CreatedWorldId"], dict):
                    dyn["CreatedWorldId"]["value"] = _to_guid(ZERO_GUID)
                if "LocalIdInCreatedWorld" in dyn and isinstance(dyn["LocalIdInCreatedWorld"], dict):
                    dyn["LocalIdInCreatedWorld"]["value"] = _to_guid(ZERO_GUID)
    return slot


def _make_rawdata_item_slot(
    slot_index: int,
    static_id: str,
    qty: int,
    existing_slot: Optional[Dict[str, Any]] = None,
    template_slot: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    from palworld_save_tools.rawdata import item_container_slots

    slot = copy.deepcopy(existing_slot or template_slot) if (existing_slot or template_slot) else {
        "RawData": {"array_type": "ByteProperty", "id": None, "value": {"values": b""}, "type": "ArrayProperty"},
        "CustomVersionData": {"array_type": "ByteProperty", "id": None, "value": {"values": b""}, "type": "ArrayProperty"},
    }
    prev_decoded = None
    src_rd = (existing_slot or {}).get("RawData", {}).get("value", {})
    if isinstance(src_rd, dict):
        if "item" in src_rd:
            prev_decoded = copy.deepcopy(src_rd)
        elif isinstance(src_rd.get("values"), (bytes, bytearray, list, tuple)) and len(src_rd["values"]) > 0:
            try:
                prev_decoded = item_container_slots.decode_bytes(_make_dummy_reader(), src_rd["values"])
            except Exception:
                prev_decoded = None

    if isinstance(prev_decoded, dict) and prev_decoded.get("item", {}).get("static_id") == static_id:
        payload_dict = prev_decoded
        payload_dict["slot_index"] = int(slot_index)
        payload_dict["count"] = max(1, int(qty))
    else:
        trailing = list(prev_decoded.get("trailing_bytes", [0] * 20)) if isinstance(prev_decoded, dict) else [0] * 20
        if len(trailing) < 20:
            trailing = [0] * 20
        payload_dict = {
            "slot_index": int(slot_index),
            "count": max(1, int(qty)),
            "item": {
                "static_id": static_id,
                "dynamic_id": {
                    "created_world_id": _to_guid(ZERO_GUID),
                    "local_id_in_created_world": _to_guid(ZERO_GUID),
                },
            },
            "trailing_bytes": trailing,
        }

    encoded_bytes = item_container_slots.encode_bytes(payload_dict)
    rd_prop = slot.get("RawData")
    if isinstance(rd_prop, dict) and isinstance(rd_prop.get("value"), dict):
        if isinstance(rd_prop["value"].get("values"), (list, tuple)):
            rd_prop["value"]["values"] = [int(b) for b in encoded_bytes]
        else:
            rd_prop["value"]["values"] = encoded_bytes
    else:
        slot["RawData"] = {
            "array_type": "ByteProperty",
            "id": None,
            "value": {"values": encoded_bytes},
            "type": "ArrayProperty",
        }
    return slot


def _write_item_container(
    item_containers: Dict[str, Dict[str, Any]],
    cid: str,
    desired_slots: List[Dict[str, Any]],
):
    entry = item_containers.get(cid)
    if not entry:
        return
    slots_prop = entry.get("value", {}).get("Slots", {})
    slots_val = slots_prop.get("value") if isinstance(slots_prop, dict) else None
    if not isinstance(slots_val, dict) or not isinstance(slots_val.get("values"), list):
        return
    existing_list: List[Dict[str, Any]] = slots_val["values"]
    template_slot = next((s for s in existing_list if isinstance(s, dict)), None)

    uses_rawdata = any(
        isinstance(s, dict) and "RawData" in s and "ItemId" not in s
        for s in existing_list
    ) or (len(existing_list) == 0)

    desired_by_idx = {
        int(d.get("slotIndex", 0)): d
        for d in desired_slots
        if d and d.get("itemId") and int(d.get("quantity", 0)) > 0
    }

    if uses_rawdata:
        existing_by_idx: Dict[int, Dict[str, Any]] = {}
        for idx, s in enumerate(existing_list):
            if not isinstance(s, dict):
                continue
            dec = _decode_item_slot(s, idx)
            si = dec["slotIndex"] if dec else idx
            existing_by_idx[si] = s
        new_list: List[Dict[str, Any]] = []
        for si, d in sorted(desired_by_idx.items()):
            new_list.append(
                _make_rawdata_item_slot(
                    si,
                    str(d["itemId"]),
                    int(d["quantity"]),
                    existing_slot=existing_by_idx.get(si),
                    template_slot=template_slot,
                )
            )
        slots_val["values"] = new_list
        return

    by_idx: Dict[int, Dict[str, Any]] = {}
    for idx, s in enumerate(existing_list):
        if isinstance(s, dict):
            si = int(_val(s.get("SlotIndex"), idx) if s.get("SlotIndex") is not None else idx)
            by_idx[si] = s

    # Clear or update existing slots (legacy ItemId/StackCount)
    for si, slot in list(by_idx.items()):
        if si in desired_by_idx:
            d = desired_by_idx[si]
            updated = _make_item_slot_struct(si, str(d["itemId"]), int(d["quantity"]), slot)
            idx_in_list = existing_list.index(slot)
            existing_list[idx_in_list] = updated
        else:
            cleared = _make_item_slot_struct(si, "None", 0, slot)
            idx_in_list = existing_list.index(slot)
            existing_list[idx_in_list] = cleared

    # Append slots that didn't exist yet
    for si, d in sorted(desired_by_idx.items()):
        if si not in by_idx:
            existing_list.append(_make_item_slot_struct(si, str(d["itemId"]), int(d["quantity"]), template_slot))


def _looks_like_weapon_id(item_id: str) -> bool:
    low = item_id.lower()
    if any(
        tok in low
        for tok in (
            "blueprint", "ammo", "bullet", "arrow", "seed", "berries", "cake",
            "ore", "ingot", "wood", "stone", "skillcard", "skillunlock", "palsphere",
        )
    ):
        return False
    return any(
        tok in low
        for tok in (
            "rifle", "gun", "bow", "sword", "spear", "axe", "pickaxe", "launcher",
            "shotgun", "pistol", "crossbow", "bat", "club", "torch", "yakushimagun",
            "gatling", "throw", "grapple", "grappling", "fishingrod", "lance", "musket",
            "grenade", "cleaver", "baton", "wand", "staff", "katana", "laser",
            "plasma", "minigun", "flamethrower", "repairkit", "megaphone", "boomerang",
            "slingshot", "scythe", "hammer", "knife", "dagger", "revolver", "handgun",
            "assault", "sniper", "beam",
        )
    )


def _score_bag_container(items: List[Dict[str, Any]]) -> Tuple[int, int]:
    """Score a 42..60-slot container to prefer a player's active Common bag over a Guild/Storage chest."""
    score = 0
    for it in items:
        low = str(it.get("itemId", "")).lower()
        qty = int(it.get("quantity", 0) or 0)
        if low.startswith("palsphere"):
            score += 8
        elif "arrow" in low or "bullet" in low or low in ("money",):
            score += 6
        elif _looks_like_weapon_id(low) or any(t in low for t in ("armor", "helmet", "shield", "glider")):
            score += 5
        elif low.startswith(("blueprint_", "skillcard_", "expboost_", "elixir_", "lotus_", "treasureboxkey")):
            score += 3
        elif qty >= 500 and any(t in low for t in ("wood", "stone", "fiber", "ore", "ingot", "steel", "aicore", "chromium", "coal", "sulfur", "quartz", "crudeoil")):
            score -= 3
    return (score, len(items))


_FOOD_CATALOG_CACHE: Optional[set[str]] = None


def _load_catalog_food_ids() -> set[str]:
    """Load genuine Food/Consumable item IDs from bundled Palworld catalog JSON."""
    global _FOOD_CATALOG_CACHE
    if _FOOD_CATALOG_CACHE is not None:
        return _FOOD_CATALOG_CACHE
    ids: set[str] = set()
    candidates = [
        os.path.join(os.getcwd(), "public", "assets", "data", "items.json"),
        os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "public", "assets", "data", "items.json"),
        os.path.join(os.getcwd(), "src", "data", "generatedCatalog.json"),
    ]
    for path_cand in candidates:
        if not os.path.isfile(path_cand):
            continue
        try:
            with open(path_cand, "r", encoding="utf-8") as fh:
                data = json.load(fh)
            if isinstance(data, dict) and "items" in data and isinstance(data["items"], dict):
                items_dict = data["items"]
                for k, v in items_dict.items():
                    if not isinstance(v, dict):
                        continue
                    type_a = str(v.get("typeA", v.get("type_a", ""))).lower()
                    type_b = str(v.get("typeB", v.get("type_b", ""))).lower()
                    if "consume" in type_a or "food" in type_a or "food" in type_b:
                        ids.add(str(k).lower())
            elif isinstance(data, dict):
                for k, v in data.items():
                    if not isinstance(v, dict):
                        continue
                    group_val = str(v.get("group", "")).lower()
                    type_a = str(v.get("type_a", v.get("typeA", ""))).lower()
                    type_b = str(v.get("type_b", v.get("typeB", ""))).lower()
                    if group_val == "food" or type_a == "food" or "food" in type_b or (type_a == "consume" and (v.get("restore_satiety", 0) or v.get("restore_hp", 0))):
                        ids.add(str(k).lower())
            if ids:
                break
        except Exception as exc:
            print(f"[palworld_bridge] Warning: failed reading food catalog {path_cand}: {exc}", file=sys.stderr)
    _FOOD_CATALOG_CACHE = ids
    return ids


_RELIC_ENUM_TO_ID: Dict[str, str] = {
    "epalrelictype::capturepower": "capture_power",
    "epalrelictype::hungerreduction": "hunger_reduction",
    "epalrelictype::swimspeed": "swim_speed",
    "epalrelictype::fooddecayreduction": "food_decay_reduction",
    "epalrelictype::jumppower": "jump_power",
    "epalrelictype::gliderspeed": "glider_speed",
    "epalrelictype::climbspeed": "climb_speed",
    "epalrelictype::statusailmentresist": "status_ailment_resist",
    "epalrelictype::staminareduction": "stamina_reduction",
    "epalrelictype::spherehoming": "sphere_homing",
    "epalrelictype::expbonus": "exp_bonus",
    "epalrelictype::rainbowpassiverate": "rainbow_passive_rate",
    "epalrelictype::movespeed": "move_speed",
}

_ID_TO_RELIC_ENUM: Dict[str, str] = {
    "capture_power": "EPalRelicType::CapturePower",
    "hunger_reduction": "EPalRelicType::HungerReduction",
    "swim_speed": "EPalRelicType::SwimSpeed",
    "food_decay_reduction": "EPalRelicType::FoodDecayReduction",
    "jump_power": "EPalRelicType::JumpPower",
    "glider_speed": "EPalRelicType::GliderSpeed",
    "climb_speed": "EPalRelicType::ClimbSpeed",
    "status_ailment_resist": "EPalRelicType::StatusAilmentResist",
    "stamina_reduction": "EPalRelicType::StaminaReduction",
    "sphere_homing": "EPalRelicType::SphereHoming",
    "exp_bonus": "EPalRelicType::ExpBonus",
    "rainbow_passive_rate": "EPalRelicType::RainbowPassiveRate",
    "move_speed": "EPalRelicType::MoveSpeed",
}


def _relic_enum_to_id(raw_key: Any) -> str:
    s = str(_val(raw_key, "")).strip()
    low = s.lower()
    if low in _RELIC_ENUM_TO_ID:
        return _RELIC_ENUM_TO_ID[low]
    if "::" in low:
        suffix = low.split("::", 1)[1]
        for ek, ev in _RELIC_ENUM_TO_ID.items():
            if ek.endswith(f"::{suffix}"):
                return ev
    return low


_RELIC_DATA_CACHE: Optional[Dict[str, Dict[str, Any]]] = None


def _load_relic_data() -> Dict[str, Dict[str, Any]]:
    global _RELIC_DATA_CACHE
    if _RELIC_DATA_CACHE is not None:
        return _RELIC_DATA_CACHE
    out: Dict[str, Dict[str, Any]] = {}
    for root in (
        os.path.join(os.getcwd(), "public", "assets", "data"),
        os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "public", "assets", "data"),
    ):
        p = os.path.join(root, "relic_data.json")
        if os.path.isfile(p):
            try:
                with open(p, "r", encoding="utf-8") as fh:
                    raw = json.load(fh)
                if isinstance(raw, dict):
                    out = raw
                    break
            except Exception:
                pass
    _RELIC_DATA_CACHE = out
    return out


def _relic_count_to_rank(relic_id: str, count: int) -> int:
    c = max(0, int(count or 0))
    info = _load_relic_data().get(relic_id)
    if not isinstance(info, dict):
        return c
    per_rank = info.get("per_rank")
    if not isinstance(per_rank, list) or not per_rank:
        return c
    acc = 0
    rank = 0
    for step in per_rank:
        acc += int(step or 1)
        if c >= acc:
            rank += 1
        else:
            break
    return rank


def _relic_rank_to_count(relic_id: str, rank: int) -> int:
    r = max(0, int(rank or 0))
    info = _load_relic_data().get(relic_id)
    if not isinstance(info, dict):
        return r
    per_rank = info.get("per_rank")
    if not isinstance(per_rank, list) or not per_rank:
        return r
    return sum(int(x or 1) for x in per_rank[:r])


_BOSS_REWARD_CACHE: Optional[Tuple[Dict[str, str], Dict[str, List[str]], Dict[str, str]]] = None


def _load_boss_reward_maps() -> Tuple[Dict[str, str], Dict[str, List[str]], Dict[str, str]]:
    """Map NormalBossDefeatFlag spawner_ids <-> BossDefeatReward_* item IDs using bundled JSON."""
    global _BOSS_REWARD_CACHE
    if _BOSS_REWARD_CACHE is not None:
        return _BOSS_REWARD_CACHE

    spawner_to_reward: Dict[str, str] = {}
    reward_to_spawners: Dict[str, List[str]] = {}
    reward_lower_to_id: Dict[str, str] = {}

    base_roots = [
        os.path.join(os.getcwd(), "public", "assets", "data"),
        os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "public", "assets", "data"),
    ]
    data_dir = next((p for p in base_roots if os.path.isdir(p)), "")
    if data_dir:
        items_path = os.path.join(data_dir, "items.json")
        bosses_path = os.path.join(data_dir, "bosses.json")
        try:
            if os.path.isfile(items_path):
                with open(items_path, "r", encoding="utf-8") as fh:
                    items_data = json.load(fh)
                if isinstance(items_data, dict):
                    for k in items_data.keys():
                        if str(k).startswith("BossDefeatReward_"):
                            reward_lower_to_id[str(k).lower()] = str(k)
            if os.path.isfile(bosses_path) and reward_lower_to_id:
                with open(bosses_path, "r", encoding="utf-8") as fh:
                    bosses_data = json.load(fh)
                entries = bosses_data.values() if isinstance(bosses_data, dict) else (bosses_data if isinstance(bosses_data, list) else [])
                for entry in entries:
                    if not isinstance(entry, dict):
                        continue
                    sp_id = str(entry.get("spawner_id", "")).strip()
                    char_id = str(entry.get("character_id", "")).strip()
                    if not sp_id or not char_id or char_id.lower() == "none":
                        continue
                    base_name = char_id[5:] if char_id.lower().startswith("boss_") else char_id
                    canon = reward_lower_to_id.get(f"bossdefeatreward_{base_name}".lower())
                    if canon:
                        spawner_to_reward[sp_id] = canon
                        lst = reward_to_spawners.setdefault(canon, [])
                        if sp_id not in lst:
                            lst.append(sp_id)
        except Exception as exc:
            print(f"[palworld_bridge] Warning: failed reading boss reward maps: {exc}", file=sys.stderr)

    _BOSS_REWARD_CACHE = (spawner_to_reward, reward_to_spawners, reward_lower_to_id)
    return _BOSS_REWARD_CACHE


def _read_bounty_tokens_from_record(rec_dict: Dict[str, Any]) -> Tuple[List[str], List[str], List[str]]:
    """Extract owned BossDefeatReward_* tokens, raw true flags, and toggleable token IDs from RecordData."""
    spawner_to_reward, reward_to_spawners, reward_lower_to_id = _load_boss_reward_maps()
    flag_prop = rec_dict.get("NormalBossDefeatFlag") if isinstance(rec_dict, dict) else None
    flag_entries = flag_prop.get("value", []) if isinstance(flag_prop, dict) else []

    owned_tokens: set[str] = set()
    true_flags: List[str] = []
    if isinstance(flag_entries, list):
        for entry in flag_entries:
            if not isinstance(entry, dict):
                continue
            fkey = str(_val(entry.get("key"), "")).strip()
            fval = bool(_val(entry.get("value"), False))
            if not fkey or not fval:
                continue
            true_flags.append(fkey)
            reward_id = spawner_to_reward.get(fkey)
            if not reward_id:
                low_k = fkey.lower()
                for marker in ("_boss_", "_fboss_"):
                    if marker in low_k:
                        suffix = fkey[low_k.rfind(marker) + len(marker):]
                        reward_id = reward_lower_to_id.get(f"bossdefeatreward_{suffix}".lower())
                        if reward_id:
                            break
            if reward_id:
                owned_tokens.add(reward_id)

    toggleable_ids = sorted(reward_to_spawners.keys())
    return sorted(owned_tokens), sorted(set(true_flags)), toggleable_ids


def _looks_like_food_pouch(items: List[Dict[str, Any]], slot_num: int = 5) -> bool:
    """Detect player Food Pouch containers using bundled item catalog first, then safe fallback tokens."""
    if not items:
        return slot_num == 5
    chest_blockers = (
        "money", "stone", "ore", "bait", "treasure", "blueprint", "expboost",
        "palegg", "crudeoil", "dogcoin", "worksuitability", "arrow", "bullet",
        "palsphere", "pan", "lotus", "skillcard", "cement", "palupgrade",
        "wood", "fiber", "ingot", "copper", "coal", "sulfur", "quartz",
    )
    food_toks = (
        "bakedmeat", "salad", "pizza", "burger", "jambun", "toast", "grilled",
        "stew", "omelet", "pancake", "chowder", "cheese", "dumpling", "minestrone",
        "marinated", "curry", "ramen", "carbonara", "bolognese", "roast", "cottoncandy",
        "berries", "meat_", "meatand", "honey", "milk", "egg", "bread", "cake", "mushroom",
        "lettuce", "tomato", "wheat", "flour", "apple", "potato", "carrot", "onion",
        "herbs", "soup", "skewer", "fried", "boil", "sashimi", "springroll", "sushi",
        "tempura", "noodle", "pie", "cookie", "jam", "juice", "tea", "coffee",
    )
    catalog_foods = _load_catalog_food_ids()
    for it in items:
        low = str(it.get("itemId", "")).lower()
        if not low:
            continue
        if any(b in low for b in chest_blockers):
            return False
        if catalog_foods and low in catalog_foods:
            continue
        if not any(f in low for f in food_toks):
            return False
    return True


def _extract_object_container_ids(wsd: Dict[str, Any], item_containers: Dict[str, Dict[str, Any]]) -> set[str]:
    """Identify all ItemContainerSaveData GUIDs owned by MapObjects (chests, feed boxes, workbenches, guilds) via 16-byte binary scan."""
    import struct

    if not item_containers:
        return set()

    sig_to_cid: Dict[bytes, str] = {}
    for cid in item_containers:
        try:
            u = uuid.UUID(cid)
        except Exception:
            continue
        sig_to_cid[u.bytes] = cid
        sig_to_cid[u.bytes_le] = cid
        a, b, c, d = struct.unpack(">IIII", u.bytes)
        sig_to_cid[struct.pack("<IIII", a, b, c, d)] = cid

    excluded: set[str] = set()

    def scan(obj: Any) -> None:
        if isinstance(obj, (bytes, bytearray)) or (
            isinstance(obj, tuple) and len(obj) >= 16 and isinstance(obj[0], int)
        ):
            raw_b = obj if isinstance(obj, (bytes, bytearray)) else bytes(obj)
            mv = memoryview(raw_b)
            n = len(mv)
            if n >= 16:
                for i in range(0, n - 15):
                    hit = sig_to_cid.get(bytes(mv[i:i + 16]))
                    if hit:
                        excluded.add(hit)
        elif isinstance(obj, dict):
            for v in obj.values():
                scan(v)
        elif isinstance(obj, list):
            for v in obj:
                scan(v)

    for key in (
        "MapObjectSaveData",
        "MapObjectSpawnerInStageSaveData",
        "WorkSaveData",
        "GuildExtraSaveDataMap",
        "SupplySaveData",
        "DynamicItemSaveData",
    ):
        if key in wsd:
            scan(wsd.get(key))

    return excluded


def _decode_groups(wsd: Dict[str, Any], warnings: List[str]) -> Tuple[List[Dict[str, Any]], Dict[str, Dict[str, Any]]]:
    from palworld_save_tools.rawdata import group as group_raw

    decoded_guilds: List[Dict[str, Any]] = []
    guild_by_id: Dict[str, Dict[str, Any]] = {}
    reader = _make_dummy_reader()
    for entry in _get_array_values(wsd.get("GroupSaveDataMap")):
        if not isinstance(entry, dict):
            continue
        gid = _uuid_str(entry.get("key"))
        val = entry.get("value", {})
        gtype = str(_val(val.get("GroupType"), ""))
        rd_val = val.get("RawData", {}).get("value", {})
        if isinstance(rd_val, dict) and "values" in rd_val:
            raw_bytes = rd_val["values"]
        elif isinstance(rd_val, dict):
            raw_bytes = None
            dec = rd_val
        else:
            raw_bytes = None
            dec = None

        if raw_bytes is not None:
            try:
                dec = group_raw.decode_bytes(reader, raw_bytes, gtype)
            except Exception as exc:
                warnings.append(f"GroupSaveDataMap[{gid}] ({gtype}) decode failed: {exc}")
                dec = None
        if isinstance(dec, dict):
            rec = {"groupId": gid, "groupType": gtype, **dec}
            decoded_guilds.append(rec)
            if gid:
                guild_by_id[gid] = rec
    return decoded_guilds, guild_by_id


def _infer_containers_for_level_only(
    players_list: List[Dict[str, Any]],
    item_containers: Dict[str, Dict[str, Any]],
    existing_item_cids_by_player: Dict[str, Dict[str, str]],
    warnings: List[str],
    object_container_ids: Optional[set[str]] = None,
) -> Dict[str, Dict[str, str]]:
    """
    When Players/*.sav is absent alongside Level.sav, exclude world MapObject containers
    (storage chests, Feed Boxes, workbenches, guild chests) and cluster the remaining
    player-owned containers by ItemContainerSaveData creation proximity to match every player cleanly.
    """
    inferred_by_player: Dict[str, Dict[str, str]] = {}
    need_inference = [p for p in players_list if not any(existing_item_cids_by_player.get(p["id"], {}).values())]
    if not need_inference:
        return inferred_by_player

    already_claimed = {
        cid
        for cids in existing_item_cids_by_player.values()
        for cid in cids.values()
        if cid
    }
    excluded = (object_container_ids or set()) | already_claimed

    common_slot_nums = (42, 45, 48, 51, 54, 57, 60)
    tagged: List[Tuple[int, str, str, int, int, int]] = []  # (ics_idx, role, cid, score, slot_num, pop)

    for ics_idx, (cid, entry) in enumerate(item_containers.items()):
        if cid in excluded:
            continue
        val = entry.get("value", {})
        slot_num = int(_val(val.get("SlotNum"), 0) or 0)
        if slot_num not in (42, 45, 48, 51, 54, 57, 60, 230, 240, 250, 260, 300, 9, 6, 5, 4, 3, 2):
            continue
        items = _read_item_container(item_containers, cid)
        pop = len(items)
        if slot_num in common_slot_nums:
            bag_score, _ = _score_bag_container(items)
            tagged.append((ics_idx, "common", cid, bag_score, slot_num, pop))
        elif slot_num >= 230:
            tagged.append((ics_idx, "essential", cid, pop, slot_num, pop))
        elif slot_num == 9:
            tagged.append((ics_idx, "armor", cid, pop, slot_num, pop))
        elif slot_num == 6:
            if pop == 0 or all(_looks_like_weapon_id(it["itemId"]) for it in items):
                tagged.append((ics_idx, "weapon", cid, pop, slot_num, pop))
        elif slot_num in (2, 3, 4, 5) and _looks_like_food_pouch(items, slot_num):
            # Ignore populated 2..4 supply chests unless genuinely food; allow empty SlotNum==5 player FoodEquip pouch
            if pop > 0 or slot_num == 5:
                tagged.append((ics_idx, "food", cid, pop, slot_num, pop))

    # Group player containers into contiguous creation clusters (all 5 player containers sit within <= 16 indices)
    clusters: List[Dict[str, Any]] = []
    for ics_idx, role, cid, score, slot_num, pop in tagged:
        placed = False
        for cl in reversed(clusters):
            if ics_idx - cl["last_idx"] <= 16 and role not in cl["roles"]:
                cl["roles"][role] = cid
                cl["meta"][role] = (score, slot_num, pop)
                cl["last_idx"] = ics_idx
                placed = True
                break
        if not placed:
            clusters.append({
                "start_idx": ics_idx,
                "last_idx": ics_idx,
                "roles": {role: cid},
                "meta": {role: (score, slot_num, pop)},
            })

    # Keep genuine player clusters (must contain at least common or essential)
    player_clusters = [c for c in clusters if "common" in c["roles"] or "essential" in c["roles"]]

    def _cluster_rank(cl: Dict[str, Any]) -> Tuple[int, int, int, int]:
        meta = cl["meta"]
        ess_pop = meta.get("essential", (0, 0, 0))[2]
        com_score, com_slots, com_pop = meta.get("common", (0, 42, 0))
        arm_pop = meta.get("armor", (0, 0, 0))[2]
        wpn_pop = meta.get("weapon", (0, 0, 0))[2]
        food_pop = meta.get("food", (0, 0, 0))[2]
        prog = ess_pop * 10 + max(0, com_slots - 42) * 3 + (arm_pop + wpn_pop + food_pop) * 4 + com_score
        return (-prog, -(com_pop + ess_pop), cl["start_idx"], len(cl["roles"]))

    if len(player_clusters) >= len(need_inference):
        player_clusters.sort(key=_cluster_rank)
        need_sorted = sorted(need_inference, key=lambda p: (-int(p.get("level", 1)), -int(p.get("xp", 0)), p["id"]))
        for idx, pl in enumerate(need_sorted):
            if idx < len(player_clusters):
                inferred_by_player[pl["id"]] = dict(player_clusters[idx]["roles"])
        return inferred_by_player

    # Fallback role-by-role ranking if cluster structure is split/incomplete
    by_role: Dict[str, List[Tuple[int, int, int, str]]] = {r: [] for r in ("common", "essential", "armor", "weapon", "food")}
    for ics_idx, role, cid, score, slot_num, pop in tagged:
        by_role[role].append((score, pop, slot_num, cid))
    for role in by_role:
        if role == "common":
            by_role[role].sort(key=lambda x: (-x[2], -x[0], -x[1], x[3]))
        else:
            by_role[role].sort(key=lambda x: (-x[1], -x[2], x[3]))

    need_sorted = sorted(need_inference, key=lambda p: (-int(p.get("level", 1)), -int(p.get("xp", 0)), p["id"]))
    for idx, pl in enumerate(need_sorted):
        cids: Dict[str, str] = {}
        for role in ("common", "essential", "armor", "weapon", "food"):
            if idx < len(by_role[role]):
                cids[role] = by_role[role][idx][3]
        inferred_by_player[pl["id"]] = cids

    return inferred_by_player


def _build_player_item_views(
    item_containers: Dict[str, Dict[str, Any]],
    item_cids: Dict[str, str],
    warnings: Optional[List[str]] = None,
    owner_label: str = "",
) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]], Dict[str, Any]]:
    sfx = f" for {owner_label}" if owner_label else ""
    inv_items = _read_item_container(item_containers, item_cids.get("common", ""), warnings, f"CommonBag{sfx}") if item_cids.get("common") else []
    key_items = _read_item_container(item_containers, item_cids.get("essential", ""), warnings, f"EssentialKeyItems{sfx}") if item_cids.get("essential") else []

    weapon_items = _read_item_container(item_containers, item_cids["weapon"], warnings, f"WeaponLoadout{sfx}") if item_cids.get("weapon") else []
    max_w_idx = max([int(w.get("slotIndex", 0)) for w in weapon_items] + [3])
    weapons_arr: List[Optional[str]] = [None] * max(4, min(12, max_w_idx + 1))
    for w in weapon_items:
        si = int(w.get("slotIndex", 0))
        if 0 <= si < len(weapons_arr):
            weapons_arr[si] = w["itemId"]

    food_items = _read_item_container(item_containers, item_cids["food"], warnings, f"FoodEquip{sfx}") if item_cids.get("food") else []
    max_f_idx = max([int(f.get("slotIndex", 0)) for f in food_items] + [4])
    food_arr: List[Optional[Dict[str, Any]]] = [None] * max(5, min(10, max_f_idx + 1))
    for f_item in food_items:
        si = int(f_item.get("slotIndex", 0))
        if 0 <= si < len(food_arr):
            food_arr[si] = f_item

    armor_map = (
        {a["slotIndex"]: a["itemId"] for a in _read_item_container(item_containers, item_cids["armor"], warnings, f"EquipArmor{sfx}")}
        if item_cids.get("armor")
        else {}
    )
    accessories_arr: List[Optional[str]] = [
        armor_map.get(2),
        armor_map.get(3),
        armor_map.get(6),
        armor_map.get(7),
    ]
    equipment = {
        "weapons": weapons_arr,
        "accessories": accessories_arr,
        "food": food_arr,
        "head": armor_map.get(0),
        "body": armor_map.get(1),
        "shield": armor_map.get(4),
        "glider": armor_map.get(5),
        "sphereModule": armor_map.get(8),
    }
    return inv_items, key_items, equipment


def _sanitize_base_name(raw_name: Any, idx: int) -> str:
    text = str(raw_name or "").strip()
    if not text or "テンプレート" in text or _CJK_RE.search(text):
        return f"Base #{idx + 1}"
    return text


def _list_player_sav_files(players_dir: str) -> List[str]:
    if not os.path.isdir(players_dir):
        return []
    skip_names = {"localdata.sav", "level.sav", "levelmeta.sav", "worldoption.sav", "globalpalstorage.sav"}
    out: List[str] = []
    for fname in sorted(os.listdir(players_dir)):
        low = fname.lower()
        if not low.endswith(".sav") or low.endswith("_dps.sav") or low in skip_names:
            continue
        full = os.path.join(players_dir, fname)
        if os.path.isfile(full):
            out.append(full)
    return out


def _parse_world_folder(save_dir: str, platform: str = "steam", gps_override: Optional[str] = None) -> Dict[str, Any]:
    level_sav = os.path.join(save_dir, "Level.sav")
    if not os.path.isfile(level_sav):
        raise FileNotFoundError(f"Level.sav not found inside {save_dir}")

    file_diagnostics: List[Dict[str, Any]] = []
    warnings: List[str] = []

    gvas, _, level_meta = _load_gvas_with_meta(level_sav)
    level_meta["relativePath"] = "Level.sav"
    file_diagnostics.append(level_meta)

    for extra_name in ("LevelMeta.sav", "WorldOption.sav", "LocalData.sav"):
        extra_path = os.path.join(save_dir, extra_name)
        if os.path.isfile(extra_path):
            file_diagnostics.append(_inspect_file_diagnostic(extra_path, extra_name))

    wsd = gvas.properties.get("worldSaveData", {}).get("value", {})

    # Index CharacterContainerSaveData (using _get_array_values!)
    char_containers = _get_array_values(wsd.get("CharacterContainerSaveData"))
    container_slots: Dict[str, Dict[str, int]] = {}
    container_slot_nums: Dict[str, int] = {}
    for entry in char_containers:
        if not isinstance(entry, dict):
            continue
        cid = _uuid_str(entry.get("key", {}).get("ID"))
        val = entry.get("value", {})
        slots = _get_array_values(val.get("Slots"))
        container_slot_nums[cid] = int(_val(val.get("SlotNum"), len(slots)) or len(slots))
        slot_map: Dict[str, int] = {}
        for idx, slot in enumerate(slots):
            raw_data = _val(slot.get("RawData"), {}) if isinstance(slot, dict) else {}
            inst_id = _uuid_str(raw_data.get("instance_id") if isinstance(raw_data, dict) else None)
            if inst_id and inst_id != ZERO_GUID:
                s_idx = int(_val(slot.get("SlotIndex"), idx)) if isinstance(slot, dict) else idx
                slot_map[inst_id] = s_idx
        container_slots[cid] = slot_map

    # Index ItemContainerSaveData & count non-empty containers
    item_containers_raw = _get_array_values(wsd.get("ItemContainerSaveData"))
    item_containers: Dict[str, Dict[str, Any]] = {}
    non_empty_item_containers = 0
    for entry in item_containers_raw:
        if not isinstance(entry, dict):
            continue
        cid = _uuid_str(entry.get("key", {}).get("ID"))
        if cid:
            item_containers[cid] = entry
            slots = _get_array_values(entry.get("value", {}).get("Slots"))
            if any(_decode_item_slot(s, idx) is not None for idx, s in enumerate(slots) if isinstance(s, dict)):
                non_empty_item_containers += 1

    # Decode GroupSaveDataMap (Guilds + member names)
    decoded_groups, _ = _decode_groups(wsd, warnings)
    guild_records = [g for g in decoded_groups if "Guild" in str(g.get("groupType")) or g.get("players")]
    guild_player_names: Dict[str, str] = {}
    guild_by_player: Dict[str, Dict[str, Any]] = {}
    for gr in guild_records:
        for gp in gr.get("players", []):
            puid = _uuid_str(gp.get("player_uid"))
            pname = str(gp.get("player_info", {}).get("player_name") or "").strip()
            if puid:
                if pname:
                    guild_player_names[puid] = pname
                guild_by_player[puid] = gr

    # Parse ALL Base Camps (strict English sanitization, no CJK template leaks)
    base_container_to_index: Dict[str, int] = {}
    base_camps = _get_array_values(wsd.get("BaseCampSaveData"))
    base_entries = []
    guild_base_map: Dict[str, List[Dict[str, Any]]] = {}
    for idx, bc in enumerate(base_camps):
        if not isinstance(bc, dict):
            continue
        bc_val = bc.get("value", {})
        raw_bc = _val(bc_val.get("RawData"), {})
        raw_name = (raw_bc.get("name") if isinstance(raw_bc, dict) else None) or ""
        bc_name = _sanitize_base_name(raw_name, idx)
        trans = raw_bc.get("transform", {}).get("translation", {}) if isinstance(raw_bc, dict) else {}
        unreal_x = float(trans.get("x", 0.0) or 0.0)
        unreal_y = float(trans.get("y", 0.0) or 0.0)
        coord_x = round(unreal_x / 100.0)
        coord_y = round(unreal_y / 100.0)
        map_x = round((unreal_y - 157664.0) / 459.0)
        map_y = round((unreal_x + 123888.0) / 459.0)
        group_owner_id = _uuid_str(raw_bc.get("group_id_belong_to")) if isinstance(raw_bc, dict) else ""
        worker_cid = _uuid_str(
            _val(bc_val.get("WorkerDirector", {}).get("value", {}).get("RawData", {}), {}).get("container_id")
            if isinstance(bc_val.get("WorkerDirector"), dict)
            else None
        )
        if worker_cid:
            base_container_to_index[worker_cid] = idx + 1
        worker_slots = max(20, container_slot_nums.get(worker_cid, 20)) if worker_cid else 20
        owner_guild = next((gr for gr in guild_records if gr.get("groupId") == group_owner_id), None)
        bc_level = int(owner_guild.get("base_camp_level") or 25) if owner_guild else 25
        base_obj = {
            "id": f"base-{idx + 1}",
            "name": bc_name,
            "region": "World Base",
            "coordX": coord_x,
            "coordY": coord_y,
            "unrealX": round(unreal_x, 1),
            "unrealY": round(unreal_y, 1),
            "mapX": map_x,
            "mapY": map_y,
            "workerSlots": worker_slots,
            "level": bc_level,
        }
        base_entries.append(base_obj)
        if group_owner_id:
            guild_base_map.setdefault(group_owner_id, []).append(base_obj)

    primary_guild = guild_records[0] if guild_records else None
    raw_guild_name = str(primary_guild.get("guild_name") or "").strip() if primary_guild else ""
    primary_guild_name = (
        raw_guild_name
        if raw_guild_name and not _CJK_RE.search(raw_guild_name)
        else "World Guild"
    )
    admin_uid = _uuid_str(primary_guild.get("admin_player_uid")) if primary_guild else ""
    guilds_out: List[Dict[str, Any]] = []
    if guild_records:
        for g_idx, gr in enumerate(guild_records):
            gid = gr.get("groupId") or f"guild-{g_idx + 1}"
            rname = str(gr.get("guild_name") or "").strip()
            gname = rname if rname and not _CJK_RE.search(rname) else (f"Guild #{g_idx + 1}" if g_idx > 0 else "World Guild")
            g_admin = _uuid_str(gr.get("admin_player_uid"))
            g_members = [
                {
                    "playerUid": _uuid_str(gp.get("player_uid")),
                    "name": str(gp.get("player_info", {}).get("player_name") or "Player").strip(),
                }
                for gp in gr.get("players", [])
                if _uuid_str(gp.get("player_uid"))
            ]
            member_count = len(g_members) or len(gr.get("individual_character_handle_ids", []) or []) or (1 if g_idx == 0 else 0)
            g_bases = guild_base_map.get(gid) or (base_entries if g_idx == 0 else [])
            guilds_out.append({
                "id": gid,
                "name": gname,
                "leaderName": guild_player_names.get(g_admin, g_members[0]["name"] if g_members else "Player"),
                "memberCount": member_count,
                "baseCampLevel": int(gr.get("base_camp_level") or 0) or None,
                "members": g_members,
                "bases": g_bases,
            })
    else:
        guilds_out.append({
            "id": "guild-1",
            "name": primary_guild_name,
            "leaderName": guild_player_names.get(admin_uid, "Player"),
            "memberCount": 1,
            "bases": base_entries,
        })

    # Index CharacterSaveParameterMap
    char_map = _get_array_values(wsd.get("CharacterSaveParameterMap"))
    char_by_uid: Dict[str, Dict[str, Any]] = {}
    level_player_entries: Dict[str, Tuple[str, Dict[str, Any]]] = {}  # player_uid -> (inst_id, raw_obj)
    for entry in char_map:
        if not isinstance(entry, dict):
            continue
        inst_id = _uuid_str(entry.get("key", {}).get("InstanceId"))
        p_uid_key = _uuid_str(entry.get("key", {}).get("PlayerUId"))
        val = entry.get("value", {}).get("RawData", {}).get("value", {})
        if inst_id and isinstance(val, dict):
            char_by_uid[inst_id] = val
            sp = val.get("object", {}).get("SaveParameter", {}).get("value", {})
            if isinstance(sp, dict) and _val(sp.get("IsPlayer"), False):
                if p_uid_key and p_uid_key != ZERO_GUID:
                    level_player_entries[p_uid_key] = (inst_id, val)

    # Parse Players/*.sav (case-insensitive extension, excluding *_dps.sav and root .savs)
    players_dir = os.path.join(save_dir, "Players")
    player_files = _list_player_sav_files(players_dir)

    players_out: List[Dict[str, Any]] = []
    party_container_ids: Dict[str, str] = {}
    palbox_container_ids: Dict[str, str] = {}
    dim_container_ids: Dict[str, str] = {}
    item_cids_by_player: Dict[str, Dict[str, str]] = {}
    seen_player_uids: set[str] = set()
    players_from_sav_count = 0

    # Authentic effigy keys matching bundled public/assets/data/relic_data.json
    effigy_keys = [
        "capture_power", "hunger_reduction", "swim_speed", "food_decay_reduction",
        "jump_power", "glider_speed", "climb_speed", "status_ailment_resist",
        "stamina_reduction", "sphere_homing", "exp_bonus", "rainbow_passive_rate",
        "move_speed",
    ]
    any_per_type_effigies = False

    def _find_first_prop(mapping: Dict[str, Any], candidates: Tuple[str, ...]) -> Tuple[Optional[str], Any]:
        for cand in candidates:
            if cand in mapping:
                return cand, mapping[cand]
        lower_map = {str(k).lower(): k for k in mapping.keys()}
        for cand in candidates:
            hit = lower_map.get(cand.lower())
            if hit is not None:
                return hit, mapping[hit]
        return None, None

    def _read_relic_state(psd_dict: Optional[Dict[str, Any]]) -> Tuple[Optional[int], str, Dict[str, int], Dict[str, Any]]:
        """Read authentic relic/effigy fields without fabricating fake 20-cap buckets."""
        if not psd_dict:
            return None, "unavailable", {}, {"relicLocation": None, "relicKeys": [], "recordDataKeys": [], "perTypeSource": None}
        rec_raw = psd_dict.get("RecordData")
        rec_val = rec_raw.get("value", {}) if isinstance(rec_raw, dict) else {}
        if isinstance(rec_val, dict) and isinstance(rec_val.get("Struct"), dict):
            rec_dict = rec_val["Struct"]
        elif isinstance(rec_val, dict):
            rec_dict = rec_val
        else:
            rec_dict = {}

        relic_keys_found = [str(k) for k in psd_dict.keys() if "relic" in str(k).lower() or "effig" in str(k).lower()]
        rec_relic_keys = [str(k) for k in rec_dict.keys() if "relic" in str(k).lower() or "effig" in str(k).lower()]

        r_key, r_prop = _find_first_prop(psd_dict, ("RelicPossessNum", "RelicObtainNum"))
        r_loc: Optional[str] = f"SaveData.{r_key}" if r_key else None
        if r_prop is None and rec_dict:
            rk2, rp2 = _find_first_prop(rec_dict, ("RelicPossessNum", "RelicObtainNum"))
            if rp2 is not None:
                r_key, r_prop = rk2, rp2
                r_loc = f"SaveData.RecordData.{rk2}"

        relic_num: Optional[int] = None
        if r_prop is not None:
            relic_num = max(0, int(_val(r_prop, 0) or 0))

        # Check for genuine per-type effigy records: combine RelicPossessNumMap & RelicObtainForInstanceFlagByType
        possess_counts: Dict[str, int] = {}
        obtained_counts: Dict[str, int] = {}
        per_type_src: Optional[str] = None
        for scope_name, scope_dict in (("RecordData", rec_dict), ("SaveData", psd_dict)):
            for cand_map in ("RelicPossessNumMap", "RelicEnhanceLevelMap", "RelicLevelMap", "EffigyLevelMap", "EffigyRankMap", "RelicTypeLevelMap"):
                if cand_map in scope_dict:
                    raw_map = scope_dict[cand_map]
                    vals = raw_map.get("value", raw_map) if isinstance(raw_map, dict) else raw_map
                    if isinstance(vals, list):
                        for entry in vals:
                            if isinstance(entry, dict) and "key" in entry and "value" in entry:
                                ek = _relic_enum_to_id(entry["key"])
                                ev = max(0, int(_val(entry["value"], 0) or 0))
                                if ek:
                                    possess_counts[ek] = max(possess_counts.get(ek, 0), ev)
                        if possess_counts and not per_type_src:
                            per_type_src = f"{scope_name}.{cand_map}"
                            break
            if per_type_src:
                break

        for scope_name, scope_dict in (("RecordData", rec_dict), ("SaveData", psd_dict)):
            if "RelicObtainForInstanceFlagByType" in scope_dict:
                raw_bt = _val(scope_dict["RelicObtainForInstanceFlagByType"], {})
                bt_vals = raw_bt.get("values", []) if isinstance(raw_bt, dict) else []
                if isinstance(bt_vals, list):
                    for item in bt_vals:
                        if not isinstance(item, dict):
                            continue
                        ek = _relic_enum_to_id(item.get("Type"))
                        flags = _val(item.get("Flags"), [])
                        if ek and isinstance(flags, list):
                            true_cnt = sum(1 for f in flags if isinstance(f, dict) and _val(f.get("value"), False))
                            obtained_counts[ek] = max(obtained_counts.get(ek, 0), true_cnt)
                    if obtained_counts and not per_type_src:
                        per_type_src = f"{scope_name}.RelicPossessNumMap"
                break

        eff_counts: Dict[str, int] = {}
        eff_out: Dict[str, int] = {}
        if possess_counts or obtained_counts:
            for ek in effigy_keys:
                if ek in possess_counts or ek in obtained_counts:
                    raw_c = max(possess_counts.get(ek, 0), obtained_counts.get(ek, 0))
                    eff_counts[ek] = raw_c
                    eff_out[ek] = _relic_count_to_rank(ek, raw_c)
            for ek in set(possess_counts.keys()) | set(obtained_counts.keys()):
                if ek not in eff_out:
                    raw_c = max(possess_counts.get(ek, 0), obtained_counts.get(ek, 0))
                    eff_counts[ek] = raw_c
                    eff_out[ek] = _relic_count_to_rank(ek, raw_c)

        meta = {
            "relicLocation": r_loc,
            "relicKeys": sorted(set(relic_keys_found + [f"RecordData.{k}" for k in rec_relic_keys])),
            "recordDataKeys": sorted(str(k) for k in rec_dict.keys())[:40],
            "perTypeSource": per_type_src,
            "rawRelicCounts": eff_counts,
            "rawRelicRanks": dict(eff_out),
        }
        if eff_out:
            return relic_num if relic_num is not None else sum(eff_counts.values()), "per_type", eff_out, meta
        if relic_num is not None:
            return relic_num, "legacy_count_only", {}, meta
        return 0, "legacy_count_only", {}, meta

    def _build_player_profile(
        player_uid: str,
        inst_uid: str,
        psd: Optional[Dict[str, Any]],
        fallback_idx: int,
        item_cids: Dict[str, str],
        player_sav_file: Optional[str] = None,
    ) -> Dict[str, Any]:
        nonlocal any_per_type_effigies
        p_param = char_by_uid.get(inst_uid, {}).get("object", {}).get("SaveParameter", {}).get("value", {})
        raw_nick = str(_val(p_param.get("NickName"), "") or guild_player_names.get(player_uid) or f"Player {fallback_idx + 1}")
        p_lv = max(1, min(255, int(_val(p_param.get("Level"), 1) or 1)))
        p_xp = int(_val(p_param.get("Exp"), 0) or 0)
        p_hunger = max(0, min(9999, int(float(_val(p_param.get("FullStomach"), 100) or 100))))

        got_pts = _parse_status_point_list(_val(p_param.get("GotStatusPointList"), {}))
        ex_pts = _parse_status_point_list(_val(p_param.get("GotExStatusPointList"), {}))

        elix_hp = ex_pts.get(STATUS_NAME_HP, 0)
        elix_atk = ex_pts.get(STATUS_NAME_ATK, 0)
        elix_stam = ex_pts.get(STATUS_NAME_SP, 0)
        elix_wt = ex_pts.get(STATUS_NAME_WEIGHT, 0)
        elix_work = ex_pts.get(STATUS_NAME_WORK, 0)

        stat_hp = 500 + (got_pts.get(STATUS_NAME_HP, 0) + elix_hp) * 100
        stat_stam = 100 + (got_pts.get(STATUS_NAME_SP, 0) + elix_stam) * 10
        stat_atk = 100 + (got_pts.get(STATUS_NAME_ATK, 0) + elix_atk) * 2
        stat_wt = 300 + (got_pts.get(STATUS_NAME_WEIGHT, 0) + elix_wt) * 50
        stat_work = 100 + (got_pts.get(STATUS_NAME_WORK, 0) + elix_work) * 50

        hp_raw = _val(p_param.get("Hp"), {})
        hp_num = int(_val(hp_raw.get("Value"), stat_hp * 1000) if isinstance(hp_raw, dict) else (hp_raw or stat_hp * 1000))
        cur_hp = max(1, hp_num // 1000 if hp_num > 10000 else hp_num)
        max_hp = max(stat_hp, cur_hp)

        if psd is not None:
            tech_key, tech_prop = _find_first_prop(psd, ("UnlockedRecipeTechnologyNames",))
            raw_techs = _get_array_values(tech_prop)
            unlocked_techs = [str(_val(t, "")).strip() for t in raw_techs if str(_val(t, "")).strip()]

            pt_key, pt_prop = _find_first_prop(psd, ("TechnologyPoint", "technologyPoint"))
            tech_points = max(0, int(_val(pt_prop, 0) or 0)) if pt_prop is not None else 0

            apt_key, apt_prop = _find_first_prop(psd, ("bossTechnologyPoint", "BossTechnologyPoint"))
            ancient_points = max(0, int(_val(apt_prop, 0) or 0)) if apt_prop is not None else 0

            relic_num, effigy_mode, effigies_map, relic_meta = _read_relic_state(psd)
            if effigy_mode == "per_type":
                any_per_type_effigies = True
            rec_raw = psd.get("RecordData")
            rec_val = rec_raw.get("value", {}) if isinstance(rec_raw, dict) else {}
            rec_dict = rec_val["Struct"] if isinstance(rec_val, dict) and isinstance(rec_val.get("Struct"), dict) else (rec_val if isinstance(rec_val, dict) else {})
            bounty_token_ids, defeated_boss_flags, toggleable_bounty_ids = _read_bounty_tokens_from_record(rec_dict)
            completed_missions = [
                str(x).strip()
                for x in (_get_array_values(psd.get("CompletedQuestArray_FullRelease")) or _get_array_values(psd.get("CompletedQuestArray")))
                if str(x).strip()
            ]
            ordered_missions = []
            for oq in _get_array_values(psd.get("OrderedQuestArray_FullRelease")) or _get_array_values(psd.get("OrderedQuestArray")):
                if isinstance(oq, dict):
                    qname = str(_val(oq.get("QuestName"), "")).strip()
                    if qname:
                        ordered_missions.append(qname)
                elif str(oq).strip():
                    ordered_missions.append(str(oq).strip())
            unlocked_ft = [
                str(_val(e.get("key"), "")).strip()
                for e in (rec_dict.get("FastTravelPointUnlockFlag", {}).get("value", []) if isinstance(rec_dict.get("FastTravelPointUnlockFlag"), dict) else [])
                if isinstance(e, dict) and bool(_val(e.get("value"), False)) and str(_val(e.get("key"), "")).strip()
            ]
            defeated_towers = [
                str(_val(e.get("key"), "")).strip()
                for e in (rec_dict.get("TowerBossDefeatFlag", {}).get("value", []) if isinstance(rec_dict.get("TowerBossDefeatFlag"), dict) else [])
                if isinstance(e, dict) and bool(_val(e.get("value"), False)) and str(_val(e.get("key"), "")).strip()
            ]
            collected_relics = [
                str(_val(e.get("key"), "")).strip()
                for e in (rec_dict.get("RelicObtainForInstanceFlag", {}).get("value", []) if isinstance(rec_dict.get("RelicObtainForInstanceFlag"), dict) else [])
                if isinstance(e, dict) and bool(_val(e.get("value"), False)) and str(_val(e.get("key"), "")).strip()
            ]
            player_data_source = "players_sav"
            raw_fields = {
                "techKey": tech_key,
                "techCount": len(unlocked_techs),
                "techPointKey": pt_key,
                "ancientTechPointKey": apt_key,
                "saveDataKeys": sorted(str(k) for k in psd.keys())[:60],
                "defeatedBossCount": len(defeated_boss_flags),
                "bountyTokenCount": len(bounty_token_ids),
                **relic_meta,
            }
        else:
            unlocked_techs = []
            tech_points = 0
            ancient_points = 0
            relic_num, effigy_mode, effigies_map = None, "unavailable", {}
            bounty_token_ids, defeated_boss_flags, toggleable_bounty_ids = [], [], []
            completed_missions, ordered_missions, unlocked_ft, defeated_towers, collected_relics = [], [], [], [], []
            player_data_source = "level_sav_only"
            raw_fields = {
                "techKey": None,
                "techCount": 0,
                "techPointKey": None,
                "ancientTechPointKey": None,
                "relicLocation": None,
                "relicKeys": [],
                "recordDataKeys": [],
                "saveDataKeys": [],
                "perTypeSource": None,
                "defeatedBossCount": 0,
                "bountyTokenCount": 0,
            }

        in_level_map = bool(inst_uid and inst_uid in char_by_uid)
        owner_tag = raw_nick
        if player_sav_file:
            owner_tag = f"{raw_nick} ({player_sav_file}" + ("" if in_level_map else " — not in Level.sav") + ")"
        inv_items, key_items, equipment = _build_player_item_views(item_containers, item_cids, warnings, owner_label=owner_tag)

        return {
            "id": player_uid,
            "name": raw_nick,
            "playerUid": player_uid,
            "guildId": guilds_out[0]["id"],
            "level": p_lv,
            "xp": p_xp,
            "xpNext": 100000,
            "hp": cur_hp,
            "maxHp": max_hp,
            "stamina": stat_stam,
            "maxStamina": stat_stam,
            "hunger": p_hunger,
            "maxHunger": 100,
            "stats": {
                "hp": max_hp,
                "attack": stat_atk,
                "stamina": stat_stam,
                "carryWeight": stat_wt,
                "workSpeed": stat_work,
                "defense": 100 + p_lv * 2,
                "elixirsHp": elix_hp,
                "elixirsAtk": elix_atk,
                "elixirsStam": elix_stam,
                "elixirsWeight": elix_wt,
                "elixirsWork": elix_work,
            },
            "techPoints": tech_points,
            "ancientTechPoints": ancient_points,
            "lastActive": time.strftime("%Y-%m-%d %H:%M"),
            "inventory": inv_items,
            "keyItems": key_items,
            "equipment": equipment,
            "unlockedTechIds": unlocked_techs,
            "effigies": effigies_map,
            "relicPossessNum": relic_num,
            "effigyMode": effigy_mode,
            "bountyTokenIds": bounty_token_ids,
            "defeatedBossFlags": defeated_boss_flags,
            "toggleableBountyIds": toggleable_bounty_ids,
            "unlockedFastTravelIds": unlocked_ft,
            "defeatedTowerIds": defeated_towers,
            "collectedRelicIds": collected_relics,
            "playerDataSource": player_data_source,
            "playerSavFile": player_sav_file,
            "rawPlayerFields": raw_fields,
            "completedMissionIds": completed_missions,
            "orderedMissionIds": ordered_missions,
        }

    for idx, pf in enumerate(player_files):
        fname = os.path.basename(pf)
        try:
            pgvas, _, pmeta = _load_gvas_with_meta(pf)
            pmeta["relativePath"] = f"Players/{fname}"
            file_diagnostics.append(pmeta)
        except Exception as exc:
            err_diag = _inspect_file_diagnostic(pf, f"Players/{fname}")
            err_diag["status"] = "error"
            err_diag["error"] = str(exc)
            file_diagnostics.append(err_diag)
            warnings.append(f"Failed parsing Players/{fname}: {exc}")
            continue

        players_from_sav_count += 1
        psd = pgvas.properties.get("SaveData", {}).get("value", {})
        player_uid = _uuid_str(_val(psd.get("IndividualId", {}).get("value", {}).get("PlayerUId")))
        inst_uid = _uuid_str(_val(psd.get("IndividualId", {}).get("value", {}).get("InstanceId")))
        if not player_uid:
            player_uid = os.path.splitext(fname)[0].lower()

        party_cid = _uuid_str(_val(psd.get("OtomoCharacterContainerId", {}).get("value", {}).get("ID")))
        palbox_cid = _uuid_str(_val(psd.get("PalStorageContainerId", {}).get("value", {}).get("ID")))
        dim_cid = _uuid_str(_val(psd.get("DimensionPalStorageContainerId", {}).get("value", {}).get("ID")))

        if party_cid:
            party_container_ids[party_cid] = player_uid
        if palbox_cid:
            palbox_container_ids[palbox_cid] = player_uid
        if dim_cid:
            dim_container_ids[dim_cid] = player_uid

        inv_info = _val(psd.get("InventoryInfo"), {})
        item_cids = {
            "common": _uuid_str(_val(inv_info.get("CommonContainerId", {}).get("value", {}).get("ID"))) if isinstance(inv_info, dict) else "",
            "essential": _uuid_str(_val(inv_info.get("EssentialContainerId", {}).get("value", {}).get("ID"))) if isinstance(inv_info, dict) else "",
            "weapon": _uuid_str(_val(inv_info.get("WeaponLoadOutContainerId", {}).get("value", {}).get("ID"))) if isinstance(inv_info, dict) else "",
            "armor": _uuid_str(_val(inv_info.get("PlayerEquipArmorContainerId", {}).get("value", {}).get("ID"))) if isinstance(inv_info, dict) else "",
            "food": _uuid_str(_val(inv_info.get("FoodEquipContainerId", {}).get("value", {}).get("ID"))) if isinstance(inv_info, dict) else "",
        }
        item_cids_by_player[player_uid] = item_cids
        seen_player_uids.add(player_uid)
        players_out.append(_build_player_profile(player_uid, inst_uid, psd, idx, item_cids, f"Players/{fname}"))

    # Include any real players discovered in Level.sav CharacterSaveParameterMap who lacked Players/*.sav
    missing_sav_players: List[str] = []
    for p_uid, (inst_uid, _) in level_player_entries.items():
        if p_uid in seen_player_uids:
            continue
        seen_player_uids.add(p_uid)
        missing_sav_players.append(p_uid)
        item_cids_by_player[p_uid] = {}
        players_out.append(_build_player_profile(p_uid, inst_uid, None, len(players_out), {}))

    # When Players/*.sav was absent, infer character containers (party/palbox) by OwnerPlayerUId + container size
    if missing_sav_players:
        # Map each CharacterContainerSaveData CID to its owning players from CharacterSaveParameterMap
        cid_owner_counts: Dict[str, Dict[str, int]] = {}
        for inst_id, raw_obj in char_by_uid.items():
            sp = raw_obj.get("object", {}).get("SaveParameter", {}).get("value", {})
            if _val(sp.get("IsPlayer"), False):
                continue
            cid = _uuid_str(_val(sp.get("SlotId", {}).get("value", {}).get("ContainerId", {}).get("value", {}).get("ID")))
            owner = _uuid_str(_val(sp.get("OwnerPlayerUId")))
            if cid and owner and owner != ZERO_GUID:
                cid_owner_counts.setdefault(cid, {})
                cid_owner_counts[cid][owner] = cid_owner_counts[cid].get(owner, 0) + 1

        for cid, owners in cid_owner_counts.items():
            if cid in base_container_to_index or cid in party_container_ids or cid in palbox_container_ids or cid in dim_container_ids:
                continue
            top_owner = max(owners.items(), key=lambda kv: kv[1])[0]
            slot_num = container_slot_nums.get(cid, len(container_slots.get(cid, {})))
            if slot_num <= 5:
                party_container_ids[cid] = top_owner
            elif slot_num >= 100:
                palbox_container_ids[cid] = top_owner

        # Infer Inventory/Equipment containers for players without Players/*.sav
        object_cids = _extract_object_container_ids(wsd, item_containers)
        inferred_items = _infer_containers_for_level_only(
            players_out, item_containers, item_cids_by_player, warnings, object_container_ids=object_cids
        )
        for pl in players_out:
            pid = pl["id"]
            cids = inferred_items.get(pid)
            if cids and any(cids.values()):
                item_cids_by_player[pid] = cids
                inv_items, key_items, equipment = _build_player_item_views(item_containers, cids, warnings)
                pl["inventory"] = inv_items
                pl["keyItems"] = key_items
                pl["equipment"] = equipment

        warnings.append(
            f"Level.sav was loaded without Players/*.sav ({len(missing_sav_players)} player profile(s) built from Level.sav). "
            "Inventory, Key Items, Weapon, Armor, and Food containers were resolved from non-MapObject Level.sav ItemContainerSaveData clusters; "
            "upload the full save folder or Players/*.sav for exact Technology and Effigy bindings."
        )

    if not players_out:
        players_out.append({
            "id": "player-1",
            "name": "Save Owner",
            "playerUid": "00000000-0000-0000-0000-000000000001",
            "guildId": guilds_out[0]["id"],
            "level": 1,
            "xp": 0,
            "xpNext": 50,
            "hp": 500,
            "maxHp": 500,
            "stamina": 100,
            "maxStamina": 100,
            "hunger": 100,
            "maxHunger": 100,
            "stats": {
                "hp": 500, "attack": 100, "stamina": 100, "carryWeight": 300,
                "workSpeed": 100, "defense": 100, "elixirsHp": 0, "elixirsAtk": 0,
                "elixirsStam": 0, "elixirsWeight": 0, "elixirsWork": 0,
            },
            "techPoints": 0,
            "ancientTechPoints": 0,
            "lastActive": time.strftime("%Y-%m-%d %H:%M"),
            "inventory": [],
            "keyItems": [],
            "equipment": {
                "weapons": [None, None, None, None],
                "accessories": [None, None, None, None],
                "food": [None, None, None, None, None],
                "head": None, "body": None, "shield": None, "glider": None, "sphereModule": None,
            },
            "unlockedTechIds": [],
            "effigies": {},
            "completedMissionIds": [],
        })

    # Sort players so active/admin or highest-level player appears first
    players_out.sort(
        key=lambda p: (
            0 if p["id"] == admin_uid else 1,
            -int(p.get("level", 1)),
            -len(p.get("inventory", [])),
        )
    )

    default_owner = players_out[0]["id"]
    pals_out: List[Dict[str, Any]] = []
    orphan_pals_count = 0
    seen_pal_keys: set[Tuple[str, str]] = set()
    duplicate_uid_count = 0

    for inst_id, raw_obj in char_by_uid.items():
        obj = raw_obj.get("object", {})
        sp = obj.get("SaveParameter", {}).get("value", {})
        if _val(sp.get("IsPlayer"), False):
            continue

        cid = _uuid_str(_val(sp.get("SlotId", {}).get("value", {}).get("ContainerId", {}).get("value", {}).get("ID")))
        slot_idx = int(_val(sp.get("SlotId", {}).get("value", {}).get("SlotIndex"), 0) or 0)
        owner = _uuid_str(_val(sp.get("OwnerPlayerUId")))
        if not owner or owner == ZERO_GUID:
            owner = default_owner

        container = "palbox"
        base_idx: Optional[int] = None
        if cid in party_container_ids:
            container = "party"
            owner = party_container_ids[cid]
            slot_idx = container_slots.get(cid, {}).get(inst_id, slot_idx)
        elif cid in base_container_to_index:
            container = "base"
            base_idx = base_container_to_index[cid]
            owner = default_owner
            slot_idx = container_slots.get(cid, {}).get(inst_id, slot_idx)
        elif cid in dim_container_ids:
            container = "dimension"
            owner = dim_container_ids[cid]
            slot_idx = container_slots.get(cid, {}).get(inst_id, slot_idx)
        elif cid in palbox_container_ids:
            container = "palbox"
            owner = palbox_container_ids[cid]
            slot_idx = container_slots.get(cid, {}).get(inst_id, slot_idx)
        else:
            orphan_pals_count += 1
            continue

        dedup_key = (container, inst_id)
        if dedup_key in seen_pal_keys:
            duplicate_uid_count += 1
            continue
        seen_pal_keys.add(dedup_key)

        pals_out.append(
            _extract_pal_from_save_param(inst_id, obj, container, slot_idx, owner, base_idx)
        )

    # Parse standalone Dimensional Pal Storage (*_dps.sav) files if present
    dps_files: List[str] = []
    if os.path.isdir(players_dir):
        for fname in sorted(os.listdir(players_dir)):
            if not fname.lower().endswith("_dps.sav"):
                continue
            dps_path = os.path.join(players_dir, fname)
            if not os.path.isfile(dps_path):
                continue
            dps_files.append(fname)
            try:
                dps_pals, dps_meta = _load_dps_file_with_meta(dps_path, default_owner)
                dps_meta["relativePath"] = f"Players/{fname}"
                file_diagnostics.append(dps_meta)
                pals_out.extend(dps_pals)
            except Exception as exc:
                err_diag = _inspect_file_diagnostic(dps_path, f"Players/{fname}")
                err_diag["status"] = "error"
                err_diag["error"] = str(exc)
                file_diagnostics.append(err_diag)
                warnings.append(f"Failed parsing Players/{fname}: {exc}")

    gps_path = gps_override if (gps_override and os.path.isfile(gps_override)) else None
    if not gps_path:
        abs_save_dir = os.path.abspath(save_dir)
        parent_1 = os.path.dirname(abs_save_dir)
        parent_2 = os.path.dirname(parent_1)
        for cand_dir in (abs_save_dir, parent_1, parent_2):
            if not cand_dir or not os.path.isdir(cand_dir):
                continue
            for entry_name in os.listdir(cand_dir):
                if entry_name.lower() == "globalpalstorage.sav":
                    candidate = os.path.join(cand_dir, entry_name)
                    if os.path.isfile(candidate):
                        gps_path = candidate
                        break
            if gps_path:
                break

    if gps_path:
        try:
            gps_pals, gps_meta, gps_warnings = _load_gps_file_with_meta(gps_path, default_owner)
            gps_meta["relativePath"] = "GlobalPalStorage.sav"
            file_diagnostics.append(gps_meta)
            warnings.extend(gps_warnings)
            pals_out.extend(gps_pals)
        except Exception as exc:
            err_diag = _inspect_file_diagnostic(gps_path, "GlobalPalStorage.sav")
            err_diag["status"] = "error"
            err_diag["error"] = str(exc)
            file_diagnostics.append(err_diag)
            warnings.append(f"Failed parsing GlobalPalStorage.sav: {exc}")

    raw_fallbacks = _collect_raw_fallbacks(wsd)
    if raw_fallbacks:
        warnings.extend(f"Raw fallback property: {r}" for r in raw_fallbacks[:10])

    # Build container GUID + slot count audit list
    player_party_by_owner = {owner: cid for cid, owner in party_container_ids.items()}
    player_palbox_by_owner = {owner: cid for cid, owner in palbox_container_ids.items()}
    player_dim_by_owner = {owner: cid for cid, owner in dim_container_ids.items()}
    container_bindings = []
    for pl in players_out:
        pid = pl["id"]
        cids = item_cids_by_player.get(pid, {})
        has_sav = pid not in missing_sav_players and players_from_sav_count > 0
        equip = pl.get("equipment", {})
        armor_slots_count = (
            len([a for a in equip.get("accessories", []) if a])
            + sum(1 for k in ("head", "body", "shield", "glider", "sphereModule") if equip.get(k))
        )
        weapon_slots_count = len([w for w in equip.get("weapons", []) if w])
        food_slots_count = len([f for f in equip.get("food", []) if isinstance(f, dict) and f.get("itemId")])
        container_bindings.append({
            "playerUid": pid,
            "playerName": pl["name"],
            "source": "players_sav" if has_sav else "inferred_from_level_sav",
            "common": cids.get("common", ""),
            "essential": cids.get("essential", ""),
            "weapon": cids.get("weapon", ""),
            "armor": cids.get("armor", ""),
            "food": cids.get("food", ""),
            "party": player_party_by_owner.get(pid, ""),
            "palbox": player_palbox_by_owner.get(pid, ""),
            "dimension": player_dim_by_owner.get(pid, ""),
            "slotCounts": {
                "common": len(pl.get("inventory", [])),
                "essential": len(pl.get("keyItems", [])),
                "weapon": weapon_slots_count,
                "armor": armor_slots_count,
                "food": food_slots_count,
                "party": len([p for p in pals_out if p["container"] == "party" and p["ownerPlayerId"] == pid]),
                "palbox": len([p for p in pals_out if p["container"] == "palbox" and p["ownerPlayerId"] == pid]),
                "dimension": len([p for p in pals_out if p["container"] == "dimension" and p["ownerPlayerId"] == pid]),
            },
        })

    # Final deduplication pass across Level.sav, *_dps.sav, and GlobalPalStorage.sav
    final_pals: List[Dict[str, Any]] = []
    final_seen: set[Tuple[str, str]] = set()
    for p in pals_out:
        dk = (str(p.get("container", "")), str(p.get("uid", "")))
        if dk in final_seen:
            duplicate_uid_count += 1
            continue
        final_seen.add(dk)
        final_pals.append(p)
    pals_out = final_pals

    counts = {
        "playersFromSav": players_from_sav_count,
        "playersFromLevel": len(level_player_entries),
        "itemContainersTotal": len(item_containers),
        "nonEmptyItemContainers": non_empty_item_containers,
        "matchedInventoryContainers": sum(len([v for v in item_cids_by_player.get(p["id"], {}).values() if v]) for p in players_out),
        "characterSaveParameterMap": len(char_map),
        "palboxPals": len([p for p in pals_out if p["container"] == "palbox"]),
        "partyPals": len([p for p in pals_out if p["container"] == "party"]),
        "basePals": len([p for p in pals_out if p["container"] == "base"]),
        "dimensionPals": len([p for p in pals_out if p["container"] == "dimension"]),
        "globalPals": len([p for p in pals_out if p["container"] == "global"]),
        "orphanPals": orphan_pals_count,
        "duplicateUidCount": duplicate_uid_count,
        "baseCamps": len(base_camps),
        "groups": len(decoded_groups),
        "rawFallbacks": len(raw_fallbacks),
    }

    diagnostics = {
        "files": file_diagnostics,
        "counts": counts,
        "containerBindings": container_bindings,
        "warnings": warnings,
        "rawFallbacks": raw_fallbacks,
    }

    print(
        f"[palworld_bridge] Loaded {save_dir}: files={len(file_diagnostics)}, "
        f"players={len(players_out)} (sav={players_from_sav_count}, level={len(level_player_entries)}), "
        f"itemContainers={len(item_containers)} (nonEmpty={non_empty_item_containers}), "
        f"charParams={len(char_map)}, pals(party={counts['partyPals']}, palbox={counts['palboxPals']}, "
        f"base={counts['basePals']}, dim={counts['dimensionPals']}, global={counts['globalPals']}, "
        f"orphans={orphan_pals_count}, dups={duplicate_uid_count}), "
        f"warnings={len(warnings)}",
        file=sys.stderr,
    )

    world_name = os.path.basename(os.path.abspath(save_dir)) or "Palworld Save"
    return {
        "platform": platform,
        "savePath": os.path.abspath(level_sav),
        "saveDirPath": os.path.abspath(save_dir),
        "globalStoragePath": gps_path,
        "hasGlobalStorage": bool(gps_path),
        "hasDps": len(dps_files) > 0,
        "dpsFiles": dps_files,
        "worldName": world_name,
        "worldDay": 1,
        "predatesEffigyTypes": not any_per_type_effigies,
        "players": players_out,
        "pals": pals_out,
        "guilds": guilds_out,
        "upsCollections": [],
        "palboxCapacity": max(960, len([p for p in pals_out if p["container"] == "palbox"]) + 120),
        "diagnostics": diagnostics,
    }


def _find_pal_array_prop(props: Dict[str, Any]):
    for key in ("SaveParameterArray", "GlobalPalData", "SaveDataArray"):
        if props.get(key) is not None:
            return key, props.get(key)
    for key, val in props.items():
        if isinstance(val, dict) and val.get("type") == "ArrayProperty":
            inner = _get_array_values(val)
            if inner and isinstance(inner[0], dict) and "SaveParameter" in inner[0]:
                return key, val
    return None, None


def _extract_gps_item_uid(item: Dict[str, Any], prefix: str, idx: int, seen: set[str]) -> str:
    inst = item.get("InstanceId")
    cand = _uuid_str(inst)
    if cand and cand != ZERO_GUID and cand not in seen:
        seen.add(cand)
        return cand
    uid = f"{prefix}-{idx}-{uuid.uuid4().hex[:8]}"
    seen.add(uid)
    return uid


def _load_dps_file_with_meta(dps_path: str, owner_id: str = "player-1") -> Tuple[List[Dict[str, Any]], Dict[str, Any]]:
    gvas, _, meta = _load_gvas_with_meta(dps_path)
    _, save_prop = _find_pal_array_prop(gvas.properties)
    save_data = _get_array_values(save_prop)
    base_name = os.path.basename(dps_path)
    pals_out: List[Dict[str, Any]] = []
    seen_uids: set[str] = set()
    for idx, item in enumerate(save_data):
        if not isinstance(item, dict):
            continue
        sp_wrap = item.get("SaveParameter") or item
        sp = sp_wrap.get("value", sp_wrap) if isinstance(sp_wrap, dict) else {}
        char_id = str(_val(sp.get("CharacterID"), "") or "")
        if not char_id or char_id == "None":
            continue
        uid = _extract_gps_item_uid(item, f"dps-{base_name}", idx, seen_uids)
        pals_out.append(
            _extract_pal_from_save_param(uid, {"SaveParameter": sp_wrap}, "dimension", idx, owner_id)
        )
    return pals_out, meta


def _load_dps_file(dps_path: str, owner_id: str = "player-1") -> List[Dict[str, Any]]:
    pals, _ = _load_dps_file_with_meta(dps_path, owner_id)
    return pals


def _load_gps_file_with_meta(gps_path: str, owner_id: str = "player-1") -> Tuple[List[Dict[str, Any]], Dict[str, Any], List[str]]:
    gvas, _, meta = _load_gvas_with_meta(gps_path)
    props = gvas.properties
    save_prop = props.get("SaveParameterArray") if props.get("SaveParameterArray") is not None else props.get("GlobalPalData")
    if save_prop is None:
        _, save_prop = _find_pal_array_prop(props)
    save_data = _get_array_values(save_prop)
    pals_out: List[Dict[str, Any]] = []
    seen_uids: set[str] = set()
    skipped_empty = 0
    for idx, item in enumerate(save_data):
        if not isinstance(item, dict):
            continue
        sp_wrap = item.get("SaveParameter") or item
        sp = sp_wrap.get("value", sp_wrap) if isinstance(sp_wrap, dict) else {}
        char_id = str(_val(sp.get("CharacterID"), "") or "")
        if not char_id or char_id == "None":
            skipped_empty += 1
            continue
        uid = _extract_gps_item_uid(item, "gps", idx, seen_uids)
        pals_out.append(_extract_pal_from_save_param(uid, {"SaveParameter": sp_wrap}, "global", idx, owner_id))

    warnings: List[str] = []
    raw_fallbacks = _collect_raw_fallbacks(props)
    if raw_fallbacks:
        warnings.extend(f"GPS raw fallback: {r}" for r in raw_fallbacks[:10])
    if len(save_data) == 0:
        warnings.append(f"GlobalPalStorage.sav contains 0 SaveParameterArray entries (keys: {list(props.keys())}).")
    print(
        f"[palworld_bridge] Loaded GPS {os.path.basename(gps_path)}: totalSlots={len(save_data)}, occupiedPals={len(pals_out)}, emptySlots={skipped_empty}",
        file=sys.stderr,
    )
    return pals_out, meta, warnings


def _load_gps_file(gps_path: str, owner_id: str = "player-1") -> List[Dict[str, Any]]:
    pals, _, _ = _load_gps_file_with_meta(gps_path, owner_id)
    return pals


_CANONICAL_CHARACTER_IDS = {
    "robinhood_ground": "Robinhood_Ground",
    "ghostanglerfish": "GhostAnglerFish",
    "ghostanglerfish_fire": "GhostAnglerFish_Fire",
    "boss_kingwhale_otomo": "BOSS_KingWhale_otomo",
    "boss_worldtreedragon_otomo": "BOSS_WorldTreeDragon_otomo",
}

_IMMUTABLE_BOSS_ENTITY_IDS = {
    "boss_kingwhale_otomo",
    "boss_worldtreedragon_otomo",
}

_NO_SYNTHETIC_BOSS_PREFIX_RE = re.compile(
    r"^(?:predator_|gym_|summon_|raid_|quest_|yakushima)"
    r"|_(?:gold|flower|oilrig|tower|max)$"
    r"|_quest(?:_|$)",
    re.IGNORECASE,
)

_PALS_META_CACHE: Optional[Dict[str, Dict[str, Any]]] = None


def _load_pals_catalog_meta() -> Dict[str, Dict[str, Any]]:
    global _PALS_META_CACHE
    if _PALS_META_CACHE is not None:
        return _PALS_META_CACHE
    out: Dict[str, Dict[str, Any]] = {}
    candidates = [
        os.path.join(os.getcwd(), "public", "assets", "data", "pals.json"),
        os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "public", "assets", "data", "pals.json"),
    ]
    for path_cand in candidates:
        if not os.path.isfile(path_cand):
            continue
        try:
            with open(path_cand, "r", encoding="utf-8") as fh:
                data = json.load(fh)
            if isinstance(data, dict):
                for k, v in data.items():
                    if isinstance(v, dict):
                        raw_ws = v.get("work_suitability", {})
                        base_work: Dict[str, int] = {}
                        if isinstance(raw_ws, dict):
                            for rk, ak in WORK_SUITABILITY_TO_APP.items():
                                short_k = rk.split("::", 1)[1]
                                val_w = int(raw_ws.get(short_k, 0) or 0)
                                if val_w > 0:
                                    base_work[ak] = val_w
                        out[str(k).lower()] = {
                            "id": str(k),
                            "is_pal": bool(v.get("is_pal")),
                            "pal_deck_index": int(v.get("pal_deck_index", -1) or -1),
                            "work": base_work,
                        }
            if out:
                break
        except Exception:
            continue
    _PALS_META_CACHE = out
    return out


def _canonical_character_id(raw_id: Any) -> str:
    cid = str(raw_id or "Sheepball").strip() or "Sheepball"
    if cid.lower() in _CANONICAL_CHARACTER_IDS:
        return _CANONICAL_CHARACTER_IDS[cid.lower()]
    meta = _load_pals_catalog_meta().get(cid.lower())
    if meta:
        return meta["id"]
    return cid


def _resolve_save_character_id(raw_id: Any, is_alpha: bool) -> str:
    cid = _canonical_character_id(raw_id)
    low = cid.lower()
    if low in _IMMUTABLE_BOSS_ENTITY_IDS:
        return cid

    catalog = _load_pals_catalog_meta()
    has_boss_prefix = low.startswith("boss_")
    base_raw = cid[5:] if has_boss_prefix else cid
    base_canon = _canonical_character_id(base_raw)
    base_low = base_canon.lower()

    if is_alpha:
        if has_boss_prefix:
            return f"BOSS_{base_canon}" if not low.startswith("boss_") or base_low in _CANONICAL_CHARACTER_IDS or base_low in catalog else cid
        if _NO_SYNTHETIC_BOSS_PREFIX_RE.search(base_low):
            return cid
        boss_entry = catalog.get(f"boss_{base_low}")
        if boss_entry:
            return boss_entry["id"]
        base_entry = catalog.get(base_low)
        if base_entry is None:
            # Unknown/custom ID: allow BOSS_ prefix unless unsafe pattern matched above
            return f"BOSS_{base_canon}"
        if base_entry.get("is_pal") and base_entry.get("pal_deck_index", -1) > 0:
            return f"BOSS_{base_canon}"
        return cid

    if has_boss_prefix:
        if _NO_SYNTHETIC_BOSS_PREFIX_RE.search(base_low):
            return cid
        if base_low in catalog or not catalog:
            return base_canon
    return cid


def _patch_pal_into_save_param(sp: Dict[str, Any], pal: Dict[str, Any], experimental: bool = False):
    max_lvl = 255 if experimental else 80
    max_rank = 255 if experimental else 5
    max_bond = 255 if experimental else 100
    max_iv = 255 if experimental else 100
    max_soul = 255 if experimental else 20
    max_work = 255 if experimental else 10

    nickname = str(pal.get("nickname", "") or "")
    if nickname or "NickName" in sp:
        _set_prop(sp, "NickName", "StrProperty", nickname)
    is_alpha = bool(pal.get("isAlpha", False))
    _set_prop(
        sp,
        "CharacterID",
        "NameProperty",
        _resolve_save_character_id(pal.get("entityId", "Sheepball"), is_alpha),
    )
    _set_byte_prop(sp, "Level", max(1, min(max_lvl, int(pal.get("level", 1)))))
    _set_prop(sp, "Exp", "Int64Property", max(0, int(pal.get("xp", 0))))
    _set_byte_prop(sp, "Rank", max(1, min(max_rank, int(pal.get("rank", 0)) + 1)))

    gender = str(pal.get("gender", "Female"))
    if gender in ("Male", "Female"):
        _set_enum_prop(sp, "Gender", "EPalGenderType", f"EPalGenderType::{gender}")

    sp.pop("IsBoss", None)
    _set_bool_prop(sp, "IsRarePal", bool(pal.get("isLucky", False)))
    awakened_val = bool(pal.get("isAwakened", False))
    sp.pop("IsAwakened", None)
    _set_bool_prop(sp, "bIsAwakening", awakened_val)

    if bool(pal.get("favorite", False)):
        existing_fav = int(_val(sp.get("FavoriteIndex"), 0) or 0)
        _set_byte_prop(sp, "FavoriteIndex", max(1, existing_fav))
    else:
        sp.pop("FavoriteIndex", None)
        sp.pop("bFavoriteChangedByFriendship", None)

    _set_fixed_point_hp(sp, "Hp", max(1, int(pal.get("hp", 500))))
    if "MaxHp" in sp:
        _set_fixed_point_hp(sp, "MaxHp", max(1, int(pal.get("maxHp", pal.get("hp", 500)))))

    _set_prop(sp, "SanityValue", "FloatProperty", float(pal.get("san", 100)))
    _set_prop(sp, "FullStomach", "FloatProperty", float(pal.get("hunger", 100)))
    _set_prop(sp, "FriendshipPoint", "IntProperty", max(0, min(max_bond, int(pal.get("friendship", 50)))))

    ivs = pal.get("ivs", {})
    sp.pop("Talent_Melee", None)
    _set_byte_prop(sp, "Talent_HP", max(0, min(max_iv, int(ivs.get("hp", 50)))))
    _set_byte_prop(sp, "Talent_Shot", max(0, min(max_iv, int(ivs.get("attack", 50)))))
    _set_byte_prop(sp, "Talent_Defense", max(0, min(max_iv, int(ivs.get("defense", 50)))))

    souls = pal.get("souls", {})
    _set_byte_prop(sp, "Rank_HP", max(0, min(max_soul, int(souls.get("hp", 0)))))
    _set_byte_prop(sp, "Rank_Attack", max(0, min(max_soul, int(souls.get("attack", 0)))))
    _set_byte_prop(sp, "Rank_Defence", max(0, min(max_soul, int(souls.get("defense", 0)))))
    _set_byte_prop(sp, "Rank_CraftSpeed", max(0, min(max_soul, int(souls.get("workSpeed", 0)))))

    _set_array_prop(sp, "PassiveSkillList", "NameProperty", list(pal.get("passives", []))[:4])
    _set_array_prop(sp, "EquipWaza", "EnumProperty", list(pal.get("activeSkills", []))[:3])
    _set_array_prop(sp, "MasteredWaza", "EnumProperty", list(pal.get("learnedSkills", [])))

    work_overrides = pal.get("workOverrides", {})
    if isinstance(work_overrides, dict) and (work_overrides or "GotWorkSuitabilityAddRankList" in sp):
        if "GotWorkSuitabilityAddRankList" not in sp or not isinstance(sp["GotWorkSuitabilityAddRankList"], dict):
            sp["GotWorkSuitabilityAddRankList"] = {
                "array_type": "StructProperty",
                "id": None,
                "value": {
                    "prop_name": "GotWorkSuitabilityAddRankList",
                    "prop_type": "StructProperty",
                    "values": [],
                    "type_name": "PalWorkSuitabilityInfo",
                    "id": _to_guid(ZERO_GUID),
                },
                "type": "ArrayProperty",
            }
        val = sp["GotWorkSuitabilityAddRankList"].get("value")
        if isinstance(val, dict) and isinstance(val.get("values"), list):
            existing = {
                str(_val(item.get("WorkSuitability"), "")): item
                for item in val["values"]
                if isinstance(item, dict)
            }
            catalog_meta = _load_pals_catalog_meta()
            raw_cid = str(pal.get("entityId", "") or "")
            base_meta = catalog_meta.get(raw_cid.lower()) or (
                catalog_meta.get(raw_cid[5:].lower()) if raw_cid.upper().startswith("BOSS_") else None
            )
            base_work = base_meta.get("work", {}) if isinstance(base_meta, dict) else {}
            for app_key, rank_val in work_overrides.items():
                ws_enum = APP_TO_WORK_SUITABILITY.get(app_key)
                if not ws_enum:
                    continue
                base_val = int(base_work.get(app_key, 0) or 0)
                clamped_rank = max(0, min(max_work, int(rank_val) - base_val))
                if ws_enum in existing:
                    _set_prop(existing[ws_enum], "Rank", "IntProperty", clamped_rank)
                elif clamped_rank > 0:
                    new_ws = {
                        "WorkSuitability": {
                            "id": None,
                            "value": {"type": "EPalWorkSuitability", "value": ws_enum},
                            "type": "EnumProperty",
                        },
                        "Rank": {"id": None, "value": clamped_rank, "type": "IntProperty"},
                    }
                    val["values"].append(new_ws)
                    existing[ws_enum] = new_ws


def _update_pal_slot_id(sp: Dict[str, Any], container_uuid: str, slot_index: int, owner_uid: str):
    if owner_uid:
        if "OwnerPlayerUId" in sp and isinstance(sp["OwnerPlayerUId"], dict):
            sp["OwnerPlayerUId"]["value"] = _to_guid(owner_uid)
        else:
            sp["OwnerPlayerUId"] = {
                "struct_type": "Guid",
                "struct_id": _to_guid(ZERO_GUID),
                "id": None,
                "value": _to_guid(owner_uid),
                "type": "StructProperty",
            }
    if "SlotId" not in sp or not isinstance(sp["SlotId"], dict):
        sp["SlotId"] = {
            "struct_type": "PalCharacterSlotId",
            "struct_id": _to_guid(ZERO_GUID),
            "id": None,
            "value": {
                "ContainerId": {
                    "struct_type": "PalContainerId",
                    "struct_id": _to_guid(ZERO_GUID),
                    "id": None,
                    "value": {
                        "ID": {
                            "struct_type": "Guid",
                            "struct_id": _to_guid(ZERO_GUID),
                            "id": None,
                            "value": _to_guid(container_uuid),
                            "type": "StructProperty",
                        }
                    },
                    "type": "StructProperty",
                },
                "SlotIndex": {"id": None, "value": int(slot_index), "type": "IntProperty"},
            },
            "type": "StructProperty",
        }
    else:
        slot_val = sp["SlotId"].get("value", {})
        if isinstance(slot_val, dict):
            _set_prop(slot_val, "SlotIndex", "IntProperty", int(slot_index))
            cid_wrap = slot_val.get("ContainerId", {}).get("value", {})
            if isinstance(cid_wrap, dict) and isinstance(cid_wrap.get("ID"), dict):
                cid_wrap["ID"]["value"] = _to_guid(container_uuid)


def _create_new_char_entry(
    template_entry: Dict[str, Any],
    inst_uuid: str,
    pal: Dict[str, Any],
    container_uuid: str,
    slot_index: int,
    owner_uid: str,
    default_group_id: Any,
    experimental: bool = False,
) -> Dict[str, Any]:
    entry = copy.deepcopy(template_entry)
    key = entry.get("key", {})
    key_player_uid = owner_uid if owner_uid and owner_uid != ZERO_GUID else ZERO_GUID
    if isinstance(key, dict):
        if "PlayerUId" in key and isinstance(key["PlayerUId"], dict):
            key["PlayerUId"]["value"] = _to_guid(key_player_uid)
        if "InstanceId" in key and isinstance(key["InstanceId"], dict):
            key["InstanceId"]["value"] = _to_guid(inst_uuid)

    raw_val = entry.get("value", {}).get("RawData", {}).get("value", {})
    if isinstance(raw_val, dict):
        if default_group_id is not None:
            raw_val["group_id"] = copy.deepcopy(default_group_id)
        sp = raw_val.get("object", {}).get("SaveParameter", {}).get("value", {})
        if isinstance(sp, dict):
            if "IsPlayer" in sp:
                _set_bool_prop(sp, "IsPlayer", False)
            for transient_k in (
                "MapObjectConcreteInstanceIdAssignedToWork",
                "FoodWithStatusEffect",
                "WorkerSick",
                "HungerType",
                "BaseCampWorkerEventProgressTime",
                "BaseCampWorkerEventType",
                "CurrentWorkSuitability",
                "UniqueNPCID",
                "bDisableSaleInPalLost",
                "FavoriteIndex",
                "bFavoriteChangedByFriendship",
            ):
                sp.pop(transient_k, None)
            if owner_uid and owner_uid != ZERO_GUID and "OldOwnerPlayerUIds" in sp and isinstance(sp["OldOwnerPlayerUIds"], dict):
                old_val = sp["OldOwnerPlayerUIds"].get("value")
                if isinstance(old_val, dict):
                    old_val["values"] = [_to_guid(owner_uid)]
            _patch_pal_into_save_param(sp, pal, experimental=experimental)
            _update_pal_slot_id(sp, container_uuid, slot_index, owner_uid)
    return entry


def _patch_player_equip_containers(
    item_containers: Dict[str, Dict[str, Any]],
    item_cids: Dict[str, str],
    pl: Dict[str, Any],
) -> None:
    if item_cids.get("common"):
        _write_item_container(item_containers, item_cids["common"], list(pl.get("inventory", [])))
    if item_cids.get("essential"):
        _write_item_container(item_containers, item_cids["essential"], list(pl.get("keyItems", [])))

    equip = pl.get("equipment", {})
    if item_cids.get("weapon") and isinstance(equip.get("weapons"), list):
        weapons_len = len(equip["weapons"])
        w_slots = [
            {"slotIndex": i, "itemId": wid, "quantity": 1}
            for i, wid in enumerate(equip["weapons"])
            if wid
        ]
        # Preserve any untouched higher weapon indices beyond UI list length if present
        for existing_w in _read_item_container(item_containers, item_cids["weapon"]):
            if int(existing_w.get("slotIndex", 0)) >= weapons_len and existing_w.get("itemId"):
                w_slots.append(existing_w)
        _write_item_container(item_containers, item_cids["weapon"], w_slots)

    if item_cids.get("food") and isinstance(equip.get("food"), list):
        f_slots = [
            {"slotIndex": i, "itemId": f["itemId"], "quantity": int(f.get("quantity", 1))}
            for i, f in enumerate(equip["food"])
            if isinstance(f, dict) and f.get("itemId")
        ]
        _write_item_container(item_containers, item_cids["food"], f_slots)

    if item_cids.get("armor"):
        accs = equip.get("accessories", []) if isinstance(equip.get("accessories"), list) else []
        armor_pairs = [
            (0, equip.get("head")),
            (1, equip.get("body")),
            (2, accs[0] if len(accs) > 0 else None),
            (3, accs[1] if len(accs) > 1 else None),
            (4, equip.get("shield")),
            (5, equip.get("glider")),
            (6, accs[2] if len(accs) > 2 else None),
            (7, accs[3] if len(accs) > 3 else None),
            (8, equip.get("sphereModule")),
        ]
        a_slots = [
            {"slotIndex": si, "itemId": item_id, "quantity": 1}
            for si, item_id in armor_pairs
            if item_id
        ]
        for existing_a in _read_item_container(item_containers, item_cids["armor"]):
            if int(existing_a.get("slotIndex", 0)) >= 9 and existing_a.get("itemId"):
                a_slots.append(existing_a)
        _write_item_container(item_containers, item_cids["armor"], a_slots)


def _patch_player_save_param(sp: Dict[str, Any], pl: Dict[str, Any], experimental: bool = False) -> None:
    max_lvl = 255 if experimental else 80
    _set_prop(sp, "NickName", "StrProperty", str(pl.get("name", "Player")))
    _set_prop(sp, "Level", "IntProperty", max(1, min(max_lvl, int(pl.get("level", 1)))))
    _set_prop(sp, "Exp", "IntProperty", max(0, int(pl.get("xp", 0))))
    _set_fixed_point_hp(sp, "Hp", max(1, int(pl.get("hp", 500))))
    if experimental and "MaxHp" in sp:
        _set_fixed_point_hp(sp, "MaxHp", max(1, int(pl.get("maxHp", pl.get("hp", 500)))))
    _set_prop(sp, "FullStomach", "FloatProperty", float(pl.get("hunger", 100)))

    st = pl.get("stats", {})
    ex_pts = {
        STATUS_NAME_HP: max(0, int(st.get("elixirsHp", 0))),
        STATUS_NAME_ATK: max(0, int(st.get("elixirsAtk", 0))),
        STATUS_NAME_SP: max(0, int(st.get("elixirsStam", 0))),
        STATUS_NAME_WEIGHT: max(0, int(st.get("elixirsWeight", 0))),
        STATUS_NAME_WORK: max(0, int(st.get("elixirsWork", 0))),
    }
    _write_status_point_list(sp, "GotExStatusPointList", ex_pts)

    stat_pts = {
        STATUS_NAME_HP: max(0, (int(st.get("hp", 500)) - 500) // 100 - ex_pts[STATUS_NAME_HP]),
        STATUS_NAME_SP: max(0, (int(st.get("stamina", 100)) - 100) // 10 - ex_pts[STATUS_NAME_SP]),
        STATUS_NAME_ATK: max(0, (int(st.get("attack", 100)) - 100) // 2 - ex_pts[STATUS_NAME_ATK]),
        STATUS_NAME_WEIGHT: max(0, (int(st.get("carryWeight", 300)) - 300) // 50 - ex_pts[STATUS_NAME_WEIGHT]),
        STATUS_NAME_WORK: max(0, (int(st.get("workSpeed", 100)) - 100) // 50 - ex_pts[STATUS_NAME_WORK]),
    }
    # Preserve additional non-base status entries (e.g. capture power, movement speed) already in GotStatusPointList
    existing_got = _parse_status_point_list(_val(sp.get("GotStatusPointList"), {}))
    merged_pts = {**existing_got, **stat_pts}
    _write_status_point_list(sp, "GotStatusPointList", merged_pts)


def _save_world_folder(save_dir: str, out_dir: str, payload: Dict[str, Any]):
    level_sav = os.path.join(save_dir, "Level.sav")
    gvas, save_type = _load_gvas(level_sav)
    wsd = gvas.properties.get("worldSaveData", {}).get("value", {})

    world_data = payload.get("world", payload)
    experimental = bool(world_data.get("experimentalMode", payload.get("experimentalMode", False)))
    requested_palbox_cap = int(world_data.get("palboxCapacity", 0) or 0)
    players_list = world_data.get("players", [])
    players_by_uid = {str(pl.get("id")).lower(): pl for pl in players_list if pl.get("id")}
    world_pals = [p for p in world_data.get("pals", []) if p.get("container") != "global"]

    players_dir = os.path.join(save_dir, "Players")
    out_players_dir = os.path.join(out_dir, "Players")
    os.makedirs(out_players_dir, exist_ok=True)

    player_gvas_list: List[Tuple[str, Any, int, str, str, Dict[str, str], Dict[str, str]]] = []
    char_containers_by_player: Dict[str, Dict[str, str]] = {}
    player_files = _list_player_sav_files(players_dir)

    for pf in player_files:
        pgvas, p_save_type = _load_gvas(pf)
        psd = pgvas.properties.get("SaveData", {}).get("value", {})
        player_uid = _uuid_str(_val(psd.get("IndividualId", {}).get("value", {}).get("PlayerUId")))
        inst_uid = _uuid_str(_val(psd.get("IndividualId", {}).get("value", {}).get("InstanceId")))
        if not player_uid:
            player_uid = os.path.splitext(os.path.basename(pf))[0].lower()

        char_cids = {
            "party": _uuid_str(_val(psd.get("OtomoCharacterContainerId", {}).get("value", {}).get("ID"))),
            "palbox": _uuid_str(_val(psd.get("PalStorageContainerId", {}).get("value", {}).get("ID"))),
            "dimension": _uuid_str(_val(psd.get("DimensionPalStorageContainerId", {}).get("value", {}).get("ID"))),
        }
        inv_info = _val(psd.get("InventoryInfo"), {})
        item_cids = {
            "common": _uuid_str(_val(inv_info.get("CommonContainerId", {}).get("value", {}).get("ID"))) if isinstance(inv_info, dict) else "",
            "essential": _uuid_str(_val(inv_info.get("EssentialContainerId", {}).get("value", {}).get("ID"))) if isinstance(inv_info, dict) else "",
            "weapon": _uuid_str(_val(inv_info.get("WeaponLoadOutContainerId", {}).get("value", {}).get("ID"))) if isinstance(inv_info, dict) else "",
            "armor": _uuid_str(_val(inv_info.get("PlayerEquipArmorContainerId", {}).get("value", {}).get("ID"))) if isinstance(inv_info, dict) else "",
            "food": _uuid_str(_val(inv_info.get("FoodEquipContainerId", {}).get("value", {}).get("ID"))) if isinstance(inv_info, dict) else "",
        }
        char_containers_by_player[player_uid] = char_cids
        player_gvas_list.append((pf, pgvas, p_save_type, player_uid, inst_uid, char_cids, item_cids))

    # Map ALL BaseCamp worker container IDs
    base_index_to_cid: Dict[int, str] = {}
    base_camps = _get_array_values(wsd.get("BaseCampSaveData"))
    for idx, bc in enumerate(base_camps):
        if not isinstance(bc, dict):
            continue
        bc_val = bc.get("value", {})
        worker_cid = _uuid_str(
            _val(bc_val.get("WorkerDirector", {}).get("value", {}).get("RawData", {}), {}).get("container_id")
            if isinstance(bc_val.get("WorkerDirector"), dict)
            else None
        )
        if worker_cid:
            base_index_to_cid[idx + 1] = worker_cid

    # Index ItemContainerSaveData & update player inventory/equipment
    item_containers_raw = _get_array_values(wsd.get("ItemContainerSaveData"))
    item_containers: Dict[str, Dict[str, Any]] = {
        _uuid_str(e.get("key", {}).get("ID")): e
        for e in item_containers_raw
        if isinstance(e, dict) and _uuid_str(e.get("key", {}).get("ID"))
    }

    player_inst_to_profile: Dict[str, Dict[str, Any]] = {}
    item_cids_by_player: Dict[str, Dict[str, str]] = {}
    for pf, pgvas, p_save_type, player_uid, inst_uid, _char_cids, item_cids in player_gvas_list:
        psd = pgvas.properties.get("SaveData", {}).get("value", {})
        pl = players_by_uid.get(player_uid)
        item_cids_by_player[player_uid] = item_cids
        if pl:
            if inst_uid:
                player_inst_to_profile[inst_uid] = pl

            raw_meta = pl.get("rawPlayerFields") if isinstance(pl.get("rawPlayerFields"), dict) else {}
            pt_key = str(raw_meta.get("techPointKey") or ("technologyPoint" if "technologyPoint" in psd else "TechnologyPoint"))
            apt_key = str(raw_meta.get("ancientTechPointKey") or ("BossTechnologyPoint" if "BossTechnologyPoint" in psd else "bossTechnologyPoint"))
            tech_key = str(raw_meta.get("techKey") or "UnlockedRecipeTechnologyNames")
            # Only overwrite tech/points/relic fields when player data truly originated from Players/*.sav
            if pl.get("playerDataSource") != "level_sav_only":
                _set_prop(psd, pt_key, "IntProperty", max(0, int(pl.get("techPoints", 0))))
                _set_prop(psd, apt_key, "IntProperty", max(0, int(pl.get("ancientTechPoints", 0))))
                # Preserve exact raw unlocked recipe IDs verbatim (including unknown/new-patch IDs)
                _set_array_prop(psd, tech_key, "NameProperty", list(pl.get("unlockedTechIds", [])))
                # Missions: CompletedQuestArray(_FullRelease) & OrderedQuestArray(_FullRelease)
                if "completedMissionIds" in pl and isinstance(pl.get("completedMissionIds"), list):
                    comp_key = "CompletedQuestArray_FullRelease" if "CompletedQuestArray_FullRelease" in psd else (
                        "CompletedQuestArray" if "CompletedQuestArray" in psd else "CompletedQuestArray_FullRelease"
                    )
                    desired_completed = [str(x).strip() for x in pl["completedMissionIds"] if str(x).strip()]
                    _set_array_prop(psd, comp_key, "NameProperty", desired_completed)
                    comp_set = set(desired_completed)
                    for ord_key in ("OrderedQuestArray_FullRelease", "OrderedQuestArray"):
                        ord_prop = psd.get(ord_key)
                        if isinstance(ord_prop, dict):
                            val_obj = ord_prop.get("value")
                            if isinstance(val_obj, dict) and isinstance(val_obj.get("values"), list):
                                kept = []
                                for oq in val_obj["values"]:
                                    qname = str(_val(oq.get("QuestName"), "")).strip() if isinstance(oq, dict) else str(oq).strip()
                                    if qname and qname not in comp_set:
                                        kept.append(oq)
                                val_obj["values"] = kept
                eff_mode = pl.get("effigyMode")
                relic_loc = raw_meta.get("relicLocation")
                if eff_mode == "legacy_count_only" and pl.get("relicPossessNum") is not None:
                    rval = max(0, int(pl.get("relicPossessNum", 0)))
                    if isinstance(relic_loc, str) and relic_loc.startswith("SaveData.RecordData."):
                        rkey = relic_loc.split(".", 2)[2]
                        rec_raw = psd.get("RecordData")
                        rec_val = rec_raw.get("value", {}) if isinstance(rec_raw, dict) else {}
                        target_rec = rec_val["Struct"] if isinstance(rec_val, dict) and isinstance(rec_val.get("Struct"), dict) else rec_val
                        if isinstance(target_rec, dict):
                            _set_prop(target_rec, rkey, "IntProperty", rval)
                    else:
                        rkey = relic_loc.split(".", 1)[1] if isinstance(relic_loc, str) and relic_loc.startswith("SaveData.") else "RelicPossessNum"
                        _set_prop(psd, rkey, "IntProperty", rval)
                elif eff_mode == "per_type":
                    per_src = raw_meta.get("perTypeSource") or "RecordData.RelicPossessNumMap"
                    eff_dict = pl.get("effigies", {}) if isinstance(pl.get("effigies"), dict) else {}
                    orig_ranks = raw_meta.get("rawRelicRanks") if isinstance(raw_meta.get("rawRelicRanks"), dict) else {}
                    if isinstance(per_src, str) and "." in per_src and eff_dict:
                        scope_name, map_name = per_src.split(".", 1)
                        scope_dict = psd
                        if scope_name == "RecordData":
                            rec_raw = psd.get("RecordData")
                            rec_val = rec_raw.get("value", {}) if isinstance(rec_raw, dict) else {}
                            scope_dict = rec_val["Struct"] if isinstance(rec_val, dict) and isinstance(rec_val.get("Struct"), dict) else rec_val
                        if isinstance(scope_dict, dict):
                            if map_name == "RelicPossessNumMap" and not isinstance(scope_dict.get(map_name), dict):
                                scope_dict[map_name] = {
                                    "key_type": "EnumProperty",
                                    "value_type": "IntProperty",
                                    "key_struct_type": None,
                                    "value_struct_type": None,
                                    "id": None,
                                    "value": [],
                                    "type": "MapProperty",
                                }
                            if isinstance(scope_dict.get(map_name), dict):
                                raw_map = scope_dict[map_name].get("value", [])
                                if isinstance(raw_map, list):
                                    updated_ids: set[str] = set()
                                    for entry in raw_map:
                                        if isinstance(entry, dict) and "key" in entry and "value" in entry:
                                            ek = _relic_enum_to_id(entry["key"])
                                            if ek in eff_dict:
                                                new_rank = max(0, int(eff_dict[ek] or 0))
                                                if ek in orig_ranks and new_rank == int(orig_ranks.get(ek) or 0):
                                                    updated_ids.add(ek)
                                                    continue
                                                new_count = _relic_rank_to_count(ek, new_rank)
                                                if isinstance(entry["value"], dict) and "value" in entry["value"]:
                                                    entry["value"]["value"] = new_count
                                                else:
                                                    entry["value"] = new_count
                                                updated_ids.add(ek)
                                    # Append any newly raised or edited effigy types missing from the map
                                    if map_name == "RelicPossessNumMap":
                                        for eff_id, eff_val in eff_dict.items():
                                            new_rank = max(0, int(eff_val or 0))
                                            if eff_id not in updated_ids and new_rank > 0 and eff_id in _ID_TO_RELIC_ENUM:
                                                if eff_id in orig_ranks and new_rank == int(orig_ranks.get(eff_id) or 0):
                                                    continue
                                                raw_map.append({
                                                    "key": _ID_TO_RELIC_ENUM[eff_id],
                                                    "value": _relic_rank_to_count(eff_id, new_rank),
                                                })

                # Toggleable Bounty Tokens <-> SaveData.RecordData.NormalBossDefeatFlag
                if "bountyTokenIds" in pl and isinstance(pl.get("bountyTokenIds"), list):
                    desired_rewards = {str(x).strip() for x in pl["bountyTokenIds"] if str(x).strip()}
                    spawner_to_reward, reward_to_spawners, reward_lower_to_id = _load_boss_reward_maps()
                    rec_raw = psd.get("RecordData")
                    rec_val = rec_raw.get("value", {}) if isinstance(rec_raw, dict) else {}
                    target_rec = rec_val["Struct"] if isinstance(rec_val, dict) and isinstance(rec_val.get("Struct"), dict) else rec_val
                    if isinstance(target_rec, dict):
                        flag_prop = target_rec.get("NormalBossDefeatFlag")
                        if not isinstance(flag_prop, dict) or not isinstance(flag_prop.get("value"), list):
                            if desired_rewards:
                                flag_prop = {
                                    "key_type": "NameProperty",
                                    "value_type": "BoolProperty",
                                    "key_struct_type": None,
                                    "value_struct_type": None,
                                    "id": None,
                                    "value": [],
                                    "type": "MapProperty",
                                }
                                target_rec["NormalBossDefeatFlag"] = flag_prop
                            else:
                                flag_prop = None
                        flag_list = flag_prop["value"] if isinstance(flag_prop, dict) else []
                        satisfied_rewards: set[str] = set()
                        for entry in flag_list:
                            if not isinstance(entry, dict):
                                continue
                            fkey = str(_val(entry.get("key"), "")).strip()
                            reward_id = spawner_to_reward.get(fkey)
                            if not reward_id:
                                low_k = fkey.lower()
                                for marker in ("_boss_", "_fboss_"):
                                    if marker in low_k:
                                        suffix = fkey[low_k.rfind(marker) + len(marker):]
                                        reward_id = reward_lower_to_id.get(f"bossdefeatreward_{suffix}".lower())
                                        if reward_id:
                                            break
                            if not reward_id:
                                # Preserve non-token flags (e.g. human NPC bosses) untouched
                                continue
                            should_be_true = reward_id in desired_rewards
                            if isinstance(entry.get("value"), dict) and "value" in entry["value"]:
                                entry["value"]["value"] = should_be_true
                            else:
                                entry["value"] = should_be_true
                            if should_be_true:
                                satisfied_rewards.add(reward_id)
                        for reward_id in sorted(desired_rewards - satisfied_rewards):
                            spawners = reward_to_spawners.get(reward_id) or []
                            if spawners:
                                flag_list.append({"key": spawners[0], "value": True})

            _patch_player_equip_containers(item_containers, item_cids, pl)

        _save_gvas(pgvas, p_save_type, os.path.join(out_players_dir, os.path.basename(pf)))

    # Support saving Inventory/Equipment & Stats for Level.sav-only sessions when Players/*.sav wasn't uploaded
    if any(p["id"].lower() not in item_cids_by_player for p in players_list if p.get("id")):
        # Use any containerBindings attached on payload diagnostics first, or deterministic inference
        diag_bindings = (world_data.get("diagnostics") or {}).get("containerBindings", [])
        bound_from_diag = {
            str(b.get("playerUid")).lower(): b
            for b in diag_bindings
            if isinstance(b, dict) and b.get("playerUid")
        }
        object_cids = _extract_object_container_ids(wsd, item_containers)
        inferred = _infer_containers_for_level_only(
            players_list, item_containers, item_cids_by_player, [], object_container_ids=object_cids
        )
        for pl in players_list:
            pid = str(pl.get("id", "")).lower()
            if not pid or pid in item_cids_by_player:
                continue
            b = bound_from_diag.get(pid)
            inf_pid = inferred.get(pl.get("id", ""), {})
            cids = {
                "common": (b.get("common") if b else "") or inf_pid.get("common", ""),
                "essential": (b.get("essential") if b else "") or inf_pid.get("essential", ""),
                "weapon": (b.get("weapon") if b else "") or inf_pid.get("weapon", ""),
                "armor": (b.get("armor") if b else "") or inf_pid.get("armor", ""),
                "food": (b.get("food") if b else "") or inf_pid.get("food", ""),
            }
            if any(cids.values()):
                _patch_player_equip_containers(item_containers, cids, pl)
            if b:
                cc = char_containers_by_player.setdefault(pid, {})
                for k in ("party", "palbox", "dimension"):
                    if b.get(k) and not cc.get(k):
                        cc[k] = b[k]

    # Process CharacterSaveParameterMap (Players + Pals update/add/delete)
    char_map = _get_array_values(wsd.get("CharacterSaveParameterMap"))
    default_owner = players_list[0].get("id") if players_list else ZERO_GUID

    # Also infer party/palbox char containers if Players/*.sav was absent
    for entry in char_map:
        if not isinstance(entry, dict):
            continue
        sp = entry.get("value", {}).get("RawData", {}).get("value", {}).get("object", {}).get("SaveParameter", {}).get("value", {})
        if not isinstance(sp, dict) or _val(sp.get("IsPlayer"), False):
            continue
        cid = _uuid_str(_val(sp.get("SlotId", {}).get("value", {}).get("ContainerId", {}).get("value", {}).get("ID")))
        owner = _uuid_str(_val(sp.get("OwnerPlayerUId")))
        if cid and owner and owner != ZERO_GUID and cid not in base_index_to_cid.values():
            cc = char_containers_by_player.setdefault(owner, {})
            if "palbox" not in cc or "party" not in cc:
                # Classify using CharacterContainerSaveData slot num
                for ce in _get_array_values(wsd.get("CharacterContainerSaveData")):
                    if _uuid_str(ce.get("key", {}).get("ID")) == cid:
                        snum = int(_val(ce.get("value", {}).get("SlotNum"), 0) or 0)
                        if snum <= 5 and "party" not in cc:
                            cc["party"] = cid
                        elif snum >= 100 and "palbox" not in cc:
                            cc["palbox"] = cid
                        break

    palbox_cids = {pc.get("palbox", "") for pc in char_containers_by_player.values() if pc.get("palbox")}
    base_cids = set(base_index_to_cid.values())
    all_managed_cids = set(base_cids)
    for pc in char_containers_by_player.values():
        for cid in pc.values():
            if cid:
                all_managed_cids.add(cid)

    pal_template_palbox_clean = None
    pal_template_owned_clean = None
    pal_template_clean = None
    pal_template_any = None
    default_group_id = None
    player_group_id_by_uid: Dict[str, Any] = {}
    existing_entries_by_uid: Dict[str, Dict[str, Any]] = {}
    player_entries: List[Dict[str, Any]] = []
    unmanaged_entries: List[Dict[str, Any]] = []

    for entry in char_map:
        if not isinstance(entry, dict):
            continue
        inst_id = _uuid_str(entry.get("key", {}).get("InstanceId"))
        p_uid_key = _uuid_str(entry.get("key", {}).get("PlayerUId"))
        raw_val = entry.get("value", {}).get("RawData", {}).get("value", {})
        sp = raw_val.get("object", {}).get("SaveParameter", {}).get("value", {})
        if not isinstance(sp, dict):
            continue
        if default_group_id is None and isinstance(raw_val, dict) and "group_id" in raw_val:
            default_group_id = raw_val["group_id"]

        if _val(sp.get("IsPlayer"), False):
            pl = player_inst_to_profile.get(inst_id) or players_by_uid.get(p_uid_key)
            if pl:
                _patch_player_save_param(sp, pl, experimental=experimental)
                if isinstance(raw_val, dict) and "group_id" in raw_val:
                    player_group_id_by_uid[str(pl.get("id", "")).lower()] = raw_val["group_id"]
            if p_uid_key and isinstance(raw_val, dict) and "group_id" in raw_val:
                player_group_id_by_uid.setdefault(p_uid_key, raw_val["group_id"])
            player_entries.append(entry)
        else:
            if pal_template_any is None:
                pal_template_any = copy.deepcopy(entry)
            char_id_str = str(_val(sp.get("CharacterID"), "") or "")
            is_boss_flag = bool(_val(sp.get("IsBoss"), False)) or char_id_str.upper().startswith("BOSS_")
            own_uid_str = _uuid_str(_val(sp.get("OwnerPlayerUId")))
            src_cid = _uuid_str(_val(sp.get("SlotId", {}).get("value", {}).get("ContainerId", {}).get("value", {}).get("ID")))
            if not is_boss_flag and pal_template_clean is None:
                pal_template_clean = copy.deepcopy(entry)
            if not is_boss_flag and own_uid_str and own_uid_str != ZERO_GUID and pal_template_owned_clean is None:
                pal_template_owned_clean = copy.deepcopy(entry)
            if not is_boss_flag and own_uid_str and own_uid_str != ZERO_GUID and src_cid in palbox_cids and pal_template_palbox_clean is None:
                pal_template_palbox_clean = copy.deepcopy(entry)
            if src_cid in all_managed_cids:
                if inst_id:
                    existing_entries_by_uid[inst_id] = entry
            else:
                # Preserve unmanaged wild NPCs / viewing cage / non-player entries untouched
                unmanaged_entries.append(entry)

    pal_template_entry = pal_template_palbox_clean or pal_template_owned_clean or pal_template_clean or pal_template_any

    managed_container_pals: Dict[str, List[Tuple[str, str, int]]] = {}
    next_char_entries: List[Dict[str, Any]] = list(player_entries) + list(unmanaged_entries)
    entries_by_inst_id: Dict[str, Dict[str, Any]] = {}
    seen_inst_ids = set()
    desired_guild_handles: Dict[str, List[Tuple[str, str]]] = {}

    for pal in world_pals:
        raw_uid = str(pal.get("uid", ""))
        norm_uid = _normalize_uid(raw_uid)
        while norm_uid in seen_inst_ids:
            norm_uid = str(uuid.uuid4()).lower()
        seen_inst_ids.add(norm_uid)

        owner_uid = str(pal.get("ownerPlayerId") or default_owner).lower()
        p_cids = char_containers_by_player.get(owner_uid) or (
            next(iter(char_containers_by_player.values())) if char_containers_by_player else {}
        )
        container = str(pal.get("container", "palbox"))
        if container == "party":
            target_cid = p_cids.get("party", "")
        elif container == "base":
            target_cid = base_index_to_cid.get(int(pal.get("baseIndex") or 1), "") or p_cids.get("palbox", "")
        elif container == "dimension":
            target_cid = p_cids.get("dimension", "")
        else:
            target_cid = p_cids.get("palbox", "")

        slot_idx = max(0, int(pal.get("slotIndex", 0)))
        group_id_for_pal = player_group_id_by_uid.get(owner_uid, default_group_id)

        existing = existing_entries_by_uid.get(raw_uid.lower()) or existing_entries_by_uid.get(norm_uid)
        if existing is not None:
            sp = existing.get("value", {}).get("RawData", {}).get("value", {}).get("object", {}).get("SaveParameter", {}).get("value", {})
            if isinstance(sp, dict):
                _patch_pal_into_save_param(sp, pal, experimental=experimental)
                if target_cid:
                    _update_pal_slot_id(sp, target_cid, slot_idx, owner_uid)
            next_char_entries.append(existing)
            inst_for_slot = _uuid_str(existing.get("key", {}).get("InstanceId"))
            if inst_for_slot:
                entries_by_inst_id[inst_for_slot] = existing
        elif pal_template_entry is not None and target_cid:
            created = _create_new_char_entry(
                pal_template_entry,
                norm_uid,
                pal,
                target_cid,
                slot_idx,
                owner_uid,
                group_id_for_pal,
                experimental=experimental,
            )
            next_char_entries.append(created)
            inst_for_slot = norm_uid
            entries_by_inst_id[inst_for_slot] = created
        elif container == "dimension":
            # Dimension Pal Storage entries live in *_dps.sav, not Level.sav
            continue
        elif not target_cid:
            raise SaveFormatError(
                "MISSING_CONTAINER",
                f"Cannot save {pal.get('nickname') or pal.get('entityId')}: target '{container}' container ID is missing from Level.sav.",
                {"container": container, "entityId": pal.get("entityId")},
            )
        else:
            raise SaveFormatError(
                "MISSING_TEMPLATE",
                f"Cannot add new Pal {pal.get('nickname') or pal.get('entityId')}: no existing Pal entry in Level.sav to clone as template.",
                {"entityId": pal.get("entityId")},
            )

        if target_cid:
            managed_container_pals.setdefault(target_cid, []).append((inst_for_slot, owner_uid, slot_idx))
            gid_str = _uuid_str(group_id_for_pal)
            if gid_str and gid_str != ZERO_GUID:
                desired_guild_handles.setdefault(gid_str, []).append((owner_uid, inst_for_slot))

    if isinstance(wsd.get("CharacterSaveParameterMap"), dict):
        wsd["CharacterSaveParameterMap"]["value"] = next_char_entries

    # Keep Guild individual_character_handle_ids in sync (add new Pals, prune deleted Pals)
    from palworld_save_tools.rawdata import group as group_raw
    active_char_insts = {
        _uuid_str(ce.get("key", {}).get("InstanceId"))
        for ce in next_char_entries
        if isinstance(ce, dict) and _uuid_str(ce.get("key", {}).get("InstanceId"))
    }
    group_reader = _make_dummy_reader()
    for g_entry in _get_array_values(wsd.get("GroupSaveDataMap")):
        if not isinstance(g_entry, dict):
            continue
        gid = _uuid_str(g_entry.get("key"))
        g_val = g_entry.get("value", {})
        g_type = str(_val(g_val.get("GroupType"), ""))
        rd_wrap = g_val.get("RawData") if isinstance(g_val, dict) else None
        rd_val = rd_wrap.get("value") if isinstance(rd_wrap, dict) else None
        is_raw_bytes = isinstance(rd_val, dict) and "values" in rd_val
        if is_raw_bytes:
            try:
                dec = group_raw.decode_bytes(group_reader, rd_val["values"], g_type)
            except Exception:
                continue
        elif isinstance(rd_val, dict):
            dec = rd_val
        else:
            continue
        if not isinstance(dec, dict) or not isinstance(dec.get("individual_character_handle_ids"), list):
            continue
        cur_handles = [
            h for h in dec["individual_character_handle_ids"]
            if isinstance(h, dict) and _uuid_str(h.get("instance_id")) in active_char_insts
        ]
        existing_h_insts = {_uuid_str(h.get("instance_id")) for h in cur_handles if isinstance(h, dict)}
        for own_u, ins_u in desired_guild_handles.get(gid, []):
            if ins_u not in existing_h_insts:
                cur_handles.append({
                    "guid": _to_guid(own_u if own_u and own_u != ZERO_GUID else ZERO_GUID),
                    "instance_id": _to_guid(ins_u),
                })
                existing_h_insts.add(ins_u)
        dec["individual_character_handle_ids"] = cur_handles
        if is_raw_bytes:
            rd_val["values"] = [b for b in group_raw.encode_bytes(dec)]

    char_containers = _get_array_values(wsd.get("CharacterContainerSaveData"))
    global_slot_template: Optional[Dict[str, Any]] = None
    for ce in char_containers:
        if not isinstance(ce, dict):
            continue
        ce_slots = _get_array_values(ce.get("value", {}).get("Slots"))
        for s in ce_slots:
            if isinstance(s, dict) and isinstance(s.get("RawData"), dict) and isinstance(s["RawData"].get("value"), dict):
                global_slot_template = copy.deepcopy(s)
                break
        if global_slot_template is not None:
            break

    def _make_slot_entry(template: Dict[str, Any], slot_index: int, owner_uid: str, inst_uid: str) -> Dict[str, Any]:
        slot_obj = copy.deepcopy(template)
        _set_prop(slot_obj, "SlotIndex", "IntProperty", int(slot_index))
        rd_val = slot_obj.get("RawData", {}).get("value")
        if isinstance(rd_val, dict):
            rd_val["player_uid"] = _to_guid(owner_uid if owner_uid else ZERO_GUID)
            rd_val["instance_id"] = _to_guid(inst_uid if inst_uid else ZERO_GUID)
        return slot_obj

    for c_entry in char_containers:
        if not isinstance(c_entry, dict):
            continue
        cid = _uuid_str(c_entry.get("key", {}).get("ID"))
        if cid not in all_managed_cids:
            continue
        c_val = c_entry.get("value", {})
        slots_prop = c_val.get("Slots")
        existing_slots = _get_array_values(slots_prop)
        orig_slot_num = int(_val(c_val.get("SlotNum"), 0) or 0)
        slot_num = orig_slot_num
        assigned = managed_container_pals.get(cid, [])
        if cid in palbox_cids and requested_palbox_cap > slot_num:
            slot_num = requested_palbox_cap
            _set_prop(c_val, "SlotNum", "IntProperty", slot_num)
        elif cid in base_cids and assigned:
            needed_base = min(20, max(slot_num, len(assigned), max((s_idx for _, _, s_idx in assigned), default=-1) + 1))
            if needed_base > slot_num:
                slot_num = needed_base
                _set_prop(c_val, "SlotNum", "IntProperty", slot_num)
        slot_cap = max(slot_num, len(existing_slots))

        if not assigned and not existing_slots:
            continue

        if slot_cap > 0 and len(assigned) > slot_cap:
            raise SaveFormatError(
                "CONTAINER_FULL",
                f"Container {cid} has {len(assigned)} Pals, exceeding its capacity ({slot_cap}). Expand Palbox or remove extra Pals before saving.",
                {"containerId": cid, "count": len(assigned), "slotNum": slot_cap},
            )

        local_template = None
        for s in existing_slots:
            if isinstance(s, dict) and isinstance(s.get("RawData"), dict) and isinstance(s["RawData"].get("value"), dict):
                local_template = copy.deepcopy(s)
                break
        slot_template = local_template or global_slot_template
        if slot_template is None:
            raise SaveFormatError(
                "MISSING_SLOT_TEMPLATE",
                f"Cannot write container {cid}: no valid slot template found in CharacterContainerSaveData.",
                {"containerId": cid},
            )

        existing_by_idx: Dict[int, Dict[str, Any]] = {}
        for i, s in enumerate(existing_slots):
            if isinstance(s, dict):
                s_idx = int(_val(s.get("SlotIndex"), i))
                existing_by_idx[s_idx] = s

        # Preserve dense layout when container already materialized all slots; otherwise write sparse occupied slots
        keep_dense = orig_slot_num > 0 and len(existing_slots) >= orig_slot_num and slot_cap <= 1920
        target_cap = slot_cap if slot_cap > 0 else max(len(assigned), len(existing_slots))

        placed_slots: Dict[int, Tuple[str, str]] = {}
        for inst_uid, owner_uid, preferred_idx in assigned:
            target_idx = (
                preferred_idx
                if 0 <= preferred_idx < target_cap and preferred_idx not in placed_slots
                else None
            )
            if target_idx is None:
                target_idx = next((i for i in range(target_cap) if i not in placed_slots), None)
            if target_idx is None:
                raise SaveFormatError(
                    "CONTAINER_FULL",
                    f"Container {cid} ran out of free slots while placing {inst_uid} (capacity {target_cap}).",
                    {"containerId": cid, "capacity": target_cap},
                )
            placed_slots[target_idx] = (owner_uid, inst_uid)
            c_item = entries_by_inst_id.get(inst_uid)
            if c_item is not None:
                c_sp = c_item.get("value", {}).get("RawData", {}).get("value", {}).get("object", {}).get("SaveParameter", {}).get("value", {})
                if isinstance(c_sp, dict):
                    _update_pal_slot_id(c_sp, cid, target_idx, owner_uid)

        new_slots: List[Dict[str, Any]] = []
        if keep_dense:
            for idx in range(target_cap):
                base_slot = existing_by_idx.get(idx) or slot_template
                if idx in placed_slots:
                    own_u, ins_u = placed_slots[idx]
                    new_slots.append(_make_slot_entry(base_slot, idx, own_u, ins_u))
                else:
                    new_slots.append(_make_slot_entry(base_slot, idx, ZERO_GUID, ZERO_GUID))
        else:
            for idx in sorted(placed_slots.keys()):
                own_u, ins_u = placed_slots[idx]
                base_slot = existing_by_idx.get(idx) or slot_template
                new_slots.append(_make_slot_entry(base_slot, idx, own_u, ins_u))

        if isinstance(slots_prop, dict):
            _set_struct_array_values(slots_prop, new_slots)
        else:
            c_val["Slots"] = {
                "array_type": "StructProperty",
                "id": None,
                "value": {
                    "prop_name": "Slots",
                    "prop_type": "StructProperty",
                    "values": new_slots,
                    "type_name": "PalCharacterSlotSaveData",
                    "id": _to_guid(ZERO_GUID),
                },
                "type": "ArrayProperty",
            }

    out_level = os.path.join(out_dir, "Level.sav")
    _save_gvas(gvas, save_type, out_level)

    if os.path.isdir(players_dir):
        dps_pals = [p for p in world_data.get("pals", []) if p.get("container") == "dimension"]
        for fname in sorted(os.listdir(players_dir)):
            if not fname.lower().endswith("_dps.sav"):
                continue
            src_dps = os.path.join(players_dir, fname)
            dst_dps = os.path.join(out_dir, "Players", fname)
            try:
                _save_dps_file(src_dps, dst_dps, dps_pals, experimental=experimental)
            except Exception as exc:
                print(f"[palworld_bridge] Warning: failed writing {fname}, copying untouched ({exc})", file=sys.stderr)
                if os.path.abspath(src_dps) != os.path.abspath(dst_dps):
                    os.makedirs(os.path.dirname(dst_dps), exist_ok=True)
                    with open(src_dps, "rb") as rf, open(dst_dps, "wb") as wf:
                        wf.write(rf.read())


def _patch_pal_array_file(save_prop: Any, pals: List[Dict[str, Any]], experimental: bool = False) -> None:
    save_data = _get_array_values(save_prop)
    if not isinstance(save_data, list):
        raise ValueError("Unsupported Pal array structure.")
    template_item = None
    empty_template = None
    by_inst_uid: Dict[str, Dict[str, Any]] = {}
    for item in save_data:
        if not isinstance(item, dict):
            continue
        sp_wrap = item.get("SaveParameter") or item
        sp = sp_wrap.get("value", sp_wrap) if isinstance(sp_wrap, dict) else {}
        char_id = str(_val(sp.get("CharacterID"), "") or "") if isinstance(sp, dict) else ""
        if char_id and char_id != "None":
            if template_item is None:
                template_item = copy.deepcopy(item)
            uid = _uuid_str(item.get("InstanceId"))
            if uid and uid != ZERO_GUID:
                by_inst_uid[uid] = item
        elif empty_template is None:
            empty_template = copy.deepcopy(item)

    if template_item is None and save_data:
        template_item = copy.deepcopy(save_data[0])

    max_slot = max([int(p.get("slotIndex", 0)) for p in pals] + [len(save_data) - 1, -1])
    total_slots = max(len(save_data), max_slot + 1)
    if total_slots == 0 and not pals:
        _set_struct_array_values(save_prop, [])
        return

    placed: Dict[int, Dict[str, Any]] = {}
    unassigned: List[Dict[str, Any]] = []
    for idx, pal in enumerate(pals):
        pal_uid = str(pal.get("uid", "")).lower()
        si = int(pal.get("slotIndex", idx))
        orig_item = by_inst_uid.get(pal_uid)
        if orig_item is None and 0 <= si < len(save_data) and isinstance(save_data[si], dict):
            orig_item = save_data[si]
        if orig_item is None and idx < len(save_data) and isinstance(save_data[idx], dict):
            orig_item = save_data[idx]

        if orig_item is not None:
            item = copy.deepcopy(orig_item)
        elif template_item is not None:
            item = copy.deepcopy(template_item)
            if isinstance(item.get("InstanceId"), dict):
                inst_val = item["InstanceId"].get("value")
                if isinstance(inst_val, dict) and isinstance(inst_val.get("InstanceId"), dict):
                    inst_val["InstanceId"]["value"] = _to_guid(_normalize_uid(pal_uid or str(uuid.uuid4())))
        else:
            continue

        sp_wrap = item.get("SaveParameter") or item
        if isinstance(sp_wrap, dict) and isinstance(sp_wrap.get("value"), dict):
            _patch_pal_into_save_param(sp_wrap["value"], pal, experimental=experimental)

        si = int(pal.get("slotIndex", idx))
        if 0 <= si < total_slots and si not in placed:
            placed[si] = item
        else:
            unassigned.append(item)

    for item in unassigned:
        free_si = next((i for i in range(total_slots) if i not in placed), None)
        if free_si is None:
            free_si = total_slots
            total_slots += 1
        placed[free_si] = item

    new_list: List[Dict[str, Any]] = []
    for i in range(total_slots):
        if i in placed:
            new_list.append(placed[i])
        elif i < len(save_data) and isinstance(save_data[i], dict) and empty_template is None:
            # Clear slot if original array didn't provide an empty slot template
            blank = copy.deepcopy(save_data[i])
            sp_wrap = blank.get("SaveParameter") or blank
            if isinstance(sp_wrap, dict) and isinstance(sp_wrap.get("value"), dict):
                _set_prop(sp_wrap["value"], "CharacterID", "NameProperty", "None")
            new_list.append(blank)
        elif empty_template is not None:
            new_list.append(copy.deepcopy(empty_template))
        elif template_item is not None:
            blank = copy.deepcopy(template_item)
            sp_wrap = blank.get("SaveParameter") or blank
            if isinstance(sp_wrap, dict) and isinstance(sp_wrap.get("value"), dict):
                _set_prop(sp_wrap["value"], "CharacterID", "NameProperty", "None")
            new_list.append(blank)

    _set_struct_array_values(save_prop, new_list)


def _save_dps_file(source_file: str, out_file: str, pals: List[Dict[str, Any]], experimental: bool = False):
    gvas, save_type = _load_gvas(source_file)
    _, save_prop = _find_pal_array_prop(gvas.properties)
    if save_prop is None:
        raise ValueError("Unsupported *_dps.sav structure.")
    _patch_pal_array_file(save_prop, pals, experimental=experimental)
    _save_gvas(gvas, save_type, out_file)


def _save_gps_file(source_file: str, out_file: str, pals: List[Dict[str, Any]], experimental: bool = False):
    gvas, save_type = _load_gvas(source_file)
    props = gvas.properties
    save_prop = props.get("SaveParameterArray") if props.get("SaveParameterArray") is not None else props.get("GlobalPalData")
    if save_prop is None:
        _, save_prop = _find_pal_array_prop(props)
    if save_prop is None:
        raise ValueError("Unsupported GlobalPalStorage.sav structure.")
    _patch_pal_array_file(save_prop, pals, experimental=experimental)
    _save_gvas(gvas, save_type, out_file)


def main():
    parser = argparse.ArgumentParser()
    sub = parser.add_subparsers(dest="cmd", required=True)

    sub.add_parser("check")

    p_load = sub.add_parser("load")
    p_load.add_argument("--dir", required=True)
    p_load.add_argument("--platform", default="steam")
    p_load.add_argument("--gps", default=None)

    p_save = sub.add_parser("save")
    p_save.add_argument("--dir", required=True)
    p_save.add_argument("--out", required=True)
    p_save.add_argument("--payload", required=True)

    p_gps_in = sub.add_parser("load-gps")
    p_gps_in.add_argument("--file", required=True)

    p_gps_out = sub.add_parser("save-gps")
    p_gps_out.add_argument("--file", required=True)
    p_gps_out.add_argument("--out", required=True)
    p_gps_out.add_argument("--payload", required=True)

    args = parser.parse_args()

    real_stdout = sys.stdout

    def _emit(payload: Dict[str, Any], exit_code: int = 0) -> None:
        real_stdout.write(json.dumps(payload) + "\n")
        real_stdout.flush()
        if exit_code:
            sys.exit(exit_code)

    try:
        with contextlib.redirect_stdout(sys.stderr):
            if args.cmd == "check":
                res = check_dependencies()
            elif args.cmd == "load":
                world = _parse_world_folder(args.dir, args.platform, args.gps)
                res = {"ok": True, "world": world, "diagnostics": world.get("diagnostics")}
            elif args.cmd == "save":
                with open(args.payload, "r", encoding="utf-8") as f:
                    payload = json.load(f)
                _save_world_folder(args.dir, args.out, payload)
                res = {"ok": True}
            elif args.cmd == "load-gps":
                gps_pals, gps_meta, gps_warnings = _load_gps_file_with_meta(args.file)
                gps_meta["relativePath"] = os.path.basename(args.file)
                gps_diag = {
                    "files": [gps_meta],
                    "counts": {
                        "playersFromSav": 0,
                        "playersFromLevel": 0,
                        "itemContainersTotal": 0,
                        "nonEmptyItemContainers": 0,
                        "matchedInventoryContainers": 0,
                        "characterSaveParameterMap": 0,
                        "palboxPals": 0,
                        "partyPals": 0,
                        "basePals": 0,
                        "dimensionPals": 0,
                        "globalPals": len(gps_pals),
                        "baseCamps": 0,
                        "groups": 0,
                        "rawFallbacks": 0,
                    },
                    "containerBindings": [],
                    "warnings": gps_warnings,
                    "rawFallbacks": [],
                }
                res = {"ok": True, "pals": gps_pals, "diagnostics": gps_diag}
            elif args.cmd == "save-gps":
                with open(args.payload, "r", encoding="utf-8") as f:
                    payload = json.load(f)
                pals_list = payload if isinstance(payload, list) else list(payload.get("pals", []))
                exp_flag = False if isinstance(payload, list) else bool(payload.get("experimentalMode", False))
                _save_gps_file(args.file, args.out, pals_list, experimental=exp_flag)
                res = {"ok": True}
            else:
                res = {"ok": False, "code": "UNKNOWN_CMD", "error": f"Unknown command: {args.cmd}"}
        _emit(res, 0 if res.get("ok") else 1)
    except SaveFormatError as exc:
        _emit({"ok": False, "code": exc.code, "error": str(exc), "details": exc.details}, 1)
    except FileNotFoundError as exc:
        _emit({"ok": False, "code": "MISSING_LEVEL_SAV", "error": str(exc)}, 1)
    except Exception as exc:
        tb = traceback.extract_tb(exc.__traceback__)
        loc = f"{os.path.basename(tb[-1].filename)}:{tb[-1].lineno} ({tb[-1].name})" if tb else "unknown"
        _emit({"ok": False, "code": "PARSE_ERROR", "error": f"{type(exc).__name__}: {exc} (at {loc})", "details": {"trace": loc}}, 1)


if __name__ == "__main__":
    main()
