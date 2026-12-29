import cove

events = 0
subscription = None


async def echo(data, reviewed):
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
    rows = await cove.query_async("SELECT ? AS message", [text])
    row = rows[0]
    if row.get("message") != text or len(row.items()) != 1:
        raise ValueError("Expected a decoded SQL row")
    return rows


cove.on_run_async(run)
