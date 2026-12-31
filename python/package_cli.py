"""Build the standalone Python 3 CLI from the same modules as the wheel."""

import shutil
import tempfile
import zipapp
from pathlib import Path


def build() -> None:
    root = Path(__file__).resolve().parent
    target = root / "dist" / "cove-desktop"
    target.parent.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory() as directory:
        stage = Path(directory)
        package = stage / "cove_desktop"
        package.mkdir()
        for source in (root / "src" / "cove_desktop").glob("*.py"):
            shutil.copyfile(source, package / source.name)
        shutil.copyfile(root / "LICENSE", stage / "LICENSE")
        (stage / "__main__.py").write_text(
            "from cove_desktop.__main__ import main\nraise SystemExit(main())\n", encoding="utf-8"
        )
        zipapp.create_archive(stage, target, interpreter="/usr/bin/env python3", compressed=True)
        target.chmod(0o755)


if __name__ == "__main__":
    build()
