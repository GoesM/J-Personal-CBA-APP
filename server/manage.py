"""Local operator commands. Keep the output of create and issue private."""

import argparse
import json
import os
import re
import secrets
import sqlite3
import sys
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path

from app import APIError, connect, database_path, issue


def initialize():
    path = database_path()
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    os.close(os.open(path, os.O_CREAT | os.O_RDWR, 0o600))
    with closing(connect()) as db, db:
        db.execute("PRAGMA journal_mode=WAL")
        db.execute("BEGIN IMMEDIATE")
        db.execute("""
            CREATE TABLE IF NOT EXISTS books(
                id TEXT PRIMARY KEY NOT NULL,
                temporary INTEGER NOT NULL DEFAULT 0 CHECK(temporary IN (0,1)),
                revision INTEGER NOT NULL DEFAULT 0,
                blob BLOB,
                CHECK((revision=0 AND blob IS NULL) OR (revision>0 AND blob IS NOT NULL))
            )
        """)
        db.execute("""
            CREATE TABLE IF NOT EXISTS devices(
                id TEXT PRIMARY KEY NOT NULL,
                book TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
                name TEXT NOT NULL,
                digest BLOB NOT NULL UNIQUE,
                created TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                revoked TEXT
            )
        """)
        db.execute("CREATE INDEX IF NOT EXISTS devices_book ON devices(book)")


def create(db, name, temporary=False):
    book = secrets.token_hex(16)
    with db:
        db.execute("BEGIN IMMEDIATE")
        db.execute("INSERT INTO books(id,temporary) VALUES(?,?)", (book, int(temporary)))
        return {"bookId": book, **issue(db, book, name)}


def backup(db, target):
    # SQLite's online backup includes commits that are still in the WAL.
    os.close(os.open(target, os.O_WRONLY | os.O_EXCL | os.O_CREAT, 0o600))
    try:
        with closing(sqlite3.connect(target)) as copy:
            db.backup(copy, pages=256)
            copy.execute("PRAGMA journal_mode=DELETE")
            if copy.execute("PRAGMA quick_check").fetchone()[0] != "ok":
                raise ValueError("Backup verification failed")
            if copy.execute("PRAGMA foreign_key_check").fetchone():
                raise ValueError("Inconsistent device records")
    except BaseException:
        target.unlink(missing_ok=True)
        raise


def scheduled_backup(db):
    folder = database_path().parent / "backups"
    folder.mkdir(mode=0o700, exist_ok=True)
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")
    backup(db, folder / f"daily-{stamp}.sqlite3")
    # Never rotate manual backups or deployment snapshots.
    daily = sorted(p for p in folder.iterdir() if re.fullmatch(
        r"daily-[0-9]{8}T[0-9]{12}Z\.sqlite3", p.name
    ) and p.is_file() and not p.is_symlink())
    for stale in daily[:-14]:
        stale.unlink()


def main(argv=None):
    parser = argparse.ArgumentParser(description="Manage encrypted ledger storage")
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("init")
    first = commands.add_parser("create", help="Create a ledger and its first device")
    first.add_argument("name")
    first.add_argument("--test", action="store_true", help="Disposable test data only")
    add = commands.add_parser("issue", help="Add a device to an existing ledger")
    add.add_argument("book")
    add.add_argument("name")
    commands.add_parser("list")
    commands.add_parser("revoke").add_argument("id")
    commands.add_parser("drop-test").add_argument("book")
    commands.add_parser("backup").add_argument("target", type=Path)
    commands.add_parser("daily")
    args = parser.parse_args(argv)
    if args.command == "init":
        initialize()
        return
    with closing(connect()) as db:
        if args.command == "create":
            print(json.dumps(create(db, args.name, args.test)))
        elif args.command == "issue":
            print(json.dumps({"bookId": args.book, **issue(db, args.book, args.name)}))
        elif args.command == "list":
            for row in db.execute(
                "SELECT books.id AS bookId,books.temporary,books.revision,devices.id,devices.name,"
                "devices.created,devices.revoked FROM books JOIN devices ON books.id=devices.book "
                "ORDER BY books.rowid,devices.rowid"
            ):
                print(json.dumps(dict(row), ensure_ascii=False))
        elif args.command == "revoke":
            result = db.execute(
                "UPDATE devices SET revoked=COALESCE(revoked,CURRENT_TIMESTAMP) WHERE id=?", (args.id,)
            )
            if not result.rowcount:
                raise ValueError("Unknown device")
        elif args.command == "drop-test":
            result = db.execute("DELETE FROM books WHERE temporary=1 AND id=?", (args.book,))
            if not result.rowcount:
                raise ValueError("Not a disposable test ledger")
        elif args.command == "backup":
            backup(db, args.target)
        elif args.command == "daily":
            scheduled_backup(db)


if __name__ == "__main__":
    os.umask(0o077)
    try:
        main()
    except (APIError, OSError, sqlite3.Error, ValueError) as exc:
        sys.exit(str(exc))
