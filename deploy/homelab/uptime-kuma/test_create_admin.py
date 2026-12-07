"""Stand-in tests for mc-kuma-admin.py: a fake Kuma 2.5.13 on loopback, behaving as its source shows
(setup-database server first, then Socket.IO v4 polling; the "setup" handler is only live after the greeting)."""
import importlib.util, json, threading, time, unittest, uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

spec = importlib.util.spec_from_file_location("admin", Path(__file__).with_name("create-admin.py"))
admin = importlib.util.module_from_spec(spec); spec.loader.exec_module(admin)

class Kuma:
    def __init__(self, need_db=True, users=0, early_handler=False):
        self.need_db, self.users, self.sessions, self.lock = need_db, users, {}, threading.Lock()
        self.created, self.db_choices, self.seen_passwords_in_paths = [], [], False
        kuma = self
        class H(BaseHTTPRequestHandler):
            def log_message(self, *a): pass
            def send(self, code, body, ctype="text/plain"):
                data = body.encode(); self.send_response(code); self.send_header("Content-Type", ctype)
                self.send_header("Content-Length", str(len(data))); self.end_headers(); self.wfile.write(data)
            def do_GET(self):
                if kuma.need_db:
                    if self.path == "/setup-database-info": return self.send(200, json.dumps({"runningSetup": False, "needSetup": True}), "application/json")
                    return self.send(200, "<html>setup database</html>", "text/html")
                if self.path == "/setup-database-info": return self.send(404, "Not found")
                if self.path == "/socket.io/?EIO=4&transport=polling":
                    sid = uuid.uuid4().hex
                    with kuma.lock: kuma.sessions[sid] = {"out": [], "ready": False}
                    return self.send(200, "0" + json.dumps({"sid": sid, "upgrades": [], "pingInterval": 25000, "pingTimeout": 20000}))
                sid = self.path.split("sid=")[-1]
                for _ in range(50):
                    with kuma.lock:
                        out = kuma.sessions[sid]["out"]
                        if out:
                            body = "\x1e".join(out); out.clear(); return self.send(200, body)
                    time.sleep(0.02)
                return self.send(200, "2")  # a ping when nothing else is waiting
            def do_POST(self):
                body = self.rfile.read(int(self.headers["Content-Length"])).decode()
                if kuma.need_db and self.path == "/setup-database":
                    kuma.db_choices.append(json.loads(body)); kuma.need_db = False
                    return self.send(200, json.dumps({"ok": True}), "application/json")
                sid = self.path.split("sid=")[-1]; s = kuma.sessions[sid]
                if body == "40":
                    with kuma.lock: s["out"].append("40" + json.dumps({"sid": "x"})); s["out"].append('42["info",{"version":"2.5.13"}]')
                    def greet():
                        time.sleep(0.2)  # like Kuma's "await sendInfo": handlers come after the greeting
                        with kuma.lock:
                            if kuma.users == 0: s["out"].append('42["setup"]')
                            s["ready"] = True
                    threading.Thread(target=greet).start()
                elif body.startswith("420"):
                    if not s["ready"] and not early_handler: return self.send(200, "ok")  # dropped, as in Kuma
                    _, user, pw = json.loads(body[3:])
                    if len(pw) < 8: reply = {"ok": False, "msg": "passwordTooWeak", "msgi18n": True}
                    elif kuma.users: reply = {"ok": False, "msg": "Uptime Kuma has been initialized."}
                    else: kuma.users += 1; kuma.created.append(user); reply = {"ok": True, "msg": "successAdded"}
                    with kuma.lock: s["out"].append("430" + json.dumps([reply]))
                kuma.seen_passwords_in_paths |= "Pass" in self.path
                return self.send(200, "ok")
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), H)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        admin.BASE = f"http://127.0.0.1:{self.server.server_address[1]}"
    def stop(self): self.server.shutdown()

def run(kuma, lines, secrets):
    out = []
    import builtins; real = builtins.print; builtins.print = lambda *a, **k: out.append(" ".join(map(str, a)))
    try: code = admin.main(lambda _p: lines.pop(0), lambda _p: secrets.pop(0))
    finally: builtins.print = real; kuma.stop()
    return code, "\n".join(out)

GOOD = "Correct-Horse-9-battery"
class T(unittest.TestCase):
    def test_fresh_kuma_gets_sqlite_then_the_account(self):
        k = Kuma(need_db=True); code, out = run(k, ["rhys"], [GOOD, GOOD])
        self.assertEqual(code, 0, out); self.assertEqual(k.db_choices, [{"dbConfig": {"type": "sqlite"}}]); self.assertEqual(k.created, ["rhys"])
        self.assertIn("choosing SQLite", out); self.assertIn("still private", out); self.assertNotIn(GOOD, out)
    def test_database_already_chosen(self):
        k = Kuma(need_db=False); code, out = run(k, ["rhys"], [GOOD, GOOD])
        self.assertEqual(code, 0, out); self.assertEqual(k.db_choices, []); self.assertEqual(k.created, ["rhys"])
    def test_an_existing_account_is_never_touched_and_nothing_is_asked(self):
        k = Kuma(need_db=False, users=1); asked = []
        code, out = run(k, asked, asked)
        self.assertEqual(code, 1); self.assertIn("one probably exists already", out); self.assertEqual(k.created, [])
    def test_mismatched_short_or_bad_input_creates_nothing(self):
        for lines, secrets, msg in ((["rhys"], [GOOD, GOOD + "x"], "differ"), (["rhys"], ["short-1A", "short-1A"], "12 characters"),
                                     ([""], [], "username is empty"), (["a\tb"], [], "unusual")):
            k = Kuma(need_db=False); code, out = run(k, list(lines), list(secrets))
            self.assertEqual(code, 1, msg); self.assertIn(msg, out); self.assertEqual(k.created, [], msg)
    def test_kuma_refusal_is_reported(self):
        k = Kuma(need_db=False, users=0); admin_len = admin.ask
        admin.ask = lambda r, s: ("rhys", "weak")  # bypass local checks to see Kuma's own refusal
        try: code, out = run(k, [], [])
        finally: admin.ask = admin_len
        self.assertEqual(code, 1); self.assertIn("too weak", out); self.assertEqual(k.created, [])
    def test_password_never_in_a_url(self):
        k = Kuma(need_db=False); run(k, ["rhys"], [GOOD, GOOD]); self.assertFalse(k.seen_passwords_in_paths)
    def test_only_loopback_is_used(self):
        src = Path(__file__).with_name("create-admin.py").read_text()
        self.assertIn('BASE = "http://127.0.0.1:3001"', src); self.assertIn("ProxyHandler({})", src)
    def test_kuma_not_running(self):
        admin.BASE = "http://127.0.0.1:9"; orig = admin.connect
        admin.connect = lambda seconds=0.5: orig(0.5)
        try:
            out = []; import builtins; real = builtins.print; builtins.print = lambda *a, **k: out.append(" ".join(map(str, a)))
            try: code = admin.main(lambda p: "x", lambda p: "x")
            finally: builtins.print = real
        finally: admin.connect = orig
        self.assertEqual(code, 1); self.assertIn("did not start answering", "\n".join(out))

if __name__ == "__main__": unittest.main()
