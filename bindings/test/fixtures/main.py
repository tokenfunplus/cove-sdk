import cove


async def run(text):
    if text == "model":
        return await cove.generate_async(text)
    return await cove.query_async("SELECT ? AS message", [text])


cove.on_run_async(run)
