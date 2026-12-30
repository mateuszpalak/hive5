#!/usr/bin/env python3
"""Scripted stand-in for `codex app-server` (JSON-RPC over stdio, no "jsonrpc" member).

The scenario comes from the turn's text: "approve …" asks for a command approval, "interrupt …"
waits for turn/interrupt, "crash …" exits mid-turn, "fail …" ends the turn with a usage-limit
error; anything else is echoed as "Codex: <text>". Every invocation (argv, env keys) and every
received message is appended to $FAKE_CLAUDE_LOG (one JSON per line).

"read <path>" answers with the file when the permission profile of the thread opens it (the most
specific rule wins, links are followed) or with "not found". A file `old-codex` in the cwd makes it
ignore profiles, `no-own-sandbox` makes a thread that loads AGENTS.md fail, as Codex 0.180.0 does."""
import json
import os
import sys
import threading

LOG = os.environ.get("FAKE_CLAUDE_LOG")
lock = threading.Lock()


def log(entry):
    if LOG:
        with open(LOG, "a") as f:
            f.write(json.dumps(entry) + "\n")


def send(msg):
    with lock:
        sys.stdout.write(json.dumps(msg) + "\n")
        sys.stdout.flush()


def notify(method, params):
    send({"method": method, "params": params})


log({"argv": sys.argv[1:], "env": sorted(os.environ.keys()), "codexHome": os.environ.get("CODEX_HOME")})

THREAD = "thr_fake"
state = {"turn": 0, "server_id": 1000, "waiting": {}, "interrupt": None, "resumed": None, "rules": None}


def usage(turn, inp, out):
    notify("thread/tokenUsage/updated", {"threadId": THREAD, "turnId": turn, "tokenUsage": {"last": {"inputTokens": inp, "cachedInputTokens": 0, "outputTokens": out, "cacheWriteInputTokens": 0}, "total": {}}})


def message(turn, text):
    notify("item/started", {"threadId": THREAD, "turnId": turn, "item": {"type": "agentMessage", "id": "m" + turn, "text": ""}})
    notify("item/agentMessage/delta", {"threadId": THREAD, "turnId": turn, "itemId": "m" + turn, "delta": text})
    notify("item/completed", {"threadId": THREAD, "turnId": turn, "item": {"type": "agentMessage", "id": "m" + turn, "text": text}})


def done(turn, status, error=None):
    notify("turn/completed", {"threadId": THREAD, "turn": {"id": turn, "status": status, "items": [], "error": error}})


def opened(path):
    rules = state["rules"]
    if rules is None:
        return True
    real = os.path.realpath(path)
    matching = [r for r in rules if r.startswith("/") and (real == r or real.startswith(r + "/"))]
    return bool(matching) and rules[max(matching, key=len)] in ("read", "write")


def read_file(path):
    if not opened(path) or not os.path.isfile(path):
        return "not found"
    with open(path) as f:
        return f.read()


def select_profile(params):
    config = params.get("config") or {}
    name = None if os.path.exists("old-codex") else config.get("default_permissions")
    state["rules"] = config.get("permissions.%s.filesystem" % name) if name else None
    return {"id": name, "extends": None} if name else None


def run_turn(turn, text):
    notify("turn/started", {"threadId": THREAD, "turn": {"id": turn, "status": "inProgress", "items": []}})
    if text.startswith("approve"):
        item = {"type": "commandExecution", "id": "c" + turn, "command": "rm -rf build", "cwd": "/w", "status": "inProgress"}
        notify("item/started", {"threadId": THREAD, "turnId": turn, "item": item})
        sid = state["server_id"]
        state["server_id"] += 1
        ev = threading.Event()
        state["waiting"][sid] = {"event": ev, "result": None}
        send({"id": sid, "method": "item/commandExecution/requestApproval", "params": {"threadId": THREAD, "turnId": turn, "itemId": item["id"], "command": "rm -rf build", "cwd": "/w"}})
        ev.wait(30)
        decision = (state["waiting"].pop(sid)["result"] or {}).get("decision")
        ok = decision == "accept"
        notify("item/completed", {"threadId": THREAD, "turnId": turn, "item": {**item, "status": "completed" if ok else "declined", "aggregatedOutput": "removed" if ok else None, "exitCode": 0 if ok else None}})
        message(turn, "Done." if ok else "I did not get approval.")
        usage(turn, 100, 10)
        done(turn, "completed")
    elif text.startswith("read "):
        message(turn, read_file(text[len("read "):]))
        done(turn, "completed")
    elif text.startswith("interrupt"):
        message(turn, "Working…")
        state["interrupt"] = turn
    elif text.startswith("crash"):
        sys.stderr.write("panic: fake codex crashed\n")
        sys.stderr.flush()
        os._exit(3)
    elif text.startswith("fail"):
        err = {"message": "usage limit", "codexErrorInfo": "usageLimitExceeded", "additionalDetails": None}
        notify("error", {"threadId": THREAD, "turnId": turn, "willRetry": False, "error": err})
        done(turn, "failed", err)
    else:
        message(turn, "Codex: " + text)
        usage(turn, 1200, 50)
        notify("account/rateLimits/updated", {"rateLimits": {"primary": {"usedPercent": 12, "windowDurationMins": 300, "resetsAt": 1800000000}}})
        done(turn, "completed")


def handle(m):
    log({"recv": m})
    if "method" not in m:
        w = state["waiting"].get(m.get("id"))
        if w:
            w["result"] = m.get("result")
            w["event"].set()
        return
    method, mid, params = m["method"], m.get("id"), m.get("params") or {}
    reply = lambda result: send({"id": mid, "result": result})
    if method == "initialize":
        reply({"userAgent": "hive5-core/0.171.0 (fake)", "codexHome": os.environ.get("CODEX_HOME", ""), "platformFamily": "unix", "platformOs": "linux"})
    elif method == "initialized":
        pass
    elif method in ("thread/start", "thread/resume"):
        if method == "thread/resume" and params.get("threadId") == "thr_gone":
            send({"id": mid, "error": {"code": -32600, "message": "thread not found"}})
            return
        profile = select_profile(params)
        if profile and os.path.exists("no-own-sandbox") and (params.get("config") or {}).get("project_doc_max_bytes") != 0:
            send({"id": mid, "error": {"code": -32603, "message": "error creating thread: failed to load AGENTS.md instructions for environment `local`: fs sandbox helper failed"}})
            return
        reply({"thread": {"id": params.get("threadId") or THREAD}, "model": "gpt-fake", "activePermissionProfile": profile})
    elif method == "turn/start":
        state["turn"] += 1
        turn = "turn_%d" % state["turn"]
        reply({"turn": {"id": turn, "status": "inProgress", "items": []}})
        text = (params.get("input") or [{}])[0].get("text", "")
        threading.Thread(target=run_turn, args=(turn, text), daemon=True).start()
    elif method == "turn/interrupt":
        reply({})
        if state["interrupt"]:
            done(state["interrupt"], "interrupted")
            state["interrupt"] = None
    elif method == "turn/steer":
        reply({"turnId": params.get("expectedTurnId")})
    else:
        send({"id": mid, "error": {"code": -32601, "message": "unknown " + method}})


for line in sys.stdin:
    line = line.strip()
    if line:
        handle(json.loads(line))
