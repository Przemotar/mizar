// B430 stage 3 (SPEC § What it looks like): after "Send N comments" the pane is back in the
// conversation and one quiet line above the composer says where the review went - "Review added to
// the message - Undo · Back to Changes". It goes when he sends the message (his next input), on
// Undo. Back to Changes hides it while the view is open (whose bar offers the same Undo). Review
// fix: only HIS send clears it (the composer's send path calls forgetSend), not any input mark; an
// Undo that finds the review edited in the box leaves it and says so.

import { Check } from "lucide-react";
import { useChangesViewStore } from "@/stores/changesViewStore";
import { useReviewStore } from "@/stores/reviewStore";
import { UNDO_EDITED, undoReview } from "./ChangesView";
import "./changes-view.css";

export function ReviewLanded({ tabId }: { tabId: string }) {
  const last = useReviewStore((s) => s.lastSend[tabId]);
  const open = useChangesViewStore((s) => Boolean(s.byTab[tabId]?.open));
  if (!last || open) return null;
  const n = last.ids.length;
  return (
    <div className="lc-rv-landed" data-testid="review-landed" role="status">
      <Check size={13} className="lc-rv-tick" aria-hidden />
      <span>
        Review added to the message{n > 1 ? ` (${n} comments)` : ""} -
      </span>
      {last.undoFailed ? (
        <span data-testid="review-landed-edited">{UNDO_EDITED}</span>
      ) : (
        <button type="button" className="lc-rv-link" data-testid="review-landed-undo" onClick={() => undoReview(tabId)}>
          Undo
        </button>
      )}
      <span aria-hidden>·</span>
      <button type="button" className="lc-rv-link" data-testid="review-landed-back" onClick={() => useChangesViewStore.getState().open(tabId)}>
        Back to Changes
      </button>
    </div>
  );
}
