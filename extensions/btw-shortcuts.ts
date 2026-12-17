import { Key, type KeyId } from "@earendil-works/pi-tui";

export type BtwShortcutBindings = { focus: readonly KeyId[]; width: readonly KeyId[]; height: readonly KeyId[] };
export type BtwShortcutAction = keyof BtwShortcutBindings;

export type BtwShortcutToggleSpec = {
  action: BtwShortcutAction;
  envName: string;
  defaults: readonly KeyId[];
  /** User-facing name of the toggle; internal action ids never reach the hint line. */
  label: string;
};

/** Toggles in conflict-priority order: a later toggle drops a key an earlier one already owns. */
export const BTW_SHORTCUT_TOGGLES: readonly BtwShortcutToggleSpec[] = [
  { action: "focus", envName: "PI_BTW_FOCUS_KEYS", defaults: [Key.alt("/"), Key.super("/"), Key.ctrlAlt("w")], label: "focus" },
  { action: "width", envName: "PI_BTW_WIDTH_KEYS", defaults: [Key.alt("w")], label: "width" },
  { action: "height", envName: "PI_BTW_HEIGHT_KEYS", defaults: [Key.alt("h")], label: "height" },
];

const BTW_SHORTCUT_MODIFIERS = new Set(["ctrl", "shift", "alt", "super"]);
// Function keys type nothing and the overlay ignores them, so they are the only base keys that
// may be bound without ctrl/alt/super.
const BTW_SHORTCUT_FUNCTION_KEYS = new Set([
  "f1", "f2", "f3", "f4", "f5", "f6", "f7", "f8", "f9", "f10", "f11", "f12",
]);
// Mirrors the SpecialKey union in @earendil-works/pi-tui keys.d.ts (lower-cased).
const BTW_SHORTCUT_SPECIAL_KEYS = new Set([
  "escape", "esc", "enter", "return", "tab", "space", "backspace", "delete", "insert", "clear",
  "home", "end", "pageup", "pagedown", "up", "down", "left", "right",
  ...BTW_SHORTCUT_FUNCTION_KEYS,
]);
// Symbols from the SymbolKey union (letters/digits are matched directly).
const BTW_SHORTCUT_SYMBOL_KEYS = new Set([
  "`", "-", "=", "[", "]", "\\", ";", "'", ",", ".", "/", "!", "@", "#", "$", "%", "^", "&", "*",
  "(", ")", "_", "+", "|", "~", "{", "}", ":", "<", ">", "?",
]);

const BTW_SHORTCUT_MODIFIER_ORDER = ["ctrl", "shift", "alt", "super"] as const;
const BTW_SHORTCUT_BASE_ALIASES: Record<string, string> = { esc: "escape", return: "enter" };

// Unset uses the defaults; any configured value is taken literally, so a list left with nothing
// bindable disables the toggle instead of handing the default back.
function resolveBtwShortcuts(raw: string | undefined, name: string, defaults: readonly KeyId[]): KeyId[] {
  if (raw === undefined) return [...defaults];

  const entries = raw.split(",").map((entry) => entry.trim().toLowerCase());
  if (entries.every((entry) => !entry)) {
    console.warn(`pi-btw: ${name} has no usable entries; the toggle is disabled.`);
    return [];
  }

  const seen = new Set<KeyId>();
  const shortcuts: KeyId[] = [];
  // Refusals are reported apart from typos, so "escape" does not read as a misspelling.
  const refused: string[] = [];
  let rejected = false;
  for (const entry of entries) {
    if (!entry) {
      rejected = true;
      continue;
    }
    if (isReservedShortcut(entry)) {
      refused.push(entry);
      continue;
    }
    // Keep the typed order: pi's reserved-key check is exact-text, so a pi-identical spelling
    // is still caught. A reordered one is not, and pi-tui still matches the same keypress.
    const canonical = isValidShortcut(entry) ? canonicalShortcutKey(entry) : undefined;
    if (canonical === undefined || seen.has(canonical)) {
      rejected = true;
      continue;
    }
    seen.add(canonical);
    shortcuts.push(entry as KeyId);
  }
  if (rejected) {
    console.warn(`pi-btw: ${name}: ignored empty, duplicate, or invalid entries.`);
  }
  if (refused.length > 0) {
    console.warn(
      `pi-btw: ${name}: skipped ${refused.join(", ")}; a base key needs ctrl, alt, or super unless it is an F-key, and shift alone does not count.`,
    );
  }
  if (shortcuts.length === 0) {
    console.warn(`pi-btw: ${name} has no usable entries; the toggle is disabled.`);
    return [];
  }
  return shortcuts;
}

export function resolveBtwShortcutBindings(env: NodeJS.ProcessEnv = process.env): BtwShortcutBindings {
  const bindings: BtwShortcutBindings = { focus: [], width: [], height: [] };
  // Canonical keys claimed by a toggle that came earlier in BTW_SHORTCUT_TOGGLES.
  const claimed = new Map<string, BtwShortcutAction>();

  for (const [index, { action, envName, defaults }] of BTW_SHORTCUT_TOGGLES.entries()) {
    const configured = resolveBtwShortcuts(env[envName], envName, defaults);
    const conflicts = new Map<BtwShortcutAction, KeyId[]>();
    const keys = configured.filter((key) => {
      const owner = claimed.get(canonicalShortcutKey(key));
      if (owner === undefined) return true;
      conflicts.set(owner, [...(conflicts.get(owner) ?? []), key]);
      return false;
    });
    // Only earlier toggles can own a claimed key, so report them in priority order.
    for (const owner of BTW_SHORTCUT_TOGGLES.slice(0, index)) {
      const lost = conflicts.get(owner.action);
      if (lost) {
        console.warn(`pi-btw: ${envName}: ${owner.action} wins conflicting ${lost.join(", ")}.`);
      }
    }
    // Conflicts can take the whole list, so say the toggle is gone rather than which key lost.
    if (configured.length > 0 && keys.length === 0) {
      console.warn(`pi-btw: ${envName} has no usable entries; the toggle is disabled.`);
    }
    for (const key of keys) claimed.set(canonicalShortcutKey(key), action);
    bindings[action] = keys;
  }

  return bindings;
}

// Grammar check: distinct recognized modifiers, then one base key. A modified "escape" is
// invalid because pi-tui's matchesKey() refuses one, so it could never fire.
export function isValidShortcut(candidate: string): boolean {
  const segments = candidate.split("+");
  const base = segments.pop();
  if (base === undefined || !isValidShortcutBaseKey(base)) {
    return false;
  }
  if (segments.length > 0 && (base === "esc" || base === "escape")) {
    return false;
  }

  const seen = new Set<string>();
  for (const segment of segments) {
    if (!BTW_SHORTCUT_MODIFIERS.has(segment) || seen.has(segment)) {
      return false;
    }
    seen.add(segment);
  }

  return true;
}

// Extension shortcuts run before the editor inserts text, so a bare key would make that
// character untypeable or steal a key the overlay needs. Only F-keys are safe unmodified, and
// "shift" alone does not count because "shift+h" is just "H".
export function isReservedShortcut(candidate: string): boolean {
  // Malformed entries are typos, not reservations.
  if (!isValidShortcut(candidate)) return false;
  const segments = candidate.split("+");
  const base = segments.pop() ?? "";
  if (segments.some((segment) => segment !== "shift")) return false;
  return !BTW_SHORTCUT_FUNCTION_KEYS.has(base);
}

// Canonical modifier order with aliases folded, for de-duplication and list comparison only.
function canonicalShortcutKey(entry: string): KeyId {
  const segments = entry.split("+");
  const base = segments.pop() as string;
  const modifiers = BTW_SHORTCUT_MODIFIER_ORDER.filter((modifier) => segments.includes(modifier));
  return [...modifiers, BTW_SHORTCUT_BASE_ALIASES[base] ?? base].join("+") as KeyId;
}

function isValidShortcutBaseKey(base: string): boolean {
  if (base.length === 1) {
    return /[a-z0-9]/.test(base) || BTW_SHORTCUT_SYMBOL_KEYS.has(base);
  }
  return BTW_SHORTCUT_SPECIAL_KEYS.has(base);
}

/** Formats a shortcut for display: modifiers capitalized. */
export function formatShortcutLabel(shortcut: KeyId): string {
  return shortcut
    .split("+")
    .map((segment) => {
      switch (segment) {
        case "ctrl":
          return "Ctrl";
        case "alt":
          return "Alt";
        case "shift":
          return "Shift";
        case "super":
          return "Super";
        default:
          return segment;
      }
    })
    .join("+");
}

export function getBtwPrimaryShortcutLabel(action: BtwShortcutAction, bindings: BtwShortcutBindings): string {
  const primary = bindings[action][0];
  return primary ? formatShortcutLabel(primary) : "";
}

/** `<key> <text>` for a toggle, or blank when that toggle has no key left to name. */
export function getBtwShortcutToggleHint(
  action: BtwShortcutAction,
  text: string,
  bindings: BtwShortcutBindings,
): string {
  const label = getBtwPrimaryShortcutLabel(action, bindings);
  return label ? `${label} ${text}` : "";
}

export function buildBtwShortcutHint(bindings: BtwShortcutBindings): string {
  const toggleHints = BTW_SHORTCUT_TOGGLES
    .map(({ action, label }) => getBtwShortcutToggleHint(action, label, bindings))
    .filter(Boolean);
  return ["Esc", "↑↓ scroll", ...toggleHints].join(" · ");
}
