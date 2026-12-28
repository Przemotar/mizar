// The steps Claude is at are said once, by the status line at the end of the conversation (B911); the group they belong to
// keeps what is done. The list knows them, the line under it says them.
import { createContext } from "react";
import type { GroupItem } from "@/lib/action-grouping";
import type { ToolBlock } from "@/lib/conversation-new";

export const PresentStepContext = createContext<readonly ToolBlock[]>([]);

type ToolItem = Extract<GroupItem, { kind: "tool" }>;

/** The steps of a group that still run, the newest first. */
export const runningSteps = (items: readonly GroupItem[]): ToolBlock[] =>
  items.filter((i): i is ToolItem => i.kind === "tool" && !i.block.result).map((i) => i.block).reverse();
