"""B626: Claude Code's status line command while a scenario is recorded - appends the JSON it is given
(with the wall time; record.py re-stamps it on the scenario's clock) and prints a short line."""
import json, sys, time

data = sys.stdin.read()
try:
    j = json.loads(data)
except Exception:
    j = {"raw": data}
with open(sys.argv[1], "a", encoding="utf-8") as f:
    f.write(json.dumps({"wall": int(time.time() * 1000), "j": j}) + "\n")
print("recording")
