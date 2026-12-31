import os
import plistlib
import stat
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from cove_desktop import CoveAppStorage, CoveError, open_draft


class NativeTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.home = Path(directory.name)
        home = patch.object(Path, "home", return_value=self.home)
        home.start()
        self.addCleanup(home.stop)
        base = "Library/Application Support" if sys.platform == "darwin" else ".local/share"
        self.root = self.home / base

    def test_storage_is_per_app_private_and_persistent(self):
        storage = CoveAppStorage("com.example.writer")
        self.assertIsNone(storage.read("draft"))
        storage.write("draft", b"")
        self.assertEqual(storage.read("draft"), b"")
        storage.write("draft", b"notes")
        self.assertEqual(CoveAppStorage("com.example.writer").read("draft"), b"notes")
        self.assertIsNone(CoveAppStorage("com.example.reader").read("draft"))
        directory = self.root / "com.example.writer/CoveSDKStorage"
        self.assertEqual(stat.S_IMODE(directory.stat().st_mode), 0o700)
        self.assertEqual(stat.S_IMODE((directory / "draft").stat().st_mode), 0o600)
        storage.remove("draft")
        storage.remove("draft")
        self.assertIsNone(storage.read("draft"))

    def test_storage_limits_and_links(self):
        storage = CoveAppStorage("writer")
        directory = self.root / "writer/CoveSDKStorage"
        for key in ("", ".", "..", "ab..c", "../entry", "x/y", "x\\y", "x\0y", "a" * 129, "x\u4e00"):
            with self.assertRaises(CoveError):
                storage.write(key, b"data")
        with self.assertRaises(CoveError):
            CoveAppStorage("../other")
        storage.write("entry", b"original")
        with self.assertRaises(CoveError):
            storage.write("entry", b"x" * ((4 << 20) + 1))
        self.assertEqual(storage.read("entry"), b"original")
        outside = self.home / "outside"
        outside.write_bytes(b"private")
        outside.chmod(0o600)
        (directory / "link").symlink_to(outside)
        os.link(outside, directory / "hardlink")
        for key in ("link", "hardlink"):
            with self.assertRaises(CoveError):
                storage.read(key)
            storage.write(key, b"safe")
        self.assertEqual(outside.read_bytes(), b"private")
        (self.root / "alias").symlink_to(directory)
        with self.assertRaises(CoveError):
            CoveAppStorage("alias")
        directory.chmod(0o755)
        with self.assertRaises(CoveError):
            storage.read("entry")

    @patch("sys.platform", "darwin")
    @patch("subprocess.run")
    def test_draft_only_uses_a_selected_helper_and_stdin(self, run):
        app = (self.home / "Cove.app").resolve()
        helper = app / "Contents/Helpers/cove"
        helper.parent.mkdir(parents=True)
        helper.touch(mode=0o700)
        info = app / "Contents/Info.plist"
        info.write_bytes(plistlib.dumps({"CFBundleIdentifier": "unrelated"}))
        with self.assertRaises(CoveError):
            open_draft("text", app)
        info.write_bytes(plistlib.dumps({"CFBundleIdentifier": "io.github.tokenfunplus.cove"}))
        for text in ("", " ", "\u4f60" * 20001):
            with self.assertRaises(CoveError):
                open_draft(text, app)
        run.assert_not_called()
        open_draft("Review me", app)
        run.assert_called_once_with(
            [str(helper), "draft"], input=b"Review me", env={}, check=True,
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=15,
        )
        run.side_effect = subprocess.CalledProcessError(1, "untrusted diagnostics")
        with self.assertRaises(CoveError) as caught:
            open_draft("Review me", app)
        self.assertNotIn("untrusted", str(caught.exception))
        helper.unlink()
        helper.symlink_to(info)
        with self.assertRaises(CoveError):
            open_draft("Review me", app)
        self.assertEqual(run.call_count, 2)
