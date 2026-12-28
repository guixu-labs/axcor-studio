"""Two bounded, typed questions within the original collaboration grant."""
import json
import re
import uuid
from datetime import datetime, timezone

from collaboration_agent import IDENTIFIER, result


class ProtocolError(Exception):
    def __init__(self, status):
        self.status = status


def now():
    return datetime.now(timezone.utc).isoformat()


def plan(mode, question):
    if not mode:
        return None
    # Store a category, never the caller's raw question or workflow.
    reason = "signature"
    for label, pattern in (("remove", r"移除|删除|去掉|废弃|\b(?:remove|drop|delete)\b"),
                           ("rename", r"改名|重命名|\brename\b"),
                           ("add", r"新增|增加|添加|\badd\b")):
        if re.search(pattern, question, re.IGNORECASE):
            reason = label
            break
    return json.dumps(dict(mode=mode, change=reason, turns=[]))


def next_step(row, analysis):
    """Only an evidence gap or an explicitly requested business decision can interrupt a task."""
    if not row["dialogue"]:
        return analysis, None
    dialogue = json.loads(row["dialogue"])
    symbol = row["symbol"]
    if not dialogue["turns"] and analysis["status"] == "blocked" and not analysis["evidence"]:
        kind, reason = "interface", "unmatched" if symbol else "missing"
    elif (dialogue["mode"] == "confirm_compatibility" and analysis["status"] == "completed"
          and analysis["evidence"]):
        kind, reason = "compatibility", dialogue["change"]
    else:
        return analysis, row["dialogue"]
    # claim() returns the queued row. Claiming and publishing each advance one revision.
    turn = dict(id=uuid.uuid4().hex, revision=row["revision"] + 2, kind=kind, reason=reason, askedAt=now())
    if symbol:
        turn["symbol"] = symbol
    dialogue["turns"].append(turn)
    analysis.update(status="waiting_human", error=None)
    return analysis, json.dumps(dialogue)


def turns(row):
    return json.loads(row["dialogue"])["turns"] if row["dialogue"] else []


def inbox_item(row, requester, question):
    sites = json.loads(row["result"])["evidence"]
    locations = [site["locator"] for site in sites[:3]]
    return dict(taskId=row["id"], requester=requester, question=question, revision=row["revision"],
                requestHash=row["digest"], expiresAt=int(row["expires"] * 1000), evidenceCount=len(sites),
                sites=[name if len(name) <= 240 else "…" + name[-239:] for name in locations])


def answer(db, row, data, owner):
    if (set(data) != {"questionId", "requestHash", "revision", "choice", "text"}
            or type(data["revision"]) is not int or not isinstance(data["text"], str)):
        raise ProtocolError(400)
    dialogue = json.loads(row["dialogue"] or '{"turns":[]}')
    turn = next((q for q in dialogue["turns"] if q["id"] == data["questionId"]), None)
    if not turn or data["requestHash"] != row["digest"] or data["revision"] != turn["revision"]:
        raise ProtocolError(409)
    if owner != (turn["kind"] == "compatibility"):
        raise ProtocolError(403)
    choice, text = data["choice"], data["text"]
    if choice == "decline":
        valid = text == ""
    elif owner:
        valid = (choice in ("keep", "migrate") and len(text) <= 500 and text == text.strip()
                 and not re.search(r"[\x00-\x1f\x7f-\x9f\u2028\u2029\ud800-\udfff]", text))
    else:
        valid = choice in ("provide", "suggest") and len(text) <= 128 and re.fullmatch(IDENTIFIER, text)
    if not valid:
        raise ProtocolError(400)
    if "answer" in turn:
        if turn["answer"]["choice"] != choice or turn["answer"]["text"] != text:
            raise ProtocolError(409)
        return False  # A lost acknowledgement must not cause another analysis or decision.
    if row["status"] != "waiting_human" or row["revision"] != turn["revision"]:
        raise ProtocolError(409)
    turn["answer"] = dict(choice=choice, text=text, at=now())
    pending = json.loads(row["result"])
    symbol = None
    if choice == "decline":
        status = "blocked"
        pending = result(status, "负责人未确认兼容要求。" if owner else "发起方未补充接口名。",
                         pending["conclusions"], pending["evidence"])
    elif owner:
        status = "completed"
        pending["status"] = status
    else:
        status, symbol, pending = "queued", text, None
    db.execute("""UPDATE tasks SET status=?, revision=revision+1, dialogue=?, symbol=?, attempts=0, result=?
                  WHERE owner=? AND id=?""",
               (status, json.dumps(dialogue), symbol, json.dumps(pending) if pending else None, row["owner"], row["id"]))
    return status == "queued"
