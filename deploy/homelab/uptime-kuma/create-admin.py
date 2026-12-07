#!/usr/bin/env python3
"""Create Uptime Kuma's admin account from an SSH session, without publishing Kuma anywhere.

Run on the Lenovo as yourself (no sudo needed):   python3 deploy/homelab/uptime-kuma/create-admin.py

It talks only to Kuma on this machine's loopback (http://127.0.0.1:3001), exactly as Kuma's own first-run page does:
  1. if Kuma has no database yet, chooses SQLite (Kuma's own setup request);
  2. waits for Kuma to start properly;
  3. asks you for a username and a password here in the terminal (the password is not shown, and not stored or logged
     by this script), and creates the account through Kuma's own "setup" message.
It refuses if an account already exists. Prepared by Claude for Uptime Kuma 2.5.13; read it before running.
"""
from __future__ import annotations

import getpass
import json
import sys
import time
import urllib.error
import urllib.request

BASE = "http://127.0.0.1:3001"  # fixed: never another host
TIMEOUT = 30
_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))
SEP = "\x1e"  # Engine.IO v4 packet separator


class Stop(Exception):
    """A plain-language reason to stop, with nothing changed."""


def http(method: str, path: str, body: bytes | None = None, content_type: str = "text/plain;charset=UTF-8") -> str:
    request = urllib.request.Request(BASE + path, data=body, method=method, headers={"Content-Type": content_type})
    with _OPENER.open(request, timeout=TIMEOUT) as response:
        return response.read(1_000_000).decode("utf-8")


def choose_sqlite() -> None:
    """Kuma 2 starts with a database choice. Make the same choice its page offers: SQLite, in its data folder."""
    try:
        info = json.loads(http("GET", "/setup-database-info"))
    except (OSError, ValueError):
        return  # the main server is already running (that endpoint only exists before the database is chosen)
    if not isinstance(info, dict) or info.get("needSetup") is not True:
        return
    print("Kuma has no database yet: choosing SQLite (stored in Kuma's own data volume).")
    answer = json.loads(http("POST", "/setup-database", json.dumps({"dbConfig": {"type": "sqlite"}}).encode(), "application/json"))
    if not (isinstance(answer, dict) and answer.get("ok") is True):
        raise Stop(f"Kuma did not accept the database choice ({answer!r}). Nothing else was changed.")


class Socket:
    """The few Socket.IO v4 steps Kuma's first-run page uses, over HTTP long-polling on loopback."""

    def __init__(self) -> None:
        opening = http("GET", "/socket.io/?EIO=4&transport=polling")
        if not opening.startswith("0"):
            raise OSError("no Socket.IO handshake yet")
        self.sid = json.loads(opening[1:])["sid"]
        self.inbox: list[str] = []
        self.post("40")

    def url(self) -> str:
        return f"/socket.io/?EIO=4&transport=polling&sid={self.sid}"

    def post(self, packet: str) -> None:
        http("POST", self.url(), packet.encode("utf-8"))

    def poll(self) -> None:
        for packet in http("GET", self.url()).split(SEP):
            if packet == "2":  # the server's ping: answer so the connection stays open
                self.post("3")
            elif packet:
                self.inbox.append(packet)

    def wait_for(self, test, seconds: float) -> str | None:
        deadline = time.monotonic() + seconds
        while time.monotonic() < deadline:
            for i, packet in enumerate(self.inbox):
                if test(packet):
                    return self.inbox.pop(i)
            self.poll()
        return None


def event_name(packet: str) -> str | None:
    if not packet.startswith("42"):
        return None
    try:
        data = json.loads(packet[2:])
    except ValueError:
        return None
    return data[0] if isinstance(data, list) and data and isinstance(data[0], str) else None


def connect(seconds: float = 120) -> Socket:
    deadline = time.monotonic() + seconds
    while True:
        try:
            return Socket()
        except (OSError, ValueError, KeyError):
            if time.monotonic() > deadline:
                raise Stop("Kuma did not start answering on 127.0.0.1:3001 within 2 minutes. Nothing else was changed.")
            time.sleep(2)


def ask(read_line=input, read_secret=getpass.getpass) -> tuple[str, str]:
    username = read_line("Admin username: ").strip()
    if not username or len(username) > 64 or any(not ch.isprintable() for ch in username):
        raise Stop("That username is empty, too long or has unusual characters. Nothing was changed.")
    password = read_secret("Admin password (not shown; at least 12 characters, mixed letters, digits and symbols): ")
    if password != read_secret("The same password again: "):
        raise Stop("The two passwords differ. Nothing was changed; run it again.")
    if len(password) < 12:
        raise Stop("Use at least 12 characters. Nothing was changed; run it again.")
    return username, password


def main(read_line=input, read_secret=getpass.getpass) -> int:
    try:
        choose_sqlite()
        socket = connect()
        # Kuma registers its "setup" handler only after greeting the connection, and greets with "setup" only while
        # no account exists. So wait for that greeting: it proves an account is needed and the handler is ready.
        greeting = socket.wait_for(lambda p: event_name(p) == "setup", 20)
        if greeting is None:
            raise Stop("Kuma did not ask for an admin account, so one probably exists already. Nothing was changed.")
        username, password = ask(read_line, read_secret)
        socket.post("420" + json.dumps(["setup", username, password]))
        del password
        reply = socket.wait_for(lambda p: p.startswith("430"), 30)
        if reply is None:
            raise Stop("Kuma did not answer the request. Open it later to check whether the account exists.")
        result = json.loads(reply[3:])[0]
        if isinstance(result, dict) and result.get("ok") is True:
            print(f"Done: Kuma's admin account '{username}' exists. Kuma is still private (loopback only).")
            print("Tell Claude; publishing it to your tailnet is the next, separate step.")
            return 0
        message = result.get("msg") if isinstance(result, dict) else result
        if message == "passwordTooWeak":
            message = "Kuma says the password is too weak. Use a longer one with mixed characters"
        raise Stop(f"Kuma refused: {message}. Nothing was created; run it again.")
    except Stop as stop:
        print(f"STOPPED: {stop}")
        return 1
    except urllib.error.URLError as error:
        print(f"STOPPED: could not reach Kuma on 127.0.0.1:3001 ({error.reason}). Is it running? Nothing was changed.")
        return 1


if __name__ == "__main__":
    sys.exit(main())
