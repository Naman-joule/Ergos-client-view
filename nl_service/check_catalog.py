"""Check that catalog.yaml matches the database: every view and column it documents exists with the documented type.

    python -m nl_service.check_catalog            # uses NL_DATABASE_URL (nl_service/.env)

Run after applying a migration, or after the ergOS sync changes a table the nl views read. Exit code 1 on any
problem, so it can run from cron or CI. Reads pg_catalog only: no data, no Claude calls.
"""
from __future__ import annotations

import sys

import psycopg

from . import catalog as catalog_mod
from . import settings as settings_mod

TYPES = {
    "text": {"text", "character varying"},
    "numeric": {"numeric"},
    "integer": {"integer", "bigint", "smallint"},
    "date": {"date"},
    "timestamp": {"timestamp without time zone"},
    "boolean": {"boolean"},
}

SQL = """
SELECT c.relname, a.attname, format_type(a.atttypid, NULL)
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
WHERE n.nspname = 'nl' AND c.relkind = 'v'
"""


def main() -> int:
    s = settings_mod.load()
    cat = catalog_mod.load(s.catalog_path)
    with psycopg.connect(s.database_url, connect_timeout=10) as db:
        have: dict[tuple[str, str], str] = {(t, col): typ for t, col, typ in db.execute(SQL).fetchall()}
    views_in_db = {t for t, _ in have}
    problems = 0
    cat = cat.without_virtual()   # computed by the web app, not in the database
    for v in cat.views:
        name = v.name.split(".", 1)[1]
        if name not in views_in_db:
            print(f"MISSING VIEW  {v.name}  (apply its migration)")
            problems += 1
            continue
        for col_name, col_type, _desc in v.columns:
            typ = have.get((name, col_name))
            if typ is None:
                print(f"MISSING       {v.name}.{col_name}")
                problems += 1
            elif typ not in TYPES.get(col_type, {col_type}):
                print(f"TYPE          {v.name}.{col_name}: catalogue says {col_type}, database has {typ}")
                problems += 1
        documented = {col[0] for col in v.columns}
        extra = sorted(c for t, c in have if t == name and c not in documented)
        if extra:
            print(f"undocumented  {v.name}: {', '.join(extra)}  (the model can't use these until catalogued)")
    for t in sorted(views_in_db - {v.name.split('.', 1)[1] for v in cat.views}):
        print(f"not in catalogue  nl.{t}  (invisible to the model)")
    print(f"{len(cat.views)} views, {sum(len(v.columns) for v in cat.views)} columns checked: "
          f"{'OK' if problems == 0 else f'{problems} problem(s)'}")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
