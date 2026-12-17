/**
 * Shared scaffolding for the overlay suites: a pass-through theme, the real
 * KeybindingsManager extended with the fold actions pi-coding-agent declares, an
 * overlay factory, the click and viewport helpers the hit-test suites need, and the
 * terminal-height pin, which keeps viewport-derived row bounds from drifting with
 * the height of the terminal running the suite.
 */
import { initTheme, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { KeybindingsManager, TUI_KEYBINDINGS, type KeyId, type TUI, type TuiMouseEvent } from "@earendil-works/pi-tui";
import { afterEach, beforeEach, vi } from "vitest";
import { BtwOverlayComponent } from "../../extensions/btw";

initTheme("dark", false);

/** Painting is not what most of these tests assert on, so every style is a no-op. */
export const plainTheme = {
  fg: (_name: string, text: string) => text,
  bg: (_name: string, text: string) => text,
  italic: (text: string) => text,
  bold: (text: string) => text,
} as ExtensionContext["ui"]["theme"];

export type OverlayOptions = {
  tui?: TUI;
  widthMode?: "window" | "full";
  heightMode?: "window" | "full";
  /** false = thinking renders expanded, like a main session that shows thinking. */
  hideThinkingBlock?: boolean;
  /** Live main-session setting, for tests that change it while the overlay is open. */
  hideThinkingBlockSource?: () => boolean;
  thinkingKeys?: KeyId | KeyId[];
  toolKeys?: KeyId | KeyId[];
  /** Other pi-coding-agent actions, e.g. `app.clear`. */
  keys?: Record<string, KeyId | KeyId[]>;
  /** Paint theme; a test that asserts on a colour marks it up here. */
  theme?: ExtensionContext["ui"]["theme"];
  entries?: any[];
  /** Replaces the transcript source; used to model /btw:new swapping the array. */
  readEntries?: () => any[];
  /** Replaces the fold-aware manager, e.g. with pi-tui's plain table to model unknown actions. */
  keybindings?: KeybindingsManager;
  submit?: () => void;
  dismiss?: () => void;
};

/**
 * `app.thinking.toggle` and `app.tools.expand` are declared by pi-coding-agent,
 * whose KeybindingsManager subclass is not exported, so extend pi-tui's real table
 * with pi's default keys instead of stubbing matches()/getKeys(). Pass [] for an
 * action the user unbound: unknown-to-pi-tui ids match nothing and resolve no keys.
 */
export function foldKeybindings(options: Pick<OverlayOptions, "thinkingKeys" | "toolKeys" | "keys"> = {}): KeybindingsManager {
  const actions: Record<string, { defaultKeys: KeyId | KeyId[]; description: string }> = {};
  for (const [id, keys] of Object.entries(options.keys ?? {})) {
    actions[id] = { defaultKeys: keys, description: id };
  }
  return new KeybindingsManager({
    ...TUI_KEYBINDINGS,
    "app.thinking.toggle": { defaultKeys: options.thinkingKeys ?? "ctrl+t", description: "Toggle thinking blocks" },
    "app.tools.expand": { defaultKeys: options.toolKeys ?? "ctrl+o", description: "Toggle tool output" },
    ...actions,
  });
}

export function makeOverlay(options: OverlayOptions = {}): BtwOverlayComponent {
  const transcriptEntries = options.entries ?? [];
  const hideThinkingBlock = options.hideThinkingBlockSource ?? (() => options.hideThinkingBlock ?? true);

  return new BtwOverlayComponent(
    options.tui ??
      ({
        mode: "fullscreen",
        requestRender: vi.fn(),
        // The overlay reads the live terminal first, so the fake reports the pinned rows instead
        // of leaving the field off and routing every height test through the stdout fallback.
        terminal: {
          write: vi.fn(),
          get rows() {
            return process.stdout.rows;
          },
        },
      } as unknown as TUI),
    options.theme ?? plainTheme,
    options.keybindings ?? foldKeybindings(options),
    options.readEntries ?? (() => transcriptEntries),
    () => null,
    () => "contextual",
    () => options.widthMode ?? "window",
    options.submit ?? (() => {}),
    options.dismiss ?? (() => {}),
    () => {},
    () => {},
    () => "local",
    hideThinkingBlock,
    () => options.heightMode ?? "window",
    () => {},
  );
}

export function clickAt(y: number, clickCount?: number): TuiMouseEvent {
  // A real overlay is inset from the terminal edges, so screen coords are offset
  // from the frame-local ones the hit-test reads; aliasing them would let a click
  // be matched against absolute rows and keep the suite green.
  return {
    type: "click",
    button: "left",
    x: 5,
    y,
    screenX: 15,
    screenY: y + 2,
    width: 80,
    height: 24,
    shift: false,
    alt: false,
    ctrl: false,
    ...(clickCount === undefined ? {} : { clickCount }),
  };
}

/**
 * The transcript viewport of a rendered frame, i.e. the rows the scroll offset
 * selects. Frame chrome is 4 rows above the viewport and 5 below it.
 */
export function transcriptRows(overlay: BtwOverlayComponent, width = 80): string[] {
  const frame = overlay.render(width);
  return frame.slice(4, frame.length - 5);
}

/** The same viewport joined into one string, for the substring assertions. */
export function transcriptText(overlay: BtwOverlayComponent, width = 80): string {
  return transcriptRows(overlay, width)
    .map((line) => line.replace(/^│/, "").replace(/│$/, ""))
    .join("\n");
}

/** Overlay over a replaceable thread; `replace` swaps it and rebuilds, without repainting. */
export function makeSwappableOverlay(initial: any[], options: OverlayOptions = {}) {
  let thread = initial;
  const overlay = makeOverlay({ ...options, readEntries: () => thread });
  return {
    overlay,
    replace(next: any[]) {
      thread = next;
      (overlay as any).refresh();
    },
  };
}

/** Long filler text, so a transcript overflows the viewport. */
export function fillerRows(count: number, prefix = "pad"): string {
  return Array.from({ length: count }, (_, i) => `${prefix}-${i}`).join("\n");
}

/** Two turns, each with one thinking block that is not streaming. */
export function twoTurnThinkingThread(): any[] {
  return [
    { id: 1, turnId: 1, type: "turn-boundary", phase: "start" },
    { id: 2, turnId: 1, type: "user-message", text: "q1" },
    { id: 3, turnId: 1, type: "thinking", text: "THINK-ONE", streaming: false },
    { id: 4, turnId: 1, type: "assistant-text", text: "a1", streaming: false },
    { id: 5, turnId: 1, type: "turn-boundary", phase: "end", outcome: "completed" },
    { id: 6, turnId: 2, type: "user-message", text: "q2" },
    { id: 7, turnId: 2, type: "thinking", text: "THINK-TWO", streaming: false },
    { id: 8, turnId: 2, type: "assistant-text", text: "a2", streaming: false },
  ];
}

/** Overrides process.stdout.rows for the current test; pinTerminalRows() restores it. */
export function setTerminalRows(rows: number): void {
  Object.defineProperty(process.stdout, "rows", { value: rows, configurable: true });
}

/** Runs `fn` with process.stdout.rows overridden and restores the original descriptor after. */
export function withTerminalRows<T>(rows: number, fn: () => T): T {
  const original = Object.getOwnPropertyDescriptor(process.stdout, "rows");
  setTerminalRows(rows);
  try {
    return fn();
  } finally {
    if (original) Object.defineProperty(process.stdout, "rows", original);
    else Reflect.deleteProperty(process.stdout, "rows");
  }
}

/** Pins process.stdout.rows for the calling suite; see the module comment. */
export function pinTerminalRows(rows = 30): void {
  let original: PropertyDescriptor | undefined;
  beforeEach(() => {
    original = Object.getOwnPropertyDescriptor(process.stdout, "rows");
    setTerminalRows(rows);
  });
  afterEach(() => {
    if (original) Object.defineProperty(process.stdout, "rows", original);
    else Reflect.deleteProperty(process.stdout, "rows");
  });
}
