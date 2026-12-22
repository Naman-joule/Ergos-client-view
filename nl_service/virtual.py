"""Runs model SQL over a virtual view's rows (catalog `virtual: true`): rows the web app computed.

The validated query names the view, e.g. nl.v_bill_savings. Each reference is renamed to a CTE that holds the rows
as typed literals, prepended to the query's own WITH (CTEs may only use earlier ones, so it goes first):

    WITH _v_bill_savings (plant_name, ...) AS (VALUES (CAST('Haldiram A65' AS TEXT), ...))
    SELECT ... FROM _v_bill_savings ...

The values are built as sqlglot literals, never pasted text, and the reader role needs no privilege for VALUES.
"""
from __future__ import annotations

import datetime as dt
import math

import sqlglot
from sqlglot import exp

# catalogue type -> Postgres type
_TYPES = {"text": "TEXT", "date": "DATE", "numeric": "NUMERIC", "integer": "INTEGER", "boolean": "BOOLEAN",
          "timestamp": "TIMESTAMP"}


def cte_name(view: str) -> str:
    return "_" + view.split(".")[-1]


def _literal(value, pg_type: str) -> exp.Expression:
    if value is None or (isinstance(value, float) and (math.isnan(value) or math.isinf(value))):
        lit: exp.Expression = exp.Null()
    elif pg_type == "BOOLEAN":
        lit = exp.Boolean(this=bool(value))
    elif pg_type in ("NUMERIC", "INTEGER"):
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            raise ValueError(f"expected a number, got {value!r}")
        lit = exp.Literal.number(repr(value) if isinstance(value, float) else str(value))
    elif pg_type == "DATE":
        lit = exp.Literal.string(dt.date.fromisoformat(str(value)[:10]).isoformat())
    else:
        lit = exp.Literal.string(str(value))
    return exp.cast(lit, pg_type)


def values_cte(view: str, columns: list[tuple[str, str]], rows: list[dict]) -> exp.CTE:
    """A CTE named cte_name(view) with one typed row per dict (keys = column names)."""
    types = [_TYPES.get(t.lower(), "TEXT") for _, t in columns]
    names = [c for c, _ in columns]
    if rows:
        body: exp.Expression = exp.Values(expressions=[
            exp.Tuple(expressions=[_literal(r.get(c), t) for c, t in zip(names, types)]) for r in rows])
    else:   # VALUES needs a row: an empty, still typed, result
        body = exp.select(*[exp.cast(exp.Null(), t) for t in types]).where(exp.false())
    return exp.CTE(this=body, alias=exp.TableAlias(this=exp.to_identifier(cte_name(view)),
                                                    columns=[exp.to_identifier(c) for c in names]))


def inline(sql: str, ctes: dict[str, exp.CTE]) -> str:
    """`sql` (already validated) with each virtual view replaced by its CTE in `ctes` (view name -> CTE)."""
    root = sqlglot.parse_one(sql, read="postgres")
    for t in list(root.find_all(exp.Table)):
        name = f"{t.db}.{t.name}".lower() if t.db else t.name.lower()
        if name in ctes:
            alias = t.args.get("alias") or exp.TableAlias(this=exp.to_identifier(t.name))
            t.replace(exp.Table(this=exp.to_identifier(cte_name(name)), alias=alias))
    key = "with_" if "with_" in type(root).arg_types else "with"   # renamed in newer sqlglot
    with_ = root.args.get(key)
    if with_ is None:
        with_ = exp.With(expressions=[])
        root.set(key, with_)
    with_.set("expressions", [*ctes.values(), *with_.expressions])
    return root.sql(dialect="postgres", comments=False)
