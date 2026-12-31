"""Read-only Python call-site analysis for one independently configured project."""
import ast
import hashlib
import http.client
import json
import os
import re
import socket
import stat
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from socketserver import TCPServer
from urllib.parse import urlsplit

ROUTE = "/v1/collaboration/tasks"
LIMIT = 64 * 1024
MAX_FILE = 256 * 1024
MAX_MATCHES = 20
IDENTIFIER = r"[A-Za-z_][A-Za-z_0-9]*(?:\.[A-Za-z_][A-Za-z_0-9]*)*"


def post_json(url, body, key=None, timeout=30):
    target = urlsplit(url)
    if target.username or target.password or target.query or target.fragment or not target.hostname:
        raise ValueError("Invalid target")
    if target.scheme == "https":
        transport = http.client.HTTPSConnection
    elif target.scheme == "http" and target.hostname in ("127.0.0.1", "localhost", "::1",
                                                         "host.docker.internal", "collaborator-agent"):
        transport = http.client.HTTPConnection
    else:
        raise ValueError("Use a local or HTTPS model endpoint")
    headers = {"Content-Type": "application/json"}
    if key:
        headers["Authorization"] = "Bearer " + key
    connection = transport(target.hostname, target.port, timeout=timeout)
    try:
        connection.request("POST", target.path, json.dumps(body, ensure_ascii=False).encode(), headers)
        response = connection.getresponse()
        data = response.read(LIMIT + 1)
        if response.status != 200 or len(data) > LIMIT:
            raise ValueError("Upstream response unavailable")
        return json.loads(data)
    finally:
        connection.close()


def configured_files():
    project_root = Path(os.environ["COLLABORATOR_PROJECT_ROOT"])
    if not project_root.is_absolute() or project_root.is_symlink():
        raise ValueError("Expected an absolute project directory")
    root = project_root.resolve(strict=True)
    names = json.loads(os.environ["COLLABORATOR_FILES"])
    if not root.is_dir() or not isinstance(names, list) or not 1 <= len(names) <= 64:
        raise ValueError("Expected 1 to 64 project files")
    for name in dict.fromkeys(names):
        if (not isinstance(name, str) or len(name) > 384 or not re.fullmatch(r"[\w./-]+\.py", name)
                or any(not p or p.startswith(".") for p in name.split("/"))
                or re.search(r"secret|credential|password|token|private[_-]?key", name, re.I)):
            raise ValueError("Invalid project path")
        file = root / name
        if file.resolve(strict=True) != file:
            raise ValueError("Project links are not allowed")
        fd = os.open(file, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        with os.fdopen(fd, "rb") as stream:
            info = os.fstat(stream.fileno())
            if (not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_size > MAX_FILE
                    or file.resolve(strict=True) != file or not os.path.samestat(info, file.stat())):
                raise ValueError("Invalid project file")
            data = stream.read(MAX_FILE + 1)
        if len(data) != info.st_size:
            raise ValueError("Project changed during analysis")
        yield name, data


def call_name(node):
    parts = []
    while isinstance(node, ast.Attribute):
        parts.append(node.attr)
        node = node.value
    if not isinstance(node, ast.Name):
        return ""
    return ".".join([node.id, *reversed(parts)])


def find_calls(symbol, allow_read, project, now):
    hits = []
    for name, data in configured_files():
        digest = hashlib.sha256(data).hexdigest()
        # Parse syntax only. Never import, evaluate, or execute project code.
        tree = ast.parse(data.decode("utf-8-sig"))
        for node in ast.walk(tree):
            if not isinstance(node, ast.Call):
                continue
            target = call_name(node.func)
            if target != symbol and not ("." not in symbol and target.endswith("." + symbol)):
                continue
            if len(hits) == MAX_MATCHES:
                return hits, True
            summary = f"调用 {symbol}"
            if allow_read:
                summary += f" · 位置参数 {len(node.args)}，关键字参数 {len(node.keywords)}"
            hits.append({
                "id": f"call_{len(hits) + 1}", "sourceKind": "file", "sourceId": name,
                "projectId": project, "locator": f"{name}:{node.lineno}",
                "contentHash": digest, "versionRef": "sha256:" + digest,
                "summary": summary, "dataClass": "source", "capturedAt": now,
            })
    return hits, False


def recommend(symbol, evidence):
    summary = {"symbol": symbol, "matches": [hit["summary"] for hit in evidence]}
    studio = os.getenv("COLLABORATOR_STUDIO_SOCKET")
    if studio:
        # Only send derived evidence. Credentials stay in the Studio main process.
        with socket.socket(socket.AF_UNIX) as client:
            client.settimeout(35)
            client.connect(studio)
            client.sendall(json.dumps(summary).encode())
            client.shutdown(socket.SHUT_WR)
            with client.makefile("rb") as stream:
                suggestion = stream.read(LIMIT + 1).decode()
        if not suggestion.strip() or len(suggestion) > 2000:
            raise ValueError("Studio model unavailable")
        return suggestion.strip()
    model = os.getenv("COLLABORATOR_MODEL")
    base = os.getenv("COLLABORATOR_MODEL_BASE_URL")
    if not model and not base:
        return f"请在列出的调用位置验证 {symbol} 变更前后的参数兼容性。"
    if not model or not base:
        raise ValueError("Incomplete model configuration")
    key_file = os.getenv("COLLABORATOR_API_KEY_FILE")
    key = Path(key_file).read_text(encoding="utf-8").strip() if key_file else None
    # The model gets only the query symbol and derived call shapes. No raw question, code or paths.
    reply = post_json(base.rstrip("/") + "/chat/completions", {
        "model": model, "max_tokens": 160, "temperature": 0,
        "messages": [
            {"role": "system", "content": "你是接口评审助手。根据调用点摘要，用一句中文建议一项参数兼容性测试。不要声称测试已执行。"},
            {"role": "user", "content": json.dumps(summary, ensure_ascii=False)},
        ],
    }, key)
    choice = reply["choices"][0]
    if choice.get("finish_reason") not in (None, "stop"):
        raise ValueError("Incomplete model response")
    suggestion = choice["message"]["content"]
    if not isinstance(suggestion, str) or not suggestion.strip() or len(suggestion) > 2000:
        raise ValueError("Invalid model response")
    return suggestion.strip()


def result(status, error=None, conclusions=None, evidence=None):
    return {"protocolVersion": 1, "status": status, "error": error,
            "conclusions": conclusions or [], "evidence": evidence or []}


def analyze(payload):
    task = payload["task"]
    scope = task["scope"]
    agent = os.environ["COLLABORATOR_AGENT_ID"]
    project = os.environ["COLLABORATOR_PROJECT_ID"]
    if (payload["protocolVersion"] != 1 or task["type"] != "interface_impact_analysis"
            or task["collaborator"]["agentId"] != agent
            or task["requester"]["agentId"] != os.environ["COLLABORATOR_ALLOWED_REQUESTER"]
            or scope.get("dataClasses") != ["source"] or scope.get("tools") not in (["search"], ["search", "read"])
            or scope.get("approval") != "single_dispatch_confirmation"
            or scope.get("resultVisibility") != "task_participants"):
        return result("blocked", "协作方、请求方或工具范围与项目配置不符。")
    question = task["question"]
    if not isinstance(question, str) or len(question) > 4000:
        return result("blocked", "协作问题最多包含 4000 个字符。")
    return analyze_symbol(query_symbol(question), "read" in scope["tools"], agent, project)


def query_symbol(question):
    names = set(re.findall(r"`(" + IDENTIFIER + r")`", question))
    if not names:
        names = set(re.findall(r"(?<![\w.])(" + IDENTIFIER + r")\s*\(", question, re.ASCII))
    if len(names) != 1 or len(next(iter(names))) > 128:
        return None
    return names.pop()


def analyze_symbol(symbol, read, agent, project):
    if not symbol:
        return result("blocked", "请在问题中明确一个 Python 接口名，例如 submit_task()。")
    now = datetime.now(timezone.utc).isoformat()
    can_read = read and os.getenv("COLLABORATOR_ALLOW_READ") == "1"
    hits, truncated = find_calls(symbol, can_read, project, now)
    if not hits:
        return result("blocked", f"授权文件中未找到 {symbol} 的直接调用。请核对接口名和检索范围。")
    refs = [hit["id"] for hit in hits]
    common = {"sourceAgent": agent, "evidenceIds": refs, "createdAt": now}
    count = ("至少 " if truncated else "") + str(len(hits))
    fact = {**common, "id": "matches", "type": "fact",
            "statement": f"{project} 的授权文件中有 {count} 处与 {symbol} 同名的调用。"}
    try:
        suggestion = recommend(symbol, hits)
    except (OSError, ValueError, KeyError, TypeError, IndexError, AttributeError, RecursionError, http.client.HTTPException):
        return result("blocked", "调用位置已保存，协作方模型不可用，请核对模型配置。", [fact], hits)
    advice = {**common, "id": "test", "type": "recommendation", "statement": suggestion}
    return result("completed", conclusions=[fact, advice], evidence=hits)


class ProjectHTTPServer(HTTPServer):
    def server_bind(self):
        # HTTPServer reverse-resolves even loopback addresses. Readiness only needs the bound socket.
        TCPServer.server_bind(self)
        self.server_name, self.server_port = self.server_address[:2]


class Handler(BaseHTTPRequestHandler):
    timeout = 10

    def do_POST(self):
        if self.path != ROUTE:
            return self.send_error(404)
        if self.headers.get_content_type() != "application/json" or self.headers.get("Origin"):
            return self.send_error(403)
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if not 0 < length <= LIMIT or self.headers.get("Transfer-Encoding"):
                return self.send_error(413)
            payload = json.loads(self.rfile.read(length))
            if os.getenv("AGENT_ROLE") == "requester":
                # Leave time for the receiver to return evidence after a model timeout.
                response = post_json("http://collaborator-agent:8710" + ROUTE, payload, timeout=50)
            else:
                response = analyze(payload)
        except (ValueError, KeyError, TypeError, AttributeError, RecursionError, SyntaxError, OSError,
                http.client.HTTPException):
            response = result("failed", "无法分析请求。请检查协作方配置、服务连接与授权的 Python 文件。")
        body = json.dumps(response, ensure_ascii=False).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


if __name__ == "__main__":
    host = os.getenv("COLLABORATOR_BIND", "127.0.0.1")
    port = int(os.getenv("COLLABORATOR_AGENT_PORT", "8710"))
    if "AXCOR_COLLABORATION_HOME" in os.environ or "AXCOR_COLLABORATION_STATE" in os.environ:
        import sys
        # -I deliberately excludes the working directory. Only import adjacent trusted modules.
        sys.path.insert(0, str(Path(__file__).resolve().parent))
        from collaboration_server import serve
        serve(host, port)
        sys.exit(0)
    if host not in ("127.0.0.1", "localhost") and os.getenv("COLLABORATOR_LOCAL_DEMO") != "1":
        raise ValueError("Configure a collaboration identity before listening outside loopback")
    with ProjectHTTPServer((host, port), Handler) as server:
        print(f"Listening on {server.server_port}", flush=True)
        server.serve_forever()
