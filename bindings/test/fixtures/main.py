import cove

events = 0
subscription = None


def inspect_row(row):
    # Transcrypt needs operator overloading for subscripts that name its own methods.
    __pragma__("opov")
    reserved = row["py_get"]
    __pragma__("noopov")
    if row["hasOwnProperty"] != 1 or row.get("py_get") != 2 or reserved != 2:
        raise ValueError("Expected dictionary lookups to return column values")
    if len(row) != 7 or "constructor" not in row or row.get("keys", "missing") != "missing":
        raise ValueError("Expected only the original column names")
    copied = row.copy()
    if copied.get("py_get") != 2 or next(iter(copied)) != "hasOwnProperty":
        raise ValueError("Expected copied columns to remain iterable")
    return [row, row.items(), row.keys(), row.values()]


async def echo(data, reviewed):
    if "rows" in data:
        return inspect_row(data["rows"][0])
    await cove.sdk_version()
    return {"text": await cove.sql_data_version()}


def changed(context):
    global events
    events += 1


async def run(text):
    global subscription
    if text == "subscribe":
        cove.register_action("echo", echo)
        subscription = cove.on_context_change(changed)
        return True
    if text == "events":
        return events
    if text == "unsubscribe":
        cove.off_context_change(subscription)
        return True
    if text == "model":
        return await cove.generate_async(text)
    if text == "column-names":
        rows = await cove.query_async(
            "SELECT 1 AS hasOwnProperty, 2 AS py_get, 3 AS py_items, "
            "4 AS constructor, 5 AS __class__, 6 AS __proto__, 99 AS length", []
        )
        return inspect_row(rows[0])
    rows = await cove.query_async("SELECT ? AS message", [text])
    row = rows[0]
    if row.get("message") != text or len(row.items()) != 1:
        raise ValueError("Expected a decoded SQL row")
    return rows


cove.on_run_async(run)
