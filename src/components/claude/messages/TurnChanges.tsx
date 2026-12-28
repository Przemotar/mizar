// What the turn that just ended changed, over its last line: the files and the lines. A click opens the changes.
import { paneTabIdOf } from "@/lib/file-preview-origin";
import { splitPath, type TurnFiles } from "@/lib/session-changes";
import { useChangesViewStore } from "@/stores/changesViewStore";

const SHOWN = 3;

function Num({ added, removed }: { added: number; removed: number }) {
  return (
    <span className="num">
      {added > 0 && <span className="add">+{added}</span>}
      {removed > 0 && <span className="del">−{removed}</span>}
    </span>
  );
}

export function TurnChanges({ turn, last }: { turn: TurnFiles; last: boolean }) {
  const { files, added, removed } = turn;
  const shown = files.slice(0, SHOWN);
  const rest = files.length - shown.length;
  const names = shown.map((f) => splitPath(f.path).name).join(", ") + (rest > 0 ? ` and ${rest} more` : "");
  return (
    <button
      type="button"
      className="lc-turn-changes"
      data-testid="turn-changes"
      title={files.map((f) => f.path).join("\n")}
      onClick={(e) => {
        const tabId = paneTabIdOf(e.currentTarget);
        if (tabId) useChangesViewStore.getState().open(tabId, last ? "turn" : "session");
      }}
    >
      <span>
        <b>Changed {files.length === 1 ? "1 file" : `${files.length} files`}</b>
        <Num added={added} removed={removed} />
        <span className="names">{names}</span>
        <span className="see">See the changes</span>
      </span>
      {shown.map((f) => (
        <span key={f.path} className="file">
          <span className="kind" title={f.created ? "Added" : "Modified"}>{f.created ? "A" : "M"}</span>
          <span className="name">{splitPath(f.path).name}</span>
          <Num added={f.added} removed={f.removed} />
        </span>
      ))}
      {rest > 0 && <span className="file"><span className="kind" /><span>{rest} more</span></span>}
    </button>
  );
}
