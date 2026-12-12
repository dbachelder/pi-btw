import { describe, expect, it, vi } from "vitest";
import { Text, TuiAltScreen, type Terminal, type TUI, type TuiMouseEvent } from "@earendil-works/pi-tui";
import { BtwOverlayComponent } from "../extensions/btw";
import { makeOverlay, pinTerminalRows } from "./helpers/overlay-harness";

type Transcript = ReturnType<ConstructorParameters<typeof BtwOverlayComponent>[3]>;

function fixture(widthMode: "window" | "full" = "window", short = false, tui?: TUI) {
  const requestRender = vi.fn();
  const write = vi.fn();
  const submit = vi.fn();
  const dismiss = vi.fn();
  const entries: Transcript = [{
    id: 1, turnId: 1, type: "assistant-text", streaming: false,
    text: Array.from({ length: short ? 1 : 80 }, (_, index) => `line ${String(index).padStart(3, "0")}`).join("\n"),
  }];
  const overlay = makeOverlay({
    tui: tui ?? ({ mode: "fullscreen", requestRender, terminal: { write } } as unknown as TUI),
    widthMode,
    entries,
    submit,
    dismiss,
  });
  overlay.focused = true;
  return { overlay, entries, requestRender, write, submit, dismiss };
}

function mouseEvent(type: TuiMouseEvent["type"], wheelDelta?: number): TuiMouseEvent {
  return {
    type, button: "none" as const, x: 10, y: 5, screenX: 20, screenY: 7,
    width: 80, height: 23, shift: false, alt: false, ctrl: false, wheelDelta,
  };
}

/** A terminal stand-in whose `input` feeds bytes to whatever `start` was given. */
function fakeTerminal(): { terminal: Terminal; input: (data: string) => void } {
  let onInput: (data: string) => void = () => { throw new Error("Terminal not started"); };
  const terminal = {
    columns: 100, rows: 30, kittyProtocolActive: false,
    start: (input: (data: string) => void) => { onInput = input; },
    stop: vi.fn(), write: vi.fn(), drainInput: async () => {},
    moveBy: vi.fn(), hideCursor: vi.fn(), showCursor: vi.fn(),
    clearLine: vi.fn(), clearFromCursor: vi.fn(), clearScreen: vi.fn(),
    setTitle: vi.fn(), setProgress: vi.fn(), setProgramStatus: vi.fn(),
  } as Terminal;
  return { terminal, input: (data) => onInput(data) };
}

/**
 * A thread whose two clickable blocks both start folded away: thinking hidden by
 * the main thread's setting, and a seven-line result cut to the preview. Used by
 * the fullscreen click test, which has to start from a fold the click can undo.
 */
function foldFixture(tui: TUI) {
  const entries: Transcript = [
    { id: 1, turnId: 1, type: "thinking", text: "THINK-BODY", streaming: false },
    { id: 2, turnId: 1, type: "tool-call", toolCallId: "call-1", toolName: "read", args: "package.json" },
    {
      id: 3, turnId: 1, type: "tool-result", toolCallId: "call-1", toolName: "read",
      content: "L1\nL2\nL3\nL4\nL5\nL6\nL7", isError: false, streaming: false,
    },
  ];
  const overlay = makeOverlay({ tui, hideThinkingBlock: true, entries });
  overlay.focused = true;
  return { overlay, entries };
}

function visibleText(overlay: BtwOverlayComponent) {
  return overlay.render(80).join("\n");
}

/**
 * Fullscreen click plumbing. The overlay is mounted in a real `TuiAltScreen` and
 * driven with raw SGR bytes, because the load-bearing premise of the clickable
 * transcript rows is that Pi's own dispatcher turns a press/release pair into a
 * `click` event and hands it back to the overlay under the pointer. Handing
 * `handleMouse` a hand-built event would only re-test the component, which
 * tests/btw.collapse.test.ts already does.
 */
async function mountFullscreen(create: (tui: TUI) => BtwOverlayComponent) {
  vi.useFakeTimers();
  const { terminal, input } = fakeTerminal();
  const tui = new TuiAltScreen(terminal, false, undefined, { wheelScrollLines: 3 });
  const overlay = create(tui);
  const handle = tui.showOverlay(overlay, { row: 1, col: 10, width: 80 });
  tui.addChild(new Text(Array.from({ length: 60 }, (_, index) => `main ${index}`).join("\n"), 0, 0));
  tui.start();
  await vi.advanceTimersByTimeAsync(40);
  const bounds = handle.getBounds();
  if (!bounds) throw new Error("Expected overlay bounds after the first render");

  const deliveredClicks: TuiMouseEvent[] = [];
  const paintClick = overlay.handleMouse.bind(overlay);
  vi.spyOn(overlay, "handleMouse").mockImplementation((event: TuiMouseEvent) => {
    if (event.type === "click") deliveredClicks.push(event);
    return paintClick(event);
  });

  /** Frame position of a painted needle, with the column inside the word. */
  const locate = (needle: string) => {
    const frame = overlay.render(80);
    const row = frame.findIndex((line) => line.includes(needle));
    if (row < 0) throw new Error(`Expected a frame row containing ${needle}`);
    return { row, col: frame[row].indexOf(needle) + 1 };
  };

  /**
   * One left-button press and release at a frame position. SGR coordinates are
   * 1-based and absolute, so the overlay's screen origin is added to the frame
   * position; Pi maps them back to `screenX - layout.col` for the component.
   */
  const clickAt = (point: { row: number; col: number }) => {
    const col = bounds.col + point.col + 1;
    const row = bounds.row + point.row + 1;
    input(`\x1b[<0;${col};${row}M`);
    input(`\x1b[<0;${col};${row}m`);
  };

  return {
    tui,
    overlay,
    bounds,
    deliveredClicks,
    locate,
    clickAt,
    settle: () => vi.advanceTimersByTimeAsync(40),
    dispose: () => {
      handle.hide();
      overlay.dispose();
      tui.stop();
      vi.useRealTimers();
    },
  };
}

function hiddenLines(overlay: BtwOverlayComponent) {
  const match = visibleText(overlay).match(/↑(\d+) ↓(\d+)/);
  return match ? { above: Number(match[1]), below: Number(match[2]) } : { above: 0, below: 0 };
}

pinTerminalRows(30);

describe("BTW overlay mouse scrolling", () => {
  it.each(["window", "full"] as const)("consumes normalized wheel events and scrolls the %s overlay", (widthMode) => {
    const { overlay, write, requestRender, submit, dismiss } = fixture(widthMode);
    overlay.setDraft("keep this draft");
    const initial = hiddenLines(overlay);
    const result = overlay.handleMouse(mouseEvent("wheel", -3));
    expect(result?.handled).toBe(true);
    expect(result?.target.component).toBe(overlay);
    expect(result?.target).toMatchObject({ originX: 10, originY: 2, width: 80, height: 23 });
    expect(hiddenLines(overlay)).toEqual({ above: initial.above - 3, below: 3 });
    overlay.handleMouse(mouseEvent("wheel", 2));
    expect(hiddenLines(overlay)).toEqual({ above: initial.above - 1, below: 1 });
    expect(overlay.getDraft()).toBe("keep this draft");
    expect(overlay.focused).toBe(true);
    expect(requestRender).toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
    expect(submit).not.toHaveBeenCalled();
    expect(dismiss).not.toHaveBeenCalled();
  });

  it("consumes wheel events at both boundaries instead of leaking to the main transcript", () => {
    const { overlay } = fixture();
    const bottom = visibleText(overlay);
    expect(overlay.handleMouse(mouseEvent("wheel", 1000))?.handled).toBe(true);
    expect(visibleText(overlay)).toBe(bottom);
    expect(overlay.handleMouse(mouseEvent("wheel", -1000))?.handled).toBe(true);
    const top = visibleText(overlay);
    expect(hiddenLines(overlay).above).toBe(0);
    expect(overlay.handleMouse(mouseEvent("wheel", -3))?.handled).toBe(true);
    expect(visibleText(overlay)).toBe(top);
  });

  it("consumes empty and zero-delta wheels even when the transcript cannot scroll", () => {
    const { overlay } = fixture("window", true);
    const before = visibleText(overlay);
    for (const delta of [-3, 3, 0, undefined]) {
      expect(overlay.handleMouse(mouseEvent("wheel", delta))?.handled).toBe(true);
      expect(visibleText(overlay)).toBe(before);
    }
  });

  it("leaves non-wheel pointer events alone and does not steal keyboard focus", () => {
    // Only the wheel belongs to the overlay's scroll handling. Clicks are
    // deliberately NOT asserted here any more: this diff gives the thinking and
    // tool-result header rows a click handler, so "a click is never consumed" is
    // no longer an invariant of this component. What a click may and may not
    // toggle is covered by tests/btw.collapse.test.ts.
    const { overlay } = fixture();
    overlay.focused = false;
    const before = visibleText(overlay);
    for (const type of ["press", "release", "move", "drag"] as const) {
      expect(overlay.handleMouse(mouseEvent(type))).toBeUndefined();
    }
    expect(visibleText(overlay)).toBe(before);
    expect(overlay.handleMouse(mouseEvent("wheel", -3))?.handled).toBe(true);
    expect(overlay.focused).toBe(false);
  });

  it("retains raw SGR and keyboard scrolling for older Pi versions and regular mode", () => {
    const { overlay } = fixture();
    const initial = hiddenLines(overlay);
    overlay.handleInput("\x1b[<64;12;8M");
    expect(hiddenLines(overlay).above).toBe(initial.above - 3);
    overlay.handleInput("\x1b[<65;12;8M");
    expect(hiddenLines(overlay)).toEqual(initial);
    overlay.handleInput("\x1b[A");
    expect(hiddenLines(overlay).below).toBe(1);
    overlay.handleInput("\x1b[B");
    expect(hiddenLines(overlay)).toEqual(initial);
    overlay.handleInput("\x1b[5~");
    expect(hiddenLines(overlay).below).toBeGreaterThan(1);
    overlay.handleInput("\x1b[6~");
    expect(hiddenLines(overlay)).toEqual(initial);
  });

  it("pauses following streamed output while scrolled up and resumes at the bottom", () => {
    const { overlay, entries } = fixture();
    visibleText(overlay);
    overlay.handleMouse(mouseEvent("wheel", -3));
    const scrolled = visibleText(overlay);
    const entry = entries[0];
    if (entry.type !== "assistant-text") throw new Error("Expected an assistant text fixture");
    entry.text += "\nnew streamed line";
    overlay.refresh();
    expect(hiddenLines(overlay).below).toBe(4);
    expect(visibleText(overlay).split("\n").slice(4, 18)).toEqual(scrolled.split("\n").slice(4, 18));
    overlay.handleMouse(mouseEvent("wheel", 1000));
    expect(hiddenLines(overlay).below).toBe(0);
    entry.text += "\nnext streamed line";
    overlay.refresh();
    expect(visibleText(overlay)).toContain("next streamed line");
    expect(hiddenLines(overlay).below).toBe(0);
  });

  it("scrolls the transcript without changing slash completion or the draft", () => {
    const { overlay } = fixture();
    overlay.setDraft("/");
    const before = visibleText(overlay);
    const selected = before.split("\n").find((line) => line.includes("→ /btw "));
    expect(selected).toBeDefined();
    overlay.handleMouse(mouseEvent("wheel", -3));
    expect(visibleText(overlay).split("\n").find((line) => line.includes("→ /btw "))).toBe(selected);
    expect(overlay.getDraft()).toBe("/");
    expect(hiddenLines(overlay).below).toBe(3);
  });
});

it("routes real fullscreen wheel input to BTW without scrolling the main viewport", async () => {
  vi.useFakeTimers();
  const { terminal, input } = fakeTerminal();
  const tui = new TuiAltScreen(terminal, false, undefined, { wheelScrollLines: 3 });
  const { overlay } = fixture("window", false, tui);
  const handle = tui.showOverlay(overlay, { row: 1, col: 10, width: 80 });
  try {
    tui.addChild(new Text(Array.from({ length: 100 }, (_, index) => `main ${index}`).join("\n"), 0, 0));
    tui.start();
    await vi.advanceTimersByTimeAsync(40);
    const initialMainTop = tui.viewportTop;
    expect(initialMainTop).toBeGreaterThan(0);
    const bounds = handle.getBounds();
    expect(bounds).toBeDefined();
    const initialOverlay = hiddenLines(overlay);
    const rawInput = vi.spyOn(overlay, "handleInput");
    input(`\x1b[<64;${bounds!.col + 6};${bounds!.row + 6}M`);
    await vi.advanceTimersByTimeAsync(40);
    expect(hiddenLines(overlay).above).toBe(initialOverlay.above - 3);
    expect(tui.viewportTop).toBe(initialMainTop);
    expect(rawInput).not.toHaveBeenCalled();

    // Release keyboard focus to the main view before scrolling outside BTW.
    // Pi 0.85.x forwards unhandled wheels to a focused overlay, whereas newer
    // Pi versions route them to the underlying viewport.
    handle.unfocus();
    input("\x1b[<64;1;30M");
    await vi.advanceTimersByTimeAsync(40);
    expect(tui.viewportTop).toBe(initialMainTop - 3);
    expect(hiddenLines(overlay).above).toBe(initialOverlay.above - 3);

    // A visible but unfocused BTW window must scroll under the pointer without
    // reclaiming the main editor's keyboard focus.
    input(`\x1b[<64;${bounds!.col + 6};${bounds!.row + 6}M`);
    await vi.advanceTimersByTimeAsync(40);
    expect(handle.isFocused()).toBe(false);
    expect(hiddenLines(overlay).above).toBe(initialOverlay.above - 6);
    expect(tui.viewportTop).toBe(initialMainTop - 3);
  } finally {
    handle.hide();
    overlay.dispose();
    tui.stop();
    vi.useRealTimers();
  }
});

describe("BTW overlay clicks through the real fullscreen dispatcher", () => {
  it("expands a folded thinking block and tool result from SGR press and release bytes", async () => {
    const harness = await mountFullscreen((tui) => foldFixture(tui).overlay);
    try {
      // Both blocks start folded: thinking by the main thread's setting, the
      // result by the preview cut. Nothing but a click can open them here.
      expect(visibleText(harness.overlay)).not.toContain("THINK-BODY");
      expect(visibleText(harness.overlay)).toContain("... (ctrl+o to expand)");

      const badge = harness.locate("Thinking");
      harness.clickAt(badge);
      await harness.settle();

      // The premise this whole feature rests on: Pi turned the byte pair into one
      // left click and handed it back with overlay-local coordinates - the frame
      // row that was clicked, not the screen row - rather than keeping it as text
      // selection or routing it to the main viewport.
      expect(harness.deliveredClicks.map((event) => [event.button, event.clickCount ?? 1, event.y, event.x]))
        .toEqual([["left", 1, badge.row, badge.col]]);
      expect(visibleText(harness.overlay)).toContain("THINK-BODY");

      // The thinking body was inserted above the tool block, so its badge sits on
      // another frame row now - re-locate it the way the user re-aims the mouse.
      // The aim here is a *preview* row rather than the badge: the whole block is a
      // click target, and this proves the dispatcher hands those rows back too.
      harness.clickAt(harness.locate("L3"));
      await harness.settle();
      expect(harness.deliveredClicks).toHaveLength(2);
      const painted = visibleText(harness.overlay);
      expect(painted).toContain("L7");
      expect(painted).not.toContain("to expand");
    } finally {
      harness.dispose();
    }
  });

  it("leaves the second click of a double click to Pi's word selection", async () => {
    const harness = await mountFullscreen((tui) => foldFixture(tui).overlay);
    try {
      const badge = harness.locate("Thinking");
      harness.clickAt(badge);
      await harness.settle();
      expect(harness.deliveredClicks).toHaveLength(1); // guards the phase below against vacuity
      expect(visibleText(harness.overlay)).toContain("THINK-BODY");

      // The same point again inside the double-click window. What actually happens
      // is that Pi spends the second press on word selection, so the overlay sees
      // no second click at all; were a future Pi to forward it, it has to arrive
      // labelled as a double click, which handleMouse refuses. Both branches have
      // to leave the block open: selecting a word must not fold the block back.
      harness.clickAt(badge);
      await harness.settle();
      const second = harness.deliveredClicks[1];
      if (second === undefined) {
        expect(harness.deliveredClicks).toHaveLength(1);
      } else {
        expect(second.clickCount ?? 1).toBeGreaterThan(1);
      }
      const painted = visibleText(harness.overlay);
      expect(painted).toContain("THINK-BODY");
      expect(painted).not.toContain("Thinking ...");
    } finally {
      harness.dispose();
    }
  });
});
