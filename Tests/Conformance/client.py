"""Exercise the public Python API against the shared desktop fixtures."""
import re
import sys

from cove_desktop import Cove, CoveError


def run(client, operation, update):
    if operation == "inventory":
        assert len(client.models()) == 1 and not client.tools().capabilities
    elif operation == "tools":
        assert len(client.tools().capabilities) == 4
        assert client.recognize_text(b"\x01", "test.png", "read") == "ok"
        assert client.transcribe(b"\x01", "test.wav", "listen") == "ok"
        assert client.generate_image("example", "draw")
        assert client.search_document(b"\x01", "test.txt", "example", "find")[0].text == "ok"
    elif operation == "upload":
        client.transcribe(bytes(2 << 20), "test.wav", "listen")
    elif operation == "retry":
        try:
            client.disconnect()
            raise AssertionError("Expected a transient failure")
        except CoveError as error:
            assert error.code == "unavailable"
        try:
            client.models()
            raise AssertionError("Reused a grant after failed revocation")
        except CoveError as error:
            assert error.code == "disconnected"
    else:
        assert client.generate_local("example", "text", update) == "ok"


def main(operation):
    updates = 0
    result = "ok"

    def update(_):
        nonlocal updates
        updates += 1
        if operation == "disconnect":
            client.disconnect()

    try:
        client = Cove.connect(input())
        try:
            run(client, operation, update)
        except CoveError as error:
            result = error.code
        client.disconnect()
        client.disconnect()
        try:
            client.models()
            raise AssertionError("Used a closed client")
        except CoveError as error:
            assert error.code == "disconnected"
    except CoveError as error:
        result = error.code
    print(re.sub(r"_(.)", lambda m: m[1].upper(), result), updates)


if __name__ == "__main__":
    main(sys.argv[1])
