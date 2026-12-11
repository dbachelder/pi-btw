import { describe, expect, it, vi } from "vitest";
import { CURSOR_MARKER, Input, Text, TuiAltScreen, visibleWidth, type Terminal, type TUI } from "@earendil-works/pi-tui";
import { makeOverlay, pinTerminalRows } from "./helpers/overlay-harness";

function fixture(mode: "window" | "full", tui?: TUI) {
  return makeOverlay({ tui, widthMode: mode });
}

function cursorPosition(lines: readonly string[]) {
  const positions = lines.flatMap((line, row) => {
    const index = line.indexOf(CURSOR_MARKER);
    return index < 0 ? [] : [{ row, col: visibleWidth(line.slice(0, index)) }];
  });
  expect(positions).toHaveLength(1);
  return positions[0];
}

pinTerminalRows(30);

describe("BTW IME cursor positioning", () => {
  const cases = (["window", "full"] as const).flatMap((mode) =>
    [24, 40, 80].flatMap((width) => ["", "中文，abc🙂e\u0301", "中文🙂abcdef".repeat(20)].map((draft) => ({ mode, width, draft }))));

  it.each(cases)("preserves one focused cursor marker without changing the $mode frame at width $width (draft $draft)", ({ mode, width, draft }) => {
    const overlay = fixture(mode);
    overlay.focused = true;
    overlay.setDraft(draft);
    const lines = overlay.render(width);
    const cursor = cursorPosition(lines);
    const inputRow = lines.length - 3;
    expect(cursor.row).toBe(inputRow);
    expect(lines.every((line) => visibleWidth(line) <= width)).toBe(true);
    expect(visibleWidth(lines[inputRow])).toBe(width);
    if (mode === "window") {
      expect(lines[inputRow].startsWith("│")).toBe(true);
      expect(lines[inputRow].endsWith("│")).toBe(true);
    } else {
      expect(lines[inputRow]).not.toContain("│");
    }
    const nativeInput = new Input();
    nativeInput.focused = true;
    nativeInput.handleInput(`\x1b[200~${draft}\x1b[201~`);
    const borderWidth = mode === "window" ? 1 : 0;
    const nativeCursor = cursorPosition(nativeInput.render(width - borderWidth * 2));
    expect(cursor.col).toBe(borderWidth + nativeCursor.col);
    expect(overlay.focused).toBe(true);
    expect(overlay.getDraft()).toBe(draft);
  });

  it.each(["window", "full"] as const)("moves the $mode cursor with editing and suppresses it while unfocused", (mode) => {
    const overlay = fixture(mode);
    overlay.focused = true;
    overlay.setDraft("中文abc");
    const initial = cursorPosition(overlay.render(80));
    overlay.handleInput("\x1b[D");
    expect(cursorPosition(overlay.render(80)).col).toBe(initial.col - 1);
    overlay.handleInput("\x7f");
    expect(overlay.getDraft()).toBe("中文ac");
    expect(cursorPosition(overlay.render(80)).col).toBe(initial.col - 2);
    overlay.focused = false;
    expect(overlay.render(80).join("\n")).not.toContain(CURSOR_MARKER);
    overlay.focused = true;
    expect(cursorPosition(overlay.render(80)).col).toBe(initial.col - 2);
  });

  it.each(["window", "full"] as const)("keeps the real terminal cursor at the $mode composer during background redraws", async (mode) => {
    vi.useFakeTimers();
    const write = vi.fn();
    const terminal = {
      columns: 100, rows: 30, kittyProtocolActive: false,
      start: vi.fn(), stop: vi.fn(), write, drainInput: async () => {},
      moveBy: vi.fn(), hideCursor: vi.fn(), showCursor: vi.fn(),
      clearLine: vi.fn(), clearFromCursor: vi.fn(), clearScreen: vi.fn(),
      setTitle: vi.fn(), setProgress: vi.fn(), setProgramStatus: vi.fn(),
    } as Terminal;
    const tui = new TuiAltScreen(terminal);
    const mainOutput = new Text("main background tick 1", 0, 0);
    const mainInput = new Input();
    tui.addChild(new Text(Array.from({ length: 40 }, (_, index) => `main line ${index}`).join("\n"), 0, 0));
    tui.addChild(mainOutput);
    tui.addChild(mainInput);
    tui.setFocus(mainInput);
    const overlay = fixture(mode, tui);
    overlay.setDraft("中文abc");
    const width = mode === "window" ? 80 : 100;
    const handle = tui.showOverlay(overlay, { row: 1, col: mode === "window" ? 10 : 0, width });
    const terminalCursor = () => {
      const last = write.mock.calls.at(-1)?.[0] as string;
      const positions = [...last.matchAll(/\x1b\[(\d+);(\d+)H/g)];
      const match = positions.at(-1);
      expect(match).toBeDefined();
      return { row: Number(match![1]), col: Number(match![2]) };
    };
    try {
      tui.start();
      await vi.advanceTimersByTimeAsync(40);
      const bounds = handle.getBounds();
      expect(bounds).toBeDefined();
      const composerCursor = cursorPosition(overlay.render(width));
      const expected = { row: bounds!.row + composerCursor.row + 1, col: bounds!.col + composerCursor.col + 1 };
      expect(terminalCursor()).toEqual(expected);
      expect(mainInput.focused).toBe(false);
      for (let tick = 2; tick <= 4; tick++) {
        mainOutput.setText(`main background tick ${tick}`);
        tui.requestRender();
        await vi.advanceTimersByTimeAsync(40);
        expect(terminalCursor()).toEqual(expected);
      }
      handle.unfocus({ target: mainInput });
      tui.requestRender();
      await vi.advanceTimersByTimeAsync(40);
      expect(mainInput.focused).toBe(true);
      expect(overlay.render(width).join("\n")).not.toContain(CURSOR_MARKER);
      expect(terminalCursor().row).toBe(terminal.rows);
    } finally {
      handle.hide();
      overlay.dispose();
      tui.stop();
      vi.useRealTimers();
    }
  });
});
