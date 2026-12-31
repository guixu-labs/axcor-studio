#!/usr/bin/env python3
"""An offline Claude CLI fixture with one direct Agent dispatch."""

import json
import os
import re
import sys
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path

cwd = Path.cwd()
resume = "--resume" in sys.argv
sid = sys.argv[sys.argv.index("--resume") + 1] if resume else str(uuid.uuid4())
config = Path(os.environ["CLAUDE_CONFIG_DIR"])
project = config / "projects" / re.sub("[^A-Za-z0-9]", "-", str(cwd))
project.mkdir(exist_ok=True, parents=True)
transcript = project / f"{sid}.jsonl"
plan = cwd / "notes" / "计划 #1.txt"


def emit(kind, **data):
    print(json.dumps({"type": kind, "session_id": sid, **data}), flush=True)


def record(role, content):
    message = {"role": role, "content": content}
    row = {
        "type": role,
        "cwd": str(cwd),
        "sessionId": sid,
        "uuid": str(uuid.uuid4()),
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "message": message,
    }
    with transcript.open("a") as out:
        out.write(json.dumps(row) + "\n")
    if role == "assistant":
        emit(role, message=message)


emit("system", subtype="init")
prompt = sys.argv[sys.argv.index("-p") + 1]
if prompt.startswith("Reply with exactly OK."):
    # Provider validation runs before Studio can open the requested session.
    answer = "OK"
elif resume:
    # The fork must include the user prompt and exclude the dispatch and its answer.
    [row] = [json.loads(line) for line in transcript.read_text().splitlines()]
    assert row["sessionId"] == sid and row["cwd"] == str(cwd)
    assert "marker.txt" in row["message"]["content"]
    (cwd / "resumed.txt").write_text(plan.read_text())
    answer = "resumed from snapshot"
else:
    record("user", prompt)
    plan.parent.mkdir()
    plan.write_text("before dispatch")
    record("assistant", [{
        "type": "tool_use", "name": "Agent", "id": "dispatch",
        "input": {"subagent_type": "Explore", "prompt": "read plan"},
    }])
    emit("system", subtype="task_started", task_id="task", tool_use_id="dispatch", subagent_type="Explore")
    # The test releases the worker only once the real plugin has persisted the snapshot.
    for _ in range(600):
        if (Path.home() / "finish").exists():
            break
        time.sleep(0.05)
    plan.write_text("after dispatch")
    answer = "finished exploring"

record("assistant", [{"type": "text", "text": answer}])
emit("result", subtype="success", is_error=False, num_turns=1, result=answer)
