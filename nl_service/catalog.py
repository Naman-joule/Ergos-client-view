"""Loads catalog.yaml and renders what each user is allowed to see."""
from __future__ import annotations

import hashlib
from dataclasses import dataclass, replace
from functools import lru_cache
from pathlib import Path

import yaml

from . import toon


@dataclass(frozen=True)
class View:
    name: str                 # schema-qualified, e.g. nl.v_plant
    domain: str
    permission: str | None
    description: str
    columns: tuple[tuple[str, str, str], ...]
    # Not a database view: the service fetches its rows from the web app and inlines them (virtual.py).
    virtual: bool = False


@dataclass(frozen=True)
class Catalog:
    version: int
    glossary: tuple[tuple[str, str], ...]
    views: tuple[View, ...]
    extra_functions: frozenset[str]
    fingerprint: str          # changes whenever catalog.yaml changes; part of the query-cache key

    def visible_views(self, permissions: frozenset[str] | set[str]) -> tuple[View, ...]:
        """Views the user may query, in catalogue order (the order is part of the cached prompt)."""
        return tuple(v for v in self.views if v.permission is None or v.permission in permissions)

    def allowed_view_names(self, permissions: frozenset[str] | set[str]) -> frozenset[str]:
        return frozenset(v.name for v in self.visible_views(permissions))

    def schema_cards(self, permissions: frozenset[str] | set[str]) -> str:
        """TOON schema text for the prompt. Same permissions -> byte-identical text (cacheable)."""
        blocks = []
        for v in self.visible_views(permissions):
            rows = [{"col": c, "type": t, "desc": d} for c, t, d in v.columns]
            blocks.append(f"# {v.description}\n{toon.table(v.name, rows, ['col', 'type', 'desc'])}")
        return "\n\n".join(blocks)

    def virtual_names(self) -> frozenset[str]:
        return frozenset(v.name for v in self.views if v.virtual)

    def without_virtual(self) -> "Catalog":
        """The catalogue with virtual views removed: used when the web app isn't configured (NL_WEB_URL)."""
        return replace(self, views=tuple(v for v in self.views if not v.virtual))

    def glossary_text(self) -> str:
        return toon.table("glossary", [{"term": t, "meaning": m} for t, m in self.glossary])


def _parse(raw: bytes) -> Catalog:
    data = yaml.safe_load(raw)
    views = []
    seen = set()
    for v in data["views"]:
        name = v["name"]
        if not name.startswith("nl.") or name in seen:
            raise ValueError(f"catalog view {name!r} must be unique and live in schema nl")
        seen.add(name)
        cols = tuple((str(c[0]), str(c[1]), str(c[2])) for c in v["columns"])
        views.append(View(name, v["domain"], v.get("permission"), v["description"].strip(), cols,
                          bool(v.get("virtual", False))))
    return Catalog(
        version=int(data["version"]),
        glossary=tuple((str(t), str(m)) for t, m in data.get("glossary", [])),
        views=tuple(views),
        extra_functions=frozenset(f.lower() for f in data.get("extra_functions", [])),
        fingerprint=hashlib.sha256(raw).hexdigest()[:16],
    )


@lru_cache(maxsize=4)
def load(path: Path) -> Catalog:
    return _parse(Path(path).read_bytes())
