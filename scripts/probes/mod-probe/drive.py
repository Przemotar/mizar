"""B618 (measurement only): drive one Claude Code session the way a Mizar pane runs it and record
three witnesses of the same moments: the mod's log, the raw screen and the transcript.

The session starts in Claude Code's background with Mizar's argv shape (`--settings` carrying
`worktree.bgIsolation: none`, `--bg`), optionally with `--plugin-dir <the probe mod>`, and the
screen is a ConPTY running `claude attach <id>`, as a pane does. Every PTY chunk is stamped with the
wall clock (ms since the epoch, the clock the mod stamps with) and kept as {"t", "b64"} lines, so
`analyze.mjs` can replay it through the same terminal emulator and screen readers Mizar uses.

Usage:
  python scripts/probes/mod-probe/drive.py --cwd <trusted scratch folder> --out <dir> [--no-mod]

Script: start -> ready; prompt 1 (a shell command that asks for permission) -> Enter on the
permission menu -> turn end; /cost; prompt 2 (a long answer) interrupted with Esc after 4 s; stop.
"""
import argparse
import base64
import json
import os
import re
import subprocess
import sys
import threading
import time
import shutil

if os.name == "nt":
    from winpty import PtyProcess  # pywinpty: a ConPTY, as Mizar's panes on Windows
else:
    # The Mac (and Linux): a plain pty from the standard library, the same calls as pywinpty's.
    # Written on the PC; first run in the Mac session (B618's Mac half).
    import codecs
    import fcntl
    import pty
    import signal
    import struct
    import termios

    class PtyProcess:
        def __init__(self, pid, fd):
            self.pid, self.fd = pid, fd
            self.decoder = codecs.getincrementaldecoder("utf-8")(errors="replace")

        @classmethod
        def spawn(cls, argv, cwd=None, env=None, dimensions=(24, 80)):
            pid, fd = pty.fork()
            if pid == 0:
                if cwd:
                    os.chdir(cwd)
                os.execvpe(argv[0], argv, env or os.environ)
            fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", dimensions[0], dimensions[1], 0, 0))
            return cls(pid, fd)

        def read(self, size):
            try:
                data = os.read(self.fd, size)
            except OSError:
                raise EOFError
            if not data:
                raise EOFError
            return self.decoder.decode(data)

        def write(self, text):
            os.write(self.fd, text.encode("utf-8"))

        def terminate(self, force=False):
            os.kill(self.pid, signal.SIGKILL if force else signal.SIGTERM)

HERE = os.path.dirname(os.path.abspath(__file__))
PLUGIN = os.path.join(HERE, "plugin").replace("\\", "/")
ANSI = re.compile(r"\x1b\[[0-9;?<>=!]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]")

ap = argparse.ArgumentParser()
ap.add_argument("--cwd", required=True)
ap.add_argument("--out", required=True)
ap.add_argument("--no-mod", action="store_true")
ap.add_argument("--cols", type=int, default=120)
ap.add_argument("--rows", type=int, default=40)
ap.add_argument("--model", default="haiku")
ap.add_argument("--permission-mode", default="default")
args = ap.parse_args()
os.makedirs(args.out, exist_ok=True)
label = ("nomod" if args.no_mod else "mod") + "-" + args.permission_mode


def now():
    return int(time.time() * 1000)


marks = []


def mark(what, **kw):
    marks.append({"t": now(), "mark": what, **kw})
    print(f"[{label}] {what} {kw if kw else ''}", flush=True)


# 1. the background start, Mizar's argv shape
CLAUDE = shutil.which("claude")
argv = [CLAUDE, "--model", args.model, "--permission-mode", args.permission_mode, "--settings", json.dumps({"worktree": {"bgIsolation": "none"}})]
if not args.no_mod:
    argv += ["--plugin-dir", PLUGIN]
argv += ["--bg"]
env = dict(os.environ, CLAUDE_BG_ISOLATION="none")
t_bg = now()
mark("bg.start")
res = subprocess.run(argv, cwd=args.cwd, env=env, capture_output=True, text=True, encoding="utf-8")
m = re.search(r"claude attach ([0-9a-f]{8})", res.stdout)
if not m:
    print(res.stdout, res.stderr, file=sys.stderr)
    sys.exit("no background id")
short = m.group(1)
mark("bg.returned", short=short, ms=now() - t_bg)
state_path = os.path.join(os.path.expanduser("~"), ".claude", "jobs", short, "state.json")
session_id = None
for _ in range(100):
    try:
        session_id = json.load(open(state_path, encoding="utf-8")).get("sessionId")
    except Exception:
        pass
    if session_id:
        break
    time.sleep(0.1)
mark("session.id", id=session_id)

# 2. the transcript witness: new lines with their stamp
slug = re.sub(r"[^A-Za-z0-9]", "-", os.path.abspath(args.cwd))
transcript = os.path.join(os.path.expanduser("~"), ".claude", "projects", slug, f"{session_id}.jsonl")
tx = []
stop_all = threading.Event()


def follow_transcript():
    pos = 0
    rest = ""
    while not stop_all.is_set():
        try:
            with open(transcript, encoding="utf-8") as f:
                f.seek(pos)
                data = f.read()
                pos = f.tell()
        except FileNotFoundError:
            data = ""
        if data:
            t = now()
            rest += data
            *full, rest = rest.split("\n")
            for line in full:
                try:
                    j = json.loads(line)
                except Exception:
                    continue
                msg = j.get("message") or {}
                content = msg.get("content")
                kinds = [c.get("type") for c in content] if isinstance(content, list) else ["text"]
                tx.append({"t": t, "type": j.get("type"), "subtype": j.get("subtype"), "stop": msg.get("stop_reason"), "kinds": kinds})
        time.sleep(0.02)


threading.Thread(target=follow_transcript, daemon=True).start()

# 3. the screen witness: claude attach in a ConPTY of a pane's size
chunks = []
recent = []
proc = PtyProcess.spawn([CLAUDE, "attach", short], cwd=args.cwd, env=env, dimensions=(args.rows, args.cols))
t_attach = now()
mark("attach.spawned")


def read_screen():
    while not stop_all.is_set():
        try:
            data = proc.read(65536)
        except EOFError:
            break
        except Exception:
            break
        if data:
            t = now()
            chunks.append({"t": t, "b64": base64.b64encode(data.encode("utf-8", "surrogatepass")).decode()})
            recent.append((t, ANSI.sub("", data)))


threading.Thread(target=read_screen, daemon=True).start()


def tail_text(since):
    return "".join(s for t, s in recent if t >= since)


def wait_for(pred, timeout, step=0.05):
    end = time.time() + timeout
    while time.time() < end:
        if pred():
            return True
        time.sleep(step)
    return False


def quiet_for(ms, timeout):
    def pred():
        return chunks and now() - chunks[-1]["t"] >= ms
    return wait_for(pred, timeout)


CR, ESC = chr(13), chr(27)


def send(text):
    proc.write(text)
    if text in (CR, ESC):
        time.sleep(0.6)  # let the screen answer before a quiet wait starts counting


# ready: the composer's prompt mark drawn, then the screen quiet
wait_for(lambda: "❯" in tail_text(t_attach) or ">" in tail_text(t_attach), 40)
quiet_for(1500, 30)
mark("ready", ms=now() - t_attach)

# 4. prompt 1: a shell command that writes a file, which the default mode asks about
t1 = now()
mark("prompt1.typed")
send("Run exactly this shell command with the Bash tool and nothing else: echo probe > probe.txt")
time.sleep(0.3)
send("\r")
asked = wait_for(lambda: re.search(r"Do you want|Yes, and don|1\. Yes", tail_text(t1)) is not None, 90)
mark("prompt1.asked.crude", seen=asked)
if asked:
    quiet_for(800, 10)
    t_ans = now()
    mark("prompt1.answer")
    send("\r")
quiet_for(5000, 120)
mark("prompt1.quiet")

# 5. a slash command
t2 = now()
mark("cost.typed")
send("/cost")
time.sleep(0.3)
send("\r")
quiet_for(2500, 30)
mark("cost.quiet")
send("")
quiet_for(1500, 20)
mark("cost.closed")

# 6. prompt 2, interrupted
t3 = now()
mark("prompt2.typed")
send("Write the numbers from 1 to 400 as words, one per line, no tools.")
time.sleep(0.3)
send("\r")
time.sleep(4)
mark("esc")
send("\x1b")
quiet_for(4000, 60)
mark("prompt2.quiet")

# 7. end: detach (the pane closing) and stop the background session we started
stop_all.set()
try:
    proc.terminate(force=True)
except Exception:
    pass
mark("attach.closed")
subprocess.run([CLAUDE, "stop", short], capture_output=True, text=True)
mark("bg.stopped")
time.sleep(1.5)

out = os.path.join(args.out, f"{label}-{short}")
with open(out + ".screen.jsonl", "w", encoding="utf-8") as f:
    for c in chunks:
        f.write(json.dumps(c) + "\n")
with open(out + ".marks.json", "w", encoding="utf-8") as f:
    json.dump({"label": label, "short": short, "session": session_id, "cols": args.cols, "rows": args.rows,
               "marks": marks, "transcript": tx}, f, indent=1)
print(out)
