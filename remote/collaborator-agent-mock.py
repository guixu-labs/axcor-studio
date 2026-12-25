#!/usr/bin/env python3
"""Minimal remote Collaborator Agent used by the P0 Docker fixture."""

import json
import os
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any


AGENT_ID = os.environ.get("COLLABORATOR_AGENT_ID", "collaborator-agent")
PORT = int(os.environ.get("COLLABORATOR_AGENT_PORT", "8710"))


def response_for(payload: dict[str, Any]) -> dict[str, Any]:
    task = payload.get("task") or {}
    protocol_version = payload.get("protocolVersion")
    if protocol_version != 1:
        return {"protocolVersion": protocol_version, "status": "failed", "conclusions": [], "evidence": [], "error": "unsupported protocol"}
    snapshot = payload.get("snapshot") or {}
    snapshot_id = snapshot.get("id", "none")
    conclusion_id = "conclusion-mock-1"
    evidence_id = "evidence-mock-1"
    file_count = len(snapshot.get("files") or [])
    question = str(task.get("question") or "the requested question")
    return {
        "protocolVersion": 1,
        "status": "completed",
        "conclusions": [
            {
                "id": conclusion_id,
                "type": "fact",
                "statement": f"Mock collaborator reviewed {file_count} approved snapshot files for: {question}",
                "confidence": 0.5,
                "sourceAgent": AGENT_ID,
                "evidenceIds": [evidence_id],
                "createdAt": "2026-01-01T00:00:00.000Z",
            }
        ],
        "evidence": [
            {
                "id": evidence_id,
                "sourceKind": "snapshot",
                "sourceId": snapshot_id,
                "locator": "controlled snapshot manifest",
                "summary": "Mock collaborator inspected the approved snapshot manifest",
                "dataClass": "controlled_snapshot",
                "capturedAt": "2026-01-01T00:00:00.000Z",
                "snapshotId": snapshot_id,
            }
        ],
    }


class Handler(BaseHTTPRequestHandler):
    def do_POST(self) -> None:  # noqa: N802
        if self.path != "/v1/collaboration/tasks":
            self.send_error(404)
            return
        length = int(self.headers.get("content-length", "0"))
        try:
            payload = json.loads(self.rfile.read(length))
            if not isinstance(payload, dict):
                raise ValueError("request must be an object")
            body = response_for(payload)
            encoded = json.dumps(body).encode("utf-8")
        except (ValueError, json.JSONDecodeError) as error:
            encoded = json.dumps({"error": str(error)}).encode("utf-8")
            self.send_response(400)
        else:
            self.send_response(200)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(encoded)))
        self.end_headers()
        self.wfile.write(encoded)

    def log_message(self, _format: str, *_args: Any) -> None:
        return


if __name__ == "__main__":
    ThreadingHTTPServer(("0.0.0.0", PORT), Handler).serve_forever()
