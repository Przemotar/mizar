// B449: installs the refusal as a side effect, so `src/main.tsx` can import it as its very first line
// and it is in place before any other module body runs (ES imports run in order, depth first).
import { refuseAnimationIterationListeners } from "./react-root-listeners";

refuseAnimationIterationListeners();
