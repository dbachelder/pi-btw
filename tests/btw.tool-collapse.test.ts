import { describe, expect, it } from "vitest";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { KeybindingsManager, TUI_KEYBINDINGS, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import type { BtwOverlayComponent } from "../extensions/btw";
import {
  clickAt,
  fillerRows,
  makeOverlay,
  makeSwappableOverlay,
  pinTerminalRows,
  transcriptRows,
  transcriptText,
  type OverlayOptions,
} from "./helpers/overlay-harness";

/** Tool-result folding only: the thinking half lives in btw.collapse.test.ts, because
 * both features share the same clickable-rows mechanism and its overlay-level toggle.
 * Every test here names its own thread, so the overlay comes straight from the harness. */

/** The cut marker a collapsed result ends with, keyed to the default ctrl+o binding. */
const EXPAND_HINT_LINE = "... (ctrl+o to expand)";
/** The segment every collapsed marker carries, whatever it also says. */
const EXPAND_HINT = "to expand";
const SEVEN_LINES = "L1\nL2\nL3\nL4\nL5\nL6\nL7";

/** One-turn thread with a single tool call/result pair. */
function singleToolThread(content = SEVEN_LINES, args = "package.json", isError = false): any[] {
  return [
    { id: 1, turnId: 1, type: "user-message", text: "q" },
    { id: 2, turnId: 1, type: "tool-call", toolCallId: "call-1", toolName: "read_file", args },
    { id: 3, turnId: 1, type: "tool-result", toolCallId: "call-1", toolName: "read_file", content, isError, streaming: false },
  ];
}

/** Two tool pairs, distinctly named result lines for per-entry assertions. */
function twoToolThread(): any[] {
  return [
    { id: 1, turnId: 1, type: "user-message", text: "q" },
    { id: 2, turnId: 1, type: "tool-call", toolCallId: "call-1", toolName: "read_file", args: "first" },
    { id: 3, turnId: 1, type: "tool-result", toolCallId: "call-1", toolName: "read_file", content: SEVEN_LINES, isError: false, streaming: false },
    { id: 4, turnId: 1, type: "tool-call", toolCallId: "call-2", toolName: "read_file", args: "second" },
    { id: 5, turnId: 1, type: "tool-result", toolCallId: "call-2", toolName: "read_file", content: "S1\nS2\nS3\nS4\nS5\nS6\nS7", isError: false, streaming: false },
  ];
}

/** Thread ending in a tool result, so the bottom-anchored window shows it collapsed. */
function threadEndingInTool(): any[] {
  return [
    { id: 1, turnId: 1, type: "user-message", text: "q1" },
    { id: 2, turnId: 1, type: "assistant-text", text: fillerRows(40), streaming: false },
    { id: 3, turnId: 2, type: "user-message", text: "q2" },
    { id: 4, turnId: 2, type: "tool-call", toolCallId: "call-1", toolName: "read_file", args: "" },
    { id: 5, turnId: 2, type: "tool-result", toolCallId: "call-1", toolName: "read_file", content: SEVEN_LINES, isError: false, streaming: false },
  ];
}

/** Screen rows (inside the overlay frame) that paint a tool badge line. */
function toolBadgeRows(overlay: BtwOverlayComponent): number[] {
  return overlay
    .render(80)
    .map((line, row) => (line.includes("Tool ") ? row : -1))
    .filter((row) => row >= 0);
}

/** Screen row of the first tool badge line. */
function firstToolRow(overlay: BtwOverlayComponent): number {
  return overlay.render(80).findIndex((line) => line.includes("Tool "));
}

/** The painted tool badge row at `width`: frame borders off, padding trimmed. */
function toolBadgeRowText(overlay: BtwOverlayComponent, width = 80): string {
  const row = overlay.render(width).find((line) => line.includes("Tool "));
  expect(row).toBeDefined();
  return row!.replace(/^│/, "").replace(/│$/, "").trimEnd();
}

/**
 * The labelled header row above a tool block's output, when it has one: `↳ error`,
 * `↳ truncated`, `↳ running…`, or `↳ error · truncated`. A plain, complete result
 * starts straight at its output. Reads the row after the badge, so the badge row
 * must fit `width`.
 */
function toolResultHeader(overlay: BtwOverlayComponent, width = 80): string | undefined {
  const frame = overlay.render(width);
  const badge = frame.findIndex((line) => line.includes("Tool "));
  for (const line of frame.slice(badge + 1)) {
    const bare = line.replace(/^│/, "").replace(/│$/, "").trimEnd();
    if (bare.trim() === "") return undefined;
    // `↳ error` / `↳ running…`; anything else is the output itself.
    return bare.includes("↳") ? bare : undefined;
  }
  return undefined;
}

/**
 * Painted rows of a block below its badge line and any header, borders stripped.
 * Ends at the first blank row, which is what separates two blocks.
 */
function toolBlockRows(overlay: BtwOverlayComponent, width = 80): string[] {
  const frame = overlay.render(width);
  const badge = frame.findIndex((line) => line.includes("Tool "));
  const rows: string[] = [];
  for (const line of frame.slice(badge + 1)) {
    const bare = line.replace(/^│/, "").replace(/│$/, "").trimEnd();
    if (bare.trim() === "") break;
    // A header row is not part of the preview budget.
    if (bare.includes("↳")) continue;
    rows.push(bare);
  }
  return rows;
}

pinTerminalRows(30);

/** Overlay over a one-tool thread unless the test names its own entries. */
function toolOverlay(options: OverlayOptions = {}) {
  return makeOverlay({ entries: singleToolThread(), ...options });
}

describe("BTW overlay tool result collapse", () => {
  it("collapses tool results by default behind a five-line preview and hint", () => {
    const overlay = toolOverlay();
    const window = transcriptText(overlay);
    for (const line of ["L1", "L2", "L3", "L4", "L5"]) {
      expect(window).toContain(line);
    }
    expect(window).not.toContain("L6");
    expect(window).toContain(EXPAND_HINT_LINE);
  });

  it("cuts the collapsed preview by wrapped rows, not logical lines", () => {
    // A minified-JSON-shaped result: one ~1000-char logical line. Painted rows
    // wrap at the block content width, which at render(80) is innerWidth 78 -
    // 4 block indent = 74, matching what buildOverlayTranscript wraps at.
    const content = `${"x".repeat(992)}TAIL-END`;
    const overlay = toolOverlay({ entries: singleToolThread(content) });

    const wrapped = wrapTextWithAnsi(content, 74);
    expect(wrapped.length).toBeGreaterThan(5);
    const preview = wrapped.slice(0, 5);

    const frame = overlay.render(80);
    const badgeRow = firstToolRow(overlay);
    const hintRow = frame.findIndex((line) => line.includes("to expand"));
    expect(hintRow).toBeGreaterThan(badgeRow);

    // The block is exactly the preview rows plus the hint row between them; the
    // result header above them is not part of the preview budget.
    const blockRows = frame
      .slice(badgeRow + 1, hintRow) // a plain result has no header row
      .map((line) => line.replace(/^│/, "").replace(/│$/, "").trimEnd())
      .filter((line) => line.trim() !== "");
    expect(blockRows).toHaveLength(preview.length);
    for (const row of preview) {
      expect(blockRows.some((line) => line.includes(row))).toBe(true);
    }

    // The cut is marked and the tail of the logical line is never painted: the
    // preview stops wrapping once it has its rows.
    expect(transcriptText(overlay)).toContain(EXPAND_HINT_LINE);
    expect(transcriptText(overlay)).not.toContain("TAIL-END");

    // State-retention guard: expanding still reveals the full long logical
    // line (tail included) and drops the hint, so a transcript-level cut of
    // the hidden content could not hide behind the collapsed preview.
    expect(overlay.handleMouse(clickAt(firstToolRow(overlay)))?.handled).toBe(true);
    const expandedWindow = transcriptText(overlay);
    expect(expandedWindow).toContain("TAIL-END");
    expect(expandedWindow).not.toContain("to expand");
  });

  it.each([
    // Both spend code units without painting columns.
    ["grapheme clusters", "👨‍👩‍👧".repeat(400), false], // 11 code units per 2 columns
    ["escape sequences", "\x1b[31mx\x1b[0m".repeat(400), true], // 10 code units per column
  ])("fills the five preview rows when the result is mostly %s", (_case, content, coloured) => {
    const overlay = toolOverlay({ entries: singleToolThread(content) });

    const preview = toolBlockRows(overlay).filter((row) => !row.includes(EXPAND_HINT));
    expect(preview).toHaveLength(5);
    expect(transcriptText(overlay)).toContain(EXPAND_HINT_LINE);

    // No lone surrogate reaches a painted row.
    for (const row of preview) {
      expect(row).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])/u);
    }
    // An attribute the head opened is closed at the cut, before the frame padding.
    if (coloured) {
      expect(preview.at(-1)?.endsWith("\x1b[0m")).toBe(true);
    }
  });

  it("indents every wrapped row of an expanded result", () => {
    // One long logical line, expanded: wrapTranscript() wraps at innerWidth and
    // cannot add the block indent to the rows it breaks, so an expanded result
    // has to be painted from rows that were already wrapped at contentWidth -
    // the same rows the collapsed preview cuts.
    const content = `${"x".repeat(200)}TAIL`;
    const overlay = toolOverlay({ entries: singleToolThread(content) });
    expect(overlay.handleMouse(clickAt(firstToolRow(overlay)))?.handled).toBe(true);

    const rows = toolBlockRows(overlay);
    expect(rows.length).toBeGreaterThan(1); // the result really was cut into rows
    for (const row of rows) {
      expect(row.startsWith("    ")).toBe(true); // BTW_BLOCK_INDENT on every row
    }
    expect(rows.at(-1)).toContain("TAIL");
  });

  it("re-wraps the preview at another width", () => {
    // The preview is wrapped from the result on every rebuild, so a width change
    // re-wraps whatever the new width fits: a narrow dialog shows a shorter head.
    const content = "x".repeat(400);
    const overlay = toolOverlay({ entries: singleToolThread(content) });

    const previewRows = (width: number) => toolBlockRows(overlay, width).filter((row) => !row.includes(EXPAND_HINT));
    expect(previewRows(80)).toHaveLength(5);
    expect(previewRows(60)).toHaveLength(5);
    // Same row count, different row contents: the cut lands further along at 80.
    expect(previewRows(80)[4]).not.toBe(previewRows(60)[4]);
  });

  it.each([
    // The budget counts wrapped rows, and a row of exactly `contentWidth` characters
    // needs no continuation, so the boundary is the row count itself.
    ["five logical lines", "line 1\nline 2\nline 3\nline 4\nline 5", false],
    ["six logical lines", "line 1\nline 2\nline 3\nline 4\nline 5\nline 6", true],
    ["exactly five wrapped rows", "x".repeat(74 * 5), false],
    ["a sixth wrapped row", "x".repeat(74 * 5 + 1), true],
  ])("shows the hint only when a row is hidden: %s", (_case, content, hidden) => {
    const overlay = toolOverlay({ entries: singleToolThread(content) });
    const painted = transcriptText(overlay);
    expect(painted.includes(EXPAND_HINT)).toBe(hidden);
    expect(painted.includes(EXPAND_HINT_LINE)).toBe(hidden);
  });

  it("expands the full result on a badge click and collapses again", () => {
    const overlay = toolOverlay();
    // The badge row is identical in both states: the cut marker on the result rows
    // is the only thing that says the block is folded, as in the main session.
    expect(transcriptText(overlay)).toContain("read_file · package.json");
    expect(transcriptText(overlay)).toContain(EXPAND_HINT_LINE);

    expect(overlay.handleMouse(clickAt(firstToolRow(overlay)))?.handled).toBe(true);
    const expanded = transcriptText(overlay);
    expect(expanded).toContain("L7");
    expect(expanded).not.toContain(EXPAND_HINT);
    expect(expanded).toContain("read_file · package.json");

    // Second click collapses back to the preview; the badge row stays where it is.
    expect(overlay.handleMouse(clickAt(firstToolRow(overlay)))?.handled).toBe(true);
    const collapsed = transcriptText(overlay);
    expect(collapsed).not.toContain("L6");
    expect(collapsed).toContain(EXPAND_HINT_LINE);
    expect(collapsed).toContain("read_file · package.json");
  });

  it("folds the block from any row it paints: preview rows and cut marker", () => {
    const overlay = toolOverlay();
    const badgeRow = firstToolRow(overlay);

    // A preview row belongs to the block, like the region upstream wraps a tool's
    // call and result in: no need to aim at the badge.
    expect(overlay.handleMouse(clickAt(badgeRow + 3))?.handled).toBe(true);
    expect(transcriptText(overlay)).toContain("L7");

    // Expanded, the rows it paints are the whole output, and any of them folds it
    // back.
    expect(overlay.handleMouse(clickAt(badgeRow + 1))?.handled).toBe(true);
    expect(transcriptText(overlay)).not.toContain("L6");

    // So does the marker that says rows are missing.
    const hintRow = overlay.render(80).findIndex((line) => line.includes(EXPAND_HINT));
    expect(overlay.handleMouse(clickAt(hintRow))?.handled).toBe(true);
    expect(transcriptText(overlay)).toContain("L7");
  });

  it("toggles nothing between blocks, in frame chrome, or below the viewport", () => {
    const overlay = toolOverlay();
    const hintRow = overlay.render(80).findIndex((line) => line.includes(EXPAND_HINT));

    // The blank row that separates two blocks stays out of the hit map, so a click
    // in the gap folds neither of them.
    expect(overlay.handleMouse(clickAt(hintRow + 1))).toBeUndefined();
    expect(transcriptText(overlay)).not.toContain("L6");

    // Frame chrome above the transcript paints no block either.
    expect(overlay.handleMouse(clickAt(0))).toBeUndefined();

    // Bounds guard: scroll up until the badge slides just past the end of the
    // transcript window, so its frame row becomes the rule line below the
    // viewport; the click there must not reach the off-screen row.
    const scrolled = toolOverlay({ entries: threadEndingInTool() });
    const bottomBadgeRow = firstToolRow(scrolled);
    const ruleRow = scrolled.render(80).length - 5;
    expect(bottomBadgeRow).toBeGreaterThan(-1);
    (scrolled as any).scrollTranscript(-(ruleRow - bottomBadgeRow));
    scrolled.render(80);
    expect(toolBadgeRows(scrolled)).toEqual([]);
    expect(scrolled.handleMouse(clickAt(ruleRow))).toBeUndefined();
    expect(transcriptText(scrolled)).not.toContain("L7");
  });

  it("expands one tool per click, leaving the other collapsed", () => {
    const overlay = toolOverlay({ entries: twoToolThread() });
    const rows = toolBadgeRows(overlay);
    expect(rows.length).toBeGreaterThan(0);

    // The last badge is the one inside the window; the first result stays cut.
    overlay.handleMouse(clickAt(rows[rows.length - 1]));
    const window = transcriptText(overlay);
    expect(window).toContain("S7");
    expect(window).toContain("L5");
    expect(window).toContain(EXPAND_HINT);
  });

  it("carries the args on the badge row and does not repeat them when expanded", () => {
    // Args reach the transcript as the preview formatToolPreview() built; the
    // badge row is the whole affordance, so expanding only reveals the output.
    const overlay = toolOverlay({ entries: singleToolThread(SEVEN_LINES, "package.json") });
    const collapsed = transcriptText(overlay);
    expect(collapsed).toContain("read_file · package.json");
    expect(collapsed.split("package.json")).toHaveLength(2); // exactly one occurrence

    expect(overlay.handleMouse(clickAt(firstToolRow(overlay)))?.handled).toBe(true);
    const expanded = transcriptText(overlay);
    expect(expanded).toContain("read_file · package.json");
    expect(expanded.split("package.json")).toHaveLength(2);
    expect(expanded).toContain("L7");
  });

  it("paints the error header and the error colour on the result rows", () => {
    // The pass-through theme above cannot show which colour a row was painted in,
    // so this one marks the error colour: the header says `↳ error` and the colour
    // covers the result rows, while the cut marker stays a dim row.
    const overlay = toolOverlay({
      theme: {
        fg: (name: string, text: string) => (name === "error" ? `[${text}]` : text),
        bg: (_name: string, text: string) => text,
        italic: (text: string) => text,
        bold: (text: string) => text,
      } as ExtensionContext["ui"]["theme"],
      entries: singleToolThread(SEVEN_LINES, "package.json", true),
    });

    expect(toolBadgeRowText(overlay)).toBe(" Tool  read_file · package.json");
    expect(toolResultHeader(overlay)).toBe("[↳ error]");
    const rows = toolBlockRows(overlay);
    expect(rows[0]).toBe("    [L1]");
    expect(rows).toContain("    ... (ctrl+o to expand)");
  });

  it("paints a streaming result in the warning colour and keeps the thinking cursor", () => {
    // Mark only the colour under test: marking every colour would make the literal
    // `<fg:…>` stand-ins count as visible width and wrap every row.
    const marked = {
      fg: (name: string, text: string) => (name === "warning" ? `<fg:warning>${text}</fg:warning>` : text),
      bg: (_name: string, text: string) => text,
      italic: (text: string) => text,
      bold: (text: string) => text,
    } as ExtensionContext["ui"]["theme"];
    const overlay = makeOverlay({
      theme: marked,
      entries: [
        { id: 1, turnId: 2, type: "tool-call", toolCallId: "call-1", toolName: "read_file", args: "package.json" },
        { id: 2, turnId: 2, type: "tool-result", toolCallId: "call-1", toolName: "read_file", content: "S1\nS2", isError: false, streaming: true },
        // Last, so the bottom-anchored viewport keeps the folding thinking badge in sight.
        { id: 3, turnId: 2, type: "thinking", text: "THINK-ONE", streaming: true },
      ],
    });

    // A streaming result carries `↳ running…` above its output, both in the warning
    // colour; the thinking badge keeps the cursor. The marked badge wraps at width
    // 80, so the header is asserted on the window, not through toolResultHeader().
    const text = transcriptText(overlay);
    expect(text).toContain("<fg:warning>↳ running…</fg:warning>");
    expect(text).toContain("<fg:warning>S1</fg:warning>");
    // The badge is colour-marked too, so its fold mark and cursor are separate runs.
    expect(text).toContain("Thinking");
    expect(text).toContain("...");
    expect(text).toContain("<fg:warning>▍</fg:warning>");
  });

  it("labels a capped result on the header row, merged with a failure when both apply", () => {
    const marked = {
      fg: (name: string, text: string) => (name === "dim" || name === "error" ? `<fg:${name}>${text}</fg:${name}>` : text),
      bg: (_name: string, text: string) => text,
      italic: (text: string) => text,
      bold: (text: string) => text,
    } as ExtensionContext["ui"]["theme"];
    const [user, call, result] = singleToolThread();
    const header = (state: Record<string, unknown>) =>
      toolResultHeader(toolOverlay({ theme: marked, entries: [user, call, { ...result, ...state }] }));

    expect(header({ truncated: true })).toBe("<fg:dim>↳ truncated</fg:dim>");
    expect(header({ isError: true, truncated: true })).toBe("<fg:error>↳ error · truncated</fg:error>");
  });

  it("names the remapped fold key in the cut marker", () => {
    const overlay = toolOverlay({ toolKeys: "ctrl+g" });
    expect(transcriptText(overlay)).toContain("... (ctrl+g to expand)");
  });

  it("expands every tool on ctrl+o, collapses all on the second press, and drops per-entry clicks", () => {
    const overlay = toolOverlay({ entries: twoToolThread() });
    expect(transcriptText(overlay)).toContain(EXPAND_HINT);

    overlay.handleInput("\x0f");
    const expanded = transcriptText(overlay);
    expect(expanded).toContain("L7");
    expect(expanded).toContain("S7");
    expect(expanded).not.toContain("to expand");

    // A per-entry click collapses just one tool again.
    const rows = toolBadgeRows(overlay);
    overlay.handleMouse(clickAt(rows[rows.length - 1]));
    expect(transcriptText(overlay)).toContain("to expand");
    expect(transcriptText(overlay)).toContain("L7");

    // The second press collapses everything, the clicked block included.
    overlay.handleInput("\x0f");
    const collapsed = transcriptText(overlay);
    expect(collapsed).toContain("to expand");
    expect(collapsed).not.toContain("L7");
    expect(collapsed).not.toContain("S7");

    // A surviving per-entry collapse would keep the first tool shut now: the
    // third press must open both.
    overlay.handleInput("\x0f");
    const reexpanded = transcriptText(overlay);
    expect(reexpanded).toContain("L7");
    expect(reexpanded).toContain("S7");
  });

  it("drops the key from the cut marker and leaves ctrl+o inert when the action is unbound", () => {
    const overlay = toolOverlay({ toolKeys: [] });

    // The in-transcript hint drops the key, and the byte must not expand.
    expect(transcriptText(overlay)).toContain("    ...");
    overlay.handleInput("\x0f");
    expect(transcriptText(overlay)).not.toContain("L6");
  });

  it("keeps a per-entry expansion when a streaming upsert rewrites the result", () => {
    const thread = singleToolThread();
    const overlay = toolOverlay({ readEntries: () => thread });
    expect(overlay.handleMouse(clickAt(firstToolRow(overlay)))?.handled).toBe(true);
    expect(transcriptText(overlay)).toContain("L7");

    // tool_execution_update lands by mutating the existing entry in place; ids
    // and the expansion override both survive the rebuild.
    thread[2].content = `${SEVEN_LINES}\nL8-STREAM`;
    (overlay as any).refresh();
    const window = transcriptText(overlay);
    expect(window).toContain("L8-STREAM");
    expect(window).toContain("L7");
    expect(window).not.toContain("to expand");
  });

  it("resets tool expansion state when the thread is replaced", () => {
    const { overlay, replace } = makeSwappableOverlay(singleToolThread());
    expect(overlay.handleMouse(clickAt(firstToolRow(overlay)))?.handled).toBe(true);
    expect(transcriptText(overlay)).toContain("L7");

    replace(singleToolThread("NEW1\nNEW2\nNEW3\nNEW4\nNEW5\nNEW6\nNEW7"));
    const afterClickReset = transcriptText(overlay);
    expect(afterClickReset).toContain(EXPAND_HINT_LINE);
    expect(afterClickReset).not.toContain("NEW7");

    // Same for the overlay-wide override seeded by ctrl+o.
    overlay.handleInput("\x0f");
    expect(transcriptText(overlay)).toContain("NEW7");
    // Recycled entry ids must not inherit the fold state of the thread that had them.
    replace(singleToolThread("LAST1\nLAST2\nLAST3\nLAST4\nLAST5\nLAST6\nLAST7"));
    expect(transcriptText(overlay)).toContain(EXPAND_HINT_LINE);
  });

  it("keeps following when a click expands a tool result at the bottom", () => {
    // An expand only adds rows, so it must not pause follow: the view stays
    // glued to the bottom and the next transcript line scrolls into view.
    const thread = threadEndingInTool();
    const overlay = toolOverlay({ entries: thread });
    const badgeRow = firstToolRow(overlay);
    expect(badgeRow).toBeGreaterThan(-1);
    expect(overlay.handleMouse(clickAt(badgeRow))?.handled).toBe(true);

    thread.push({ id: 6, turnId: 2, type: "assistant-text", text: "STREAMED-LAST", streaming: false });
    (overlay as any).refresh();

    const afterStream = transcriptText(overlay);
    expect(afterStream).toContain("STREAMED-LAST");
    // The click really did expand the result it was clicked on.
    expect(afterStream).toContain("L7");
  });

  it("marks a call with no result as running, and drops the marker once the turn ends", () => {
    // #74 put `↳ running…` on this row; folding a tool in must not swallow it,
    // because a collapsed badge alone cannot tell "hidden output" from "no output yet".
    const runningThread = () => [
      { id: 1, turnId: 1, type: "user-message", text: "q" },
      { id: 2, turnId: 1, type: "tool-call", toolCallId: "call-1", toolName: "bash", args: "sleep 2" },
    ];
    expect(transcriptText(toolOverlay({ entries: runningThread() }))).toContain("↳ running");

    const ended = toolOverlay({
      entries: [...runningThread(), { id: 3, turnId: 1, type: "turn-boundary", phase: "end" }],
    });
    const window = transcriptText(ended);
    // The turn ended with no result, so there is nothing folded behind the row:
    // no cut marker and no result rows, unlike the running thread above.
    expect(window).toContain("bash · sleep 2");
    expect(window).not.toContain(EXPAND_HINT);
    expect(window).not.toContain("↳ running");
  });

  it("paints a clickable badge row for a result whose call entry is gone", () => {
    // Defensive: no event sequence today produces a result without its call, since
    // upsertToolResultEntry always ensures the call first. If one ever does, the
    // result still shows and folds from the badge slot itself.
    const overlay = toolOverlay({
      entries: [
        { id: 1, turnId: 1, type: "user-message", text: "q" },
        { id: 2, turnId: 1, type: "tool-result", toolCallId: "call-gone", toolName: "read_file", content: SEVEN_LINES, isError: false, streaming: false },
      ],
    });

    const window = transcriptText(overlay);
    expect(window).toContain("L1");
    expect(window).not.toContain("L6");
    expect(window).toContain(EXPAND_HINT_LINE);

    expect(overlay.handleMouse(clickAt(firstToolRow(overlay)))?.handled).toBe(true);
    expect(transcriptText(overlay)).toContain("L7");
  });

  it("leaves a call that is still running unclickable", () => {
    // Nothing is folded behind `↳ running…`, so the block advertises no fold: a
    // click would flip state no one can see until the result lands (upstream's
    // result region likewise ignores clicks before it has a result).
    const thread: any[] = [
      { id: 1, turnId: 1, type: "user-message", text: "q" },
      { id: 2, turnId: 1, type: "tool-call", toolCallId: "call-1", toolName: "bash", args: "sleep 2" },
    ];
    const overlay = toolOverlay({ entries: thread });
    const badgeRow = firstToolRow(overlay);
    expect(transcriptText(overlay)).toContain("↳ running");
    expect(overlay.handleMouse(clickAt(badgeRow))).toBeUndefined();
    expect(overlay.handleMouse(clickAt(badgeRow + 1))).toBeUndefined();

    // The very same rows fold once there is something to fold.
    thread.push({ id: 3, turnId: 1, type: "tool-result", toolCallId: "call-1", toolName: "bash", content: "SEVEN\nLINES\nOF\nOUTPUT\nHERE\nSIX\nSEVEN", isError: false, streaming: false });
    (overlay as any).refresh();
    expect(overlay.handleMouse(clickAt(firstToolRow(overlay)))?.handled).toBe(true);
    expect(transcriptText(overlay)).toContain("SEVEN");
  });

  it("reuses the wrap of an expanded result until its content or width changes", () => {
    // Rebuilds run once per streaming delta, so an expanded body keeps its wrap.
    const thread = singleToolThread(`${"x".repeat(300)}`);
    const overlay = toolOverlay({ readEntries: () => thread });
    expect(overlay.handleMouse(clickAt(firstToolRow(overlay)))?.handled).toBe(true);
    const cache: Map<number, { content: string; width: number; view: { rows: string[] } }> = (overlay as any).wrapCache;
    const resultEntryId = 3; // the result entry, not the call entry the fold state is keyed by
    const first = cache.get(resultEntryId);
    expect(first?.view.rows.length).toBeGreaterThan(1);

    // Same content and width: the rebuild reuses the very same rows object.
    (overlay as any).refresh();
    overlay.render(80);
    expect(cache.get(resultEntryId)?.view).toBe(first?.view);

    // Another width re-wraps into new rows.
    overlay.render(60);
    const rewrapped = cache.get(resultEntryId);
    expect(rewrapped?.width).not.toBe(first?.width);
    expect(rewrapped?.view).not.toBe(first?.view);
    expect(rewrapped?.view.rows.length).toBeGreaterThan(first!.view.rows.length);
  });

  it("folds a tool from the continuation row of a badge that wrapped at a narrow width", () => {
    // The frame can wrap a long badge row a second time; every chunk still maps to the block.
    const overlay = toolOverlay({ entries: singleToolThread(SEVEN_LINES, "a".repeat(80)) });
    const frame = overlay.render(60);
    const badgeRow = firstToolRow(overlay);
    expect(frame[badgeRow]).toContain("read_file");
    expect(frame[badgeRow]).not.toContain("L1");
    const continuation = frame.findIndex((line, row) => row > badgeRow && line.includes("aaaa"));
    expect(continuation).toBe(badgeRow + 1);

    expect(overlay.handleMouse(clickAt(continuation))?.handled).toBe(true);
    expect(transcriptText(overlay)).toContain("L7");
  });

  it("tolerates a keybinding manager that does not know the fold actions", () => {
    // pi-tui's plain table lacks both fold actions: the overlay degrades to clicks.
    const overlay = toolOverlay({ keybindings: new KeybindingsManager(TUI_KEYBINDINGS) });

    expect(transcriptText(overlay)).toContain("    ...");
    expect(transcriptText(overlay)).not.toContain("to expand");
    overlay.handleInput("\x0f");
    overlay.handleInput("\x14");
    expect(transcriptText(overlay)).not.toContain("L6");
    expect(overlay.render(80).join("\n")).not.toContain("ctrl+o");
    expect(overlay.render(80).join("\n")).not.toContain("ctrl+t");

    // Same on the thinking side: ctrl+t leaves the block exactly as painted.
    const thinking = makeOverlay({
      keybindings: new KeybindingsManager(TUI_KEYBINDINGS),
      entries: [{ id: 1, turnId: 1, type: "thinking", text: "THINK-ONE", streaming: false }],
    });
    const badges = () => thinking.render(80).filter((line) => line.includes("Thinking"));
    const painted = badges();
    expect(painted.join("\n")).toMatch(/Thinking\s+\.\.\./u);
    thinking.handleInput("\x14");
    expect(badges()).toEqual(painted);
    expect(badges().join("\n")).toMatch(/Thinking\s+\.\.\./u);
  });
});
