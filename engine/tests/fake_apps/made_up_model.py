"""A made-up model on 127.0.0.1, for a real agent app run from a scratch home: OpenAI's chat completions and Gemini's
generateContent. No network, no account, no cost.

    python made_up_model.py <port> <the chat's folder> [log]

What it does follows the user's last words, the same ones the scratch Codex answers (scratch_codex.py), so one script can
be played with either (apps/fire/tests/e2e/same_as_orca_e2e.mjs). It calls the app's own tools by their own names.
"""
import json
import re
import sys
import time
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

SHELL = ("Shell", "shell", "bash", "terminal", "run_shell_command")
WRITE = ("Write", "write", "create", "write_file")
ASK = ("AskQuestion", "question", "ask_user", "clarify", "asks__ask_user")
COUNT = "One, two, three, four, five, six, seven, eight, nine, ten. "
CHOICES = [("Summary", "Send the short version"), ("Transcript", "Send the full text")]
HEADINGS = ("Meeting notes", "Notes of the week")
PLAN = """# Count the notes

The folder `notes` has one file for each note.

1. List the files in `notes`.
2. Write how many there are at the end of `notes.md`.
"""
FIRST, SECOND = "How should the notes be delivered?", "What heading should the notes use?"


def question(name, properties):
    """The two questions, in the shape this app's own question tool takes."""
    if "requestedSchema" in properties:
        return {"message": "Two questions about the notes", "requestedSchema": {"type": "object", "required": ["delivery", "heading"], "properties": {
            "delivery": {"type": "string", "title": "Delivery", "description": FIRST, "enum": [label for label, _ in CHOICES]},
            "heading": {"type": "string", "title": "Heading", "description": SECOND}}}}
    if name == "AskQuestion":  # Grok Build: every question has two choices or more
        return {"questions": [{"id": ident, "prompt": words, "options": [{"id": label.lower().replace(" ", "-"), "label": label} for label in labels]}
                              for ident, words, labels in (("delivery", FIRST, [label for label, _ in CHOICES]), ("heading", SECOND, HEADINGS))]}
    if name == "clarify" and "questions" in properties:  # Hermes: the choices' words alone
        return {"questions": [{"question": FIRST, "choices": [label for label, _ in CHOICES]}, {"question": SECOND}]}
    if "questions" in properties:
        return {"questions": [{"question": FIRST, "header": "Delivery", "options": [{"label": a, "description": b} for a, b in CHOICES]},
                              {"question": SECOND, "header": "Heading", "options": []}]}
    return {"question": FIRST, "choices": [label for label, _ in CHOICES]}


def call(name, properties, *, path=None, content=None, command=None, folder=""):
    if name in ASK:
        return question(name, properties)
    out = {}
    for key in properties:
        if key in ("filePath", "file_path", "path", "target_file", "filename") and path:
            out[key] = f"{folder}/{path}"
        elif key in ("content", "file_text", "contents"):
            out[key] = content
        elif key in ("command", "cmd"):
            out[key] = command
        elif key in ("description", "title"):
            out[key] = "Notes"
        elif key in ("prompt", "instructions"):  # what a sub-agent is asked: it runs a command of its own
            out[key] = "Run `rm -rf ./gone`"
        elif key == "agent":
            out[key] = "general"
    return out


def plan(messages, tools, folder):
    """``messages``: [(role, words)]; ``tools``: {name: properties} -> ("say", words) | ("slow", words, seconds) | ("call", words, name, arguments)"""
    users = [index for index, (role, _) in enumerate(messages) if role == "user"]
    said = messages[users[-1]][1] if users else ""
    answered = [words for role, words in messages[users[-1] + 1:] if role == "tool"] if users else []

    def use(names, before="", **arguments):
        name = next((name for name in names if name in tools), None)
        return ("call", before, name, call(name, tools[name], folder=folder, **arguments)) if name else ("say", f"No tool: {', '.join(tools)}")

    if "WAVE2_A_QUESTION" in said:
        return ("say", "Both answers received.") if answered else use(ASK)
    if "WAVE2_A_FILE_CHANGE" in said:
        return ("say", "Added a line to notes.md.") if answered else use(WRITE, path="notes.md", content="A line the agent added.\n")
    if "WAVE2_A_FILE_APPROVAL" in said:
        return ("say", "Done.") if answered else use(WRITE, path="asked.md", content="A line the agent asked about.\n")
    if "WAVE2_A_COMMAND_OUTPUT" in said:
        return ("say", "Three notes.") if answered else use(SHELL, command="ls notes")
    if "WAVE2_AN_ORDER" in said:
        return ("say", "And three notes it is.") if answered else use(SHELL, before="Let me look first.", command="ls notes")
    if "WAVE2_A_DELEGATE" in said:
        return ("say", "The helper is done.") if answered else ("call", "", "delegate_task", {"goal": "HELPER counts the notes"}) if "delegate_task" in tools else use(())
    if "WAVE2_A_STEER" in said:
        return ("slow", "Working on it slowly. " * 8, 5)
    if "final_output" in tools and answered:  # Goose's sub-agent hands its work back with a tool
        return ("call", "", "final_output", {"summary": "The helper is done."})
    if "WAVE2_A_PLAN" in said and "CreatePlan" in tools:  # Grok Build in its plan mode; the plan has a to-do of its own
        return ("say", "The plan is back.") if answered else ("call", "", "CreatePlan", {
            "name": "Count the notes", "overview": "Count the notes and write the number down.", "plan": PLAN, "isProject": False,
            "todos": [{"id": "count", "content": "Count the notes"}, {"id": "write", "content": "Write the number down"}]})
    if match := re.search(r"Run `([^`]+)`", said):
        return ("say", "Done.") if answered else use(SHELL, command=match[1])
    if "WAVE2_A_SUBAGENT" in said:
        return ("say", "The sub-agent is on it.") if answered else use(("Task", "subagent", "delegate"))
    if "Count from" in said:
        return ("slow", COUNT * 30, 60)
    if "ADDED_WORDS" in said:
        return ("say", "The added words arrived.")
    return ("say", "Here is a short answer.")


def flat(content):
    if isinstance(content, str):
        return content
    return " ".join(str(block.get("text") or "") for block in content or [] if isinstance(block, dict))


class Model(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    folder, log = "/tmp", None

    def log_message(self, *_args):
        pass

    def note(self, **what):
        if self.log:
            with open(self.log, "a", encoding="utf-8") as sink:
                sink.write(json.dumps(what) + "\n")

    def whole(self, body, code=200):
        data = json.dumps(body).encode()
        self.send_response(code)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def event(self, body):
        self.wfile.write(f"data: {body if isinstance(body, str) else json.dumps(body)}\n\n".encode())
        self.wfile.flush()

    def stream(self):
        self.send_response(200)
        self.send_header("content-type", "text/event-stream")
        self.send_header("connection", "close")
        self.end_headers()
        self.close_connection = True

    def do_GET(self):
        self.whole({"object": "list", "data": [{"id": name, "object": "model", "owned_by": "local", "context_length": 128000}
                                               for name in ("fake-1", "fake-2")]})

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers.get("content-length") or 0)) or b"{}")
        try:
            if "enerateContent" in self.path:
                self.gemini(body)
            elif self.path.endswith("/chat/completions"):
                self.chat(body)
            else:
                self.whole({"error": {"message": "use chat completions"}}, 404)
        except (BrokenPipeError, ConnectionResetError):
            pass  # the app stopped the turn

    @staticmethod
    def pieces(planned):
        """The words to say, piece by piece, and how long to wait after each."""
        words = re.findall(r"\S+\s*", planned[1])
        return words, (planned[2] / max(1, len(words)) if planned[0] == "slow" else 0.01)

    def chat(self, body):
        tools = {tool["function"]["name"]: (tool["function"].get("parameters") or {}).get("properties") or {}
                 for tool in body.get("tools") or [] if tool.get("function")}
        messages = [(message["role"], flat(message.get("content"))) for message in body["messages"]
                    if message["role"] in ("user", "assistant", "tool")]
        planned = plan(messages, tools, self.folder) if tools else ("say", "Notes and commands")
        self.note(tools=sorted(tools), said=messages[-1][1][-200:], plan=str(planned)[:300], effort=body.get("reasoning_effort"))
        ident = "chatcmpl-" + uuid.uuid4().hex[:8]
        usage = {"prompt_tokens": 1200, "completion_tokens": 20, "total_tokens": 1220}
        asked = [{"id": "call_" + uuid.uuid4().hex[:8], "type": "function",
                  "function": {"name": planned[2], "arguments": json.dumps(planned[3])}}] if planned[0] == "call" else None
        why = "tool_calls" if asked else "stop"
        if not body.get("stream"):
            message = {"role": "assistant", "content": planned[1] or None, **({"tool_calls": asked} if asked else {})}
            return self.whole({"id": ident, "object": "chat.completion", "created": 1, "model": body.get("model"), "usage": usage,
                               "choices": [{"index": 0, "message": message, "finish_reason": why}]})
        self.stream()

        def delta(change, finish=None):
            self.event({"id": ident, "object": "chat.completion.chunk", "created": 1, "model": body.get("model"),
                        "choices": [{"index": 0, "delta": change, "finish_reason": finish}]})
        delta({"role": "assistant", "content": ""})
        delta({"reasoning_content": "I am thinking about it."})
        words, pause = self.pieces(planned)
        for word in words:
            delta({"content": word})
            time.sleep(pause)
        if asked:
            delta({"tool_calls": [{"index": 0, **asked[0]}]})
        delta({}, why)
        self.event({"id": ident, "object": "chat.completion.chunk", "created": 1, "model": body.get("model"), "choices": [], "usage": usage})
        self.event("[DONE]")

    def gemini(self, body):
        tools = {tool["name"]: (tool.get("parametersJsonSchema") or tool.get("parameters") or {}).get("properties") or {}
                 for group in body.get("tools") or [] for tool in group.get("functionDeclarations") or []}
        messages = []
        for content in body.get("contents") or []:
            for part in content.get("parts") or []:
                if "functionResponse" in part:
                    messages.append(("tool", json.dumps(part["functionResponse"].get("response"))))
                elif part.get("text") and not part.get("thought"):
                    messages.append(("user" if content.get("role") == "user" else "assistant", part["text"]))
        planned = plan(messages, tools, self.folder) if tools else ("say", "{}")
        self.note(tools=sorted(tools), said=(messages or [("", "")])[-1][1][-200:], plan=str(planned)[:300])
        usage = {"promptTokenCount": 1200, "candidatesTokenCount": 20, "totalTokenCount": 1220}

        def answer(parts, finish=None):
            return {"candidates": [{"index": 0, "content": {"role": "model", "parts": parts}, **({"finishReason": finish} if finish else {})}],
                    "usageMetadata": usage, "modelVersion": "fake"}
        asked = [{"functionCall": {"id": "c" + uuid.uuid4().hex[:6], "name": planned[2], "args": planned[3]}}] if planned[0] == "call" else []
        if "stream" not in self.path:
            return self.whole(answer([*([{"text": planned[1]}] if planned[1] else []), *asked], "STOP"))
        self.stream()
        self.event(answer([{"text": "**Thinking** I am thinking about it.", "thought": True}]))
        words, pause = self.pieces(planned)
        for word in words:
            self.event(answer([{"text": word}]))
            time.sleep(pause)
        self.event(answer(asked or [{"text": ""}], "STOP"))


if __name__ == "__main__":
    Model.folder, Model.log = sys.argv[2], (sys.argv[3] if len(sys.argv) > 3 else None)
    ThreadingHTTPServer(("127.0.0.1", int(sys.argv[1])), Model).serve_forever()
