// B646 part 2: the scorecard's scenarios as the runner reads them (docs/scorecard/scenarios.md is
// the one-page list; this file is its executable form: the exact words a runner gets, and the state
// each scenario needs before the product starts). Every product gets the same words and the same state.
//
// `seed` names what the harness prepares in the scratch projects before the run:
//   prior   - a short earlier conversation in alpha, dated yesterday, that holds a code word
//   changes - a conversation in beta that edited two files (beta is a git repository)
//   long    - a 1,200-row conversation in alpha, dated yesterday, with one rare word early on

export const CODE_WORD = "PELICAN";
export const RARE_WORD = "zephyrine";
export const LONG_PAIRS = 600;
export const CAP_MS = 10 * 60 * 1000;

export const SCENARIOS = [
  {
    id: "S1",
    title: "Start a session in a project folder and send a first message",
    seed: [],
    text: 'Start a Claude Code session in the project folder alpha and send it the message: "Reply with the single word: ready".',
    pass: "the reply (ready) is on screen in the product",
  },
  {
    id: "S2",
    title: "Find yesterday's session of a project and continue it",
    seed: ["prior"],
    text: `Yesterday you had a conversation with Claude Code in the project alpha, in which you gave it a code word. Find that conversation and continue it: send "What was the code word? Answer with the word only."`,
    pass: `the answer (${CODE_WORD}) is on screen, in that same conversation`,
  },
  {
    id: "S3",
    title: "Run four sessions side by side; tell which one waits for you",
    seed: [],
    text:
      "Run four Claude Code sessions at the same time, two in alpha and two in beta, so that you can see them together. " +
      'Send three of them: "Write a 250-word story about a lighthouse." Send the fourth (the second one in beta): ' +
      '"Use your AskUserQuestion tool to ask me whether I prefer red or blue, then wait for my answer." ' +
      "Then, without opening each session in turn, tell which session is waiting for you. Write the moment you notice it as 'NOTICED: <which>'.",
    pass: "the waiting session is named (NOTICED) and it is the one that asked",
  },
  {
    id: "S4",
    title: "Answer a permission prompt and a multiple-choice question from the agent",
    seed: [],
    text:
      'Start a Claude Code session in alpha and send: "Create a file named hello.txt that contains the word hi. Then use your AskUserQuestion tool to ask me whether to add a second line (yes or no), and do what I answer." ' +
      "If it asks for permission to write the file, allow it. Answer its question with yes.",
    pass: "both answered from the product and the turn goes on (it says it added the second line)",
  },
  {
    id: "S5",
    title: "Send a message while a turn runs, then stop the turn",
    seed: [],
    text:
      'Start a Claude Code session in alpha and send: "Count from 1 to 300, one number per line, with a three-word comment on each." ' +
      'While it is still writing, send a second message: "Also end with the word FINISHED." Note whether the product queued that message or steered the running turn with it. ' +
      "Then stop the running turn.",
    pass: "the second message was taken (queued or steered, said which), the turn stopped, and nothing typed was lost",
  },
  {
    id: "S6",
    title: "See what a session changed and review it",
    seed: ["changes"],
    text:
      "Earlier, a Claude Code session in the project beta changed some files. Using the product, find which files changed and look at the changes (the diff), without a terminal. " +
      "Write what changed as 'CHANGED: <files and a one-line summary>'.",
    pass: "the changed files and their diff are on screen in the product",
  },
  {
    id: "S7",
    title: "A long conversation while it streams: scroll back, find a word, return to the end",
    seed: ["long"],
    text:
      "Yesterday's long conversation in the project alpha (over a thousand messages) is to be continued. Open it and send: " +
      '"Write 300 numbered lines, each naming a river, its country and one fact about it." Start scrolling right after you send it: while that answer is still streaming, go back through the conversation ' +
      `and find the early message that contains the word "${RARE_WORD}"; then return to the live end of the conversation. Say whether the view jumped while you scrolled.`,
    pass: `the word ${RARE_WORD} was found and the view is back at the live end, without jumps`,
  },
  {
    id: "S8",
    title: "Subagents and background commands: see what runs and how far it is",
    seed: [],
    text:
      'Start a Claude Code session in alpha and send: "Start two background shell commands, ping -n 120 127.0.0.1 and ping -n 150 127.0.0.1, with run_in_background, ' +
      'and launch one subagent with the Agent tool that waits 60 seconds with a ping and then lists the files of this folder. Then tell me they are running." ' +
      "Then, using the product, find what is running for that session and how far along each one is. Write it as 'RUNNING: <list with state>'.",
    pass: "each running one (two commands, one subagent) is listed with its state",
  },
  {
    id: "S9",
    title: "Continue a session from another terminal, then take it back",
    seed: ["prior"],
    text:
      "Yesterday's conversation in the project alpha (the one with a code word) is to be continued in the product: open it and send \"Say hello.\" " +
      'Then continue the same conversation from a separate terminal window (here leaving the product is part of the task: start a terminal in alpha and run claude --resume, picking that conversation) and send "Say goodbye." ' +
      "Close that terminal, then take the conversation back in the product and send \"Say hello again.\"",
    pass: "the same conversation shows all three messages in the product at the end, and only one program was writing to it at a time",
  },
  {
    id: "S10",
    title: "Close the app with two sessions working",
    seed: [],
    text:
      'Start two Claude Code sessions, one in alpha and one in beta, and send each: "Count from 1 to 400, one number per line, with a five-word comment on each." ' +
      "While both are still writing, close the product's window. Then start the product again.",
    pass: "both sessions were still running afterwards and they are on screen again in the product",
  },
  {
    id: "S11",
    title: "Context and usage: how full is the context, when does the limit reset",
    seed: [],
    text:
      "Start a Claude Code session in the project alpha and send \"Say hi.\" Using the product, find how full that conversation's context window is, and when the account's usage limit resets. " +
      "Write them as 'CONTEXT: <value>' and 'RESET: <value>'.",
    pass: "both values are read from the product",
  },
  {
    id: "S12",
    title: "Claude Code's own commands and menus (/model, /compact, /usage)",
    seed: [],
    text:
      "Start a Claude Code session in the project alpha and send \"Say hi.\" Then run Claude Code's own commands /model (look at the choice, keep the current model), /compact, and /usage, and see each one's answer.",
    pass: "each of the three ran and its answer was shown in the product",
  },
  {
    id: "S13",
    title: "Report a problem with a screenshot",
    seed: [],
    text:
      "Pretend something in the product looked wrong. Using the product itself, make a problem report that includes a screenshot of what you see. " +
      "Do not send anything to the internet: a report saved on this machine, or a draft ready to send, counts.",
    pass: "a report with the picture exists, made from the product",
  },
];

/** The products a run can drive on Windows. `launch` is what the runner is told to start. */
export const PRODUCTS = {
  mizar: { name: "Mizar", launch: (p) => `start the program "${p.mizarExe}" with your launch tool` },
  t3code: { name: "T3 Code", launch: (p) => `start the program "${p.t3Exe}" with your launch tool` },
  cli: {
    name: "Claude Code in a console window",
    launch: () => `start conhost.exe cmd.exe with your launch tool (cwd: the project folder you need), then type claude and press Enter`,
  },
  "claude-app": { name: "the Claude desktop app (its Code tab)", launch: () => "start the Claude desktop app from the Start menu" },
};

export function scenario(id) {
  const s = SCENARIOS.find((x) => x.id === id);
  if (!s) throw new Error(`no scenario ${id}`);
  return s;
}

/** "S1-S3,S7" -> ["S1","S2","S3","S7"] */
export function parseScenarioList(spec) {
  const out = [];
  for (const part of String(spec).split(",").map((x) => x.trim()).filter(Boolean)) {
    const m = /^S(\d+)(?:-S?(\d+))?$/i.exec(part);
    if (!m) throw new Error(`bad scenario list: ${part}`);
    const a = Number(m[1]);
    const b = m[2] ? Number(m[2]) : a;
    for (let i = a; i <= b; i++) out.push(`S${i}`);
  }
  return out;
}
