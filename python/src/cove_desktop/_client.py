"""Public types and operations for paired apps."""

import base64
import sys
import threading
from dataclasses import dataclass
from pathlib import PurePath
from typing import Any, Callable, Optional

from ._transport import CoveError, Request, pair

_EXTENSIONS = {
    "ocr": {"png", "jpeg", "jpg", "pdf"},
    "transcribe": {"wav", "m4a", "mp3", "aac", "aiff", "caf", "flac"},
    "search": {"txt", "md", "markdown", "pdf"},
}
_CAPABILITIES = frozenset((*_EXTENSIONS, "image"))


@dataclass(frozen=True)
class LocalModel:
    id: str
    name: str


@dataclass(frozen=True)
class DesktopTools:
    capabilities: frozenset[str]
    _models: tuple[tuple[str, LocalModel], ...]

    def models_for(self, capability: str) -> list[LocalModel]:
        """List ready models. Check capabilities separately to identify missing grants."""
        return [model for tool, model in self._models if tool == capability]


@dataclass(frozen=True)
class DocumentMatch:
    text: str
    score: float
    page: Optional[int] = None


def _string(value: Any) -> bool:
    if not isinstance(value, str):
        return False
    try:
        value.encode()
    except UnicodeError:
        return False
    return True


def _validate(text: str, limit: int, error: str) -> None:
    if not isinstance(text, str) or len(text) > limit:
        raise CoveError(error)
    if not text.strip() or "\0" in text or not _string(text):
        raise CoveError(error)


def _capabilities(reply: dict[str, Any]) -> frozenset[str]:
    names = reply.get("capabilities")
    if not isinstance(names, list) or not all(_string(name) for name in names):
        raise CoveError("unavailable")
    if len(set(names)) != len(names):
        raise CoveError("unavailable")
    return _CAPABILITIES.intersection(names)


def _models(reply: dict[str, Any], *, tools: bool = False) -> list[tuple[str, LocalModel]]:
    models = reply.get("models")
    if not isinstance(models, list):
        raise CoveError("unavailable")
    result = []
    for item in models:
        if not isinstance(item, dict):
            raise CoveError("unavailable")
        capability = item.get("capability") if tools else ""
        _validate(item.get("id"), 255, "unavailable")
        if not _string(capability) or not _string(item.get("name")):
            raise CoveError("unavailable")
        result.append((capability, LocalModel(item["id"], item["name"])))
    return result


def _file(tool: str, data: bytes, name: str, model_id: str) -> dict[str, str]:
    ext = PurePath(name).suffix.lower()[1:] if isinstance(name, str) else ""
    limit = (16 if tool == "transcribe" else 4) << 20
    if ext not in _EXTENSIONS[tool] or not isinstance(data, bytes) or not 0 < len(data) <= limit:
        raise CoveError("invalid_file")
    return {
        "model_id": model_id,
        "name": "input." + ext,
    }


def _text(reply: dict[str, Any]) -> str:
    if not _string(reply.get("text")):
        raise CoveError("processing_failed")
    return reply["text"]


class Cove:
    """A single in-memory grant. Only one model operation can be active at a time."""

    def __init__(self, pairing_code: str):
        self._port, self._token = pair(pairing_code)
        self._lock = threading.Lock()
        self._disconnect_lock = threading.Lock()
        self._revoke_token = ""
        self._pending: set[Request] = set()
        self._active: Optional[Request] = None

    @classmethod
    def connect(cls, pairing_code: str) -> "Cove":
        """Redeem a one-time code from Settings > General > Desktop apps."""
        return cls(pairing_code)

    def cancel(self) -> None:
        """Stop the active model operation, including from another thread or on_update."""
        with self._lock:
            if self._active:
                self._active.cancel()

    def _invalidate_locked(self) -> None:
        self._token = ""
        for request in self._pending:
            request.cancel(disconnected=True)
        self._pending.clear()

    def disconnect(self) -> None:
        """Stop active work and revoke the grant. Retry if the service was unreachable."""
        with self._disconnect_lock:
            with self._lock:
                if self._token:
                    self._revoke_token = self._token
                    self._invalidate_locked()
                if not self._revoke_token:
                    return
            Request(self._port, self._revoke_token).send("connection")
            self._revoke_token = ""

    def _request(
        self,
        route: str,
        body: Optional[dict[str, str]] = None,
        on_update: Optional[Callable[[str], None]] = None,
        *,
        upload: Optional[bytes] = None,
    ) -> dict[str, Any]:
        with self._lock:
            if not self._token:
                raise CoveError("disconnected")
            request = Request(self._port, self._token)
            if body is not None:
                _validate(body["model_id"], 255, "model_unavailable")
                if self._active:
                    raise CoveError("busy")
                self._active = request
            self._pending.add(request)
        try:
            if upload is not None and body is not None:
                if len(upload) > 128 << 10:
                    self._check_upload_access(request, route)
                body["data_base64"] = base64.b64encode(upload).decode("ascii")
            try:
                return request.send(route, body, on_update)
            except CoveError as error:
                # A revoke between the permission check and the upload may
                # close the socket while writing. Never replay the file.
                if error.code == "unavailable" and upload and len(upload) > 128 << 10:
                    self._check_upload_access(request, route)
                raise
        except CoveError as error:
            if error.code == "disconnected":
                with self._lock:
                    if request in self._pending:
                        self._invalidate_locked()
            raise
        finally:
            with self._lock:
                self._pending.discard(request)
                if self._active is request:
                    self._active = None

    @staticmethod
    def _check_upload_access(request: Request, route: str) -> None:
        # http.client writes the body before reading the status. Check
        # permissions first to avoid masking 401/403 with a broken pipe.
        if route not in _capabilities(request.send("tools")):
            raise CoveError("permission_denied")

    def models(self) -> list[LocalModel]:
        """List installed chat models that are ready for local generation."""
        return [model for _, model in _models(self._request("models"))]

    def tools(self) -> DesktopTools:
        """Report permissions and ready models for optional local tools."""
        reply = self._request("tools")
        grants = _capabilities(reply)
        available = tuple(item for item in _models(reply, tools=True) if item[0] in grants)
        return DesktopTools(grants, available)

    def generate_local(
        self,
        prompt: str,
        model_id: str,
        on_update: Optional[Callable[[str], None]] = None,
    ) -> str:
        """Call on_update with the entire answer so far, including any model revisions."""
        _validate(prompt, 12000, "invalid_prompt")
        return _text(self._request("generate", {"prompt": prompt, "model_id": model_id}, on_update))

    def recognize_text(self, data: bytes, name: str, model_id: str) -> str:
        """Send PNG, JPEG or PDF bytes with an extension hint. Omit the original name."""
        return _text(self._request("ocr", _file("ocr", data, name, model_id), upload=data))

    def transcribe(self, data: bytes, name: str, model_id: str, language: str = "") -> str:
        """Transcribe up to five minutes of audio with automatic or explicit language."""
        if language not in ("", "en", "zh", "ja"):
            raise CoveError("invalid_file")
        body = _file("transcribe", data, name, model_id)
        body["language"] = language
        return _text(self._request("transcribe", body, upload=data))

    def generate_image(self, prompt: str, model_id: str) -> bytes:
        """Return PNG bytes without saving the image to disk."""
        _validate(prompt, 1000, "invalid_image_prompt")
        encoded = self._request("image", {"prompt": prompt, "model_id": model_id}).get("png_base64")
        if not isinstance(encoded, str):
            raise CoveError("processing_failed")
        try:
            png = base64.b64decode(encoded, validate=True)
        except ValueError:
            raise CoveError("processing_failed") from None
        if (
            len(png) > 2 << 20
            or not png.startswith(b"\x89PNG\r\n\x1a\n")
            or base64.b64encode(png).decode("ascii") != encoded
        ):
            raise CoveError("processing_failed")
        return png

    def search_document(self, data: bytes, name: str, query: str, model_id: str) -> list[DocumentMatch]:
        """Search a single supplied document without accessing Cove's library."""
        _validate(query, 400, "invalid_query")
        body = _file("search", data, name, model_id)
        body["query"] = query
        matches = self._request("search", body, upload=data).get("matches")
        if not isinstance(matches, list) or len(matches) > 5:
            raise CoveError("processing_failed")
        result = []
        for item in matches:
            if not isinstance(item, dict) or not _string(item.get("text")):
                raise CoveError("processing_failed")
            score, page = item.get("score"), item.get("page")
            if type(score) not in (int, float) or not abs(score) <= sys.float_info.max:
                raise CoveError("processing_failed")
            if "page" in item and (type(page) is not int or page <= 0):
                raise CoveError("processing_failed")
            result.append(DocumentMatch(item["text"], float(score), page))
        return result
