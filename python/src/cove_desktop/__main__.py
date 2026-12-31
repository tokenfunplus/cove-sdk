"""One-shot desktop CLI. Pair on stdin and revoke the grant on exit."""

import argparse
import getpass
import json
import sys
import warnings
from dataclasses import asdict
from pathlib import Path

from . import Cove, CoveError


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="cove-desktop",
        description="Run a local Cove model. Create a fresh code in Settings > General > Desktop apps.",
        epilog="For piped input, send the code on the first line, followed by the prompt or query. "
               "Use a new code for each invocation.",
    )
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("models", help="List installed models and tool permissions as JSON")
    for action, help_text in [
        ("generate", "Write text from a prompt"),
        ("ocr", "Read a PNG, JPEG or PDF"),
        ("transcribe", "Transcribe a local audio file"),
        ("image", "Generate a PNG from a description"),
        ("search", "Search a text, Markdown or text-based PDF file"),
    ]:
        sub = commands.add_parser(action, help=help_text)
        sub.add_argument("--model", help="Model ID (defaults to the first ready model)")
        if action in ("ocr", "transcribe", "search"):
            sub.add_argument("file", type=Path)
        if action == "transcribe":
            sub.add_argument("--language", choices=["en", "zh", "ja"], default="")
        if action == "image":
            sub.add_argument("--output", required=True, type=Path, help="New PNG file")
    return parser


def _input(label: str, limit: int) -> str:
    if sys.stdin.isatty():
        print(label, file=sys.stderr, end=" ", flush=True)
        return input()
    return sys.stdin.read(limit + 2).removesuffix("\n")


def _run(client: Cove, args: argparse.Namespace) -> None:
    action = args.command
    if action == "models":
        tools = client.tools()
        print(json.dumps({
            "models": [asdict(model) for model in client.models()],
            "tools": {
                name: [asdict(model) for model in tools.models_for(name)]
                for name in sorted(tools.capabilities)
            },
        }, ensure_ascii=False))
        return

    if action == "generate":
        models = client.models()
    else:
        tools = client.tools()
        if action not in tools.capabilities:
            raise CoveError("permission_denied")
        models = tools.models_for(action)
    model_id = next((m.id for m in models if args.model is None or args.model == m.id), None)
    if model_id is None:
        raise CoveError("model_unavailable")
    if action == "generate":
        print(client.generate_local(_input("Prompt:", 12000), model_id))
    elif action == "image":
        png = client.generate_image(_input("Description:", 1000), model_id)
        with args.output.open("xb") as target:
            target.write(png)
    else:
        if not args.file.is_file():
            raise CoveError("invalid_file")
        limit = (16 if action == "transcribe" else 4) << 20
        with args.file.open("rb") as source:
            data = source.read(limit + 1)
        name = args.file.name
        if action == "ocr":
            print(client.recognize_text(data, name, model_id))
        elif action == "transcribe":
            print(client.transcribe(data, name, model_id, language=args.language))
        else:
            matches = client.search_document(data, name, _input("Query:", 400), model_id)
            print(json.dumps([asdict(hit) for hit in matches], ensure_ascii=False))


def main() -> int:
    args = _parser().parse_args()
    try:
        if sys.stdin.isatty():
            # Never let getpass fall back to echoing a pairing code.
            with warnings.catch_warnings():
                warnings.simplefilter("error", getpass.GetPassWarning)
                code = getpass.getpass("Desktop code: ")
        else:
            code = sys.stdin.readline(128)
            if len(code) == 128:
                raise CoveError("invalid_code")
        client = Cove.connect(code)
        try:
            _run(client, args)
        finally:
            try:
                client.disconnect()
            except CoveError:
                print(CoveError("revocation_unconfirmed"), file=sys.stderr)
        return 0
    except CoveError as error:
        print(error, file=sys.stderr)
    except KeyboardInterrupt:
        print("Cancelled.", file=sys.stderr)
        return 130
    except (EOFError, getpass.GetPassWarning):
        print("Provide a desktop code and the requested input.", file=sys.stderr)
    except FileExistsError:
        print("Choose a new output file.", file=sys.stderr)
    except (OSError, UnicodeError):
        print("Could not read the input or write the result.", file=sys.stderr)
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
