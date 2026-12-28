"""One durable, bounded, read-only analysis queue per receiving identity."""
import fcntl
import json
import sqlite3
import threading
import time
from contextlib import closing, contextmanager

from collaboration_agent import analyze_symbol, query_symbol, result
from collaboration_dialogue import ProtocolError, answer, inbox_item, next_step, plan, turns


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
            if "dialogue" not in {column["name"] for column in db.execute("PRAGMA table_info(tasks)")}:
                db.execute("ALTER TABLE tasks ADD COLUMN dialogue TEXT")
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

    def inbox(self):
        items = []
        with self.transaction() as db:
            for row in db.execute("SELECT * FROM tasks WHERE status='waiting_human' ORDER BY expires"):
                question = turns(row)[-1]
                if question["kind"] != "compatibility":
                    continue
                try:
                    requester = self.authorize(row["owner"], row["needs_read"])
                except ProtocolError:
                    continue
                items.append(inbox_item(row, requester, question))
        return items

    def handle(self, owner, task_id, submission=None, cancel=False, reply=None, deciding=False):
        key = (owner, task_id)
        created = False
        resumed = False
        with self.transaction() as db:
            select = "SELECT * FROM tasks WHERE owner=? AND id=?"
            row = db.execute(select, key).fetchone()
            if submission:
                digest, question, read, expires, mode = submission
                if row and row["digest"] != digest:
                    raise ProtocolError(409)
                if not row:
                    count, active = db.execute(
                        "SELECT COUNT(*),COUNT(CASE WHEN status IN ('queued','running','waiting_human') THEN 1 END) FROM tasks"
                    ).fetchone()
                    if count >= 4096 or active >= 64:
                        raise ProtocolError(429)
                    db.execute("""INSERT INTO tasks (owner,id,digest,symbol,needs_read,expires,status,revision,attempts,dialogue)
                                  VALUES (?,?,?,?,?,?,'queued',1,0,?)""",
                               (*key, digest, query_symbol(question), read, expires, plan(mode, question)))
                    created = True
            elif not row:
                raise ProtocolError(404)
            elif reply is not None:
                self.authorize(owner, row["needs_read"])
                resumed = answer(db, row, reply, deciding)
            elif cancel:
                db.execute("""UPDATE tasks SET status='cancelled', symbol=NULL, result=NULL, dialogue=NULL, revision=revision+1
                              WHERE owner=? AND id=? AND status IN ('queued','running','waiting_human')""", key)
            row = db.execute(select, key).fetchone()
            self.authorize(owner, row["needs_read"])
        if created or resumed:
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
            dialogue = row["dialogue"]
            try:
                self.authorize(row["owner"], row["needs_read"])
                response = analyze_symbol(row["symbol"], row["needs_read"],
                                          self.local["agentId"], self.local["projectId"])
                self.authorize(row["owner"], row["needs_read"])
                response, dialogue = next_step(row, response)
            except ProtocolError:
                response = result("blocked", "协作授权已撤销或范围已变更。")
            except Exception:
                response = result("failed", "无法完成分析，请检查项目授权文件或模型配置。")
            # Never publish a late result after cancellation or expiry.
            with self.transaction() as db:
                db.execute("""UPDATE tasks SET status=?, result=?, dialogue=?, symbol=NULL, revision=revision+1
                              WHERE owner=? AND id=? AND digest=? AND status='running' AND revision=?""",
                           (response["status"], json.dumps(response, ensure_ascii=False), dialogue,
                            row["owner"], row["id"], row["digest"], row["revision"] + 1))
