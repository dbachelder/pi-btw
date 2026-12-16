import { describe, expect, it, vi } from "vitest";
import { visibleWidth } from "@earendil-works/pi-tui";
import { BTW_COMMANDS } from "../extensions/btw";
import { makeOverlay, pinTerminalRows, withTerminalRows } from "./helpers/overlay-harness";

function fixture() {
  const submit = vi.fn();
  const dismiss = vi.fn();
  const overlay = makeOverlay({ keys: { "app.clear": "ctrl+c" }, submit, dismiss });
  return { overlay, submit, dismiss };
}

pinTerminalRows(30);

const down = "\x1b[B";
const up = "\x1b[A";
const escape = "\x1b";

describe("BTW composer completion with real Pi input", () => {
  it("opens from typed slash, filters, navigates, and accepts without submitting", () => {
    const { overlay, submit } = fixture();
    overlay.handleInput("/");
    expect(overlay.render(80).join("\n")).toContain("→ /btw ");
    const originalHeight = overlay.render(80).length;
    overlay.handleInput(down);
    expect(overlay.render(80).join("\n")).toContain("→ /side ");
    overlay.handleInput("\t");
    expect(overlay.getDraft()).toBe("/side ");
    expect(submit).not.toHaveBeenCalled();
    expect(overlay.render(80).length).toBe(originalHeight);
    overlay.handleInput("question");
    overlay.handleInput("\r");
    expect(submit).toHaveBeenCalledWith("/side question");
    overlay.setDraft("/btw:thi");
    expect(overlay.render(80).join("\n")).toContain("→ /btw:thinking");
    overlay.handleInput("\r");
    expect(overlay.getDraft()).toBe("/btw:thinking ");
    expect(submit).toHaveBeenCalledTimes(1);
    overlay.handleInput("low");
    overlay.handleInput("\r");
    expect(submit).toHaveBeenLastCalledWith("/btw:thinking low");
  });

  it("makes every registered command reachable, including wraparound", () => {
    const { overlay } = fixture();
    for (const [index, command] of BTW_COMMANDS.entries()) {
      overlay.setDraft("/");
      for (let step = 0; step < index; step++) overlay.handleInput(down);
      expect(overlay.render(48).join("\n")).toContain(`→ /${command.name}`);
      overlay.handleInput("\t");
      expect(overlay.getDraft()).toBe(`/${command.name} `);
    }
    overlay.setDraft("/");
    overlay.handleInput(up);
    overlay.handleInput("\t");
    expect(overlay.getDraft()).toBe("/btw:thinking ");
  });

  it("dismisses completion on first Escape and the overlay on the next", () => {
    const { overlay, dismiss } = fixture();
    overlay.handleInput("/btw:");
    overlay.handleInput(escape);
    expect(dismiss).not.toHaveBeenCalled();
    expect(overlay.getDraft()).toBe("/btw:");
    expect(overlay.render(80).join("\n")).not.toContain("→ /btw:");
    overlay.handleInput(escape);
    expect(dismiss).toHaveBeenCalledTimes(1);
    overlay.handleInput("a");
    expect(overlay.render(80).join("\n")).toContain("→ /btw:ask");
  });

  it("preserves exact-command submission and passes unknown slash input through", () => {
    const { overlay, submit } = fixture();
    for (const value of ["/btw", "/btw:clear", "/help", "a /btw: prefix", "/btw:model provider model"]) {
      overlay.setDraft(value);
      overlay.handleInput("\r");
      expect(submit).toHaveBeenLastCalledWith(value);
    }
  });

  it("completes on a terminal too short to render the menu instead of submitting the partial command", () => {
    // 12 rows -> 10-row window dialog: frame(9) + one transcript row leaves no menu row.
    withTerminalRows(12, () => {
      const { overlay, submit } = fixture();
      overlay.setDraft("/btw:th");
      expect(overlay.render(80).join("\n")).not.toContain("→ /btw:thinking");
      overlay.handleInput("\r");
      expect(submit).not.toHaveBeenCalledWith("/btw:th");
      expect(overlay.getDraft()).toBe("/btw:thinking ");
    });
  });

  it("does not move an invisible highlight with arrows when the menu has no row", () => {
    // 12 rows -> 10-row window dialog: no menu row, so arrows must leave completion alone.
    withTerminalRows(12, () => {
      const { overlay } = fixture();
      overlay.setDraft("/");
      overlay.handleInput(down);
      overlay.handleInput("\t");
      expect(overlay.getDraft()).toBe("/btw ");
    });
  });

  it("clear removes suggestions and renders within the existing height and width", () => {
    const { overlay, dismiss } = fixture();
    withTerminalRows(24, () => {
      const baseHeight = overlay.render(40).length;
      overlay.setDraft("/");
      const lines = overlay.render(40);
      expect(lines).toHaveLength(baseHeight);
      expect(lines.every((line) => visibleWidth(line) <= 40)).toBe(true);
      overlay.handleInput("\x03");
      expect(overlay.getDraft()).toBe("");
      expect(overlay.render(40).join("\n")).not.toContain("→ /btw");
      expect(dismiss).not.toHaveBeenCalled();
    });
  });
});
