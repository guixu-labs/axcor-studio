"""One durable, bounded, read-only analysis queue per receiving identity."""
import fcntl
import json
import sqlite3
import threading
import time
from contextlib import closing, contextmanager

from collaboration_agent import analyze_symbol, query_symbol, result


class ProtocolError(Exception):
    def __init__(self, status):
        self.status = status


class Queue:
    def __init__(self, state, local, authorize):
        self.local = local
        self.authorize = authorize
        self.wake = threading.Event()
        self.lock = (state / "worker.lock").open("a")
        fcntl.flock(self.lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        self.file = state / "tasks.sqlite3"
        with self.transaction(initializing=True) as db:
            db.execute("CREATE TABLE IF NOT EXISTS receiver (pin TEXT)")
            db.execute("INSERT INTO receiver SELECT ? WHERE NOT EXISTS (SELECT 1 FROM receiver)",
                       (local["fingerprint"],))
            if db.execute("SELECT pin FROM receiver").fetchone()[0] != local["fingerprint"]:
                raise ValueError("Use separate queue storage for each collaboration identity")
            db.execute("""CREATE TABLE IF NOT EXISTS tasks (
                owner TEXT, id TEXT, digest TEXT, symbol TEXT, needs_read INTEGER, expires REAL,
                status TEXT, revision INTEGER, attempts INTEGER, result TEXT, PRIMARY KEY(owner, id))""")
            # A crash can interrupt the read-only analysis. Resume it once, with a higher revision.
            db.execute("""UPDATE tasks SET status='queued', revision=revision+1
                          WHERE status='running' AND attempts=1""")
            db.execute("""UPDATE tasks SET status='failed', revision=revision+1, symbol=NULL, result=?
                          WHERE status='running'""", (json.dumps(result("failed", "协作服务多次中断，请重新发起任务。")),))

    @contextmanager
    def transaction(self, initializing=False):
        with closing(sqlite3.connect(self.file, isolation_level=None)) as db:
            db.row_factory = sqlite3.Row
            db.execute("PRAGMA secure_delete=ON")
            db.execute("BEGIN IMMEDIATE")
            if not initializing:
                db.execute("DELETE FROM tasks WHERE expires<=?", (time.time(),))
            yield db
            db.commit()

    def handle(self, owner, task_id, submission=None, cancel=False):
        key = (owner, task_id)
        created = False
        with self.transaction() as db:
            select = "SELECT * FROM tasks WHERE owner=? AND id=?"
            row = db.execute(select, key).fetchone()
            if submission:
                digest, question, read, expires = submission
                if row and row["digest"] != digest:
                    raise ProtocolError(409)
                if not row:
                    count, active = db.execute(
                        "SELECT COUNT(*),COUNT(CASE WHEN status IN ('queued','running') THEN 1 END) FROM tasks"
                    ).fetchone()
                    if count >= 4096 or active >= 64:
                        raise ProtocolError(429)
                    db.execute("INSERT INTO tasks VALUES (?,?,?,?,?,?,'queued',1,0,NULL)",
                               (*key, digest, query_symbol(question), read, expires))
                    created = True
            elif not row:
                raise ProtocolError(404)
            elif cancel:
                db.execute("""UPDATE tasks SET status='cancelled', symbol=NULL, revision=revision+1
                              WHERE owner=? AND id=? AND status IN ('queued','running')""", key)
            row = db.execute(select, key).fetchone()
            self.authorize(owner, row["needs_read"])
        if created:
            self.wake.set()
        return created, row

    def claim(self):
        with self.transaction() as db:
            row = db.execute("SELECT * FROM tasks WHERE status='queued' ORDER BY rowid LIMIT 1").fetchone()
            if row:
                db.execute("""UPDATE tasks SET status='running', attempts=attempts+1, revision=revision+1
                              WHERE owner=? AND id=?""", (row["owner"], row["id"]))
            return row

    def work(self):
        while True:
            self.wake.clear()
            row = self.claim()
            if not row:
                self.wake.wait(60)
                continue
            try:
                self.authorize(row["owner"], row["needs_read"])
                response = analyze_symbol(row["symbol"], row["needs_read"],
                                          self.local["agentId"], self.local["projectId"])
                self.authorize(row["owner"], row["needs_read"])
            except ProtocolError:
                response = result("blocked", "协作授权已撤销或范围已变更。")
            except Exception:
                response = result("failed", "无法完成分析，请检查项目授权文件或模型配置。")
            # Never publish a late result after cancellation or expiry.
            with self.transaction() as db:
                db.execute("""UPDATE tasks SET status=?, result=?, symbol=NULL, revision=revision+1
                              WHERE owner=? AND id=? AND status='running'""",
                           (response["status"], json.dumps(response, ensure_ascii=False),
                            row["owner"], row["id"]))
