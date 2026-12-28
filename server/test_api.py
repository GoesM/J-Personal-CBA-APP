"""Exercise the production WSGI entry point against disposable databases."""

import base64
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing, redirect_stdout
import io
import json
import os
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
from threading import Barrier
import unittest
from unittest.mock import patch

import app
import manage


def request(method, path, token="", payload=None, stream=None, **extra):
    data = payload if isinstance(payload, bytes) else json.dumps(payload).encode()
    env = {
        "REQUEST_METHOD": method, "PATH_INFO": "/" + path,
        "CONTENT_TYPE": "application/json; charset=UTF-8", "CONTENT_LENGTH": str(len(data)),
        "wsgi.input": stream or io.BytesIO(data),
    }
    if token:
        env["HTTP_AUTHORIZATION"] = "Bearer " + token
    env.update(extra)
    response = {}

    def begin(status, headers):
        response.update(status=int(status[:3]), headers=dict(headers))

    body = b"".join(app.app(env, begin))
    assert response["headers"]["Cache-Control"] == "no-store"
    assert int(response["headers"]["Content-Length"]) == len(body)
    return response["status"], json.loads(body)


def snapshot(revision=0, size=64):
    return {"baseRevision": revision, "blob": base64.b64encode(os.urandom(size)).decode()}


def command(*args):
    output = io.StringIO()
    with redirect_stdout(output):
        manage.main(list(args))
    return output.getvalue().strip()


class LedgerAPI(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.path = Path(directory.name) / "ledger.sqlite3"
        env = patch.dict(os.environ, JCBA_DB=str(self.path))
        env.start()
        self.addCleanup(env.stop)
        command("init")
        self.first = json.loads(command("create", "电脑"))
        self.token = self.first["token"]
        self.book = self.first["bookId"]

    def test_public_health_only(self):
        self.assertEqual(request("GET", "health"), (200, {"ok": True}))
        for method, name in [("GET", "state"), ("GET", "status"), ("GET", "devices"),
                             ("PUT", "state"), ("POST", "devices"), ("POST", "revoke")]:
            for token in ["", "abc", "a" * 43]:
                self.assertEqual(request(method, name, token), (401, {"error": "unauthorized"}))
        self.assertEqual(request("DELETE", "state", self.token)[0], 404)
        self.assertEqual(request("POST", "create", self.token)[0], 404)
        with patch.dict(os.environ, JCBA_DB=str(self.path.with_name("missing"))):
            self.assertEqual(request("GET", "health")[0], 503)
            self.assertFalse(app.database_path().exists())

    def test_round_trip_conflict_and_status(self):
        body = snapshot()
        self.assertEqual(request("GET", "state", self.token),
                         (200, {"bookId": self.book, "revision": 0, "blob": None}))
        self.assertEqual(request("PUT", "state", self.token, body), (200, {"revision": 1}))
        for version in (0, 99):
            self.assertEqual(request("PUT", "state", self.token, snapshot(version)),
                             (409, {"error": "revision_conflict"}))
        command("init")
        self.assertEqual(request("GET", "state", self.token),
                         (200, {"bookId": self.book, "revision": 1, "blob": body["blob"]}))
        self.assertEqual(request("GET", "status", self.token),
                         (200, {"bookId": self.book, "revision": 1}))
        self.assertEqual(request("PUT", "state", self.token, snapshot(1)), (200, {"revision": 2}))

    def test_concurrent_writes(self):
        gate = Barrier(2)
        payloads = [snapshot(), snapshot()]

        def write(payload):
            gate.wait(timeout=10)
            return request("PUT", "state", self.token, payload)[0]

        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(write, payloads))
        self.assertCountEqual(results, [200, 409])
        state = request("GET", "state", self.token)[1]
        self.assertEqual(state["blob"], payloads[results.index(200)]["blob"])
        self.assertEqual(state["revision"], 1)

    def test_strict_input(self):
        bad_payloads = [
            b"{", b"\xff", b'{"blob":null,"blob":null}', [], {},
            {**snapshot(), "key": "unexpected"},
            *[snapshot(rev) for rev in (-1, True, 1.0, "0", 2**53)],
            *[{"baseRevision": 0, "blob": blob} for blob in
              ("", "\n", "🍵", "====", None, {}, snapshot(size=27)["blob"])],
        ]
        for value in bad_payloads:
            self.assertEqual(request("PUT", "state", self.token, value)[0], 400)
        for name in (None, 1, "", " ", "\ud800", "has\tcontrol", "a" * 65):
            self.assertEqual(request("POST", "devices", self.token, {"name": name})[0], 400)
        self.assertEqual(request("PUT", "state", self.token, snapshot(), CONTENT_TYPE="text/plain")[0], 415)
        self.assertEqual(request("PUT", "state", self.token, snapshot(), CONTENT_LENGTH="")[0], 411)
        self.assertEqual(request("PUT", "state", self.token, snapshot(), CONTENT_LENGTH="9999")[0], 400)
        self.assertEqual(request("PUT", "state", self.token, snapshot(), CONTENT_LENGTH="50000000")[0], 413)
        with patch.object(app, "MAX_BLOB", 40):
            self.assertEqual(request("PUT", "state", self.token, snapshot(size=31))[0], 413)
            self.assertEqual(request("PUT", "state", self.token, snapshot(size=30))[0], 200)

    def test_shared_ledger_and_device_revocation(self):
        status, phone = request("POST", "devices", self.token, {"name": "手机"})
        self.assertEqual(status, 200)
        self.assertEqual(set(phone), {"id", "token"})
        self.assertNotEqual(phone["token"], self.token)
        listing = request("GET", "devices", phone["token"])[1]["devices"]
        self.assertEqual(listing, [
            {"id": self.first["id"], "name": "电脑", "current": False},
            {"id": phone["id"], "name": "手机", "current": True},
        ])
        body = snapshot()
        self.assertEqual(request("PUT", "state", phone["token"], body)[0], 200)
        self.assertEqual(request("GET", "state", self.token)[1]["blob"], body["blob"])
        self.assertEqual(request("POST", "revoke", self.token, {"id": self.first["id"]})[0], 400)
        self.assertEqual(request("POST", "revoke", self.token, {"id": phone["id"]})[0], 200)
        self.assertEqual(request("GET", "state", phone["token"])[0], 401)
        self.assertEqual(request("POST", "devices", phone["token"], {"name": "Other"})[0], 401)
        self.assertEqual(len(request("GET", "devices", self.token)[1]["devices"]), 1)

    def test_isolation_by_credential(self):
        second = json.loads(command("create", "Other"))
        self.assertNotEqual(self.book, second["bookId"])
        self.assertEqual(request("PUT", "state", self.token, snapshot())[0], 200)
        self.assertIsNone(request("GET", "state", second["token"])[1]["blob"])
        self.assertEqual(request("POST", "revoke", self.token, {"id": second["id"]})[0], 404)
        self.assertEqual(request("POST", "devices", self.token, {
            "name": "X", "bookId": second["bookId"],
        })[0], 400)
        self.assertNotIn(second["id"], str(request("GET", "devices", self.token)))
        self.assertEqual(request("GET", "state", second["token"])[0], 200)

    def test_revoked_during_upload(self):
        device = self.first["id"]

        class RevokingStream(io.BytesIO):
            def read(self, length):
                command("revoke", device)
                return super().read(length)

        data = json.dumps(snapshot()).encode()
        self.assertEqual(request("PUT", "state", self.token, data, RevokingStream(data))[0], 401)
        with closing(app.connect()) as db:
            self.assertEqual(db.execute("SELECT revision FROM books").fetchone()[0], 0)

    def test_admin_device_and_test_ledger_lifecycle(self):
        linux = json.loads(command("issue", self.book, "Linux"))
        report = command("list")
        self.assertIn(linux["id"], report)
        self.assertNotIn(linux["token"], report)
        self.assertNotIn(self.token, report)
        self.assertEqual(request("GET", "state", linux["token"])[1]["bookId"], self.book)
        command("revoke", linux["id"])
        self.assertEqual(request("GET", "state", linux["token"])[0], 401)
        disposable = json.loads(command("create", "--test", "Test"))
        command("drop-test", disposable["bookId"])
        self.assertEqual(request("GET", "state", disposable["token"])[0], 401)
        with self.assertRaises(ValueError):
            command("drop-test", self.book)
        with self.assertRaises(app.APIError):
            command("create", "   ")
        with closing(app.connect()) as db:
            self.assertEqual(db.execute("SELECT count(*) FROM books").fetchone()[0], 1)

    def test_verified_online_backups_and_retention(self):
        body = snapshot()
        folder = self.path.parent / "backups"
        folder.mkdir()
        manual = folder / "manual.sqlite3"
        with closing(app.connect()) as db:
            self.assertEqual(request("PUT", "state", self.token, body)[0], 200)
            command("backup", str(manual))
            self.assertEqual(db.execute("PRAGMA journal_mode").fetchone()[0], "wal")
            with self.assertRaises(FileExistsError):
                command("backup", str(manual))
        self.assertNotIn(self.token.encode(), manual.read_bytes())
        with closing(sqlite3.connect(manual)) as copy:
            self.assertEqual(copy.execute("SELECT revision FROM books").fetchone()[0], 1)
            expected = base64.b64decode(body["blob"])
            self.assertEqual(copy.execute("SELECT blob FROM books").fetchone()[0], expected)
        for _ in range(16):
            command("daily")
        self.assertEqual(len(list(folder.glob("daily-*"))), 14)
        self.assertTrue(manual.exists())


if __name__ == "__main__":
    unittest.main()
