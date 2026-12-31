"""Use one desktop connection to read an image, then summarize its text."""

import argparse
import getpass
import sys
import warnings
from pathlib import Path

from cove_desktop import Cove, CoveError


def summarize(image: Path) -> str:
    with image.open("rb") as source:
        data = source.read((4 << 20) + 1)
    with warnings.catch_warnings():
        warnings.simplefilter("error", getpass.GetPassWarning)
        code = getpass.getpass("Desktop code: ") if sys.stdin.isatty() else sys.stdin.readline(128)
    client = Cove.connect(code)
    try:
        tools = client.tools()
        if "ocr" not in tools.capabilities:
            raise CoveError("permission_denied")
        readers, writers = tools.models_for("ocr"), client.models()
        if not readers or not writers:
            raise CoveError("model_unavailable")
        text = client.recognize_text(data, image.name, readers[0].id)
        if not text.strip():
            return "No text found."
        prompt = "Summarize the following text in one sentence.\n\n"
        limit = 12000 - len(prompt)
        if len(text) > limit:
            print(f"Only the first {limit:,} of {len(text):,} characters will be summarized.",
                  file=sys.stderr)
        return client.generate_local(prompt + text[:limit], writers[0].id)
    finally:
        try:
            client.disconnect()
        except CoveError:
            print("Could not confirm disconnection. Revoke access in Cove under "
                  "Settings > General > Desktop apps.", file=sys.stderr)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("image", type=Path, help="A local PNG, JPEG or PDF of up to 4 MiB")
    args = parser.parse_args()
    try:
        print(summarize(args.image))
    except CoveError as error:
        sys.exit(str(error))
    except (OSError, EOFError, getpass.GetPassWarning):
        sys.exit("Check the selected file and provide a desktop code.")
    except KeyboardInterrupt:
        sys.exit(130)
