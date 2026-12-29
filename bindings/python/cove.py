"""Callbacks receive JSON text. Async methods return decoded values."""


class CoveError(Exception):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code
        self.message = message


def on_run(handler):
    globalThis.CoveBridge.onRun(handler)


def on_run_async(handler):
    """Register an async handler returning a JSON-encodable value."""
    async def start(text, complete):
        result = await handler(text)
        complete(JSON.stringify(result), "", "")

    on_run(start)


def finish(result_json, error_text, error_code=""):
    globalThis.CoveBridge.finish(result_json, error_text, error_code)


def call(method, args, done):
    """Pass a list of SDK arguments. The optional third callback value is the error code."""
    globalThis.CoveBridge.call(method, JSON.stringify(args), done)


async def call_async(method, args):
    """Preserve cancellations as None and raise CoveError on host failure."""
    def request(resolve, reject):
        def done(result_json, error_text, error_code):
            if error_text:
                reject(CoveError(error_code, error_text))
            else:
                resolve(result_json)

        call(method, args, done)

    result = await __new__(Promise(request))
    return JSON.parse(result)


def query(sql, params, done):
    call("sql.query", [sql, params], done)


async def query_async(sql, params):
    return await call_async("sql.query", [sql, params])


def generate(prompt, done):
    call("ai.generate", [prompt], done)


def generate_with_role(prompt, role, done):
    call("ai.generate", [prompt, {"role": role}], done)


async def generate_async(prompt, role=None):
    args = [prompt] if role is None else [prompt, {"role": role}]
    return await call_async("ai.generate", args)


async def open_file():
    return await call_async("files.open", [])


async def save_file(name: str, text: str):
    return await call_async("files.save", [{"name": name, "text": text}])


async def generate_image(prompt: str):
    return await call_async("images.generate", [{"prompt": prompt}])


async def speak(text: str, language: str, rate: float = 1):
    return await call_async("speech.speak", [{"text": text, "language": language, "rate": rate}])
