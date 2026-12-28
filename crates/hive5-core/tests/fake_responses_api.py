#!/usr/bin/env python3
"""Scripted model for a real Codex CLI (Responses API over HTTP on 127.0.0.1, no account).

The last user message decides the call: "run: <command>" runs it in Codex's sandbox, "escalate:
<command>" asks to run it outside the sandbox, "image: <path>" opens an image. The answer of the
turn is the raw output of that call. Prints the port on the first line."""
import http.server
import json


def last_text(item):
    return "".join(part.get("text", "") for part in item.get("content", []))


def call(text):
    kind, _, rest = text.partition(": ")
    if kind == "run":
        return "exec_command", {"cmd": rest}
    if kind == "escalate":
        return "exec_command", {"cmd": rest, "sandbox_permissions": "require_escalated", "justification": "Allow it?"}
    if kind == "image":
        return "view_image", {"path": rest}
    return None


def answer(items):
    last = items[-1] if items else {}
    if last.get("type") == "function_call_output":
        return say(json.dumps(last.get("output")))
    wanted = call(next((last_text(i) for i in reversed(items) if i.get("role") == "user"), ""))
    if not wanted:
        return say("ok")
    name, arguments = wanted
    return {"type": "function_call", "call_id": "call_%d" % len(items), "name": name, "arguments": json.dumps(arguments)}


def say(text):
    return {"type": "message", "role": "assistant", "id": "msg", "content": [{"type": "output_text", "text": text}]}


class Api(http.server.BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def reply(self, kind, body):
        self.send_response(200)
        self.send_header("content-type", kind)
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        self.reply("application/json", b'{"models": []}')

    def do_POST(self):
        request = json.loads(self.rfile.read(int(self.headers.get("content-length", 0))))
        usage = {"input_tokens": 1, "input_tokens_details": None, "output_tokens": 1, "output_tokens_details": None, "total_tokens": 2}
        events = [
            {"type": "response.created", "response": {"id": "r"}},
            {"type": "response.output_item.done", "item": answer(request.get("input", []))},
            {"type": "response.completed", "response": {"id": "r", "usage": usage}},
        ]
        self.reply("text/event-stream", "".join("event: %s\ndata: %s\n\n" % (e["type"], json.dumps(e)) for e in events).encode())


server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Api)
print(server.server_address[1], flush=True)
server.serve_forever()
