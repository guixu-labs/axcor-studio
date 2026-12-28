"""Authenticated v2 task resource. Only mutual TLS connections reach the HTTP handler."""
import hashlib
import json
import os
import re
import threading
import time
from datetime import datetime
from http.server import BaseHTTPRequestHandler
from pathlib import Path
from socketserver import ThreadingMixIn

from collaboration_agent import LIMIT, ProjectHTTPServer
from collaboration_dialogue import turns
from collaboration_identity import fingerprint, read_card, server_context
from collaboration_queue import ProtocolError, Queue

ROUTE = "/v2/collaboration/tasks"
INBOX = "/v2/collaboration/inbox"
TASK_ID = r"collab_[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}"


def identity(card):
    return {key: card[key] for key in ("principalId", "agentId", "projectId")} | {"fingerprint": fingerprint(card)}


def validate(body, requester, local):
    data = json.loads(body.decode("utf-8"))
    task = data["task"]
    if task["requester"] != requester or task["collaborator"] != local:
        raise ProtocolError(403)
    scope = task["scope"]
    tools = scope["tools"]
    if (tools not in (["search"], ["search", "read"])
            or scope != dict(dataClasses=["source"], tools=tools, resultVisibility="task_participants",
                             approval="single_dispatch_confirmation")):
        raise ProtocolError(403)
    snapshot = data["snapshot"]
    if (set(data) != {"protocolVersion", "task", "snapshot"} or data["protocolVersion"] != 2
            or set(task) - {"interaction"} != {"id", "requester", "collaborator", "scope", "type", "deliverables", "question"}
            or ("interaction" in task and task["interaction"] not in ("clarify", "confirm_compatibility"))
            or task["type"] != "interface_impact_analysis" or not re.fullmatch(TASK_ID, task["id"])
            or task["deliverables"] != ["affected_call_sites", "compatibility_tests"]
            or not isinstance(task["question"], str) or not task["question"].strip()
            or len(task["question"]) > 4000 or set(snapshot) != {"manifestHash", "expiresAt"}
            or not re.fullmatch("[a-f0-9]{64}", snapshot["manifestHash"])):
        raise ProtocolError(400)
    expiry = datetime.fromisoformat(snapshot["expiresAt"].replace("Z", "+00:00"))
    if not expiry.tzinfo or not 0 < expiry.timestamp() - time.time() <= 14 * 86400:
        raise ProtocolError(410)
    return task["id"], (hashlib.sha256(body).hexdigest(), task["question"], "read" in tools, expiry.timestamp(),
                        task.get("interaction"))


class Handler(BaseHTTPRequestHandler):
    def read_json_body(self):
        if self.headers.get_content_type() != "application/json":
            raise ProtocolError(415)
        lengths = self.headers.get_all("Content-Length", [])
        if len(lengths) != 1 or not 0 < int(lengths[0]) <= LIMIT:
            raise ProtocolError(413)
        body = self.rfile.read(int(lengths[0]))
        if len(body) != int(lengths[0]):
            raise ProtocolError(400)
        return body

    def dispatch(self):
        if "Origin" in self.headers or "Transfer-Encoding" in self.headers:
            raise ProtocolError(403)
        local = self.server.local
        owner = self.connection.owner
        deciding = owner == local["fingerprint"]
        if deciding != (self.path == INBOX or self.path.startswith(INBOX + "/")):
            raise ProtocolError(403)
        if deciding and self.command == "GET" and self.path == INBOX:
            return 200, dict(protocolVersion=2, collaborator=local, items=self.server.queue.inbox())
        reply = None
        submission = None
        if self.command == "POST" and self.path != ROUTE:
            match = re.fullmatch((INBOX if deciding else ROUTE) + "/(" + TASK_ID + ")/answers", self.path)
            if not match:
                raise ProtocolError(404)
            task_id = match.group(1)
            reply = json.loads(self.read_json_body().decode("utf-8"))
            if not isinstance(reply, dict):
                raise ProtocolError(400)
            if deciding:
                owner = reply.pop("requester")
                if not re.fullmatch("[a-f0-9]{64}", owner):
                    raise ProtocolError(400)
        elif deciding:
            raise ProtocolError(404)
        elif self.command == "POST":
            requester = self.server.authorize(owner, False)
            task_id, submission = validate(self.read_json_body(), requester, local)
        else:
            match = re.fullmatch(ROUTE + "/(" + TASK_ID + ")", self.path)
            if not match:
                raise ProtocolError(404)
            task_id = match.group(1)
        created, row = self.server.queue.handle(owner, task_id, submission, self.command == "DELETE", reply, deciding)
        requester = self.server.authorize(owner, row["needs_read"])
        result = json.loads(row["result"]) if row["result"] else {"conclusions": [], "evidence": []}
        history = turns(row)
        if history:
            result["followUps"] = history
        result.update(protocolVersion=2, requester=requester, collaborator=local, taskId=task_id,
                      requestHash=row["digest"], revision=row["revision"], status=row["status"])
        return (202 if created else 200), result

    def do_POST(self):
        try:
            status, result = self.dispatch()
        except ProtocolError as error:
            status, result = error.status, {}
        except (ValueError, TypeError, KeyError, AttributeError, RecursionError, OverflowError):
            status, result = 400, {}
        except Exception:
            status, result = 503, {}
        body = json.dumps(result, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        if status == 202:
            self.send_header("Location", ROUTE + "/" + result["taskId"])
        if status == 429 or result.get("status") in ("queued", "running"):
            self.send_header("Retry-After", "2")
        self.end_headers()
        self.wfile.write(body)

    do_GET = do_POST
    do_DELETE = do_POST

    def log_message(self, *args):
        pass


class Server(ThreadingMixIn, ProjectHTTPServer):
    daemon_threads = True

    def __init__(self, address, home, state):
        self.home = home
        self.card = read_card(home / "identity.json")
        self.local = identity(self.card)
        if os.getenv("COLLABORATOR_PROJECT_ID", self.local["projectId"]) != self.local["projectId"]:
            raise ValueError("Receiver project must match its identity")
        if not self.card["endpoint"] or (home / "identity.key").stat().st_mode & 0o077:
            raise ValueError("Configure a receiver endpoint and a private identity key")
        server_context(home, self.card)
        self.slots = threading.BoundedSemaphore(12)
        self.queue = Queue(state, self.local, self.authorize)
        super().__init__(address, Handler)
        self.worker = threading.Thread(target=self.queue.work, daemon=True)
        self.worker.start()

    def service_actions(self):
        if not self.worker.is_alive():
            raise RuntimeError("Collaboration queue stopped. Check state storage before restarting.")

    def authorize(self, owner, read):
        try:
            card = read_card(self.home / "grants" / (owner + ".json"), owner)
        except (OSError, TypeError, ValueError, KeyError):
            raise ProtocolError(403) from None
        if read and (card.get("allowRead") is not True or os.getenv("COLLABORATOR_ALLOW_READ") != "1"):
            raise ProtocolError(403)
        return identity(card)

    def process_request(self, request, client_address):
        if not self.slots.acquire(blocking=False):
            return self.shutdown_request(request)
        super().process_request(request, client_address)

    def process_request_thread(self, request, client_address):
        try:
            request.settimeout(8)
            context, grants = server_context(self.home, self.card)
            with context.wrap_socket(request, server_side=True) as secure:
                secure.owner = grants[secure.getpeercert(binary_form=True)]
                self.finish_request(secure, client_address)
        except (OSError, KeyError, ValueError, TypeError):
            pass
        finally:
            self.shutdown_request(request)
            self.slots.release()


def serve(host, port):
    os.umask(0o077)
    home = Path(os.environ["AXCOR_COLLABORATION_HOME"])
    state = Path(os.environ["AXCOR_COLLABORATION_STATE"])
    project = Path(os.environ["COLLABORATOR_PROJECT_ROOT"]).resolve(strict=True)
    if any(not p.is_absolute() or p.resolve().is_relative_to(project) for p in (home, state)):
        raise ValueError("Keep the identity and queue outside the project")
    state.mkdir(mode=0o700, parents=True, exist_ok=True)
    if (state.resolve() == home.resolve() or state.is_symlink() or state.stat().st_mode & 0o022
            or any((state / name).is_symlink() for name in ("tasks.sqlite3", "worker.lock"))):
        raise ValueError("Use a separate private queue directory")
    with Server((host, port), home, state) as server:
        print(f"Listening on {server.server_port}", flush=True)
        server.serve_forever()
