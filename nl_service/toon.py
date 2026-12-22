"""Minimal TOON (Token-Oriented Object Notation) encoder for prompt payloads.

TOON is a compact, indentation-based encoding of JSON data. A list of objects that share the
same keys becomes one header line plus one comma-separated row per item, so field names are
written once instead of once per row. That is where most of the savings over JSON come from
for schema cards, query results and memory blocks.

    encode({"plants": [{"name": "A", "mw": 5}, {"name": "B", "mw": 2.5}]})
    plants[2]{name,mw}:
      A,5
      B,2.5

Only encoding is needed (the model reads TOON; we never parse it back).
"""
from __future__ import annotations

import datetime as dt
import json
import math
import re
from decimal import Decimal
from typing import Any

INDENT = "  "
_NUMBER_LIKE = re.compile(r"^-?\d+(\.\d+)?([eE][+-]?\d+)?$")
_NEEDS_QUOTES = re.compile(r'[,:"\\\[\]{}\n\r\t]')


def _scalar(v: Any) -> str:
    if v is None:
        return "null"
    if isinstance(v, bool):
        return "true" if v else "false"
    if isinstance(v, int):
        return str(v)
    if isinstance(v, (float, Decimal)):
        f = float(v)
        if math.isnan(f) or math.isinf(f):
            return "null"
        r = round(f, 6)  # 6 decimals is plenty for kWh, MW and rupees, and keeps rows short
        if r.is_integer() and abs(r) < 1e15:
            return str(int(r))  # also turns -0.0 into 0
        return format(r, "f").rstrip("0")
    if isinstance(v, dt.datetime):
        return _string(v.isoformat(timespec="minutes"))
    if isinstance(v, (dt.date, dt.time)):
        return _string(v.isoformat())
    return _string(str(v))


def _string(s: str) -> str:
    if (
        s == ""
        or s != s.strip()
        or s.startswith("-")
        or s in ("true", "false", "null")
        or _NUMBER_LIKE.match(s)
        or _NEEDS_QUOTES.search(s)
    ):
        return json.dumps(s, ensure_ascii=False)
    return s


def _key(k: Any) -> str:
    k = str(k)
    return k if re.fullmatch(r"[A-Za-z_][A-Za-z0-9_.]*", k) else json.dumps(k, ensure_ascii=False)


def _is_scalar(v: Any) -> bool:
    return not isinstance(v, (dict, list, tuple))


def _tabular_fields(items: list) -> list[str] | None:
    """Field list if every item is a dict with the same keys and only scalar values."""
    if not items or not all(isinstance(i, dict) for i in items):
        return None
    fields = list(items[0].keys())
    for i in items:
        if list(i.keys()) != fields or not all(_is_scalar(v) for v in i.values()):
            return None
    return fields


def _encode(value: Any, name: str | None, depth: int, out: list[str]) -> None:
    pad = INDENT * depth
    label = _key(name) if name is not None else ""

    if isinstance(value, dict):
        if name is not None:
            out.append(f"{pad}{label}:")
            depth += 1
        for k, v in value.items():
            _encode(v, k, depth, out)
        return

    if isinstance(value, (list, tuple)):
        items = list(value)
        fields = _tabular_fields(items)
        if fields is not None:
            out.append(f"{pad}{label}[{len(items)}]{{{','.join(_key(f) for f in fields)}}}:")
            row_pad = pad + INDENT
            out.extend(row_pad + ",".join(_scalar(i[f]) for f in fields) for i in items)
        elif all(_is_scalar(i) for i in items):
            out.append(f"{pad}{label}[{len(items)}]: " + ",".join(_scalar(i) for i in items))
        else:
            out.append(f"{pad}{label}[{len(items)}]:")
            for i in items:
                if _is_scalar(i):
                    out.append(f"{pad}{INDENT}- {_scalar(i)}")
                else:
                    out.append(f"{pad}{INDENT}-")
                    _encode(i, None, depth + 2, out)
        return

    out.append(f"{pad}{label}: {_scalar(value)}" if name is not None else pad + _scalar(value))


def encode(value: Any, name: str | None = None) -> str:
    """Encode dicts, lists and scalars (incl. date/datetime/Decimal) as TOON text."""
    out: list[str] = []
    _encode(value, name, 0, out)
    return "\n".join(out)


def table(name: str, rows: list[dict], columns: list[str] | None = None) -> str:
    """Encode query rows as one TOON table, keeping column order even for 0 rows."""
    cols = columns or (list(rows[0].keys()) if rows else [])
    header = f"{_key(name)}[{len(rows)}]{{{','.join(_key(c) for c in cols)}}}:"
    return "\n".join([header, *(INDENT + ",".join(_scalar(r.get(c)) for c in cols) for r in rows)])
