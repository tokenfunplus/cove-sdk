"""Desktop v1 transport. Credentials never go into URLs, proxies or redirects."""

import http.client
import json
import re
import socket
import threading
from contextlib import suppress
from typing import Any, Callable, Iterator, Optional

_SECRET = r"[A-Za-z0-9_-]{43}"
_SUCCESS_STATUS = {"pair": 201, "confirm": 204, "connection": 204}
_MESSAGES = {
    "invalid_code": "Create a new desktop code in Cove and paste the entire code.",
    "disconnected": "Access expired or was revoked. Pair with Cove again.",
    "revocation_unconfirmed": (
        "Could not confirm disconnection. Revoke access in Cove under Settings → General → Desktop apps."
    ),
    "permission_denied": "Pair again with this tool enabled in Cove.",
    "invalid_prompt": "Enter a prompt of up to 12,000 characters.",
    "invalid_image_prompt": "Enter an image description of up to 1,000 characters.",
    "invalid_query": "Enter a search query of up to 400 characters.",
    "invalid_file": "Check the file type, size and contents.",
    "model_unavailable": "Refresh models and choose an installed model for this tool.",
    "busy": "Wait for the current request to stop before starting another.",
    "cancelled": "The local request was cancelled.",
    "incomplete": "Generation stopped before the answer was complete.",
    "processing_failed": "The local model could not process this input.",
    "unavailable": "Check that Cove is running and supports desktop apps.",
    "invalid_draft": "Enter nonempty text up to 60,000 UTF-8 bytes.",
    "draft_unavailable": "Check Quick Panel before retrying. Cove could not confirm the draft.",
    "invalid_key": "Use a short storage key starting with a letter or number.",
    "value_too_large": "A stored value can be at most 4 MiB.",
    "storage_unavailable": "The app's private storage is unavailable.",
}


class CoveError(Exception):
    """A stable error code with a local message. Never includes server diagnostics."""

    def __init__(self, code: str):
        self.code = code
        super().__init__(_MESSAGES[code])


def pair(pairing_code: str) -> tuple[int, str]:
    match = re.fullmatch(
        rf"cove1\.([1-9][0-9]{{0,4}})\.({_SECRET})",
        pairing_code.strip() if isinstance(pairing_code, str) else "",
    )
    if not match or int(match[1]) > 65535:
        raise CoveError("invalid_code")
    port = int(match[1])
    reply = Request(port).send("pair", {"code": match[2]})
    token = reply.get("token")
    if not isinstance(token, str) or not re.fullmatch(_SECRET, token):
        raise CoveError("invalid_code")
    # A legacy host returns only the token. New hosts hold the grant briefly
    # until the client has demonstrated that it received the response.
    if "confirm" in reply:
        try:
            if reply["confirm"] is not True:
                raise CoveError("invalid_code")
            Request(port, token).send("confirm")
        except (CoveError, KeyboardInterrupt) as error:
            if not isinstance(error, CoveError) or error.code != "disconnected":
                try:
                    Request(port, token).send("connection")
                except (CoveError, KeyboardInterrupt):
                    # No client will be returned to retry cleanup.
                    raise CoveError("revocation_unconfirmed") from None
            raise
    return port, token


def _status_error(route: str, status: int) -> CoveError:
    if route == "pair" and status in (400, 401, 413):
        return CoveError("invalid_code")
    if route == "confirm" and status != 401:
        return CoveError("unavailable")
    if status in (400, 413):
        return CoveError(
            {"generate": "invalid_prompt", "image": "invalid_image_prompt"}.get(route, "invalid_file")
        )
    codes = {
        401: "disconnected",
        403: "permission_denied",
        409: "busy",
        422: "model_unavailable",
        502: "processing_failed",
    }
    return CoveError(codes.get(status, "unavailable"))


def _object(data: bytes, error: str) -> dict[str, Any]:
    try:
        value = json.loads(data.decode("utf-8"))
    except (ValueError, RecursionError):
        raise CoveError(error) from None
    if not isinstance(value, dict):
        raise CoveError(error)
    return value


def _records(response: http.client.HTTPResponse) -> Iterator[bytes]:
    # HTTPResponse.readline may silently ignore a missing terminal chunk while
    # peeking for a newline. read1 validates the framing without waiting to fill a buffer.
    remaining = 8 << 20
    if response.length is not None and response.length > remaining:
        raise CoveError("incomplete")
    line = bytearray()
    while data := response.read1(64 << 10):
        remaining -= len(data)
        if remaining < 0:
            raise CoveError("incomplete")
        start = 0
        while start < len(data):
            end = data.find(b"\n", start)
            line.extend(data[start:] if end < 0 else data[start:end])
            if len(line) > 1 << 20:
                raise CoveError("incomplete")
            if end < 0:
                break
            yield bytes(line)
            line.clear()
            start = end + 1
    if response.length:
        raise CoveError("incomplete")
    if line:
        yield bytes(line)


class Request:
    """A single request with a dedicated socket, including during response reads."""

    def __init__(self, port: int, token: Optional[str] = None):
        self._port = port
        self._token = token
        self._cancelled = threading.Event()
        self._reason = "cancelled"
        self._socket: Optional[socket.socket] = None

    def cancel(self, *, disconnected: bool = False) -> None:
        if disconnected:
            self._reason = "disconnected"
        self._cancelled.set()
        # Shutdown also wakes up reads on HTTPResponse's buffered file object.
        sock = self._socket
        if sock is not None:
            with suppress(OSError):
                sock.shutdown(socket.SHUT_RDWR)

    def check(self) -> None:
        if self._cancelled.is_set():
            raise CoveError(self._reason)

    def send(
        self,
        route: str,
        body: Optional[dict[str, str]] = None,
        on_update: Optional[Callable[[str], None]] = None,
    ) -> dict[str, Any]:
        method = "POST" if body is not None or route == "confirm" else "GET"
        if route == "connection":
            method = "DELETE"
        headers = {"Host": f"127.0.0.1:{self._port}", "X-Cove-Desktop": "1"}
        if route == "pair":
            headers["X-Cove-Pair-Confirmation"] = "1"
        if self._token:
            headers["Authorization"] = "Bearer " + self._token
        payload = None
        if body is not None:
            headers["Content-Type"] = "application/json"
            payload = json.dumps(body, ensure_ascii=False, separators=(",", ":")).encode()
        # http.client sends directly to this IPv4 listener and never follows a Location.
        connection = http.client.HTTPConnection("127.0.0.1", self._port, timeout=5)
        connection.set_debuglevel(0)
        failure = "unavailable"
        try:
            self.check()
            connection.connect()
            self._socket = connection.sock
            self.check()
            if self._socket is None:
                raise CoveError("unavailable")
            if route in ("pair", "confirm", "connection"):
                self._socket.settimeout(10)
            else:
                self._socket.settimeout(600 if body is not None else 60)
            connection.request(method, "/api/desktop/v1/" + route, payload, headers)
            with connection.getresponse() as response:
                if response.status == 404 and route == "tools":
                    return {"capabilities": [], "models": []}
                if response.status == 401 and route == "connection":
                    return {}  # The service no longer has this grant.
                if response.status != _SUCCESS_STATUS.get(route, 200):
                    raise _status_error(route, response.status)
                if route in ("connection", "confirm"):
                    return {}
                mime = response.headers.get_content_type()
                if route == "generate":
                    failure = "incomplete"
                    if mime != "application/x-ndjson":
                        raise CoveError(failure)
                    return {"text": self._stream(response, on_update)}
                if route == "pair":
                    failure = "invalid_code"
                elif body is not None:
                    failure = "processing_failed"
                if mime != "application/json":
                    raise CoveError(failure)
                limit = 1024 if route == "pair" else 4 << 20
                size = response.length
                data = response.read(limit + 1)
                if len(data) > limit or (size is not None and size != len(data)):
                    raise CoveError(failure)
                return _object(data, failure)
        except (OSError, http.client.HTTPException, UnicodeError):
            raise CoveError(failure) from None
        finally:
            connection.close()
            self._socket = None
            self.check()

    def _stream(
        self,
        response: http.client.HTTPResponse,
        on_update: Optional[Callable[[str], None]],
    ) -> str:
        answer = ""
        answer_bytes = 0
        framed = response.length is not None or response.chunked
        records = _records(response)
        for line in records:
            self.check()
            event = _object(line, "incomplete")
            if event.get("type") == "error" and event.get("code") == "disconnected":
                raise CoveError("disconnected")
            if event.get("type") == "done" and answer.strip():
                if framed and next(records, None) is not None:
                    raise CoveError("incomplete")
                return answer
            delta, reset = event.get("text"), event.get("reset", False)
            if event.get("type") != "delta" or not isinstance(delta, str) or not isinstance(reset, bool):
                raise CoveError("incomplete")
            if reset:
                answer, answer_bytes = "", 0
            answer_bytes += len(delta.encode())
            if answer_bytes > 128 << 10:
                raise CoveError("incomplete")
            answer += delta
            if on_update is not None:
                self.check()
                on_update(answer)
        raise CoveError("incomplete")
