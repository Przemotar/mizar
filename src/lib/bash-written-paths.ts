// s836 point 4 (owner decision 2a) — the files a Bash command writes, read from the COMMAND when
// Claude Code did not attach a diff.
//
// The measured half already exists (`bash-edit-diff.ts`): CC attaches `toolUseResult.bashEditDiff`
// for the commands it recognises as edits, and that payload is authoritative. It is not complete -
// the owner kept seeing files change in the terminal that the launcher's Ran row did not name. This
// module fills the gap for a SHORT list of patterns whose write target is unambiguous:
//
//   sed -i <...> FILE          in-place edit (GNU and BSD `-i ''`)
//   cmd > FILE / cmd >> FILE   redirection (also `2>`, `&>`; never `>/dev/null`)
//   tee FILE / tee -a FILE     the tee targets
//   cat > FILE <<EOF           a heredoc write (the redirection rule already covers it)
//
// NOT a write (s837 point 10): a commit's pathspec. It names what is being RECORDED, not what the
// command changes - counting it headlined a turn that touched two files as "Edited 17 files".
//
// Decision 2a, verbatim: do NOT guess from python / node scripts. A path passed to an interpreter
// is an argument, not a write target, and a wrong "edited" claim is worse than a missing one -
// the operator uses this row to decide what to review.

/** Discard `/dev/null`, `/dev/stdout` and friends: writing there changes no file. */
function isDevNull(path: string): boolean {
  return /^\/dev\//.test(path);
}

/** Strip surrounding quotes and the shell punctuation the tokenizer may carry along.
 *
 *  s837 point 5: `(… >> logs/checks-$SID.txt)` ended one redirect target with the subshell's
 *  own `)`, and the row printed a file name that does not exist. A redirect target ends at `)`,
 *  `;`, `&` or whitespace. */
function cleanToken(tok: string): string {
  return tok
    .replace(/^['"]|['"]$/g, "")
    .replace(/^[(]+/, "")
    .replace(/[);&|]+$/, "");
}

/** Does this token look like a file we can name? Not a flag, not a shell operator, and not a path
 *  the shell would still have to expand.
 *
 *  s837 point 5: `logs/checks-$SID.txt` is not a fact. The launcher does not know what `$SID`
 *  held, so naming that file claims something it never measured - and the operator uses this row to
 *  decide what to review. An unexpanded path is dropped rather than printed with the variable in
 *  it. (`$` anywhere, `${…}`, `$(…)` and backtick substitution all fall under the same rule.) */
function isPathToken(tok: string): boolean {
  if (!tok || tok.startsWith("-")) return false;
  if (/^[<>|&;()$]/.test(tok)) return false;
  if (/[$`]/.test(tok)) return false;
  if (isDevNull(tok)) return false;
  return true;
}

/**
 * Split a command line into tokens, keeping redirection operators as their own tokens and
 * respecting quotes. Deliberately small: this is a recogniser for a handful of shapes, not a shell.
 */
function tokenize(line: string): string[] {
  const out: string[] = [];
  // s837 point 5: `(` and `)` are their own tokens, so a subshell's closing paren never ends up
  // glued to the redirect target inside it.
  const re = /"[^"]*"|'[^']*'|\d?>>|\d?>|&>|<<-?|<|[()]|[^\s()]+/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(line)) !== null) out.push(m[0]);
  return out;
}

/** The lines of a command, split on newlines and on `&&` / `||` / `|` / `;` boundaries, so each
 *  piece has its own head command (`echo x | tee f` is two pieces, and `tee` heads the second).
 *
 *  s837 point 27: the split used to run over the RAW text, so a `;` or `|` inside a quoted `sed`
 *  script cut the command in the middle of the quotes. The fragment that followed began with the
 *  rest of the expression, its quotes no longer balanced, and every word in it was read as a file:
 *  the owner's screen carried eight "Wrote …" rows (`Wrote follow-up`, `Wrote TODAY`, …) for one
 *  `sed -i`. A separator inside quotes is text, not a boundary.
 *
 *  B582: a heredoc BODY is text, not commands. `cat > README.md <<'EOF'` whose body has a line
 *  `> Note: x` named a file `Note:`, and a commit message written through `$(cat <<'EOF' … EOF)`
 *  containing `a > b` named a file `b`. The lines after a `<<DELIM` operator, up to the line that
 *  is DELIM, are skipped. Likewise `(( n > 5 ))` (arithmetic) and `[[ a > b ]]` (a string test)
 *  hold a `>` that is a comparison, never a redirect: their contents are dropped.
 *
 *  B582 review: a `#` comment ends its line (its apostrophe in `# don't` opened a quote that ate the
 *  rest); inside double quotes `<<` is a heredoc only within `$(…)` (`echo "use <<EOF"` is text); a
 *  heredoc whose delimiter line never comes skips nothing; and a quote still open at the end falls
 *  back to quotes that end with their line, as before. */
function commandLines(command: string, carryQuotes = true): string[] {
  const out: string[] = [];
  const lines = command.split(/\r?\n/);
  // The delimiters of the heredocs opened on the current line, in order; their bodies follow it.
  let pending: string[] = [];
  // A quote left open at the end of a line goes on into the next one (a multi-line commit
  // message is one argument), so the quote state and the piece carry across lines.
  let piece = "";
  let quote: '"' | "'" | null = null;
  // Open `$(` inside the current double quote: only there is a `<<` a heredoc.
  let subst = 0;
  for (let li = 0; li < lines.length; li++) {
    const line = lines[li]!;
    if (!carryQuotes && quote) {
      out.push(piece);
      piece = "";
      quote = null;
      subst = 0;
    }
    if (li > 0 && quote) piece += "\n";
    for (let i = 0; i < line.length; i++) {
      const ch = line[i]!;
      const two = line.slice(i, i + 2);
      // A comment: a `#` that starts a word, outside quotes, ends the line.
      if (!quote && ch === "#" && (i === 0 || /[\s;|&()]/.test(line[i - 1]!))) break;
      // A heredoc operator (`<<EOF`, `<<-EOF`, `<<'EOF'`, `<<"EOF"`), not a `<<<` here-string.
      // Inside double quotes only within `$(…)`: `"$(cat <<'EOF'` is how a commit message is written.
      if ((!quote || (quote === '"' && subst > 0)) && two === "<<" && line[i + 2] !== "<" && line[i - 1] !== "<") {
        // A quoted delimiter may hold any characters up to its quote (`<<'END-OF-FILE'`).
        const m = /^<<-?\s*(?:'([^']+)'|"([^"]+)"|([A-Za-z_][A-Za-z0-9_]*))/.exec(line.slice(i));
        const delim = m ? (m[1] ?? m[2] ?? m[3]) : undefined;
        if (delim) pending.push(delim);
      }
      if (quote) {
        piece += ch;
        if (quote === '"' && two === "$(") {
          subst++;
          piece += "(";
          i++;
        } else if (quote === '"' && ch === ")" && subst > 0) subst--;
        else if (ch === quote) {
          quote = null;
          subst = 0;
        }
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        piece += ch;
        continue;
      }
      // `(( … ))` and `[[ … ]]`: skip to the matching close; the `>` inside compares.
      if (two === "((" || two === "[[") {
        const close = two === "((" ? "))" : "]]";
        const end = line.indexOf(close, i + 2);
        if (end !== -1) {
          piece += " ";
          i = end + 1;
          continue;
        }
      }
      if (two === "&&" || two === "||") {
        out.push(piece);
        piece = "";
        i++;
        continue;
      }
      if (ch === "|" || ch === ";") {
        out.push(piece);
        piece = "";
        continue;
      }
      piece += ch;
    }
    if (!quote) {
      out.push(piece);
      piece = "";
    }
    // Skip each heredoc body, through its delimiter line (leading tabs allowed for `<<-`). A
    // delimiter line that never comes skips nothing: that `<<` was not what it looked like.
    for (const delim of pending) {
      let end = li + 1;
      while (end < lines.length && lines[end]!.trim() !== delim) end++;
      if (end < lines.length) li = end;
    }
    pending = [];
  }
  // A quote never closed: the carry was wrong, so quotes end with their line, as before B582.
  if (carryQuotes && quote) return commandLines(command, false);
  out.push(piece);
  return out.map((l) => l.trim()).filter(Boolean);
}

/**
 * Does this token have the SHAPE of a file path — a directory separator, or a short extension?
 *
 * s837 point 27: the in-place-edit branches take their targets from the tail of a command whose
 * quoting the launcher cannot always trust (an unbalanced expression, a shell construct this
 * recogniser does not model). A bare word like `follow-up` is then not a file and must never be
 * printed as one; `notes/plan.md` and `app.ts` are.
 */
function looksLikeFilePath(tok: string): boolean {
  if (looksLikeSubstitutionScript(tok)) return false;
  return tok.includes("/") || /\.[A-Za-z0-9]{1,8}$/.test(tok);
}

/** An UNQUOTED `s/a/b/g` (or `y/…/…/`) — an expression, whose slashes are not directories. */
function looksLikeSubstitutionScript(tok: string): boolean {
  return /^[a-z]?\/[^/]*\/[^/]*\/[a-zA-Z]*$/.test(tok);
}

/**
 * Every path this command WRITES, by the patterns above. Order is the order of appearance,
 * duplicates removed. An empty array means "nothing recognisable was written" - never a guess.
 */
export function parseBashWrittenPaths(command: string): string[] {
  return parseBashWrites(command).map((w) => w.path);
}

/**
 * B573 (j): HOW each path is written. `edit` is an in-place edit of a file that exists (`sed -i`,
 * `perl -pi`); `write` is a redirect or `tee` target, which creates or overwrites (or appends to) a
 * file - Claude Code says it ran a command, and "Edited 1 file" for `echo qa > note-a.txt` claimed
 * an edit nobody made. A path written both ways is an `edit`.
 */
export function parseBashWrites(command: string): Array<{ path: string; how: "write" | "edit" }> {
  const found: Array<{ path: string; how: "write" | "edit" }> = [];
  const add = (raw: string, how: "write" | "edit") => {
    const p = cleanToken(raw);
    if (!isPathToken(p)) return;
    // A redirect target inside quotes in an ECHO argument ("a > b") is not a redirect: the
    // tokenizer keeps the quotes, so such a token never reaches here unquoted.
    const seen = found.find((w) => w.path === p);
    if (!seen) found.push({ path: p, how });
    else if (how === "edit") seen.how = "edit";
  };
  const push = (raw: string) => add(raw, "write");

  for (const line of commandLines(command)) {
    const tokens = tokenize(line);
    const head = cleanToken(tokens[0] ?? "");

    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i]!;
      // 1. redirection: > file, >> file, 2> file, &> file
      if (/^(?:\d?>>|\d?>|&>)$/.test(tok)) {
        const target = tokens[i + 1];
        if (target && !target.startsWith("&")) push(target);
        continue;
      }
      // 2. an in-place edit: sed (GNU `sed -i 's/a/b/' f`; BSD `sed -i '' 's/a/b/' f`) and perl
      // (`perl -pi -e 's/a/b/' f`). The targets are the trailing tokens that are not the script.
      if ((head === "sed" || head === "perl") && /^-[a-z]*i/.test(tok)) {
        const rest = tokens.slice(i + 1).filter((t) => !t.startsWith("-"));
        // Drop the (possibly empty) BSD backup suffix and the script expression: what remains are
        // the files. A quoted token is a script or a suffix, never a path we would claim — and
        // s837 point 27: an unquoted token only counts when it has the SHAPE of a path, so the
        // words of an expression this recogniser failed to keep whole cannot become "Wrote" rows.
        for (const t of rest) {
          if (/^['"]/.test(t)) continue;
          if (!looksLikeFilePath(cleanToken(t))) continue;
          add(t, "edit");
        }
        continue;
      }
      // 3. tee [-a] file...
      if (head === "tee" && i === 0) {
        for (const t of tokens.slice(1)) {
          if (t.startsWith("-")) continue;
          if (/^(?:\d?>>|\d?>|&>|\|)$/.test(t)) break;
          push(t);
        }
        continue;
      }
      // s837 point 10 (owner, shot 3): `git commit -- <paths>` USED to be read as writing every
      // path after the separator. It writes none of them — it records changes that already
      // happened, and the paths are a pathspec, not targets. One turn that created one file and
      // `sed`-ed one more was headlined "Created a file, Edited 17 files" because the commit's
      // pathspec joined the count. A commit is `Ran a command`; what it committed is in the diff.
    }
  }
  return found;
}
