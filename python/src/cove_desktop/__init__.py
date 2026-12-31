"""Synchronous, loopback-only client for Cove desktop connections."""

from ._client import Cove, DesktopTools, DocumentMatch, LocalModel
from ._native import CoveAppStorage, open_draft
from ._transport import CoveError

__all__ = [
    "Cove",
    "CoveAppStorage",
    "CoveError",
    "DesktopTools",
    "DocumentMatch",
    "LocalModel",
    "open_draft",
]
