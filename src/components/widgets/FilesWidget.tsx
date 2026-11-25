import { FileExplorer } from "../files/FileExplorer";
import type { Tab } from "@/stores/tabsStore";
import { openFilePreviewIn } from "@/lib/file-preview-origin";

interface Props {
  tab: Tab;
  /** Overrides the default opener (tests, another host). */
  onOpenFile?: (path: string) => void;
}

/**
 * T302a: Files side panel widget — drop-in wrapper around existing FileExplorer.
 * B268: a click (or Enter - the rows are buttons) on a FILE opens it in this pane's file preview;
 * a folder toggles as before. Nothing passed an opener before, so the tree was look-only.
 */
export function FilesWidget({ tab, onOpenFile }: Props) {
  return (
    <div className="lc-side-body is-flush">
      <FileExplorer
        agentId={tab.agentId}
        onOpenFile={(path) => (onOpenFile ? onOpenFile(path) : openFilePreviewIn(path, tab.tabId))}
      />
    </div>
  );
}
