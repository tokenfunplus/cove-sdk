"""Local operations that do not require a desktop grant."""

import os
import plistlib
import re
import stat
import subprocess
import sys
import uuid
from contextlib import ExitStack, contextmanager, suppress
from pathlib import Path
from typing import Iterator, Optional, Union
from xml.parsers.expat import ExpatError

from ._transport import CoveError

_LIMIT = 4 << 20


def _check_key(key: str, limit: int = 128) -> None:
    if (
        not isinstance(key, str)
        or len(key) > limit
        or ".." in key
        or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]*", key)
    ):
        raise CoveError("invalid_key")


class CoveAppStorage:
    """Unencrypted data under the calling app's ID. Never use this for credentials."""

    def __init__(self, app_id: str):
        _check_key(app_id, 255)
        self._app_id = app_id
        with self._directory():
            pass

    @contextmanager
    def _directory(self) -> Iterator[int]:
        if os.name != "posix":
            raise CoveError("storage_unavailable")
        try:
            base = "Library/Application Support" if sys.platform == "darwin" else ".local/share"
            root = Path.home() / base
            root.mkdir(mode=0o700, parents=True, exist_ok=True)
            flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_DIRECTORY
            with ExitStack() as stack:
                parent = os.open(root, flags)
                stack.callback(os.close, parent)
                # Open relative to each checked descriptor. Never follow a replaced link.
                for name, forbidden in ((self._app_id, 0o022), ("CoveSDKStorage", 0o077)):
                    with suppress(FileExistsError):
                        os.mkdir(name, mode=0o700, dir_fd=parent)
                    parent = os.open(name, flags, dir_fd=parent)
                    stack.callback(os.close, parent)
                    info = os.fstat(parent)
                    if info.st_uid != os.geteuid() or info.st_mode & forbidden:
                        raise CoveError("storage_unavailable")
                yield parent
        except (OSError, RuntimeError):
            raise CoveError("storage_unavailable") from None

    def read(self, key: str) -> Optional[bytes]:
        """Return bytes, or None for a missing key."""
        _check_key(key)
        with self._directory() as directory:
            try:
                fd = os.open(key, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory)
            except FileNotFoundError:
                return None
            with os.fdopen(fd, "rb") as file:
                info = os.fstat(fd)
                if (
                    not stat.S_ISREG(info.st_mode)
                    or info.st_nlink != 1
                    or info.st_uid != os.geteuid()
                    or info.st_mode & 0o077
                ):
                    raise CoveError("storage_unavailable")
                data = file.read(_LIMIT + 1)
                if len(data) > _LIMIT:
                    raise CoveError("value_too_large")
                return data

    def write(self, key: str, data: bytes) -> None:
        """Atomically replace an entry of up to 4 MiB."""
        _check_key(key)
        if not isinstance(data, bytes) or len(data) > _LIMIT:
            raise CoveError("value_too_large")
        with self._directory() as directory:
            temp = "." + uuid.uuid4().hex
            fd = os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600, dir_fd=directory)
            try:
                with os.fdopen(fd, "wb") as file:
                    file.write(data)
                os.replace(temp, key, src_dir_fd=directory, dst_dir_fd=directory)
            finally:
                with suppress(FileNotFoundError):
                    os.unlink(temp, dir_fd=directory)

    def remove(self, key: str) -> None:
        _check_key(key)
        with self._directory() as directory, suppress(FileNotFoundError):
            os.unlink(key, dir_fd=directory)


def open_draft(text: str, application_path: Union[str, os.PathLike[str]]) -> None:
    """Stage an editable Quick Panel draft in a trusted, user-chosen Cove.app on macOS."""
    try:
        if not isinstance(text, str) or not text.strip() or len(text.encode()) > 60_000:
            raise CoveError("invalid_draft")
    except UnicodeError:
        raise CoveError("invalid_draft") from None
    if sys.platform != "darwin":
        raise CoveError("draft_unavailable")
    try:
        app = Path(application_path)
        if not app.is_absolute():
            raise CoveError("draft_unavailable")
        app = app.resolve(strict=True)
        helper = app / "Contents/Helpers/cove"
        if app.suffix != ".app" or helper.resolve(strict=True) != helper or not helper.is_file():
            raise CoveError("draft_unavailable")
        with (app / "Contents/Info.plist").open("rb") as info:
            metadata = plistlib.load(info)
        bundle = metadata.get("CFBundleIdentifier") if isinstance(metadata, dict) else None
        if bundle != "io.github.tokenfunplus.cove":
            raise CoveError("draft_unavailable")
        subprocess.run(
            [str(helper), "draft"],
            input=text.encode(),
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            env={},
            timeout=15,
            check=True,
        )
    except (
        OSError, RuntimeError, TypeError, ValueError, ExpatError,
        plistlib.InvalidFileException, subprocess.SubprocessError,
    ):
        raise CoveError("draft_unavailable") from None
