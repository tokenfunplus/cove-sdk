import io
import json
import runpy
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from unittest.mock import patch

from cove_desktop import CoveError, DesktopTools, DocumentMatch, LocalModel
from cove_desktop.__main__ import main


class CLITests(unittest.TestCase):
    def setUp(self):
        mock = patch("cove_desktop.Cove.connect")
        self.connect = mock.start()
        self.addCleanup(mock.stop)
        self.client = self.connect.return_value
        self.client.models.return_value = [LocalModel("one", "Model One")]
        self.client.tools.return_value = DesktopTools(
            frozenset(("search", "image")), (
                ("image", LocalModel("pixel", "Pixel")),
                ("search", LocalModel("embed", "Embed")),
            )
        )

    def invoke(self, args, text="", expected=0):
        out, err = io.StringIO(), io.StringIO()
        with patch("sys.argv", ["cove-desktop", *args]), patch("sys.stdin", io.StringIO("test-secret\n" + text)):
            with redirect_stdout(out), redirect_stderr(err):
                self.assertEqual(main(), expected)
        self.assertNotIn("test-secret", out.getvalue() + err.getvalue())
        self.stderr = err.getvalue()
        return out.getvalue()

    def test_models_include_grants(self):
        response = json.loads(self.invoke(["models"]))
        self.assertEqual(response["models"][0]["id"], "one")
        self.assertEqual(set(response["tools"]), {"search", "image"})
        self.client.disconnect.assert_called_once()

    def test_generate_separates_code_and_multiline_prompt(self):
        self.client.generate_local.return_value = "result"
        self.assertEqual(self.invoke(["generate"], "line one\nline two\n"), "result\n")
        self.connect.assert_called_once_with("test-secret\n")
        self.client.generate_local.assert_called_once_with("line one\nline two", "one")
        self.client.disconnect.assert_called_once()

    def test_permission_denied_and_interrupt_revoke_access(self):
        self.invoke(["ocr", "file.png"], expected=1)
        self.client.recognize_text.assert_not_called()
        self.client.generate_local.side_effect = KeyboardInterrupt()
        self.invoke(["generate"], "Hello", 130)
        self.assertEqual(self.client.disconnect.call_count, 2)

    def test_disconnect_warning_preserves_output_errors_and_interrupts(self):
        self.client.disconnect.side_effect = CoveError("unavailable")
        self.client.generate_local.return_value = "result"
        self.assertEqual(self.invoke(["generate"], "Hello"), "result\n")
        self.assertIn("Revoke access", self.stderr)
        self.client.generate_local.side_effect = CoveError("model_unavailable")
        self.assertEqual(self.invoke(["generate"], "Hello", 1), "")
        self.assertIn(str(CoveError("model_unavailable")), self.stderr)
        self.assertIn("Revoke access", self.stderr)
        self.client.generate_local.side_effect = KeyboardInterrupt()
        self.assertEqual(self.invoke(["generate"], "Hello", 130), "")
        self.assertIn("Cancelled.", self.stderr)
        self.assertIn("Revoke access", self.stderr)

    def test_ocr_example_reports_truncation_and_keeps_summary_if_disconnect_fails(self):
        example = Path(__file__).resolve().parents[2] / "examples/python/read_and_summarize.py"
        summarize = runpy.run_path(str(example))["summarize"]
        self.client.tools.return_value = DesktopTools(
            frozenset(("ocr",)), (("ocr", LocalModel("reader", "Reader")),)
        )
        self.client.generate_local.return_value = "Summary"
        prefix = "Summarize the following text in one sentence.\n\n"
        excerpt = "\U0001F4C4" * (12000 - len(prefix))
        with tempfile.TemporaryDirectory() as folder:
            file = Path(folder, "input.pdf")
            file.write_bytes(b"Sample")
            self.client.recognize_text.return_value = excerpt
            with patch("sys.stdin", io.StringIO("test-secret\n")), redirect_stderr(io.StringIO()) as err:
                self.assertEqual(summarize(file), "Summary")
            self.assertEqual(err.getvalue(), "")
            self.client.recognize_text.return_value = excerpt + "tail"
            self.client.disconnect.side_effect = CoveError("unavailable")
            with patch("sys.stdin", io.StringIO("test-secret\n")), redirect_stderr(io.StringIO()) as err:
                self.assertEqual(summarize(file), "Summary")
            self.assertIn(f"first {len(excerpt):,} of {len(excerpt) + 4:,}", err.getvalue())
            self.assertIn("Revoke access", err.getvalue())
            self.assertNotIn("test-secret", err.getvalue())
            self.client.generate_local.assert_called_with(prefix + excerpt, "one")

    def test_search_and_no_overwrite(self):
        with tempfile.TemporaryDirectory() as folder:
            file = Path(folder, "input.txt")
            file.write_bytes(b"Sample")
            self.client.search_document.return_value = [DocumentMatch("Sample", 1)]
            matches = json.loads(self.invoke(["search", str(file)], "query"))
            self.assertEqual(matches[0]["text"], "Sample")
            self.client.search_document.assert_called_once_with(b"Sample", "input.txt", "query", "embed")
            self.client.generate_image.return_value = b"png"
            self.invoke(["image", "--output", str(file)], "A cat", 1)
            self.assertEqual(file.read_bytes(), b"Sample")

    def test_no_token_echo_on_failure(self):
        self.connect.side_effect = CoveError("invalid_code")
        self.assertFalse(self.invoke(["models"], expected=1))
        self.client.disconnect.assert_not_called()
