"""Move the reporting database from Supabase to another PostgreSQL (one-off, safe to re-run).

    python sync/move_db.py --check     # connect to both, compare tables and row counts; change nothing
    python sync/move_db.py             # build the schema if the new DB is empty, then copy every table

1. Schema: when the new database has no tables yet, it is built from db/migrations/*.sql in order (plus the two
   Supabase roles, anon and authenticated, that the migrations revoke from). That creates ergos_view_app, the
   functions and every row-level security policy, exactly as on Supabase.
2. Data: every table in public is emptied on the new side and copied from Supabase, column by column (by name),
   in one transaction with triggers and foreign-key checks off, so the order doesn't matter. Sequences are moved
   on past the copied ids.
3. Check: row counts per table must match, or the copy is rolled back.

The copy is a snapshot: stop the sync cron jobs first, or run once more just before switching them over.

Environment (sync/.env):
    TARGET_DATABASE_URL   Supabase, as owner (session pooler, port 5432): the source
    NEW_DATABASE_URL      the new database, as its owner (superuser): the destination
"""
from __future__ import annotations

import argparse
import logging
import os
import sys
from pathlib import Path

import psycopg
from dotenv import load_dotenv
from psycopg import sql

sync_dir = Path(__file__).resolve().parent
load_dotenv(sync_dir / ".env")
MIGRATIONS = sync_dir.parent / "db" / "migrations"
log = logging.getLogger("move_db")


def tables(conn: psycopg.Connection) -> list[str]:
    return [r[0] for r in conn.execute("SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY 1").fetchall()]


def columns(conn: psycopg.Connection, table: str) -> list[str]:
    return [r[0] for r in conn.execute(
        """SELECT column_name FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = %s AND is_generated = 'NEVER' ORDER BY ordinal_position""",
        (table,)).fetchall()]


def count(conn: psycopg.Connection, table: str) -> int:
    return conn.execute(sql.SQL("SELECT count(*) FROM {}").format(sql.Identifier(table))).fetchone()[0]


def build_schema(dst: psycopg.Connection) -> None:
    for role in ("anon", "authenticated"):     # Supabase's roles: the migrations revoke privileges from them
        dst.execute(sql.SQL("DO $$ BEGIN CREATE ROLE {} NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$")
                    .format(sql.Identifier(role)))
    for f in sorted(MIGRATIONS.glob("*.sql")):
        log.info("migration %s", f.name)
        dst.execute(f.read_text())


def main() -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--check", action="store_true", help="compare only; change nothing")
    a = p.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    src_url, dst_url = os.environ.get("TARGET_DATABASE_URL"), os.environ.get("NEW_DATABASE_URL")
    if not src_url or not dst_url:
        log.error("set TARGET_DATABASE_URL (Supabase) and NEW_DATABASE_URL (new DB) in sync/.env")
        return 1

    with psycopg.connect(src_url, autocommit=True) as src, psycopg.connect(dst_url, autocommit=True) as dst:
        log.info("from %s %s", src.info.host, src.execute("SHOW server_version").fetchone()[0])
        log.info("to   %s %s", dst.info.host, dst.execute("SHOW server_version").fetchone()[0])
        if not dst.execute("SELECT rolsuper FROM pg_roles WHERE rolname = current_user").fetchone()[0]:
            log.error("NEW_DATABASE_URL must be the new database's owner (a superuser): the copy turns triggers off")
            return 1

        if not tables(dst):
            if a.check:
                log.info("the new database is empty: a real run builds the schema from %d migrations",
                         len(list(MIGRATIONS.glob("*.sql"))))
                return 0
            build_schema(dst)

        st, dt_ = tables(src), set(tables(dst))
        missing = [t for t in st if t not in dt_]
        extra = sorted(dt_ - set(st))
        if missing:
            log.error("tables on Supabase but not in the new DB (not in the migrations?): %s", ", ".join(missing))
            return 1
        if extra:
            log.warning("tables only in the new DB (left as they are): %s", ", ".join(extra))

        plan = []
        for t in st:
            sc, dc = columns(src, t), columns(dst, t)
            cols = [c for c in sc if c in dc]
            if dropped := [c for c in sc if c not in dc]:
                log.error("%s: columns on Supabase but not in the new DB: %s", t, ", ".join(dropped))
                return 1
            plan.append((t, cols))

        if a.check:
            for t, _ in plan:
                log.info("%-36s Supabase %9d   new %9d", t, count(src, t), count(dst, t))
            return 0

        with src.transaction(), dst.transaction():
            src.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")   # one consistent snapshot
            dst.execute("SET LOCAL session_replication_role = replica")             # no triggers, no FK checks
            dst.execute(sql.SQL("TRUNCATE {}").format(sql.SQL(", ").join(sql.Identifier(t) for t, _ in plan)))
            for t, cols in plan:
                ident = sql.SQL(", ").join(sql.Identifier(c) for c in cols)
                n = 0
                with src.cursor().copy(sql.SQL("COPY {} ({}) TO STDOUT (FORMAT binary)").format(sql.Identifier(t), ident)) as out, \
                     dst.cursor().copy(sql.SQL("COPY {} ({}) FROM STDIN (FORMAT binary)").format(sql.Identifier(t), ident)) as into:
                    for chunk in out:
                        into.write(chunk)
                        n += len(chunk)
                s, d = count(src, t), count(dst, t)
                if s != d:
                    raise RuntimeError(f"{t}: {s} rows on Supabase, {d} copied")
                log.info("%-36s %9d rows  %6.1f MB", t, d, n / 1e6)
            # sequences: past the highest id copied
            for seq, tbl, col in dst.execute(
                    """SELECT s.relname, t.relname, a.attname FROM pg_depend d
                         JOIN pg_class s ON s.oid = d.objid AND s.relkind = 'S'
                         JOIN pg_class t ON t.oid = d.refobjid
                         JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = d.refobjsubid
                         JOIN pg_namespace n ON n.oid = t.relnamespace AND n.nspname = 'public'""").fetchall():
                dst.execute(sql.SQL("SELECT setval({}, coalesce((SELECT max({}) FROM {}), 0) + 1, false)")
                            .format(sql.Literal(seq), sql.Identifier(col), sql.Identifier(tbl)))
        dst.execute("ANALYZE")
        log.info("copied %d tables; row counts match", len(plan))
    return 0


if __name__ == "__main__":
    sys.exit(main())
