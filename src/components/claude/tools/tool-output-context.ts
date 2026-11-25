// T604 session 249: when a tool widget is rendered via an already-expanded
// ToolActionRow, its inner CollapsibleOutput should start EXPANDED — the row
// click already served the collapse-by-default one-liner, so a second
// "Show N lines" toggle is redundant double-nesting (user dogfood s249).
//
// Default false → standalone/elsewhere widgets keep collapse-by-default.

import { createContext } from "react";

export const ToolOutputExpandedContext = createContext(false);
