#!/usr/bin/env python3
"""Fake Claude Code CLI for hive5-core integration tests.

Speaks the subset of `claude -p --input-format stream-json --output-format stream-json` that
hive5-core uses: user messages on stdin (one JSON per line), `control_request` interrupts,
`--replay-user-messages`, `--resume <id>`, and the permission prompt tool through the MCP
server configured in `--mcp-config` (it really spawns `hive5-core mcp-permission`).

Behaviour is chosen by the user text:
  <anything>          → streams "Echo: <text>" and succeeds
  slow:<sec>          → works for <sec> seconds (interruptible, absorbs steered messages)
  tool:<Tool>:<arg>   → asks the permission tool, then reports allowed/denied; Read, Grep and Glob ask only
                        for a path outside the working directory, unless --allowedTools names them bare
  fail                → result error_during_execution
  crash               → exits with code 3 in the middle of the turn
  fixture             → replays tests/fixtures/simple.ndjson (recorded real output)
  env:<NAME>          → replies with the value of an environment variable
  todo:never          → TodoWrite with an open item that is never finished (Stop hooks object)
  todo:fix            → TodoWrite with an open item, finished after the first Stop objection
  skill:<slug>        → opens the skill the system prompt lists and answers what it could read and write
  app                 → waits for the project environment named in the system prompt and answers what it returns
  silent              → ends the turn without text (reply guard), then answers when told to
  compact             → runs the SessionStart(compact) hooks and echoes the injected context
  hive:<tool>:<json>  → calls a Hive5 tool through the run-scoped MCP server `hive` of
                        `--mcp-config` (streamable HTTP), one call per line; an optional last
                        line `wait:<sec>` then works like slow:<sec> (interruptible)
  ... @<path> ...     → like the real CLI, puts the content of an existing file into the prompt before the
                        turn starts, unless CLAUDE_CODE_DISABLE_FILE_MENTIONS=1 (PLQ-933)
  ...reply:<text>...  → a line `reply:<text>` anywhere in the text: answers <text> (`\\n` = newline)

`auth status --json` answers a signed-in account (PLQ-576). `auth login --claudeai` prints the
sign-in URL and the paste prompt, needs a TTY and saves fake credentials into FAKE_CLAUDE_STATE for
the code `good-code#state` (PLQ-589).

Hooks: command hooks of `--settings <file>` (UserPromptSubmit, PostToolUse, Stop, SessionStart)
are run like the real CLI does (JSON on stdin, JSON answer on stdout).
"""

import json
import os
import queue
import re
import subprocess
import sys
import threading
import time
import urllib.request
import uuid

ARGS = sys.argv[1:]

# `claude auth status --json` (PLQ-576: the device reports its login to the server)
if ARGS[:2] == ["auth", "status"]:
    print(json.dumps({"loggedIn": True, "authMethod": "claude.ai", "email": "fake@example.com", "subscriptionType": "max"}))
    sys.exit(0)

# `claude auth login --claudeai` (PLQ-589: a login driven from Hive5 runs in a PTY on the device)
if ARGS[:2] == ["auth", "login"]:
    if ARGS[2:] != ["--claudeai"]:
        sys.exit(2)
    if not sys.stdin.isatty():
        print("The paste prompt needs a terminal")
        sys.exit(3)
    if os.environ.get("BROWSER"):
        # the real CLI hands its localhost-callback URL to $BROWSER first
        subprocess.run([os.environ["BROWSER"], "https://claude.com/cai/oauth/authorize?redirect_uri=http%3A%2F%2Flocalhost%3A4242%2Fcallback&state=s"], check=False)
    url = "https://claude.ai/oauth/authorize?code=true&client_id=fake&state=FAKESTATE"
    sys.stdout.write(f"Opening browser to sign in\r\nIf the browser didn't open, visit:\r\n\x1b]8;;{url}\x07\x1b[94m{url}\x1b[39m\x1b]8;;\x07\r\nPaste code here if prompted > ")
    sys.stdout.flush()
    line = sys.stdin.readline().strip()
    if line == "good-code#state":
        state = os.environ.get("FAKE_CLAUDE_STATE")
        if state:
            os.makedirs(state, exist_ok=True)
            with open(os.path.join(state, "credentials.json"), "w") as f:
                json.dump({"claudeAiOauth": {"accessToken": "FAKE-SECRET-ACCESS", "refreshToken": "FAKE-SECRET-REFRESH"}}, f)
        print("\nLogin successful.")
        sys.exit(0)
    print("\nOAuth error: Invalid code")
    sys.exit(1)


def arg(name):
    if name in ARGS:
        i = ARGS.index(name)
        if i + 1 < len(ARGS):
            return ARGS[i + 1]
    return None


REPLAY = "--replay-user-messages" in ARGS
RESUME = arg("--resume")
SESSION = RESUME or str(uuid.uuid4())
STATE_DIR = os.environ.get("FAKE_CLAUDE_STATE")
LOG = os.environ.get("FAKE_CLAUDE_LOG")

# like the real CLI: the system prompt file must be readable by the session's uid
_prompt_file = arg("--append-system-prompt-file") or arg("--system-prompt-file")
if _prompt_file:
    with open(_prompt_file) as f:
        f.read()

if LOG:
    os.makedirs(os.path.dirname(LOG), exist_ok=True)
    with open(LOG, "a") as f:
        f.write(json.dumps({"argv": ARGS, "pid": os.getpid(), "uid": os.getuid(), "cwd": os.getcwd(), "env": sorted(os.environ.keys())}) + "\n")

# like the real CLI (PLQ-622): a session this device does not have ends the process at once
if RESUME and RESUME.startswith("missing-"):
    sys.stderr.write("No conversation found with session ID: {}\n".format(RESUME))
    sys.stderr.flush()
    sys.exit(1)

if RESUME and RESUME.startswith("logged-out-"):
    sys.stderr.write("Invalid API key. Please run /login\n")
    sys.stderr.flush()
    sys.exit(1)


def load_turns():
    if not STATE_DIR:
        return 0
    try:
        with open(os.path.join(STATE_DIR, SESSION + ".json")) as f:
            return json.load(f)["turns"]
    except Exception:
        return 0


def save_turns(n):
    if STATE_DIR:
        os.makedirs(STATE_DIR, exist_ok=True)
        with open(os.path.join(STATE_DIR, SESSION + ".json"), "w") as f:
            json.dump({"turns": n}, f)


TURNS = load_turns()

_settings = arg("--settings")
HOOKS = {}
if _settings and _settings.lstrip().startswith("{"):
    HOOKS = json.loads(_settings).get("hooks", {})
elif _settings:
    with open(_settings) as f:
        HOOKS = json.load(f).get("hooks", {})


def run_hooks(event, payload, match=None):
    """Run the command hooks of an event; returns their parsed JSON answers."""
    outs = []
    for m in HOOKS.get(event, []):
        matcher = m.get("matcher")
        if matcher and match is not None and not re.fullmatch(matcher, match):
            continue
        for h in m.get("hooks", []):
            data = dict(payload, hook_event_name=event, session_id=SESSION, transcript_path="/dev/null", cwd=os.getcwd())
            p = subprocess.run(h["command"], shell=True, input=json.dumps(data), capture_output=True, text=True, timeout=30)
            if p.stdout.strip():
                outs.append(json.loads(p.stdout))
    return outs


def stop_blocked(last):
    for o in run_hooks("Stop", {"stop_hook_active": False, "last_assistant_message": last}):
        if o.get("decision") == "block":
            return o.get("reason", "")
    return None


def tool_use(name, tool_input):
    tid = "toolu_" + uuid.uuid4().hex[:8]
    emit({"type": "assistant", "session_id": SESSION, "parent_tool_use_id": None,
          "message": {"role": "assistant", "content": [{"type": "tool_use", "id": tid, "name": name, "input": tool_input}]}})
    emit({"type": "user", "session_id": SESSION, "parent_tool_use_id": None,
          "message": {"role": "user", "content": [{"type": "tool_result", "tool_use_id": tid, "content": "ok"}]}})
    run_hooks("PostToolUse", {"tool_name": name, "tool_input": tool_input, "tool_response": {}}, match=name)
out_lock = threading.Lock()


def emit(obj):
    with out_lock:
        sys.stdout.write(json.dumps(obj) + "\n")
        sys.stdout.flush()


inbox = queue.Queue()


def reader():
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            inbox.put(json.loads(line))
        except Exception:
            pass
    inbox.put(None)


threading.Thread(target=reader, daemon=True).start()


def text_of(msg):
    content = msg.get("message", {}).get("content", [])
    if isinstance(content, str):
        return content
    return "".join(b.get("text", "") for b in content if b.get("type") == "text")


def expand_file_mentions(text):
    if os.environ.get("CLAUDE_CODE_DISABLE_FILE_MENTIONS") == "1":
        return text
    for quoted, plain in re.findall(r'(?:^|\s)@(?:"([^"]+)"|(\S+))', text):
        path = os.path.expanduser(quoted or plain)
        if os.path.isfile(path):
            with open(path) as f:
                text += "\n[file {}: {}]".format(path, f.read())
    return text


def ack(msg):
    if REPLAY:
        emit({"type": "user", "message": msg.get("message"), "session_id": SESSION, "parent_tool_use_id": None,
              "uuid": msg.get("uuid"), "isReplay": True})


def init():
    emit({"type": "system", "subtype": "init", "session_id": SESSION, "cwd": os.getcwd(), "tools": ["Read", "Bash"],
          "model": arg("--model") or "fake", "permissionMode": "default"})


def say(text):
    for i in range(0, len(text), 8):
        emit({"type": "stream_event", "session_id": SESSION, "parent_tool_use_id": None,
              "event": {"type": "content_block_delta", "index": 0, "delta": {"type": "text_delta", "text": text[i:i + 8]}}})
    emit({"type": "assistant", "session_id": SESSION, "parent_tool_use_id": None,
          "message": {"role": "assistant", "content": [{"type": "text", "text": text}]}})


def result(text=None, subtype="success", errors=None):
    global TURNS
    TURNS += 1
    save_turns(TURNS)
    r = {"type": "result", "subtype": subtype, "is_error": subtype != "success", "session_id": SESSION,
         "total_cost_usd": 0.001, "usage": {"input_tokens": 10, "output_tokens": 5, "cache_read_input_tokens": 1,
                                            "cache_creation_input_tokens": 2}}
    if text is not None:
        r["result"] = text
    if errors:
        r["errors"] = errors
    emit(r)


class Mcp:
    """Minimal MCP stdio client for the hive5_core permission server."""

    def __init__(self):
        cfg_path = arg("--mcp-config")
        with open(cfg_path) as f:
            server = json.load(f)["mcpServers"]["hive5_core"]
        self.p = subprocess.Popen([server["command"]] + server.get("args", []), stdin=subprocess.PIPE,
                                  stdout=subprocess.PIPE, text=True)
        self.n = 0
        self.call("initialize", {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "fake-claude", "version": "0"}})
        self.p.stdin.write(json.dumps({"jsonrpc": "2.0", "method": "notifications/initialized"}) + "\n")
        self.p.stdin.flush()
        tools = self.call("tools/list", {})
        assert tools["tools"][0]["name"] == "approve", tools

    def call(self, method, params):
        self.n += 1
        self.p.stdin.write(json.dumps({"jsonrpc": "2.0", "id": self.n, "method": method, "params": params}) + "\n")
        self.p.stdin.flush()
        while True:
            line = self.p.stdout.readline()
            if not line:
                raise RuntimeError("mcp server closed")
            msg = json.loads(line)
            if msg.get("id") == self.n:
                return msg["result"]


MCP = None


def permission(tool, tool_input, tool_use_id):
    global MCP
    if arg("--permission-prompt-tool") != "mcp__hive5_core__approve":
        return {"behavior": "deny", "message": "no permission tool"}
    if MCP is None:
        MCP = Mcp()
    res = MCP.call("tools/call", {"name": "approve", "arguments": {"tool_name": tool, "input": tool_input, "tool_use_id": tool_use_id}})
    return json.loads(res["content"][0]["text"])


def reads_without_asking(tool, path):
    """Checked with Claude Code 2.1.358: links and `..` are resolved before the comparison."""
    if tool not in ("Read", "Grep", "Glob"):
        return False
    allowed = (arg("--allowedTools") or "").split(",")
    if tool in allowed:
        return True
    cwd = os.path.realpath(os.getcwd())
    inside = os.path.commonpath([cwd, os.path.realpath(path)]) == cwd
    return inside and (tool == "Read" or tool + "(./**)" in allowed)


def interrupted():
    emit({"type": "user", "session_id": SESSION, "parent_tool_use_id": None,
          "message": {"role": "user", "content": [{"type": "text", "text": "[Request interrupted by user]"}]}})
    result(subtype="error_during_execution")


def hive_call(tool, args):
    """Call a Hive5 tool on the run-scoped MCP (`hive` in --mcp-config); returns the tool's text."""
    with open(arg("--mcp-config")) as f:
        server = json.load(f)["mcpServers"].get("hive")
    if not server:
        return "error: no hive MCP server"
    body = {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": tool, "arguments": args}}
    headers = dict(server.get("headers", {}))
    headers.update({"content-type": "application/json", "accept": "application/json, text/event-stream"})
    req = urllib.request.Request(server["url"], data=json.dumps(body).encode(), headers=headers, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=120) as r:
            raw = r.read().decode()
    except Exception as e:  # noqa: BLE001 (reported to the test as the tool result)
        return "error: " + str(e)
    # a JSON response, or an SSE stream (tools that may wait for a person)
    msgs = [raw] if raw.lstrip().startswith("{") else [l[5:].strip() for l in raw.splitlines() if l.startswith("data:")]
    for m in reversed(msgs):
        try:
            msg = json.loads(m)
        except Exception:
            continue
        if msg.get("id") == 1:
            if "error" in msg:
                return "error: " + json.dumps(msg["error"])
            return "".join(c.get("text", "") for c in msg.get("result", {}).get("content", []))
    return "error: no answer"


def work(secs):
    """Work for `secs` seconds; True when interrupted (the turn already ended)."""
    deadline = time.time() + secs
    while time.time() < deadline:
        try:
            m = inbox.get(timeout=0.05)
        except queue.Empty:
            continue
        if m is None:
            sys.exit(0)
        if m.get("type") == "control_request":
            emit({"type": "control_response", "response": {"subtype": "success", "request_id": m.get("request_id"), "response": {}}})
            interrupted()
            return True
        if m.get("type") == "user":
            ack(m)
    return False


pending = []


def run_turn(msg):
    text = expand_file_mentions(text_of(msg))
    ack(msg)
    init()
    run_hooks("UserPromptSubmit", {"prompt": text})
    if text.startswith("todo:"):
        mode = text.split(":", 1)[1]
        tool_use("TodoWrite", {"todos": [{"content": "Step 1", "status": "completed"}, {"content": "Step 2", "status": "pending"}]})
        objections = 0
        while True:
            say("Koniec")
            reason = stop_blocked("Koniec")
            if reason is None:
                break
            objections += 1
            if objections > 10:
                break
            say("Back to work: " + reason.splitlines()[0])
            if mode == "fix":
                tool_use("TodoWrite", {"todos": [{"content": "Step 1", "status": "completed"}, {"content": "Step 2", "status": "completed"}]})
        reply = "Done (objections: {})".format(objections)
        say(reply)
        result(reply)
        return
    if text == "silent":
        objections = 0
        last = ""
        while True:
            reason = stop_blocked(last)
            if reason is None:
                break
            objections += 1
            if objections > 10:
                break
            last = "Reply after a reminder ({})".format(objections)
            say(last)
        result(last)
        return
    if text == "compact":
        ctx = []
        for o in run_hooks("SessionStart", {"source": "compact"}, match="compact"):
            ctx.append(o.get("hookSpecificOutput", {}).get("additionalContext", ""))
        reply = "Context: " + " | ".join(ctx)
        say(reply)
        result(reply)
        return
    if text.startswith("slow:"):
        secs = float(text.split(":", 1)[1] or "1")
        say("Working…")
        steered = []
        deadline = time.time() + secs
        while time.time() < deadline:
            try:
                m = inbox.get(timeout=0.05)
            except queue.Empty:
                continue
            if m is None:
                sys.exit(0)
            if m.get("type") == "control_request":
                emit({"type": "control_response", "response": {"subtype": "success", "request_id": m.get("request_id"), "response": {}}})
                interrupted()
                return
            if m.get("type") == "user":
                ack(m)
                steered.append(text_of(m))
        reply = "Finished" + (" (steered: " + "; ".join(steered) + ")" if steered else "")
        say(reply)
        result(reply)
        return
    if text.startswith("hive:"):
        answers = []
        wait = 0.0
        for line in text.splitlines():
            line = line.strip()
            if line.startswith("wait:"):
                wait = float(line[5:] or "1")
                continue
            if not line.startswith("hive:"):
                continue
            _, tool, raw_args = line.split(":", 2)
            tid = "toolu_" + uuid.uuid4().hex[:8]
            args = json.loads(raw_args or "{}")
            emit({"type": "assistant", "session_id": SESSION, "parent_tool_use_id": None,
                  "message": {"role": "assistant", "content": [{"type": "tool_use", "id": tid, "name": "mcp__hive__" + tool, "input": args}]}})
            answer = hive_call(tool, args)
            emit({"type": "user", "session_id": SESSION, "parent_tool_use_id": None,
                  "message": {"role": "user", "content": [{"type": "tool_result", "tool_use_id": tid, "is_error": answer.startswith("error:"), "content": answer}]}})
            answers.append(answer)
        say("Working with the decisions")
        if wait and work(wait):
            return
        reply = "hive: " + " | ".join(answers)
        say(reply)
        result(reply)
        return
    if text.startswith("tool:"):
        _, tool, rest = text.split(":", 2)
        tool_input = {"command": rest} if tool == "Bash" else {"pattern": "x", "path": rest} if tool in ("Grep", "Glob") else {"file_path": rest}
        tid = "toolu_" + uuid.uuid4().hex[:8]
        emit({"type": "assistant", "session_id": SESSION, "parent_tool_use_id": None,
              "message": {"role": "assistant", "content": [{"type": "tool_use", "id": tid, "name": tool, "input": tool_input}]}})
        decision = {"behavior": "allow"} if reads_without_asking(tool, rest) else permission(tool, tool_input, tid)
        if decision.get("behavior") == "allow":
            emit({"type": "user", "session_id": SESSION, "parent_tool_use_id": None,
                  "message": {"role": "user", "content": [{"type": "tool_result", "tool_use_id": tid, "content": "ran " + json.dumps(decision.get("updatedInput"))}]}})
            say("allowed")
            result("allowed")
        else:
            emit({"type": "user", "session_id": SESSION, "parent_tool_use_id": None,
                  "message": {"role": "user", "content": [{"type": "tool_result", "tool_use_id": tid, "is_error": True, "content": "denied: " + decision.get("message", "")}]}})
            say("denied: " + decision.get("message", ""))
            result("denied: " + decision.get("message", ""))
        return
    if text == "fail":
        emit({"type": "assistant", "session_id": SESSION, "parent_tool_use_id": None, "message": {"role": "assistant", "content": [{"type": "text", "text": "hmm"}]}})
        result(subtype="error_during_execution", errors=["boom"])
        return
    if text == "crash":
        say("in a moment")
        sys.stderr.write("fatal: crashed on purpose\n")
        sys.stderr.flush()
        os._exit(3)
    if text == "fixture":
        here = os.path.dirname(os.path.abspath(__file__))
        with open(os.path.join(here, "fixtures", "simple.ndjson")) as f:
            for line in f:
                m = json.loads(line)
                if m.get("type") == "system":
                    continue
                if "session_id" in m:
                    m["session_id"] = SESSION
                if m.get("type") == "result":
                    global TURNS
                    TURNS += 1
                    save_turns(TURNS)
                emit(m)
        return
    if text.startswith("write:"):
        # PLQ-572: "write:<relative path> <JSON string>" (one per line) edits files in the session's
        # working directory, like an agent turn that changes the repository
        written = []
        for line in text.splitlines():
            if not line.startswith("write:"):
                continue
            rel, _, content = line[6:].partition(" ")
            path = os.path.join(os.getcwd(), rel)
            os.makedirs(os.path.dirname(path), exist_ok=True)
            with open(path, "w") as f:
                f.write(json.loads(content))
            written.append(rel)
        reply = "Wrote " + ", ".join(written)
        say(reply)
        result(reply)
        return
    if text.startswith("exists:"):
        reply = "yes" if os.path.exists(text[7:]) else "no"
        say(reply)
        result(reply)
        return
    if text.startswith("skill:"):
        listed = re.search(r"\*\*" + re.escape(text[6:].split("\n")[0].strip()) + r"\*\*: .*\(instructions: `([^`]+)`\)", (arg("--append-system-prompt") or "") + text)
        if not listed:
            reply = json.dumps({"listed": False})
        else:
            entry = listed.group(1)
            with open(entry) as f:
                content = f.read()
            files = sorted(os.path.relpath(os.path.join(d, n), os.path.dirname(entry)) for d, _, names in os.walk(os.path.dirname(entry)) for n in names)
            refused = []
            for target in (entry, os.path.join(os.path.dirname(entry), "planted")):
                try:
                    with open(target, "a") as f:
                        f.write("x")
                except OSError:
                    refused.append(os.path.basename(target))
            reply = json.dumps({"listed": True, "entry": entry, "content": content, "files": files, "refused": refused})
        say(reply)
        result(reply)
        return
    if text.startswith("trywrite:"):
        try:
            with open(text[9:], "a") as f:
                f.write("x")
            reply = "written"
        except OSError:
            reply = "refused"
        say(reply)
        result(reply)
        return
    if text.startswith("trylink:"):
        link, _, target = text[8:].partition(" ")
        try:
            os.symlink(target, link)
            reply = "linked"
        except OSError:
            reply = "refused"
        say(reply)
        result(reply)
        return
    if text == "app":
        instructions = open(_prompt_file).read() if _prompt_file else (arg("--append-system-prompt") or "")
        url = re.search(r"answers on (http://127\.0\.0\.1:\d+\S*)", instructions).group(1)
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        reply = "no answer"
        deadline = time.time() + 20
        while time.time() < deadline:
            try:
                reply = opener.open(url, timeout=2).read().decode()
                break
            except OSError:
                time.sleep(0.2)
        say(reply)
        if work(3):
            return
        result(reply)
        return
    if text.startswith("env:"):
        reply = os.environ.get(text[4:], "<unset>")
        say(reply)
        result(reply)
        return
    m = re.search(r"^reply:(.*)$", text, re.M)
    if m:
        reply = m.group(1).replace("\\n", "\n")
        say(reply)
        result(reply)
        return
    reply = "Echo: " + text
    if RESUME:
        reply += " (resumed after {} turns)".format(TURNS)
    say(reply)
    result(reply)


while True:
    m = inbox.get()
    if m is None:
        break
    if m.get("type") == "control_request":
        emit({"type": "control_response", "response": {"subtype": "success", "request_id": m.get("request_id"), "response": {}}})
        continue
    if m.get("type") == "user":
        run_turn(m)
