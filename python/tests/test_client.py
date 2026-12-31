import base64
import json
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest.mock import patch

from cove_desktop import Cove, CoveError, DocumentMatch, LocalModel

SECRET = "a" * 42 + "_"
TOKEN = "x" * 42 + "-"
PNG = b"\x89PNG\r\n\x1a\nexample"
PREFIX = "/api/desktop/v1/"


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *args):
        pass

    def do_GET(self):
        content = self.rfile.read(int(self.headers.get("Content-Length", "0")))
        body = json.loads(content) if content else None
        self.server.requests.append((self.command, self.path, self.headers, body))
        status, value = self.server.replies[self.path.removeprefix(PREFIX)]
        if callable(value):
            value(self)
            return
        self.send_response(status)
        if 300 <= status < 400:
            self.send_header("Location", PREFIX + "models")
        if isinstance(value, bytes):
            self.send_header("Content-Type", "application/x-ndjson; charset=utf-8")
            data = value
        else:
            self.send_header("Content-Type", "application/json")
            data = json.dumps(value).encode() if value is not None else b""
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Connection", "close")
        self.end_headers()
        self.wfile.write(data)

    do_POST = do_DELETE = do_GET


class DesktopTests(unittest.TestCase):
    def setUp(self):
        self.server = server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.addCleanup(server.server_close)
        self.code = f"cove1.{server.server_port}.{SECRET}"
        server.requests = []
        server.replies = {
            "pair": (201, {"token": TOKEN}),
            "models": (200, {"models": [{"id": "local", "name": "Local"}]}),
            "connection": (204, None),
        }
        self.replies = server.replies
        thread = threading.Thread(target=server.serve_forever, args=(0.01,), daemon=True)
        thread.start()
        self.addCleanup(server.shutdown)

    def expect(self, code, operation, *args):
        with self.assertRaises(CoveError) as caught:
            operation(*args)
        self.assertEqual(caught.exception.code, code)
        for secret in (TOKEN, SECRET):
            self.assertNotIn(secret, str(caught.exception))

    def test_pairing_is_strict_and_never_follows_redirects(self):
        for port in ("+80", "0", "65536", "001", "1@localhost", "localhost", "1/path", " 1", "\u0661"):
            self.expect("invalid_code", Cove.connect, f"cove1.{port}.{SECRET}")
        for code in ("", self.code + ".extra", self.code[:-1], self.code[:-1] + "/", "cove2.80." + SECRET):
            self.expect("invalid_code", Cove.connect, code)
        self.assertEqual(self.server.requests, [])
        for token in ("", "too-short", TOKEN + "\r\n", 1):
            self.replies["pair"] = 201, {"token": token}
            self.expect("invalid_code", Cove.connect, self.code)
        self.replies["pair"] = 307, {"text": SECRET}
        self.expect("unavailable", Cove.connect, self.code)
        self.assertTrue(all(path == PREFIX + "pair" for _, path, _, _ in self.server.requests))

    def test_grant_headers_text_only_fallback_and_revocation(self):
        with patch.dict("os.environ", {"HTTP_PROXY": "http://127.0.0.1:1", "NO_PROXY": ""}):
            client = Cove.connect("  " + self.code + "\n")
            self.assertNotIn(TOKEN, repr(client))
            self.assertEqual(client.models(), [LocalModel("local", "Local")])
        self.replies["tools"] = 404, {"error": "missing"}
        self.assertFalse(client.tools().capabilities)
        client.disconnect()
        client.disconnect()
        self.expect("disconnected", client.models)
        pair, models, tools, revoke = self.server.requests
        self.assertEqual((pair[0], pair[1], pair[3]), ("POST", PREFIX + "pair", {"code": SECRET}))
        self.assertNotIn("Authorization", pair[2])
        self.assertEqual((revoke[0], revoke[1]), ("DELETE", PREFIX + "connection"))
        for _, _, headers, _ in self.server.requests:
            self.assertEqual(headers["X-Cove-Desktop"], "1")
            self.assertNotIn("Origin", headers)
            self.assertNotIn("Cookie", headers)
            self.assertEqual(headers["Host"], f"127.0.0.1:{self.server.server_port}")
        for request in (models, tools, revoke):
            self.assertEqual(request[2]["Authorization"], "Bearer " + TOKEN)

    def test_only_the_route_success_status_is_accepted(self):
        self.replies["pair"] = 200, {"token": TOKEN}
        self.expect("unavailable", Cove.connect, self.code)
        self.replies["pair"] = 201, {"token": TOKEN}
        client = Cove.connect(self.code)
        self.replies["models"] = 201, {"models": []}
        self.expect("unavailable", client.models)
        self.replies["ocr"] = 202, {"text": "ok"}
        self.expect("unavailable", client.recognize_text, b"x", "test.png", "ocr")
        self.replies["generate"] = 206, b'{"type":"delta","text":"ok"}\n{"type":"done"}\n'
        updates = []
        self.expect("unavailable", client.generate_local, "hello", "local", updates.append)
        self.assertFalse(updates)

    def test_duplicate_capabilities_are_rejected_before_filtering_and_upload(self):
        client = Cove.connect(self.code)
        for name in ("transcribe", "future"):
            self.replies["tools"] = 200, {"capabilities": [name, name], "models": []}
            self.expect("unavailable", client.tools)
            self.expect("unavailable", client.transcribe, bytes((128 << 10) + 1), "test.wav", "audio")
        self.assertEqual([r[0] for r in self.server.requests], ["POST"] + ["GET"] * 4)

    def test_chunked_updates_reset_utf8_and_done(self):
        def stream(handler):
            handler.send_response(200)
            handler.send_header("Content-Type", "application/x-ndjson")
            handler.send_header("Transfer-Encoding", "chunked")
            handler.send_header("Connection", "close")
            handler.end_headers()
            content = (
                '{"type":"delta","text":"draft"}\n'
                '{"type":"delta","reset":true,"text":"\u4f60"}\n'
                '{"type":"delta","text":"!"}\n{"type":"done"}\n'
            ).encode()
            # Fragment a multibyte character across HTTP chunks.
            cut = content.index(b"\xe4") + 1
            for part in (content[:cut], content[cut:]):
                handler.wfile.write(f"{len(part):x}\r\n".encode() + part + b"\r\n")
            handler.wfile.write(b"0\r\n\r\n")

        self.replies["generate"] = 200, stream
        client = Cove.connect(self.code)
        updates = []
        self.assertEqual(client.generate_local("hello", "local", updates.append), "\u4f60!")
        self.assertEqual(updates, ["draft", "\u4f60", "\u4f60!"])
        self.assertEqual(self.server.requests[-1][3], {"prompt": "hello", "model_id": "local"})

    def test_incomplete_bad_or_oversize_streams_never_succeed(self):
        client = Cove.connect(self.code)
        delta = b'{"type":"delta","text":"partial"}\n'
        done = b'{"type":"done"}\n'
        for data in (
            done,
            delta,
            delta + b'{"type":"error"}\n' + done,
            delta + b'{"type":"delta","text":3}\n' + done,
            delta + b'{"type":"delta","text":"!","reset":1}\n' + done,
            delta + b'{"type":"delta","text":"!","reset":null}\n' + done,
            delta + b'{"type":"delta","text":"\xff"}\n' + done,
            b'{"type":"delta","text":"' + b"a" * ((128 << 10) + 1) + b'"}\n' + done,
            delta + b"malformed\n" + done,
            {"type": "done"},
        ):
            self.replies["generate"] = 200, data
            self.expect("incomplete", client.generate_local, "hello", "local")

    def test_done_needs_the_entire_declared_stream(self):
        client = Cove.connect(self.code)
        for suffix in (b"", b"\n"):
            data = b'{"type":"delta","text":"ok"}\n{"type":"done"}' + suffix

            def truncated(handler):
                handler.send_response(200)
                handler.send_header("Content-Type", "application/x-ndjson")
                handler.send_header("Content-Length", str(len(data) + 10))
                handler.send_header("Connection", "close")
                handler.end_headers()
                handler.wfile.write(data)

            self.replies["generate"] = 200, truncated
            self.expect("incomplete", client.generate_local, "hello", "local")
            self.replies["generate"] = 200, data
            self.assertEqual(client.generate_local("hello", "local"), "ok")

    def test_done_needs_the_terminal_http_chunk(self):
        client = Cove.connect(self.code)
        for suffix in (b"", b"\n"):
            data = b'{"type":"delta","text":"ok"}\n{"type":"done"}' + suffix

            def missing_terminator(handler):
                handler.send_response(200)
                handler.send_header("Content-Type", "application/x-ndjson")
                handler.send_header("Transfer-Encoding", "chunked")
                handler.send_header("Connection", "close")
                handler.end_headers()
                handler.wfile.write(f"{len(data):x}\r\n".encode() + data + b"\r\n")

            self.replies["generate"] = 200, missing_terminator
            self.expect("incomplete", client.generate_local, "hello", "local")

    def test_cancel_wakes_blocked_reads_and_allows_reuse(self):
        client = Cove.connect(self.code)
        for headers_sent in (False, True):
            started, closed = threading.Event(), threading.Event()

            def wait(handler):
                if headers_sent:
                    handler.send_response(200)
                    handler.send_header("Content-Type", "application/x-ndjson")
                    handler.send_header("Connection", "close")
                    handler.end_headers()
                handler.connection.settimeout(3)
                started.set()
                if not handler.connection.recv(1):
                    closed.set()

            self.replies["generate"] = 200, wait
            with ThreadPoolExecutor(1) as pool:
                result = pool.submit(client.generate_local, "hello", "local")
                self.assertTrue(started.wait(2))
                self.expect("busy", client.generate_image, "sailboat", "art")
                client.cancel()
                self.expect("cancelled", result.result, 2)
                self.assertTrue(closed.wait(2))
        self.replies["generate"] = 200, b'{"type":"delta","text":"hi"}\n{"type":"done"}\n'
        self.expect("cancelled", client.generate_local, "hello", "local", lambda _: client.cancel())
        self.assertEqual(client.generate_local("hello", "local"), "hi")

    def test_disconnect_interrupts_work_and_can_retry_a_failed_revocation(self):
        client = Cove.connect(self.code)
        self.replies["connection"] = 503, {"message": "retry"}
        self.expect("unavailable", client.disconnect)
        self.expect("disconnected", client.models)
        self.replies["connection"] = 204, None
        client.disconnect()
        self.assertEqual(self.server.requests[-1][:2], ("DELETE", PREFIX + "connection"))

        client = Cove.connect(self.code)
        self.replies["generate"] = 200, b'{"type":"delta","text":"partial"}\n{"type":"done"}'
        self.expect("disconnected", client.generate_local, "hello", "local", lambda _: client.disconnect())
        self.expect("disconnected", client.models)
        self.assertEqual(self.server.requests[-1][:2], ("DELETE", PREFIX + "connection"))

    def test_disconnect_requires_revocation_or_an_expired_grant(self):
        for status in (204, 401):
            client = Cove.connect(self.code)
            start = len(self.server.requests)
            for pending in (200, 202):
                self.replies["connection"] = pending, None
                self.expect("unavailable", client.disconnect)
                self.expect("disconnected", client.models)
            self.replies["connection"] = status, None
            client.disconnect()
            client.disconnect()
            self.assertEqual([r[0] for r in self.server.requests[start:]], ["DELETE"] * 3)

    def test_tool_inventory_and_payloads(self):
        self.replies.update({
            "tools": (200, {
                "capabilities": ["ocr", "image", "transcribe", "future"],
                "models": [
                    {"id": "read", "name": "Read", "capability": "ocr"},
                    {"id": "embed", "name": "Embed", "capability": "search"},
                ],
            }),
            "ocr": (200, {"text": "hello"}),
            "transcribe": (200, {"text": "speech"}),
            "image": (200, {"png_base64": base64.b64encode(PNG).decode()}),
            "search": (200, {"matches": [{"text": "source", "score": 0.5, "page": 3}]}),
        })
        client = Cove.connect(self.code)
        tools = client.tools()
        self.assertEqual(tools.capabilities, {"ocr", "image", "transcribe"})
        self.assertEqual(tools.models_for("ocr"), [LocalModel("read", "Read")])
        self.assertFalse(tools.models_for("search"))
        self.assertFalse(tools.models_for("image"))
        self.assertEqual(client.recognize_text(PNG, "/private/name.PNG", "read"), "hello")
        self.assertEqual(client.transcribe(b"sound", "secret.wav", "speech", "en"), "speech")
        self.assertEqual(client.generate_image("tree", "art"), PNG)
        self.assertEqual(client.search_document(b"doc", "secret.pdf", "where", "embed"),
                         [DocumentMatch("source", 0.5, 3)])
        ocr, audio, art, search = (r[3] for r in self.server.requests[-4:])
        self.assertEqual(ocr, {"model_id": "read", "name": "input.png",
                               "data_base64": base64.b64encode(PNG).decode()})
        self.assertEqual(audio, {"model_id": "speech", "language": "en",
                                 "name": "input.wav", "data_base64": "c291bmQ="})
        self.assertEqual(art, {"prompt": "tree", "model_id": "art"})
        self.assertEqual(search, {"model_id": "embed", "query": "where",
                                  "name": "input.pdf", "data_base64": "ZG9j"})

    def test_reject_invalid_input_before_network(self):
        client = Cove.connect(self.code)
        self.expect("model_unavailable", client.generate_local, "hello", "")
        self.expect("model_unavailable", client.generate_image, "tree", "a" * 256)
        self.expect("model_unavailable", client.recognize_text, b"x", "n.png", "")
        self.expect("invalid_prompt", client.generate_local, "x" * 12001, "text")
        self.expect("invalid_prompt", client.generate_local, "\n ", "text")
        self.expect("invalid_prompt", client.generate_local, "\ud800", "text")
        self.expect("invalid_image_prompt", client.generate_image, "x" * 1001, "art")
        self.expect("invalid_file", client.recognize_text, b"", "n.jpg", "ocr")
        self.expect("invalid_file", client.recognize_text, b"x" * ((4 << 20) + 1), "n.pdf", "ocr")
        self.expect("invalid_file", client.transcribe, b"x", "n.wav", "speech", "xx")
        self.expect("invalid_file", client.transcribe, b"x", "n.mp4", "speech")
        self.expect("invalid_file", client.search_document, b"x", "n.xyz", "q", "embed")
        self.expect("invalid_query", client.search_document, b"x", "n.md", "x" * 401, "embed")
        self.assertEqual(len(self.server.requests), 1)

    def test_model_ids_are_bounded_in_both_inventories(self):
        client = Cove.connect(self.code)
        maximum = "\U0001f603" * 255
        for model_id in ("", "a" * 256, ["id"], maximum):
            model = {"id": model_id, "name": "Local", "capability": "search"}
            self.replies["models"] = 200, {"models": [model]}
            self.replies["tools"] = 200, {"models": [model], "capabilities": ["search"]}
            if model_id == maximum:
                self.assertEqual(client.models()[0].id, model_id)
                self.assertEqual(client.tools().models_for("search")[0].id, model_id)
            else:
                self.expect("unavailable", client.models)
                self.expect("unavailable", client.tools)

    def test_search_reply_bounds_and_optional_page(self):
        client = Cove.connect(self.code)
        hit = {"text": "example", "score": 0.5}
        args = (b"doc", "d.md", "find", "embed")
        self.replies["search"] = 200, {"matches": [hit] * 4 + [dict(hit, page=1)]}
        self.assertEqual([m.page for m in client.search_document(*args)], [None] * 4 + [1])
        for matches in ([hit] * 6, [dict(hit, page=0)], [dict(hit, page=None)]):
            self.replies["search"] = 200, {"matches": matches}
            self.expect("processing_failed", client.search_document, *args)

    def test_errors_and_malformed_replies_are_sanitized(self):
        client = Cove.connect(self.code)
        for status, code in ((403, "permission_denied"), (409, "busy"), (422, "model_unavailable"),
                             (502, "processing_failed"), (503, "unavailable")):
            self.replies["image"] = status, {"message": TOKEN}
            self.expect(code, client.generate_image, "hello", "art")
        for value in (None, "!!!", "QUJD", TOKEN):
            self.replies["image"] = 200, {"png_base64": value}
            self.expect("processing_failed", client.generate_image, "hello", "art")
        self.replies["search"] = 200, {"matches": [{"text": "t", "score": True}]}
        self.expect("processing_failed", client.search_document, b"doc", "d.md", "find", "embed")
        self.replies["models"] = 401, {"message": SECRET}
        self.expect("disconnected", client.models)
        self.expect("disconnected", client.tools)

    def test_negotiated_confirmation_and_cleanup(self):
        self.replies["pair"] = 201, {"token": TOKEN, "confirm": True}
        self.replies["confirm"] = 204, None
        client = Cove.connect(self.code)
        pair, confirm = self.server.requests
        self.assertEqual(pair[2]["X-Cove-Pair-Confirmation"], "1")
        self.assertEqual(confirm[:2], ("POST", PREFIX + "confirm"))
        self.assertIsNone(confirm[3])
        self.assertEqual(confirm[2]["Authorization"], "Bearer " + TOKEN)
        client.disconnect()
        for status in (200, 503):
            self.replies["confirm"] = status, {}
            self.expect("unavailable", Cove.connect, self.code)
            self.assertEqual(self.server.requests[-1][:2], ("DELETE", PREFIX + "connection"))

    def test_lost_confirmation_reports_unconfirmed_cleanup(self):
        def close_without_reply(handler):
            handler.close_connection = True

        self.replies["pair"] = 201, {"token": TOKEN, "confirm": True}
        self.replies["confirm"] = 200, close_without_reply
        for status in (202, 503, 401, 204):
            self.replies["connection"] = status, None
            expected = "unavailable" if status in (204, 401) else "revocation_unconfirmed"
            self.expect(expected, Cove.connect, self.code)
            self.assertEqual(self.server.requests[-1][:2], ("DELETE", PREFIX + "connection"))
        self.assertIn("Revoke access", str(CoveError("revocation_unconfirmed")))

    def test_large_upload_admission_and_revocation(self):
        client = Cove.connect(self.code)
        data = bytes(2 << 20)
        self.replies["tools"] = 200, {"capabilities": [], "models": []}
        self.expect("permission_denied", client.transcribe, data, "audio.wav", "local")
        self.assertEqual(self.server.requests[-1][1], PREFIX + "tools")
        self.replies["tools"] = 200, {"capabilities": ["transcribe"], "models": []}
        self.replies["transcribe"] = 200, {"text": "ok"}
        self.assertEqual(client.transcribe(data, "audio.wav", "local"), "ok")
        self.assertEqual(base64.b64decode(self.server.requests[-1][3]["data_base64"]), data)
        self.replies["tools"] = 401, {}
        self.expect("disconnected", client.transcribe, data, "audio.wav", "local")
        self.expect("disconnected", client.models)
        self.assertEqual([r[1].split("/")[-1] for r in self.server.requests],
                         ["pair", "tools", "tools", "transcribe", "tools"])

    def test_midstream_revocation_closes_locally(self):
        self.replies["generate"] = 200, (b'{"type":"delta","text":"hi"}\n'
                                         b'{"type":"error","code":"disconnected"}\n{"type":"done"}\n')
        client = Cove.connect(self.code)
        self.expect("disconnected", client.generate_local, "hello", "local")
        self.expect("disconnected", client.tools)
        client.disconnect()
        self.assertEqual(len(self.server.requests), 2)
