# Prints a chat as a person sees it, from HitTab's database: messages, steps and what the work in between was.
import json, sqlite3, sys

db = sqlite3.connect(f"file:{sys.argv[1]}?mode=ro", uri=True)
start = None
messages = db.execute("select id, type, data, time_created from session_message order by session_id, seq").fetchall()
for id, kind, data, created in messages:
    start = start or created
    at = f"{(created - start) / 1000:6.1f}s"
    message = json.loads(data)
    if kind == "user":
        print(at, "PERSON ", message.get("text", ""))
    if message.get("error"):
        print(at, "ERROR  ", json.dumps(message["error"])[:300])
    if kind != "assistant":
        continue
    # A finished message keeps its parts in rows of their own.
    rows = db.execute("select data from session_part where message_id = ? order by ordinal", (id,))
    for part in [json.loads(row[0]) for row in rows] or message.get("content", []):
        if part["type"] == "text":
            print(at, "HITTAB ", part["text"])
        if part["type"] == "tool":
            state = part["state"]
            print(at, "  did  ", part["name"], state["status"], json.dumps(state.get("input"))[:400])
