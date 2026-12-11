import { describe, expect, it } from "vitest";
import type { BtwOverlayComponent } from "../extensions/btw";
import {
  clickAt,
  fillerRows,
  makeOverlay as makeBaseOverlay,
  makeSwappableOverlay,
  pinTerminalRows,
  transcriptRows,
  twoTurnThinkingThread,
  type OverlayOptions,
} from "./helpers/overlay-harness";

/** Overlay over the shared two-turn thread unless the test names its own entries. */
function makeOverlay(options: OverlayOptions = {}): BtwOverlayComponent {
  return makeBaseOverlay({ entries: twoTurnThinkingThread(), ...options });
}

/** Screen rows (inside the overlay frame) that show a Thinking badge in the rendered frame. */
function thinkingRowsInFrame(overlay: BtwOverlayComponent): number[] {
  return overlay
    .render(80)
    .map((line, row) => (line.includes("Thinking") ? row : -1))
    .filter((row) => row >= 0);
}

/**
 * The fold mark painted for each Thinking row, in document order: `...` collapsed,
 * empty expanded. The header row itself stays in both states, matching the main
 * session's `Thinking...` label.
 */
function thinkingFolds(overlay: BtwOverlayComponent): string[] {
  return overlay
    .render(80)
    .filter((line) => line.includes("Thinking"))
    .map((line) => (/Thinking\s+\.\.\./u.test(line) ? "..." : ""));
}

/**
 * The overlay's own per-block fold state. It lives on the component, so the tests
 * reach through the private fields instead of through a separate object.
 */
function thinkingState(overlay: BtwOverlayComponent): any {
  return (overlay as any).collapse.thinking;
}

function toggledEntryIds(overlay: BtwOverlayComponent): number[] {
  return [...thinkingState(overlay).overrides.keys()];
}

function clickAndGetToggled(overlay: BtwOverlayComponent, row: number): number[] {
  thinkingState(overlay).overrides.clear();
  overlay.handleMouse(clickAt(row));
  return toggledEntryIds(overlay);
}

/**
 * Thread ending in a 3-row thinking block, so collapsing it shortens the transcript.
 * A pinned 30-row terminal gives a 14-row viewport, which keeps the block on screen.
 */
function threadEndingInThinking(): any[] {
  return [
    { id: 1, turnId: 1, type: "user-message", text: "q1" },
    { id: 2, turnId: 1, type: "assistant-text", text: fillerRows(40), streaming: false },
    { id: 3, turnId: 2, type: "user-message", text: "q2" },
    { id: 4, turnId: 2, type: "thinking", text: "ONE\nTWO\nTHREE", streaming: false },
  ];
}

/** Thread whose thinking block sits far above the bottom, so collapsing it cannot clamp the view there. */
function threadWithThinkingAboveBottom(filler: number): any[] {
  return [
    { id: 1, turnId: 1, type: "user-message", text: "q1" },
    { id: 2, turnId: 1, type: "thinking", text: "ONE\nTWO\nTHREE", streaming: false },
    { id: 3, turnId: 1, type: "assistant-text", text: fillerRows(filler), streaming: false },
  ];
}

/**
 * One-turn thread with a single thinking block. Replacing one of these with
 * another models /btw:new / btw:clear: ids restart, so the new thread reuses the
 * id of the block that was clicked. Thinking renders visible, so a per-entry
 * click is a collapse override.
 */
function singleThinkingThread(thinking: string): any[] {
  return [
    { id: 1, turnId: 1, type: "user-message", text: "q1" },
    { id: 2, turnId: 1, type: "thinking", text: thinking, streaming: false },
  ];
}

pinTerminalRows(30);

describe("BTW overlay thinking click hit-testing", () => {
  it.each(["window", "full"] as const)(
    "maps rendered badge rows to the right entries in %s width mode",
    (widthMode) => {
      const overlay = makeOverlay({ widthMode });
      const rows = thinkingRowsInFrame(overlay);
      expect(rows).toHaveLength(2);
      // Screen row -> entry id must line up with the badges actually drawn.
      expect(clickAndGetToggled(overlay, rows[0])).toEqual([3]);
      expect(clickAndGetToggled(overlay, rows[1])).toEqual([7]);
    },
  );

  it("hit-tests the rows of the frame that is on screen", () => {
    // Rebuild half: ctrl+t rebuilds the transcript lines and the row -> entry
    // map, which moves the lower badge, with no render in between - so the live
    // map no longer matches the rows still on screen. A rebuild alone never moves
    // the live scroll offset, so the scroll half below covers that.
    const overlay = makeOverlay({ hideThinkingBlock: false });
    const rows = thinkingRowsInFrame(overlay);
    expect(rows).toHaveLength(2);
    overlay.handleInput("\x14");
    expect(clickAndGetToggled(overlay, rows[1])).toEqual([7]);

    // Scroll half: a thread long enough to overflow the viewport, so the
    // bottom-anchored first frame paints the thinking badge on the last
    // transcript row. scrollTranscript() moves the live offset and only requests
    // a render, so the frame still on screen is the pre-scroll one: its badge row
    // must keep toggling, while the live offset would land this click on the
    // blank row above the badge instead.
    const scrolled = makeOverlay({ entries: threadEndingInThinking() });
    const badgeRow = thinkingRowsInFrame(scrolled)[0];
    expect(badgeRow).toBeGreaterThan(-1);
    (scrolled as any).scrollTranscript(-1);
    expect(clickAndGetToggled(scrolled, badgeRow)).toEqual([4]);

    // The next paint re-snapshots: the body rows this click added push the badge
    // past the paused window, so its old row toggles nothing.
    expect(thinkingRowsInFrame(scrolled)).toEqual([]);
    expect(clickAndGetToggled(scrolled, badgeRow)).toEqual([]);
  });

  it("ignores clicks on non-thinking rows and outside the transcript viewport", () => {
    const overlay = makeOverlay();
    const rows = thinkingRowsInFrame(overlay);
    expect(rows).toHaveLength(2);

    expect(clickAndGetToggled(overlay, rows[0] - 1)).toEqual([]); // no badge above it
    expect(clickAndGetToggled(overlay, rows[0] + 1)).toEqual([]); // no badge below it
    expect(clickAndGetToggled(overlay, 0)).toEqual([]); // frame chrome above the viewport

    // One row of scroll-up slides the bottom-anchored badge out of the viewport,
    // onto the rule row below it; the frame-row arithmetic must not follow it
    // out of the transcript.
    const scrolled = makeOverlay({ entries: threadEndingInThinking() });
    scrolled.render(80);
    (scrolled as any).scrollTranscript(-1);
    const frame = scrolled.render(80);
    expect(thinkingRowsInFrame(scrolled)).toEqual([]);
    expect(scrolled.handleMouse(clickAt(frame.length - 5))).toBeUndefined();
    expect(toggledEntryIds(scrolled)).toEqual([]);
  });

  it("folds a thinking block from its body rows, not only its badge", () => {
    // Upstream wraps a whole thinking run in one click region, and the overlay now
    // registers every row the block paints, so the body is as clickable as the
    // badge - no aiming at a two-character target in a tall block.
    const overlay = makeOverlay({ hideThinkingBlock: false });
    const rows = thinkingRowsInFrame(overlay);
    expect(transcriptRows(overlay).join("\n")).toContain("THINK-ONE");

    expect(clickAndGetToggled(overlay, rows[0] + 1)).toEqual([3]);
    expect(thinkingFolds(overlay)).toEqual(["...", ""]);
  });

  it("counts the blank row between paragraphs as part of the block, not the one after it", () => {
    // Two paragraphs leave an empty row inside the block, which belongs to it. The
    // row that separates this block from the reply below belongs to neither, so a
    // click in the gap folds nothing rather than folding whichever block is nearer.
    const overlay = makeOverlay({
      hideThinkingBlock: false,
      entries: [
        { id: 1, turnId: 1, type: "user-message", text: "q1" },
        { id: 2, turnId: 1, type: "thinking", text: "PARA-ONE\n\nPARA-TWO", streaming: false },
        { id: 3, turnId: 1, type: "assistant-text", text: "a1", streaming: false },
      ],
    });
    const badge = thinkingRowsInFrame(overlay)[0];
    const frame = overlay.render(80);
    expect(frame[badge + 1]).toContain("PARA-ONE");
    expect(frame[badge + 2].replace(/[│\s]/gu, "")).toBe(""); // the paragraph break, inside the block
    expect(frame[badge + 3]).toContain("PARA-TWO");

    expect(clickAndGetToggled(overlay, badge + 2)).toEqual([2]);
    expect(clickAndGetToggled(overlay, badge + 4)).toEqual([]); // the separator below
  });

  it("toggles overlay-wide collapse on the thinking keybinding and clears per-entry clicks", () => {
    // The main-session setting hides thinking, so both badges paint collapsed.
    const overlay = makeOverlay();
    expect(thinkingFolds(overlay)).toEqual(["...", "..."]);

    // A click expands just that block and paints its body.
    clickAndGetToggled(overlay, thinkingRowsInFrame(overlay)[0]);
    expect(thinkingFolds(overlay)).toEqual(["", "..."]);
    expect(transcriptRows(overlay).join("\n")).toContain("THINK-ONE");

    // ctrl+t while the overlay is focused expands the whole overlay.
    overlay.handleInput("\x14");
    expect(thinkingFolds(overlay)).toEqual(["", ""]);

    // The second press collapses everything, the block the click had opened
    // included: an overlay-wide toggle drops the per-entry clicks.
    overlay.handleInput("\x14");
    expect(thinkingFolds(overlay)).toEqual(["...", "..."]);
    expect(transcriptRows(overlay).join("\n")).not.toContain("THINK-ONE");
  });



  it("follows a remapped thinking keybinding and leaves ctrl+t alone", () => {
    // README promises ctrl+t follows a remapped `app.thinking.toggle`, so the
    // overlay asks the keybinding manager instead of matching a fixed byte.
    const overlay = makeOverlay({ thinkingKeys: "ctrl+g" });
    expect(thinkingFolds(overlay)).toEqual(["...", "..."]);

    overlay.handleInput("\x14");
    expect(thinkingFolds(overlay)).toEqual(["...", "..."]);

    overlay.handleInput("\x07");
    expect(thinkingFolds(overlay)).toEqual(["", ""]);
  });

  it("hands thinking back to the main thread when ctrl+t flips onto its setting", () => {
    // The override is three-state, not a latch: a second press returns the overlay
    // to following `hideThinkingBlock`, which README promises.
    let mainHidesThinking = false;
    const overlay = makeOverlay({ hideThinkingBlockSource: () => mainHidesThinking });
    expect(thinkingFolds(overlay)).toEqual(["", ""]);

    overlay.handleInput("\x14");
    expect(thinkingFolds(overlay)).toEqual(["...", "..."]);

    // Hidden here, but `false` is the main thread's own value, so the override is
    // released rather than held - visible again without touching the setting.
    overlay.handleInput("\x14");
    expect(thinkingState(overlay).defaultOverride).toBeNull();
    expect(thinkingFolds(overlay)).toEqual(["", ""]);

    // Following again means a main-session change reaches the overlay - on the
    // next transcript rebuild, the documented pickup point for the setting.
    mainHidesThinking = true;
    (overlay as any).refresh();
    expect(thinkingFolds(overlay)).toEqual(["...", "..."]);
  });

  it("reuses the memoized main setting when ctrl+t toggles instead of re-reading it", () => {
    // The base default is read once per rebuild; `toggleDefault()` compares against
    // that same memo rather than calling the (deep-copying) settings read again.
    let reads = 0;
    const overlay = makeOverlay({
      hideThinkingBlockSource: () => {
        reads++;
        return false;
      },
    });
    overlay.render(80);
    const readsAfterRender = reads;

    overlay.handleInput("\x14");
    expect(reads).toBe(readsAfterRender);
    // `false` = folded everywhere, which sits outside the main thread's "visible".
    expect(thinkingState(overlay).defaultOverride).toBe(false);
    expect(thinkingFolds(overlay)).toEqual(["...", "..."]);
  });

  it("toggles only on a single click, leaving a double click to word selection", () => {
    const overlay = makeOverlay();
    const row = thinkingRowsInFrame(overlay)[0];

    // Absent count (older Pi) and count 1 are a first click.
    expect(overlay.handleMouse(clickAt(row))?.handled).toBe(true);
    expect(toggledEntryIds(overlay)).toEqual([3]);
    thinkingState(overlay).overrides.clear();
    expect(overlay.handleMouse(clickAt(row, 1))?.handled).toBe(true);
    expect(toggledEntryIds(overlay)).toEqual([3]);

    // The second click of a double click belongs to Pi's word selection.
    thinkingState(overlay).overrides.clear();
    expect(overlay.handleMouse(clickAt(row, 2))).toBeUndefined();
    expect(toggledEntryIds(overlay)).toEqual([]);
  });

  it("keeps following when a click expands a thinking block at the bottom", () => {
    // An expand only adds rows, so it must not pause follow: a paused view left
    // above the new, longer bottom can never re-arm on its own, and the rest of
    // the stream would scroll out of sight.
    const thread = threadEndingInThinking();
    const overlay = makeOverlay({ entries: thread }); // thinking hidden: the click expands

    const rows = thinkingRowsInFrame(overlay);
    expect(rows).toHaveLength(1);
    expect(overlay.handleMouse(clickAt(rows[0]))?.handled).toBe(true);

    thread.push({ id: 5, turnId: 2, type: "assistant-text", text: "STREAMED-LAST", streaming: false });
    overlay.refresh();

    const afterStream = transcriptRows(overlay).join("\n");
    expect(afterStream).toContain("STREAMED-LAST");
    // The click really did expand the block it followed onto.
    expect(afterStream).toContain("THREE");
  });

  it("keeps the reading position when a click expands thinking above the bottom", () => {
    // Mirror of the expand-at-bottom case: an expand must leave follow alone in
    // both scroll states. Re-arming follow on an expand would snap a view the
    // user parked above the bottom onto the new, longer bottom.
    const thread = threadWithThinkingAboveBottom(40);
    const overlay = makeOverlay({ entries: thread }); // thinking hidden: the click expands

    // First paint establishes the bottom-anchored offset that scroll starts from.
    overlay.render(80);
    (overlay as any).scrollTranscript(-40);
    overlay.render(80);
    const row = thinkingRowsInFrame(overlay)[0];
    expect(row).toBeGreaterThan(-1);
    expect(overlay.handleMouse(clickAt(row))?.handled).toBe(true);
    expect(toggledEntryIds(overlay)).toEqual([2]);

    thread.push({ id: 4, turnId: 1, type: "assistant-text", text: "STREAMED-LAST", streaming: false });
    overlay.refresh();

    const after = transcriptRows(overlay).join("\n");
    // Still parked where the reading stopped, on the block that was expanded,
    // not dragged to the bottom by the rows the expand and the stream added.
    expect(after).toContain("THREE");
    expect(after).not.toContain("STREAMED-LAST");
  });

  it("keeps the reading position when a click collapses thinking above the bottom", () => {
    // The collapse direction is the one that shortens the transcript, so it is
    // where a stray follow change would surface: the parked view must stay put.
    const thread = threadWithThinkingAboveBottom(40);
    const overlay = makeOverlay({ entries: thread, hideThinkingBlock: false });

    overlay.render(80);
    (overlay as any).scrollTranscript(-40);
    expect(overlay.render(80).join("\n")).toContain("TWO"); // the block is on screen
    const row = thinkingRowsInFrame(overlay)[0];
    expect(row).toBeGreaterThan(-1);
    expect(overlay.handleMouse(clickAt(row))?.handled).toBe(true);

    thread.push({ id: 4, turnId: 1, type: "assistant-text", text: "STREAMED-LAST", streaming: false });
    overlay.refresh();

    const after = transcriptRows(overlay).join("\n");
    expect(after).not.toContain("TWO"); // the click did collapse it
    expect(after).not.toContain("STREAMED-LAST"); // and the view did not start following
  });

  it("resumes following when you submit while reading above the bottom", () => {
    const thread = threadEndingInThinking();
    const overlay = makeOverlay({ entries: thread, hideThinkingBlock: false });

    // Scrolling up is what pauses follow; park the view above the bottom first.
    overlay.render(80);
    (overlay as any).scrollTranscript(-40);
    overlay.render(80);

    // Submitting re-arms follow, so the next line is scrolled into view.
    (overlay as any).input.onSubmit?.("next question");
    thread.push({ id: 5, turnId: 2, type: "assistant-text", text: "STREAMED-LAST", streaming: false });
    overlay.refresh();

    expect(transcriptRows(overlay).join("\n")).toContain("STREAMED-LAST");
  });

  it("keeps following when ctrl+t expands thinking blocks at the bottom", () => {
    // The keybinding sibling of the click path: un-hiding grows the transcript,
    // and a bottom-anchored view keeps following it to the new bottom.
    const thread = threadEndingInThinking();
    const overlay = makeOverlay({ entries: thread }); // thinking hidden: ctrl+t shows it
    overlay.render(80);

    overlay.handleInput("\x14");

    thread.push({ id: 5, turnId: 2, type: "assistant-text", text: "STREAMED-LAST", streaming: false });
    overlay.refresh();

    const afterStream = transcriptRows(overlay).join("\n");
    expect(afterStream).toContain("STREAMED-LAST");
    // The keybinding really did expand the blocks it followed onto.
    expect(afterStream).toContain("THREE");
  });

  it("resets the thinking state when the thread is replaced", () => {
    // Entry ids restart at 1, so a surviving per-block click or overlay-wide
    // override would hide a block of the new thread that the user never
    // collapsed. The two kinds of state are seeded in turn: ctrl+t clears the
    // per-block clicks itself, which would leave that reset nothing to lose.
    const { overlay, replace } = makeSwappableOverlay(singleThinkingThread("OLD-THINK"), { hideThinkingBlock: false });
    const row = thinkingRowsInFrame(overlay)[0];
    expect(row).toBeGreaterThan(-1);

    overlay.handleMouse(clickAt(row));
    replace(singleThinkingThread("NEW-THINK"));
    expect(thinkingFolds(overlay)).toEqual([""]);
    expect(overlay.render(80).join("\n")).toContain("NEW-THINK");

    overlay.handleInput("\x14");
    replace(singleThinkingThread("NEWER-THINK"));
    expect(thinkingFolds(overlay)).toEqual([""]);
    expect(overlay.render(80).join("\n")).toContain("NEWER-THINK");
  });
});
