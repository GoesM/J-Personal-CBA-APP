"""WSGI API for a private, client-encrypted ledger. No client key is kept here."""

import base64
import hashlib
import json
import os
import re
import secrets
import sqlite3
from contextlib import closing
from http import HTTPStatus
from pathlib import Path


MAX_BLOB = 32 * 1024 * 1024
MAX_REVISION = 2**53 - 1
TOKEN = re.compile(r"Bearer ([A-Za-z0-9_-]{43})", re.ASCII | re.IGNORECASE)
WRITE_ROUTES = {("PUT", "/state"), ("POST", "/devices"), ("POST", "/revoke")}


class APIError(Exception):
    def __init__(self, status, code):
        self.status = status
        self.code = code
        super().__init__(code)


def require(valid):
    if not valid:
        raise APIError(400, "invalid_request")


def database_path():
    return Path(os.environ.get("JCBA_DB", "/var/lib/jcba/ledger.sqlite3"))


def connect():
    # A missing database should never be silently replaced with an empty one.
    path = database_path().resolve().as_uri() + "?mode=rw"
    db = sqlite3.connect(path, uri=True, timeout=10, isolation_level=None)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA foreign_keys=ON")
    return db


def digest(token):
    return hashlib.sha256(token.encode("ascii")).digest()


def authorize(db, token_hash):
    row = db.execute(
        "SELECT id,book FROM devices WHERE digest=? AND revoked IS NULL", (token_hash,)
    ).fetchone()
    if row is None:
        raise APIError(401, "unauthorized")
    return row


def issue(db, book, name):
    require(isinstance(name, str) and 1 <= len(name) <= 64 and name.isprintable() and name.strip())
    device_id = secrets.token_hex(16)
    token = secrets.token_urlsafe(32)
    db.execute(
        "INSERT INTO devices(id,book,name,digest) VALUES(?,?,?,?)",
        (device_id, book, name.strip(), digest(token)),
    )
    return {"id": device_id, "token": token}


def request_json(env, limit):
    if env.get("CONTENT_TYPE", "").partition(";")[0].strip().lower() != "application/json":
        raise APIError(415, "unsupported_media_type")
    length = env.get("CONTENT_LENGTH")
    if length:
        require(re.fullmatch(r"[0-9]{1,15}", length))
        size = int(length)
        if size > limit:
            raise APIError(413, "payload_too_large")
        data = env["wsgi.input"].read(size)
        require(len(data) == size)
    elif env.get("wsgi.input_terminated"):
        data = env["wsgi.input"].read(limit + 1)
        if len(data) > limit:
            raise APIError(413, "payload_too_large")
    else:
        raise APIError(411, "length_required")

    def unique(pairs):
        obj = dict(pairs)
        require(len(obj) == len(pairs))
        return obj

    try:
        body = json.loads(data.decode("utf-8"), object_pairs_hook=unique)
    except (ValueError, RecursionError):
        raise APIError(400, "invalid_request") from None
    require(isinstance(body, dict))
    return body


def parse_snapshot(body):
    require(set(body) == {"baseRevision", "blob"})
    base, blob = body["baseRevision"], body["blob"]
    require(type(base) is int and 0 <= base < MAX_REVISION and isinstance(blob, str))
    if len(blob) > MAX_BLOB:
        raise APIError(413, "payload_too_large")
    try:
        # The client authenticates the encrypted payload and its ledger context.
        # Reject malformed envelopes here without trying to read their contents.
        raw = base64.b64decode(blob, validate=True)
    except ValueError:
        raise APIError(400, "invalid_request") from None
    require(len(raw) >= 12 + 16 and base64.b64encode(raw).decode("ascii") == blob)
    return base, raw


def read_book(db, book, include_blob):
    fields = "revision,blob" if include_blob else "revision"
    row = db.execute(f"SELECT {fields} FROM books WHERE id=?", (book,)).fetchone()
    if row is None:
        raise APIError(503, "service_unavailable")
    result = {"bookId": book, "revision": row["revision"]}
    if include_blob:
        result["blob"] = base64.b64encode(row["blob"]).decode("ascii") if row["blob"] else None
    return result


def handle(env):
    route = (env["REQUEST_METHOD"], env.get("PATH_INFO", ""))
    if route == ("GET", "/health"):
        with closing(connect()) as db:
            db.execute("SELECT id,revision,blob FROM books LIMIT 0")
            db.execute("SELECT id,book,digest,revoked FROM devices LIMIT 0")
        return {"ok": True}
    token = TOKEN.fullmatch(env.get("HTTP_AUTHORIZATION", ""))
    if not token:
        raise APIError(401, "unauthorized")
    token_hash = digest(token.group(1))
    with closing(connect()) as db, db:
        if route in WRITE_ROUTES:
            authorize(db, token_hash)
            if route == ("PUT", "/state"):
                base, raw = parse_snapshot(request_json(env, MAX_BLOB + 4096))
            else:
                body = request_json(env, 4096)
            # Never hold a write lock while waiting for a client. Check again
            # inside the transaction in case the device was revoked mid-upload.
            db.execute("BEGIN IMMEDIATE")
        else:
            db.execute("BEGIN")
        device = authorize(db, token_hash)
        book = device["book"]
        if route in {("GET", "/state"), ("GET", "/status")}:
            return read_book(db, book, route[1] == "/state")
        if route == ("PUT", "/state"):
            changed = db.execute(
                "UPDATE books SET blob=?,revision=revision+1 WHERE id=? AND revision=?",
                (raw, book, base),
            )
            if changed.rowcount != 1:
                raise APIError(409, "revision_conflict")
            return {"revision": base + 1}
        if route == ("GET", "/devices"):
            rows = db.execute(
                "SELECT id,name FROM devices WHERE book=? AND revoked IS NULL ORDER BY rowid",
                (book,),
            )
            return {"devices": [dict(row, current=row["id"] == device["id"]) for row in rows]}
        if route == ("POST", "/devices"):
            require(set(body) == {"name"})
            count = db.execute(
                "SELECT count(*) FROM devices WHERE book=? AND revoked IS NULL", (book,)
            ).fetchone()[0]
            if count >= 32:
                raise APIError(409, "device_limit")
            return issue(db, book, body["name"])
        if route == ("POST", "/revoke"):
            require(set(body) == {"id"} and isinstance(body["id"], str)
                    and re.fullmatch(r"[0-9a-f]{32}", body["id"]))
            require(body["id"] != device["id"])
            changed = db.execute(
                "UPDATE devices SET revoked=CURRENT_TIMESTAMP WHERE id=? AND book=? AND revoked IS NULL",
                (body["id"], book),
            )
            if changed.rowcount != 1:
                raise APIError(404, "device_not_found")
            return {"ok": True}
        raise APIError(404, "not_found")


def app(environ, start_response):
    try:
        response, status = handle(environ), 200
    except APIError as exc:
        response, status = {"error": exc.code}, exc.status
    except sqlite3.Error:
        response, status = {"error": "service_unavailable"}, 503
    body = json.dumps(response, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    headers = [
        ("Content-Type", "application/json; charset=utf-8"),
        ("Cache-Control", "no-store"),
        ("Content-Length", str(len(body))),
    ]
    if status == 401:
        headers.append(("WWW-Authenticate", "Bearer"))
    start_response(f"{status} {HTTPStatus(status).phrase}", headers)
    return [body]
