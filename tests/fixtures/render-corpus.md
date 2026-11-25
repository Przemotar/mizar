## R01 Headings

### R01 third level

Plain paragraph with **bold**, *italic*, ***both***, ~~struck~~ and `inline code` in one line.

## R02 Ordered list with typed numbers

3. starts at three
4. four
7. typed seven after four
10. two digits

## R03 Nested lists

1. first
   - bullet under one
     - deeper bullet
       1. numbered under the deeper bullet
2. second
   2. nested starts at two
   3. nested three
- bullet after the numbers
  * star bullet nested
    + plus bullet nested

## R04 Task list

- [x] done item
- [ ] open item
  - [x] nested done

## R05 Table

| Left | Center | Right |
| :--- | :----: | ----: |
| a | `code` | 1 |
| a much longer left cell that pushes the column | **bold** | 12345 |
| pipe \| inside | empty → | |

## R06 Wide table

| id | name | path | status | note |
| -- | ---- | ---- | ------ | ---- |
| 1 | alpha | /opt/projects/alpha/src/components/very/deep/folder/file-with-a-long-name.tsx | ok | the cell is longer than a narrow pane can hold so it must wrap or scroll |

## R07 Code blocks

```ts
const longLine = "this line is deliberately much longer than one hundred characters so the renderer must not wrap it into a second line";
function f(a: number): number {
	return a * 2; // tab indented
}
```

```
no language, keeps    multiple   spaces
    and leading indent
```

## R08 Quotes

> one level quote
> second line of the same quote
>
> > nested quote
>
> - list inside a quote

## R09 Hard breaks

line ending in two spaces  
next line after a hard break
line ending in a backslash\
next line after a backslash break
soft wrapped line
continues the same paragraph

## R10 Box drawing table

┌──────┬──────────┐
│ name │ value    │
├──────┼──────────┤
│ cpu  │ 12 %     │
│ mem  │ 1.2 GB   │
└──────┴──────────┘

## R11 Long unbroken text

https://example.com/a/very/long/path/that/never/breaks/because/it/has/no/spaces/anywhere/in/it/at/all?query=1&more=2

averyveryveryveryveryveryveryveryveryveryveryveryveryveryveryveryveryveryveryveryverylongword

## R12 Wide and accented characters

Accents: über, café, naïve, Ærø, señor.
CJK: 漢字かなカナ 한국어 中文 — full width.
Emoji: ✅ ⚠️ 🚀 👍🏽 in a sentence.

## R13 Rules and links

---

[a link](https://example.com) and an autolink <https://example.com/auto> and a bare https://example.com/bare

## R14 Inline HTML and escapes

\*not italic\* and \`not code\` and 2 * 3 * 4 and a_b_c and <kbd>Ctrl</kbd>
