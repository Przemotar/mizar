"""B626: record a scenario from a real Claude Code session (provenance `captured`).

A plain `claude` in a ConPTY (pywinpty on Windows, a pty elsewhere), its status line pointed at a tap
that appends each JSON it gets, its transcript followed - every PTY chunk, transcript line, status-line
JSON and send stamped on ONE clock (ms from the start). Paths, the user name and the machine's folders
are replaced by mock ones; only the record types the pane reads are kept (no request copies, no
account rows). Checks are added after recording (`--check` lines, JSON), then
`SCENARIOS_WRITE=1 cargo test --lib b626_scenarios` fills in what the PTY tail sends.

Usage: python scripts/scenarios/record.py --cwd <trusted scratch folder> --name <scenario> --for B604 \
         --turn "Reply with exactly: first answer" --turn "..." [--cols 100 --rows 30] --out src/lib/scenarios
"""
import argparse, base64, json, os, re, shutil, sys, threading, time

ap = argparse.ArgumentParser()
ap.add_argument("--cwd", required=True)
ap.add_argument("--name", required=True)
ap.add_argument("--for", dest="for_", action="append", default=[])
ap.add_argument("--turn", action="append", required=True)
ap.add_argument("--cols", type=int, default=100)
ap.add_argument("--rows", type=int, default=30)
ap.add_argument("--model", default="haiku")
ap.add_argument("--turn-wait", type=float, default=25)
ap.add_argument("--out", required=True)
args = ap.parse_args()

if os.name == "nt":
    from winpty import PtyProcess
else:
    sys.exit("record.py: the Mac / Linux pty path is not written yet (the ConPTY one is)")

t0 = time.time()
now = lambda: int((time.time() - t0) * 1000)
cwd = os.path.abspath(args.cwd)
home = os.path.expanduser("~")
user = os.path.basename(home)

def scrub(s):
    """Mock names: the folder, the home, the user name (both slash styles, JSON-escaped too)."""
    for real, mock in ((cwd, "/mock/alpha"), (home, "/mock/home")):
        for form in (real, real.replace("\\", "/"), real.replace("\\", "\\\\")):
            s = s.replace(form, mock)
    return re.sub(re.escape(user), "alpha", s, flags=re.I)

events = []
lock = threading.Lock()
def add(ev):
    with lock:
        events.append(ev)

tap = os.path.join(os.path.abspath(args.out), f".{args.name}.statusline.jsonl")
tapper = os.path.join(os.path.dirname(os.path.abspath(__file__)), "statusline_tap.py")
settings = {"statusLine": {"type": "command", "command": f'"{sys.executable}" "{tapper}" "{tap}"'}}
env = {k: v for k, v in os.environ.items() if not (k.startswith("CLAUDE_CODE_") or k.startswith("CLAUDECODE") or k.startswith("CLAUDE_BG"))}
proc = PtyProcess.spawn([shutil.which("claude"), "--model", args.model, "--settings", json.dumps(settings)], cwd=cwd, env=env, dimensions=(args.rows, args.cols))
stop = threading.Event()
screen = []

def read_pty():
    while not stop.is_set():
        try:
            d = proc.read(65536)
        except Exception:
            break
        if d:
            screen.append(d)
            add({"t": now(), "pty": base64.b64encode(scrub(d).encode("utf-8", "surrogatepass")).decode()})

KEEP = {"user", "assistant", "system", "result", "queue-operation", "permission-mode"}
def follow(path_getter, kind):
    pos = 0
    while not stop.is_set():
        path = path_getter()
        if path and os.path.exists(path):
            with open(path, encoding="utf-8") as f:
                f.seek(pos)
                data = f.read()
                pos = f.tell()
            for line in data.splitlines():
                try:
                    rec = json.loads(line)
                except Exception:
                    continue
                if kind == "transcript":
                    if rec.get("type") not in KEEP:
                        continue
                    # his hooks (their commands carry his folders, names and tokens) become mock ones
                    for i, h in enumerate(rec.get("hookInfos") or []):
                        if isinstance(h, dict) and "command" in h:
                            h["command"] = f"mock-hook-{i + 1}"
                    add({"t": now(), "transcript": json.loads(scrub(json.dumps(rec)))})
                else:
                    add({"t": now(), "statusline": json.loads(scrub(json.dumps(rec.get("j", rec))))})
        time.sleep(0.02)

slug = re.sub(r"[^A-Za-z0-9]", "-", cwd)
proj = os.path.join(home, ".claude", "projects", slug)
before = set(os.listdir(proj)) if os.path.isdir(proj) else set()
def transcript_path():
    if not os.path.isdir(proj):
        return None
    new = [f for f in os.listdir(proj) if f.endswith(".jsonl") and f not in before]
    return os.path.join(proj, new[0]) if new else None

for target in (read_pty, lambda: follow(transcript_path, "transcript"), lambda: follow(lambda: tap, "statusline")):
    threading.Thread(target=target, daemon=True).start()

time.sleep(10)
if "trust" in "".join(screen).lower():
    proc.write("\r"); time.sleep(4)
for text in args.turn:
    add({"t": now(), "send": text})
    proc.write(text); time.sleep(0.4); proc.write("\r")
    time.sleep(args.turn_wait)
stop.set()
try:
    proc.write("\x03\x03"); time.sleep(1); proc.terminate(force=True)
except Exception:
    pass
if os.path.exists(tap):
    os.remove(tap)

header = {"scenario": args.name, "for": args.for_, "provenance": {"cc": os.popen("claude --version").read().split()[0], "kind": "captured", "source": f"scripts/scenarios/record.py, {time.strftime('%Y-%m-%d')}", "note": "a plain claude in a ConPTY"}, "cols": args.cols, "rows": args.rows}
events.sort(key=lambda e: e["t"])
out = os.path.join(args.out, f"{args.name}.scenario.jsonl")
with open(out, "w", encoding="utf-8") as f:
    for line in [header] + events:
        f.write(json.dumps(line, ensure_ascii=False) + "\n")
print(out, len(events), "events")
