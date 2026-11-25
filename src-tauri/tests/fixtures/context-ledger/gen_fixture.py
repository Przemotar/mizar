"""Synthesize the T1838 context-ledger fixture: a small, real-shaped Claude Code transcript with no
private content. Per-request usage is built so that every delta = round(new item chars / 2.5)
+ previous request's output_tokens + image tokens, i.e. the true chars/token of this file is 2.5.
Regenerate: python gen_fixture.py > session.jsonl  (the per-request figures print to stderr)"""
import base64, json, struct, sys

RATIO = 2.5
CWD = "/work/demo"
SID = "00000000-aaaa-4bbb-8ccc-000000000001"
out = []
n = [0]
ts_ms = [1_758_790_000_000]


def ts():
    ts_ms[0] += 1000
    import datetime
    return datetime.datetime.fromtimestamp(ts_ms[0] / 1000, datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z")


def uid():
    n[0] += 1
    return f"u-{n[0]:04d}"


def rec(**kw):
    r = {"parentUuid": None, "isSidechain": False, "sessionId": SID, "cwd": CWD, "uuid": uid(), "timestamp": ts()}
    r.update(kw)
    out.append(r)
    return r


def jlen(x):
    return len(json.dumps(x, separators=(",", ":"), ensure_ascii=False))


def att_chars(a):
    c = a.get("content")
    if isinstance(c, str):
        return len(c)
    if isinstance(c, list) and all(isinstance(x, str) for x in c):
        return sum(len(x) for x in c)
    return jlen({k: v for k, v in a.items() if k != "type"})


pending = [0]  # chars of new items since the previous request
pending_img = [0]
prev = {"total": 0, "output": 0}


def att(a):
    rec(type="attachment", attachment=a)


def assistant(mid, blocks, output, first=False, total=None):
    if first:
        total = total
    else:
        total = prev["total"] + round(pending[0] / RATIO) + prev["output"] + pending_img[0]
    usage = {"input_tokens": 2, "cache_creation_input_tokens": total - 2 - prev["total"] if prev["total"] else total - 2,
             "cache_read_input_tokens": prev["total"], "output_tokens": output,
             "cache_creation": {"ephemeral_1h_input_tokens": 0, "ephemeral_5m_input_tokens": 0}}
    for b in blocks:  # one record per content block, usage repeated (Claude Code's real shape)
        rec(type="assistant", requestId="req_" + mid, message={"id": mid, "type": "message", "role": "assistant",
            "model": "claude-test", "content": [b], "usage": usage})
    print(f"{mid}: total={total} delta={total - prev['total']} new_chars={pending[0]} prev_out={prev['output']} img={pending_img[0]}", file=sys.stderr)
    prev["total"], prev["output"] = total, output
    pending[0] = 0
    pending_img[0] = 0


def add(c):
    pending[0] += c


# --- startup block -------------------------------------------------------------------------
instr = {"type": "instructions", "files": [
    {"path": f"{CWD}/CLAUDE.md", "type": "Project", "content": "Project rules. " * 80},
    {"path": "/home/user/.claude/CLAUDE.md", "type": "User", "content": "User rules. " * 50}]}
att(instr)
att({"type": "skill_listing", "content": "- release: cut a release\n" * 36, "skillCount": 36})
att({"type": "hook_additional_context", "hookName": "SessionStart", "hookEvent": "SessionStart", "content": ["Session started. " * 18]})
att({"type": "hook_success", "hookName": "SessionStart", "content": "Session started. " * 18})
tools = [
    {"name": "Read", "description": "Reads a file. " * 30, "input_schema": {"type": "object", "properties": {"file_path": {"type": "string"}}}},
    {"name": "Bash", "description": "Runs a command. " * 60, "input_schema": {"type": "object", "properties": {"command": {"type": "string"}}}},
]
att({"type": "prompt_snapshot", "systemPrompt": ["You are a coding agent in a desktop launcher.", "Be brief."], "tools": tools})
rec(type="user", message={"role": "user", "content": "Please check the build config and run the tests"})
assistant("msg_A", [{"type": "thinking", "thinking": "Let me look at the config first. " * 6, "signature": "x"},
                    {"type": "tool_use", "id": "toolu_read1", "name": "Read", "input": {"file_path": f"{CWD}/src/config.ts"}}],
          150, first=True, total=6000)

# --- request 1: the Read result + a per-request reminder ------------------------------------
rec(type="user", message={"role": "user", "content": [{"type": "tool_result", "tool_use_id": "toolu_read1", "content": "export const x = 1;\n" * 100}]})
add(len("export const x = 1;\n" * 100))
r = {"type": "total_tokens_reminder", "usedTokens": 6000, "maxTokens": 1000000}
att(r); add(att_chars(r))
assistant("msg_B", [{"type": "text", "text": "The config is fine; running the tests now."},
                    {"type": "tool_use", "id": "toolu_bash1", "name": "Bash", "input": {"command": "pnpm test", "description": "Run the test suite"}}], 80)

# --- request 2: a big Bash result = the jump ------------------------------------------------
big = "PASS src/a.test.ts\n" * 1000
rec(type="user", message={"role": "user", "content": [{"type": "tool_result", "tool_use_id": "toolu_bash1", "content": [{"type": "text", "text": big}]}]})
add(len(big))
assistant("msg_C", [{"type": "text", "text": "All tests pass."}], 20)
rec(type="system", subtype="turn_duration", durationMs=4000)

# --- turn 2: a skill load --------------------------------------------------------------------
p2 = "Now load the release skill please"
rec(type="user", message={"role": "user", "content": [{"type": "text", "text": p2}]})
add(len(p2))
h = {"type": "hook_additional_context", "hookName": "UserPromptSubmit", "hookEvent": "UserPromptSubmit", "content": ["Remember the style guide. " * 8]}
att(h); add(att_chars(h))
assistant("msg_D", [{"type": "tool_use", "id": "toolu_skill1", "name": "Skill", "input": {"skill": "release"}}], 40)
ack = "Launching skill: release"
rec(type="user", message={"role": "user", "content": [{"type": "tool_result", "tool_use_id": "toolu_skill1", "content": ack}]})
add(len(ack))
body = f"Base directory for this skill: {CWD}/.claude/skills/release\n\n" + "Step: bump the version. " * 120
rec(type="user", isMeta=True, message={"role": "user", "content": [{"type": "text", "text": body}]})
add(len(body))

# --- turn 3 typed mid-turn (queued), an Agent dispatch and a screenshot read ------------------
q = "also check the changelog"
att({"type": "queued_command", "prompt": q, "humanTurn": True}); add(len(q))
assistant("msg_E", [{"type": "thinking", "thinking": "Dispatch a reviewer. " * 10, "signature": "y"},
                    {"type": "tool_use", "id": "toolu_agent1", "name": "Agent", "input": {"description": "Review changelog", "prompt": "Review the changelog carefully. " * 50}},
                    {"type": "tool_use", "id": "toolu_read2", "name": "Read", "input": {"file_path": f"{CWD}/shot.png"}}], 700)
launched = "Async agent launched successfully. agentId: a1"
rec(type="user", message={"role": "user", "content": [{"type": "tool_result", "tool_use_id": "toolu_agent1", "content": launched}]})
add(len(launched))
png = b"\x89PNG\r\n\x1a\n" + struct.pack(">I", 13) + b"IHDR" + struct.pack(">II", 1500, 750) + b"\x08\x06\x00\x00\x00"
rec(type="user", message={"role": "user", "content": [{"type": "tool_result", "tool_use_id": "toolu_read2", "content": [
    {"type": "image", "source": {"type": "base64", "media_type": "image/png", "data": base64.b64encode(png).decode()}}]}]})
pending_img[0] += 1500 * 750 // 750
note = "<task-notification><summary>Agent \"Review changelog\" completed</summary>" + "Finding: the changelog is fine. " * 40 + "</task-notification>"
rec(type="user", message={"role": "user", "content": note})
add(len(note))
assistant("msg_F", [{"type": "text", "text": "Done: config ok, tests pass, changelog reviewed."}], 30)

sys.stdout.reconfigure(encoding="utf-8", newline="\n")
for r in out:
    print(json.dumps(r, ensure_ascii=False, separators=(",", ":")))
