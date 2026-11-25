// T1843 visual audit H2 (s850): the file editor's theme, from the app's tokens.
//
// It used to be `@codemirror/theme-one-dark` in every theme, so the file drawer opened a dark
// editor on the light theme. Every value below is a CSS variable (`--bg-*`, `--fg-*`, `--code-*`
// in styles.css): the theme class on <html> switches the editor with the rest of the app, live.

import { EditorView } from "@codemirror/view";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { tags as t } from "@lezer/highlight";
import type { Extension } from "@codemirror/state";

const editorTheme = EditorView.theme({
  "&": {
    color: "var(--code-fg)",
    backgroundColor: "var(--bg-base)",
    fontSize: "12px",
  },
  ".cm-content": { fontFamily: "var(--font-mono)", caretColor: "var(--fg-primary)" },
  ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--fg-primary)" },
  "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, ::selection":
    { backgroundColor: "var(--code-selection)" },
  ".cm-activeLine": { backgroundColor: "var(--bg-hover)" },
  ".cm-gutters": {
    backgroundColor: "var(--bg-surface)",
    color: "var(--fg-muted)",
    border: "none",
    borderRight: "1px solid var(--border)",
  },
  ".cm-activeLineGutter": { backgroundColor: "var(--bg-hover)", color: "var(--fg-secondary)" },
  ".cm-foldPlaceholder": {
    backgroundColor: "var(--bg-elevated)",
    border: "1px solid var(--border)",
    color: "var(--fg-muted)",
  },
  "&.cm-focused .cm-matchingBracket": { backgroundColor: "var(--code-selection)", outline: "1px solid var(--border-strong)" },
  ".cm-tooltip": { backgroundColor: "var(--bg-overlay)", border: "1px solid var(--border)", color: "var(--fg-primary)" },
});

const highlight = HighlightStyle.define([
  { tag: [t.comment, t.lineComment, t.blockComment, t.docComment], color: "var(--code-comment)", fontStyle: "italic" },
  { tag: [t.keyword, t.controlKeyword, t.operatorKeyword, t.definitionKeyword, t.moduleKeyword, t.modifier], color: "var(--code-keyword)" },
  { tag: [t.string, t.special(t.string), t.regexp, t.character], color: "var(--code-string)" },
  { tag: [t.number, t.bool, t.null, t.atom, t.constant(t.name)], color: "var(--code-number)" },
  { tag: [t.function(t.variableName), t.function(t.propertyName), t.macroName], color: "var(--code-function)" },
  { tag: [t.typeName, t.className, t.namespace, t.standard(t.name)], color: "var(--code-type)" },
  { tag: [t.tagName, t.propertyName, t.attributeName], color: "var(--code-tag)" },
  { tag: [t.punctuation, t.operator, t.bracket, t.separator], color: "var(--code-punct)" },
  { tag: [t.heading], color: "var(--code-function)", fontWeight: "590" },
  { tag: [t.link, t.url], color: "var(--code-function)", textDecoration: "underline" },
  { tag: t.emphasis, fontStyle: "italic" },
  { tag: t.strong, fontWeight: "590" },
  { tag: t.invalid, color: "var(--code-tag)" },
]);

/** The editor theme + token highlighting, one extension. */
export const tokenEditorTheme: Extension = [editorTheme, syntaxHighlighting(highlight)];
