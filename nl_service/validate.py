"""Checks model-written SQL before it runs. This is the first of three security layers.

The other two live in the database (migration 027): ergos_nl_reader can only SELECT from
schema `nl`, and cannot call set_config(); every `nl` view filters by the plant scope the
service sets. So a validator bug alone still cannot leak another tenant's data, but this
layer is what keeps bad SQL from reaching the database at all.

Rules:
  * exactly one statement, and it is a SELECT (CTEs and UNION/INTERSECT/EXCEPT allowed)
  * no data-modifying CTEs, SELECT INTO, FOR UPDATE/SHARE, COPY, SET, or other commands
  * every table is an allowed `nl.*` view or a CTE defined in the same query
  * every unknown (non-built-in) function is on the catalogue's extra_functions list,
    and no function is schema-qualified (blocks pg_catalog.set_config and friends)
  * no casts to reg* types (they reveal catalogue objects)
  * a LIMIT no higher than max_rows is always present (FETCH FIRST n is rewritten as LIMIT)

The SQL that runs is regenerated from the parsed tree, so comments and formatting tricks in
the model's text never reach Postgres.
"""
from __future__ import annotations

import logging
import re
from dataclasses import dataclass

import sqlglot
from sqlglot import exp
from sqlglot.errors import SqlglotError

# sqlglot logs a warning when it falls back to a raw Command (e.g. SET ROLE); we reject those anyway.
logging.getLogger("sqlglot").setLevel(logging.ERROR)

# Node types that must never appear anywhere in the tree. getattr keeps this working across
# sqlglot versions that rename a class.
_FORBIDDEN_NODES = tuple(
    cls
    for cls in (
        getattr(exp, n, None)
        for n in (
            "Insert", "Update", "Delete", "Merge", "Create", "Drop", "Alter", "AlterTable",
            "Command", "Copy", "Into", "Lock", "Set", "Transaction", "Commit", "Rollback",
            "Grant", "Use", "Pragma", "LoadData", "TruncateTable",
        )
    )
    if cls is not None
)

# Defence in depth for function names, even if sqlglot one day maps them to a known class.
_FORBIDDEN_FUNC_NAMES = re.compile(
    r"^(pg_|set_config$|current_setting$|dblink|lo_|query_to_xml|table_to_xml|"
    r"cursor_to_xml|xpath|txid_|current_user$|session_user$|inet_)",
    re.IGNORECASE,
)


class ValidationError(ValueError):
    """Raised with a short, model-readable reason; it is sent back on the one repair retry."""


@dataclass(frozen=True)
class ValidatedQuery:
    sql: str                     # regenerated, LIMIT-capped SQL that is safe to run
    views: frozenset[str]        # nl.* views it reads, for logging and the query cache


def _func_name(node: exp.Func) -> str:
    return (node.name if isinstance(node, exp.Anonymous) else node.sql_name()).lower()


def _cte_names(root: exp.Expression) -> set[str]:
    return {cte.alias_or_name.lower() for cte in root.find_all(exp.CTE)}


def _check_tables(root: exp.Expression, allowed: frozenset[str]) -> frozenset[str]:
    ctes = _cte_names(root)
    used = set()
    for t in root.find_all(exp.Table):
        if not isinstance(t.this, exp.Identifier):
            continue  # a set-returning function in FROM, e.g. generate_series(); checked as a function
        if t.catalog:
            raise ValidationError(f"three-part name {t.sql(dialect='postgres')} is not allowed")
        schema, name = t.db.lower(), t.name.lower()
        if not schema and name in ctes:
            continue
        qualified = f"{schema}.{name}" if schema else name
        if qualified not in allowed:
            hint = ", ".join(sorted(allowed)) or "none"
            raise ValidationError(f"table {qualified} is not allowed; use only: {hint}")
        used.add(qualified)
    return frozenset(used)


def _check_functions(root: exp.Expression, extra_functions: frozenset[str]) -> None:
    for node in root.find_all(exp.Func):
        name = _func_name(node)
        if _FORBIDDEN_FUNC_NAMES.match(name):
            raise ValidationError(f"function {name}() is not allowed")
        if isinstance(node, exp.Anonymous) and name not in extra_functions:
            raise ValidationError(f"function {name}() is not allowed")
        if isinstance(node.parent, exp.Dot):
            raise ValidationError(f"schema-qualified function {name}() is not allowed")
    for cast in root.find_all(exp.Cast):
        if cast.to.sql(dialect="postgres").lower().startswith("reg"):
            raise ValidationError("casts to reg* types are not allowed")


def _requested_rows(node: exp.Expression | None) -> int | None:
    """Row count from LIMIT n or FETCH FIRST n ROWS (both land in the `limit` arg), if literal."""
    if isinstance(node, exp.Limit):
        count = node.expression
    elif isinstance(node, exp.Fetch):
        opts = node.args.get("limit_options")
        count = None if opts is not None and opts.args.get("percent") else node.args.get("count")
    else:
        return None
    return int(count.this) if isinstance(count, exp.Literal) and count.is_int else None


def _cap_limit(root: exp.Query, max_rows: int) -> exp.Query:
    if isinstance(root, exp.Select):
        requested = _requested_rows(root.args.get("limit"))
        rows = requested if requested is not None and requested <= max_rows else max_rows
        return root.limit(rows, copy=False)  # replaces any LIMIT / FETCH with a plain LIMIT
    # UNION / INTERSECT / EXCEPT: cap the combined result from outside.
    return exp.select("*").from_(root.subquery("q", copy=False)).limit(max_rows)


def validate(
    sql: str,
    allowed_views: frozenset[str],
    extra_functions: frozenset[str] = frozenset(),
    max_rows: int = 5000,
) -> ValidatedQuery:
    """Return a safe, LIMIT-capped query, or raise ValidationError explaining what to fix."""
    text = (sql or "").strip().rstrip(";").strip()
    if not text:
        raise ValidationError("empty SQL")
    try:
        statements = [s for s in sqlglot.parse(text, read="postgres") if s is not None]
    except SqlglotError as e:
        raise ValidationError(f"SQL does not parse: {str(e).splitlines()[0]}") from None

    if len(statements) != 1:
        raise ValidationError("send exactly one SELECT statement")
    root = statements[0]
    if not isinstance(root, (exp.Select, exp.SetOperation)):
        raise ValidationError("only SELECT queries are allowed")

    for node in root.walk():
        if isinstance(node, _FORBIDDEN_NODES):
            raise ValidationError(f"{type(node).__name__.upper()} is not allowed in a read-only query")

    allowed = frozenset(v.lower() for v in allowed_views)
    used = _check_tables(root, allowed)
    _check_functions(root, frozenset(f.lower() for f in extra_functions))
    capped = _cap_limit(root, max_rows)
    return ValidatedQuery(sql=capped.sql(dialect="postgres", comments=False), views=used)
