import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initTheme, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { KeybindingsManager, Text, TUI_KEYBINDINGS, TuiAltScreen, type Terminal, type TUI, type TuiMouseEvent } from "@earendil-works/pi-tui";
import { BtwOverlayComponent } from "../extensions/btw";

initTheme("dark", false);

type Transcript = ReturnType<ConstructorParameters<typeof BtwOverlayComponent>[3]>;

function fixture(widthMode: "window" | "full" = "window", short = false, tui?: TUI) {
  const requestRender = vi.fn();
  const write = vi.fn();
  const submit = vi.fn();
  const dismiss = vi.fn();
  const theme = {
    fg: (_color: string, text: string) => text,
    bg: (_color: string, text: string) => text,
    bold: (text: string) => text,
  } as ExtensionContext["ui"]["theme"];
  const entries: Transcript = [{
    id: 1, turnId: 1, type: "assistant-text", streaming: false,
    text: Array.from({ length: short ? 1 : 80 }, (_, index) => `line ${String(index).padStart(3, "0")}`).join("\n"),
  }];
  const overlay = new BtwOverlayComponent(
    tui ?? { mode: "fullscreen", requestRender, terminal: { write } } as unknown as TUI,
    theme, new KeybindingsManager(TUI_KEYBINDINGS), () => entries, () => null,
    () => "contextual", () => widthMode, submit, dismiss, vi.fn(), vi.fn(),
  );
  overlay.focused = true;
  return { overlay, entries, requestRender, write, submit, dismiss };
}

function mouseEvent(type: TuiMouseEvent["type"], wheelDelta?: number): TuiMouseEvent {
  return {
    type, button: "none" as const, x: 10, y: 5, screenX: 20, screenY: 7,
    width: 80, height: 23, shift: false, alt: false, ctrl: false, wheelDelta,
  };
}

function visibleText(overlay: BtwOverlayComponent) {
  return overlay.render(80).join("\n");
}

function hiddenLines(overlay: BtwOverlayComponent) {
  const match = visibleText(overlay).match(/↑(\d+) ↓(\d+)/);
  return match ? { above: Number(match[1]), below: Number(match[2]) } : { above: 0, below: 0 };
}

let originalRows: PropertyDescriptor | undefined;
beforeEach(() => {
  originalRows = Object.getOwnPropertyDescriptor(process.stdout, "rows");
  Object.defineProperty(process.stdout, "rows", { value: 30, configurable: true });
});
afterEach(() => {
  if (originalRows) Object.defineProperty(process.stdout, "rows", originalRows);
  else Reflect.deleteProperty(process.stdout, "rows");
});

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

  it("does not consume non-wheel pointer events or steal keyboard focus", () => {
    const { overlay } = fixture();
    overlay.focused = false;
    const before = visibleText(overlay);
    for (const type of ["press", "release", "move", "drag", "click"] as const) {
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
  let input: (data: string) => void = () => { throw new Error("Terminal not started"); };
  const terminal = {
    columns: 100, rows: 30, kittyProtocolActive: false,
    start: (onInput: (data: string) => void) => { input = onInput; },
    stop: vi.fn(), write: vi.fn(), drainInput: async () => {},
    moveBy: vi.fn(), hideCursor: vi.fn(), showCursor: vi.fn(),
    clearLine: vi.fn(), clearFromCursor: vi.fn(), clearScreen: vi.fn(),
    setTitle: vi.fn(), setProgress: vi.fn(), setProgramStatus: vi.fn(),
  } as Terminal;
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
