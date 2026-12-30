# Prints a chat as a person sees it, from HitTab's database: messages, steps and what the work in between was.
import json, sqlite3, sys

db = sqlite3.connect(f"file:{sys.argv[1]}?mode=ro", uri=True)
start = None
for kind, data, created in db.execute("select type, data, time_created from session_message order by session_id, seq"):
    start = start or created
    at = f"{(created - start) / 1000:6.1f}s"
    message = json.loads(data)
    if kind == "user":
        print(at, "PERSON ", message.get("text", ""))
    if message.get("error"):
        print(at, "ERROR  ", json.dumps(message["error"])[:300])
    for part in message.get("content", []) if kind == "assistant" else []:
        if part["type"] == "text":
            print(at, "HITTAB ", part["text"])
        if part["type"] == "tool":
            state = part["state"]
            print(at, "  did  ", part["name"], state["status"], json.dumps(state.get("input"))[:400])
