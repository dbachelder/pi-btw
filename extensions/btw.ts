import {
  buildSessionContext,
  copyToClipboard,
  createAgentSession,
  DEFAULT_MAX_BYTES,
  DEFAULT_MAX_LINES,
  formatSize,
  truncateHead,
  createExtensionRuntime,
  getAgentDir,
  getMarkdownTheme,
  ModelRuntime,
  SessionManager,
  type AgentSession,
  type CreateAgentSessionOptions,
  type AgentSessionEvent,
  type ExtensionAPI,
  type ExtensionCommandContext,
  type ExtensionContext,
  type ResourceLoader,
} from "@earendil-works/pi-coding-agent";
import {
  type AssistantMessage,
  type Message,
  type ThinkingLevel as AiThinkingLevel,
  type UserMessage,
} from "@earendil-works/pi-ai";
import {
  Box,
  Container,
  Input,
  Key,
  Markdown,
  Text,
  matchesKey,
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
  type Focusable,
  type Keybinding,
  type KeybindingsManager,
  type KeyId,
  type MarkdownTheme,
  type OverlayHandle,
  type OverlayOptions,
  type TUI,
  type TuiMouseEvent,
} from "@earendil-works/pi-tui";
import { loadBtwExtensionResources, readBtwExtensionSources, readBtwProviderExtensionSources, readBtwWorkspaceMode } from "./btw-extension-tools";
import { createBtwSshWorkspace, type BtwSshWorkspace } from "./btw-ssh-workspace";

export const BTW_COMMANDS = [
  { name: "btw", description: "Continue a side conversation in a focused BTW modal. Add --save to also persist a visible note." },
  { name: "side", description: "Alias for /btw: continue a side conversation in a focused BTW modal." },
  { name: "btw:tangent", description: "Start or continue a contextless BTW tangent in the focused BTW modal." },
  { name: "btw:ask", description: "Ask a read-only side question: inherits main-session context but exposes only read/grep/find/ls tools." },
  { name: "btw:new", description: "Start a fresh BTW thread with main-session context. Optionally ask the first question immediately." },
  { name: "btw:clear", description: "Dismiss the BTW modal/widget and clear the current thread." },
  { name: "btw:copy", description: "Copy the last BTW answer to the clipboard. Add --all to copy the whole thread." },
  { name: "btw:compact", description: "Compact the BTW sub-session context. Optionally pass instructions for the summary." },
  { name: "btw:inject", description: "Inject the full BTW thread into the main agent as a user message." },
  { name: "btw:summarize", description: "Summarize the BTW thread, then inject the summary into the main agent." },
  { name: "btw:model", description: "Show, set, or clear the BTW-only model override." },
  { name: "btw:thinking", description: "Show, set, or clear the BTW-only thinking override." },
] as const;

const BTW_MESSAGE_TYPE = "btw-note";
const BTW_ENTRY_TYPE = "btw-thread-entry";
const BTW_RESET_TYPE = "btw-thread-reset";
const BTW_MODEL_OVERRIDE_TYPE = "btw-model-override";
const BTW_THINKING_OVERRIDE_TYPE = "btw-thinking-override";
const BTW_DEFAULT_FOCUS_SHORTCUTS: readonly KeyId[] = [Key.alt("/"), Key.super("/"), Key.ctrlAlt("w")];
const BTW_FOCUS_KEYS_ENV = "PI_BTW_FOCUS_KEYS";
const BTW_DEFAULT_WIDTH_SHORTCUTS: readonly KeyId[] = [Key.alt("w")];
const BTW_WIDTH_KEYS_ENV = "PI_BTW_WIDTH_KEYS";
const BTW_DEFAULT_HEIGHT_SHORTCUTS: readonly KeyId[] = [Key.alt("h")];
const BTW_HEIGHT_KEYS_ENV = "PI_BTW_HEIGHT_KEYS";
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

export type BtwShortcutBindings = { focus: readonly KeyId[]; width: readonly KeyId[]; height: readonly KeyId[] };
export type BtwShortcutAction = keyof BtwShortcutBindings;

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
  const focus = resolveBtwShortcuts(env[BTW_FOCUS_KEYS_ENV], BTW_FOCUS_KEYS_ENV, BTW_DEFAULT_FOCUS_SHORTCUTS);
  const width = resolveBtwShortcuts(env[BTW_WIDTH_KEYS_ENV], BTW_WIDTH_KEYS_ENV, BTW_DEFAULT_WIDTH_SHORTCUTS);
  const focusKeys = new Set(focus.map(canonicalShortcutKey));
  const conflicts = width.filter((key) => focusKeys.has(canonicalShortcutKey(key)));
  if (conflicts.length > 0) {
    console.warn(`pi-btw: ${BTW_WIDTH_KEYS_ENV}: focus wins conflicting ${conflicts.join(", ")}.`);
  }
  const remainingWidth = width.filter((key) => !focusKeys.has(canonicalShortcutKey(key)));
  // Conflicts can take the whole list, so say the toggle is gone rather than which key lost.
  if (width.length > 0 && remainingWidth.length === 0) {
    console.warn(`pi-btw: ${BTW_WIDTH_KEYS_ENV} has no usable entries; the toggle is disabled.`);
  }
  // Two toggles already own a key ahead of height: focus, then width, then height.
  const height = resolveBtwShortcuts(env[BTW_HEIGHT_KEYS_ENV], BTW_HEIGHT_KEYS_ENV, BTW_DEFAULT_HEIGHT_SHORTCUTS);
  const heightFocusConflicts = height.filter((key) => focusKeys.has(canonicalShortcutKey(key)));
  if (heightFocusConflicts.length > 0) {
    console.warn(`pi-btw: ${BTW_HEIGHT_KEYS_ENV}: focus wins conflicting ${heightFocusConflicts.join(", ")}.`);
  }
  const widthKeys = new Set(remainingWidth.map(canonicalShortcutKey));
  const heightAfterFocus = height.filter((key) => !focusKeys.has(canonicalShortcutKey(key)));
  const heightWidthConflicts = heightAfterFocus.filter((key) => widthKeys.has(canonicalShortcutKey(key)));
  if (heightWidthConflicts.length > 0) {
    console.warn(`pi-btw: ${BTW_HEIGHT_KEYS_ENV}: width wins conflicting ${heightWidthConflicts.join(", ")}.`);
  }
  const remainingHeight = heightAfterFocus.filter((key) => !widthKeys.has(canonicalShortcutKey(key)));
  if (height.length > 0 && remainingHeight.length === 0) {
    console.warn(`pi-btw: ${BTW_HEIGHT_KEYS_ENV} has no usable entries; the toggle is disabled.`);
  }
  return { focus, width: remainingWidth, height: remainingHeight };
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

export function buildBtwShortcutHint(bindings: BtwShortcutBindings): string {
  const focus = getBtwPrimaryShortcutLabel("focus", bindings);
  const width = getBtwPrimaryShortcutLabel("width", bindings);
  const height = getBtwPrimaryShortcutLabel("height", bindings);
  // Esc leads the line; new toggle hints append after it in definition order.
  return ["Esc", "↑↓ scroll", focus && `${focus} focus`, width && `${width} width`, height && `${height} height`]
    .filter(Boolean)
    .join(" · ");
}

const BTW_SHORTCUT_BINDINGS = resolveBtwShortcutBindings();

function matchesBtwShortcut(data: string, action: BtwShortcutAction): boolean {
  return BTW_SHORTCUT_BINDINGS[action].some((shortcut) => matchesKey(data, shortcut));
}

export type BtwOverlayLayoutMode = "window" | "full";
const BTW_LAYOUT_MODE_CYCLE: readonly BtwOverlayLayoutMode[] = ["window", "full"];

function nextBtwPreset<T>(cycle: readonly T[], current: T): T {
  const index = cycle.indexOf(current);
  return cycle[(index + 1 + cycle.length) % cycle.length];
}

const BTW_SYSTEM_PROMPT = [
  "You are having an aside conversation with the user, separate from their main working session.",
  "If main session messages are provided, they are for context only — that work is being handled by another agent.",
  "If no main session messages are provided, treat this as a fully contextless tangent thread and rely only on the user's words plus your general instructions.",
  "Focus on answering the user's side questions, helping them think through ideas, or planning next steps.",
  "Do not act as if you need to continue unfinished work from the main session unless the user explicitly asks you to prepare something for injection back to it.",
].join(" ");

const BTW_SUMMARIZE_SYSTEM_PROMPT =
  "Summarize the side conversation concisely. Preserve key decisions, plans, insights, risks, and action items. Output only the summary.";

const BTW_CONTINUE_THREAD_USER_TEXT = "[The following is a separate side conversation. Continue this thread.]";
const BTW_CONTINUE_THREAD_ASSISTANT_TEXT = "Understood, continuing our side conversation.";

type SessionThinkingLevel = "off" | AiThinkingLevel;
type BtwThreadMode = "contextual" | "tangent" | "readonly";
type SessionModel = NonNullable<ExtensionCommandContext["model"]>;
/**
 * Loose model reference parsed from `/btw:model <provider> <id> <api>` and persisted to
 * session entries. Resolved to a full SessionModel via ctx.modelRegistry.find(...).
 */
type BtwModelRef = Pick<SessionModel, "provider" | "id" | "api">;

type BtwDetails = {
  question: string;
  thinking: string;
  answer: string;
  provider: string;
  model: string;
  api: string;
  thinkingLevel: SessionThinkingLevel;
  timestamp: number;
  usage?: AssistantMessage["usage"];
  workspaceIdentity?: string;
};

type ParsedBtwArgs = {
  question: string;
  save: boolean;
};

type SaveState = "not-saved" | "saved" | "queued";

type BtwResetDetails = {
  timestamp: number;
  mode?: BtwThreadMode;
};

type BtwModelOverrideDetails =
  | ({ timestamp: number; action: "set" } & Pick<SessionModel, "provider" | "id" | "api">)
  | { timestamp: number; action: "clear" };

type BtwThinkingOverrideDetails =
  | { timestamp: number; action: "set"; thinkingLevel: SessionThinkingLevel }
  | { timestamp: number; action: "clear" };

type ResolvedBtwModel = {
  model: SessionModel | null;
  source: "override" | "main" | "none";
  configuredOverride: SessionModel | null;
  fallbackReason?: string;
};

type ResolvedBtwSettings = {
  model: SessionModel | null;
  modelSource: "override" | "main" | "none";
  configuredModelOverride: SessionModel | null;
  thinkingLevel: SessionThinkingLevel;
  thinkingSource: "override" | "main";
  fallbackReason?: string;
};

type BtwTurnOutcome = "completed" | "aborted" | "failed";

type BtwTranscriptEntry =
  | { id: number; turnId: number; type: "turn-boundary"; phase: "start" | "end"; outcome?: BtwTurnOutcome }
  | { id: number; turnId: number; type: "user-message"; text: string }
  | { id: number; turnId: number; type: "thinking"; text: string; streaming: boolean }
  | { id: number; turnId: number; type: "assistant-text"; text: string; streaming: boolean }
  | { id: number; turnId: number; type: "tool-call"; toolCallId: string; toolName: string; args: string }
  | {
      id: number;
      turnId: number;
      type: "tool-result";
      toolCallId: string;
      toolName: string;
      content: string;
      truncated: boolean;
      isError: boolean;
      streaming: boolean;
    };

type BtwTranscript = BtwTranscriptEntry[];

type BtwTranscriptState = {
  entries: BtwTranscript;
  nextEntryId: number;
  nextTurnId: number;
  currentTurnId: number | null;
  lastTurnId: number | null;
  toolCalls: Map<string, { turnId: number; callEntryId: number; resultEntryId?: number }>;
};

type BtwSessionRuntime = {
  session: AgentSession;
  mode: BtwThreadMode;
  subscriptions: Set<() => void>;
  sideThreadStartIndex: number;
  abortPromise?: Promise<void>;
  promptQueue: Promise<void>;
  // Set while a manual /btw:compact runs: pi rejects prompt() for the whole duration of
  // compact(), so new turns queue behind this instead of failing.
  compactionPromise?: Promise<void>;
  hasExtensions: boolean;
  // Compaction rewrites the child's message list, so the seeded offset no longer maps
  // onto the hidden thread. Handoff then falls back to the recorded exchanges.
  compacted?: boolean;
  workspace?: BtwSshWorkspace;
  workspaceIdentity: string;
};

type OverlayRuntime = {
  handle?: OverlayHandle;
  refresh?: () => void;
  close?: () => void;
  finish?: () => void;
  setDraft?: (value: string) => void;
  closed?: boolean;
};

function isVisibleBtwMessage(message: { role: string; customType?: string }): boolean {
  return message.role === "custom" && message.customType === BTW_MESSAGE_TYPE;
}

function isCustomEntry(entry: unknown, customType: string): entry is { type: "custom"; customType: string; data?: unknown } {
  return !!entry && typeof entry === "object" && (entry as { type?: string }).type === "custom" && (entry as { customType?: string }).customType === customType;
}

function createBtwResourceLoader(
  ctx: ExtensionCommandContext,
  parentSystemPrompt: string,
  tools: readonly string[] | (() => readonly string[]),
  appendSystemPrompt: string[] = [BTW_SYSTEM_PROMPT],
  extensionResources?: ResourceLoader,
  workspaceLabel = `local ${ctx.cwd}`,
): ResourceLoader {
  const extensionsResult = extensionResources?.getExtensions() ?? { extensions: [], errors: [], runtime: createExtensionRuntime() };
  // Keep the parent prompt verbatim: providers such as pi-claude-bridge resolve the
  // child by finding it unchanged inside the child's prompt.
  // Preserve the parent's project/custom instructions, but override capability
  // claims in its rendered prompt and in the history seeded into this child.
  const capabilities = () => {
    const availableTools = typeof tools === "function" ? tools() : tools;
    return [
      "<btw_capabilities>",
      `Workspace for built-in file and shell tools: ${workspaceLabel}.`,
      availableTools.length > 0
        ? `Available tools in this BTW session: ${availableTools.join(", ")}.`
        : "No tools are available in this BTW session.",
      "This capability list is authoritative for this child session.",
      "Tool and skill instructions inherited from the main session may describe tools that are unavailable here.",
      "Previous tool calls in inherited conversation are historical context, not available capabilities.",
      "Only call tools listed above; do not infer additional tools from the main session.",
      "</btw_capabilities>",
    ].join("\n");
  };

  const resourceLoader: ResourceLoader = {
    getExtensions: () => extensionsResult,
    getSkills: () => ({ skills: [], diagnostics: [] }),
    getPrompts: () => ({ prompts: [], diagnostics: [] }),
    getThemes: () => ({ themes: [], diagnostics: [] }),
    getAgentsFiles: () => ({ agentsFiles: [] }),
    getSystemPrompt: () => parentSystemPrompt,
    getSystemPromptSource: () => undefined,
    getAppendSystemPrompt: () => [...appendSystemPrompt, capabilities()],
    getAppendSystemPromptSources: () => [],
    extendResources: () => {},
    reload: async (_options) => {},
  };

  return resourceLoader;
}

async function createBtwModelRuntimeOptions(
  ctx: ExtensionCommandContext,
  model: SessionModel,
): Promise<Pick<CreateAgentSessionOptions, "modelRuntime">> {
  const nativeProvider = ctx.modelRegistry.getRegisteredNativeProvider(model.provider);
  const providerConfig = ctx.modelRegistry.getRegisteredProviderConfig(model.provider);
  const hasRuntimeApiKey = ctx.modelRegistry.getProviderAuthStatus(model.provider).source === "runtime";

  if (!nativeProvider && !providerConfig && !hasRuntimeApiKey) {
    return {};
  }

  const modelRuntime = await ModelRuntime.create({ allowModelNetwork: false });
  if (nativeProvider) {
    modelRuntime.registerNativeProvider(nativeProvider);
  } else if (providerConfig) {
    modelRuntime.registerProvider(model.provider, providerConfig);
  }
  await modelRuntime.refresh({ allowNetwork: false });

  // --api-key is stored only in the parent runtime.
  if (hasRuntimeApiKey) {
    const auth = await ctx.modelRegistry.getApiKeyAndHeaders(model);
    if (auth.ok && auth.apiKey) {
      await modelRuntime.setRuntimeApiKey(model.provider, auth.apiKey);
    }
  }

  return { modelRuntime };
}

// Providers such as pi-cursor-sdk serve only sessions where their own extension is bound.
const PROVIDER_OWNERSHIP_ERROR = /native session request receipt|provider ownership is unavailable|provider binding is not active/i;

export function explainProviderOwnershipError(message: string): string {
  return PROVIDER_OWNERSHIP_ERROR.test(message)
    ? `${message}\nBTW needs this model's provider extension loaded in its own session. Add it to "providerExtensions" in btw.json (for example {"providerExtensions": ["npm:pi-cursor-sdk"]}), then run /btw:clear.`
    : message;
}

function hasResolvedAuthValues(values?: Record<string, string | null | undefined>): boolean {
  return !!values && Object.values(values).some((value) => typeof value === "string" && value.length > 0);
}

function hasUsableModelAuth(
  ctx: ExtensionCommandContext,
  model: SessionModel,
  auth: Awaited<ReturnType<ExtensionCommandContext["modelRegistry"]["getApiKeyAndHeaders"]>>,
): boolean {
  if (!auth.ok) {
    return false;
  }

  return (
    !!auth.apiKey ||
    hasResolvedAuthValues(auth.headers) ||
    hasResolvedAuthValues(auth.env) ||
    ctx.modelRegistry.hasConfiguredAuth(model)
  );
}

function extractText(parts: AssistantMessage["content"], type: "text" | "thinking"): string {
  const chunks: string[] = [];

  for (const part of parts) {
    if (type === "text" && part.type === "text") {
      chunks.push(part.text);
    } else if (type === "thinking" && part.type === "thinking") {
      chunks.push(part.thinking);
    }
  }

  return chunks.join("\n").trim();
}

function extractAnswer(message: AssistantMessage): string {
  return extractText(message.content, "text") || "(No text response)";
}

function extractThinking(message: AssistantMessage): string {
  return extractText(message.content, "thinking");
}

function parseBtwArgs(args: string): ParsedBtwArgs {
  const save = /(?:^|\s)(?:--save|-s)(?=\s|$)/.test(args);
  const question = args.replace(/(?:^|\s)(?:--save|-s)(?=\s|$)/g, " ").trim();
  return { question, save };
}

function parseBtwModelArgs(args: string):
  | { action: "show" }
  | { action: "clear" }
  | { action: "set"; model: BtwModelRef }
  | { action: "invalid"; message: string } {
  const trimmed = args.trim();
  if (!trimmed) {
    return { action: "show" };
  }

  if (trimmed === "clear") {
    return { action: "clear" };
  }

  const parts = trimmed.split(/\s+/);
  if (parts.length !== 3) {
    return { action: "invalid", message: "Usage: /btw:model <provider> <model> <api> | clear" };
  }

  const [provider, id, api] = parts;
  return { action: "set", model: { provider, id, api } as BtwModelRef };
}

function parseBtwThinkingArgs(args: string):
  | { action: "show" }
  | { action: "clear" }
  | { action: "set"; thinkingLevel: SessionThinkingLevel } {
  const trimmed = args.trim();
  if (!trimmed) {
    return { action: "show" };
  }

  if (trimmed === "clear") {
    return { action: "clear" };
  }

  return { action: "set", thinkingLevel: trimmed as SessionThinkingLevel };
}

function formatModelRef(model: Pick<SessionModel, "provider" | "id" | "api">): string {
  return `${model.provider}/${model.id} (${model.api})`;
}

/**
 * Tool surfaces keyed by BTW mode. Read-only mode exposes only pi's built-in
 * read-only tools so the child session cannot mutate the workspace; every other
 * mode matches pi's default coding-agent toolset (read/bash/edit/write).
 */
const BTW_TOOLS_BY_MODE: Record<BtwThreadMode, readonly string[]> = {
  contextual: ["read", "bash", "edit", "write"],
  tangent: ["read", "bash", "edit", "write"],
  readonly: ["read", "grep", "find", "ls"],
};

function withoutParentToolDeclarations(message: Message): Message {
  if ((message as { role: string }).role !== "system") return message;
  const { toolsAdded: _added, toolsRemoved: _removed, ...rest } = message as Message & {
    toolsAdded?: unknown;
    toolsRemoved?: unknown;
  };
  return rest as Message;
}

function buildBtwSeedState(
  ctx: ExtensionCommandContext,
  thread: BtwDetails[],
  mode: BtwThreadMode,
  sessionModel: SessionModel | null,
): { messages: Message[]; sideThreadStartIndex: number } {
  const messages: Message[] = [];

  if (mode === "contextual" || mode === "readonly") {
    try {
      messages.push(
        ...(buildSessionContext(ctx.sessionManager.getEntries(), ctx.sessionManager.getLeafId()).messages as Message[]).filter(
          (message) => !isVisibleBtwMessage(message),
        ).map(withoutParentToolDeclarations),
      );
    } catch {
      messages.push(
        ...ctx.sessionManager.getEntries().flatMap((entry) => {
          if (!entry || typeof entry !== "object") {
            return [];
          }

          const message = entry as unknown as Partial<Message> & { role?: string; customType?: string; content?: unknown };
          if (typeof message.role !== "string" || !Array.isArray(message.content)) {
            return [];
          }

          return isVisibleBtwMessage({ role: message.role, customType: message.customType })
            ? []
            : [withoutParentToolDeclarations(message as Message)];
        }),
      );
    }
  }

  const sideThreadStartIndex = messages.length;

  if (thread.length > 0) {
    messages.push(
      {
        role: "user",
        content: [{ type: "text", text: BTW_CONTINUE_THREAD_USER_TEXT }],
        timestamp: Date.now(),
      },
      {
        role: "assistant",
        content: [{ type: "text", text: BTW_CONTINUE_THREAD_ASSISTANT_TEXT }],
        provider: sessionModel?.provider ?? "unknown",
        model: sessionModel?.id ?? "unknown",
        api: sessionModel?.api ?? "openai-responses",
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        stopReason: "stop",
        timestamp: Date.now(),
      },
    );

    for (const entry of thread) {
      messages.push(
        {
          role: "user",
          content: [{ type: "text", text: entry.question }],
          timestamp: entry.timestamp,
        },
        {
          role: "assistant",
          content: [{ type: "text", text: entry.answer }],
          provider: entry.provider,
          model: entry.model,
          api: entry.api || sessionModel?.api || ctx.model?.api || "openai-responses",
          usage:
            entry.usage ?? {
              input: 0,
              output: 0,
              cacheRead: 0,
              cacheWrite: 0,
              totalTokens: 0,
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
            },
          stopReason: "stop",
          timestamp: entry.timestamp,
        },
      );
    }
  }

  return {
    messages,
    sideThreadStartIndex,
  };
}

export function formatToolPreview(value: unknown): string {
  if (value === undefined) {
    return "";
  }

  if (typeof value === "string") {
    return value;
  }

  if (value && typeof value === "object") {
    const path = (value as { path?: unknown }).path;
    if (typeof path === "string") {
      return path;
    }
  }

  try {
    const preview = JSON.stringify(value);
    if (!preview || preview === "{}") {
      return "";
    }
    // JSON doubles every real backslash; fold it back. Lossy: a real line break (kept as JSON's \n)
    // then reads like a literal \n.
    const text = preview.replace(/\\\\/g, "\\");
    return text.length > 120 ? `${text.slice(0, 117)}...` : text;
  } catch {
    return "";
  }
}

function createEmptyTranscriptState(): BtwTranscriptState {
  return {
    entries: [],
    nextEntryId: 1,
    nextTurnId: 1,
    currentTurnId: null,
    lastTurnId: null,
    toolCalls: new Map(),
  };
}

function appendTranscriptEntry<T extends BtwTranscriptEntry>(
  state: BtwTranscriptState,
  entry: Omit<T, "id">,
): T {
  const nextEntry = { ...entry, id: state.nextEntryId++ } as T;
  state.entries.push(nextEntry);
  return nextEntry;
}

function ensureTranscriptTurn(state: BtwTranscriptState): number {
  if (state.currentTurnId !== null) {
    return state.currentTurnId;
  }

  const turnId = state.nextTurnId++;
  state.currentTurnId = turnId;
  state.lastTurnId = turnId;
  appendTranscriptEntry(state, { type: "turn-boundary", turnId, phase: "start" } as Omit<Extract<BtwTranscriptEntry, { type: "turn-boundary" }>, "id">);
  return turnId;
}

function finishTranscriptTurn(
  state: BtwTranscriptState,
  turnId?: number | null,
  outcome: BtwTurnOutcome = "completed",
): void {
  const resolvedTurnId = turnId ?? state.currentTurnId;
  if (resolvedTurnId === null || resolvedTurnId === undefined) {
    return;
  }

  const endBoundary = state.entries.find(
    (entry): entry is Extract<BtwTranscriptEntry, { type: "turn-boundary" }> =>
      entry.turnId === resolvedTurnId && entry.type === "turn-boundary" && entry.phase === "end",
  );
  if (endBoundary) {
    endBoundary.outcome = outcome;
  } else {
    appendTranscriptEntry(state, {
      type: "turn-boundary",
      turnId: resolvedTurnId,
      phase: "end",
      outcome,
    } as Omit<Extract<BtwTranscriptEntry, { type: "turn-boundary" }>, "id">);
  }

  for (const entry of state.entries) {
    if (entry.turnId !== resolvedTurnId) {
      continue;
    }

    if (entry.type === "thinking" || entry.type === "assistant-text" || entry.type === "tool-result") {
      entry.streaming = false;
    }
  }

  state.lastTurnId = resolvedTurnId;
  if (state.currentTurnId === resolvedTurnId) {
    state.currentTurnId = null;
  }
}

function findLatestTranscriptEntry<TType extends BtwTranscriptEntry["type"]>(
  state: BtwTranscriptState,
  turnId: number,
  type: TType,
): Extract<BtwTranscriptEntry, { type: TType }> | undefined {
  for (let i = state.entries.length - 1; i >= 0; i--) {
    const entry = state.entries[i];
    if (entry.turnId === turnId && entry.type === type) {
      return entry as Extract<BtwTranscriptEntry, { type: TType }>;
    }
  }

  return undefined;
}

function ensureTranscriptTurnForUserMessage(state: BtwTranscriptState): number {
  if (state.currentTurnId !== null) {
    const currentAssistant = findLatestTranscriptEntry(state, state.currentTurnId, "assistant-text");
    if (currentAssistant && !currentAssistant.streaming) {
      finishTranscriptTurn(state, state.currentTurnId);
    }
  }

  return ensureTranscriptTurn(state);
}

function extractMessageText(message: { content?: string | AssistantMessage["content"] | UserMessage["content"] }): string {
  if (typeof message.content === "string") {
    return message.content;
  }
  if (!Array.isArray(message.content)) {
    return "";
  }
  return message.content
    .filter((part): part is { type: "text"; text: string } => part.type === "text" && typeof part.text === "string")
    .map((part) => part.text)
    .join("\n")
    .trim();
}

function upsertUserMessageEntry(state: BtwTranscriptState, turnId: number, text: string): void {
  if (!text) {
    return;
  }

  const existing = findLatestTranscriptEntry(state, turnId, "user-message");
  if (existing) {
    existing.text = text;
    return;
  }

  appendTranscriptEntry(state, { type: "user-message", turnId, text } as Omit<Extract<BtwTranscriptEntry, { type: "user-message" }>, "id">);
}

function upsertTranscriptTextEntry(
  state: BtwTranscriptState,
  turnId: number,
  type: "thinking" | "assistant-text",
  text: string,
  streaming: boolean,
): void {
  if (!text) {
    return;
  }

  const existing = findLatestTranscriptEntry(state, turnId, type);
  if (existing) {
    existing.text = text;
    existing.streaming = streaming;
    return;
  }

  appendTranscriptEntry(state, { type, turnId, text, streaming } as Omit<Extract<BtwTranscriptEntry, { type: "thinking" | "assistant-text" }>, "id">);
}

function capToolResult(value: unknown): { content: string; truncated: boolean } {
  let content = "";

  if (value && typeof value === "object") {
    const toolValue = value as {
      content?: Array<{ type?: string; text?: string }>;
      error?: unknown;
      message?: unknown;
    };

    if (Array.isArray(toolValue.content)) {
      content = toolValue.content
        .filter((part) => part.type === "text" && typeof part.text === "string")
        .map((part) => part.text ?? "")
        .join("\n")
        .trim();
    }

    if (!content && typeof toolValue.error === "string") {
      content = toolValue.error;
    }

    if (!content && typeof toolValue.message === "string") {
      content = toolValue.message;
    }
  }

  if (!content) {
    if (typeof value === "string") {
      content = value;
    } else if (value !== undefined) {
      try {
        content = JSON.stringify(value, null, 2);
      } catch {
        content = String(value);
      }
    }
  }

  if (!content) {
    content = "(no tool output)";
  }

  // Built-in tools (read, bash) cap their own output and append a note with the path
  // to the full output; extension and MCP results arrive uncapped. Peel the note first
  // so capping here cannot cut it off.
  const { body, note } = splitMainSessionCapNote(content);
  const cap = truncateHead(body, { maxLines: DEFAULT_MAX_LINES, maxBytes: DEFAULT_MAX_BYTES });
  if (!cap.truncated) {
    return { content, truncated: false };
  }
  // Worded like the main session's note, unlike the fold marker: this text is gone.
  // A first line over the byte cap makes `truncateHead` return nothing; keep a prefix.
  const kept = cap.firstLineExceedsLimit ? headByBytes(body, DEFAULT_MAX_BYTES) : cap.content;
  const shownBytes = cap.firstLineExceedsLimit ? Buffer.byteLength(kept, "utf-8") : cap.outputBytes;
  const ownNote = cap.truncatedBy === "lines"
    ? `[Showing lines 1-${cap.outputLines} of ${cap.totalLines}]`
    : `[Showing ${formatSize(shownBytes)} of ${formatSize(cap.totalBytes)}]`;
  return { content: note ? `${kept}\n${ownNote}\n${note}` : `${kept}\n${ownNote}`, truncated: true };
}

/** The longest prefix of `text` that fits `maxBytes` in UTF-8, cut outside an escape sequence. */
function headByBytes(text: string, maxBytes: number): string {
  let bytes = 0;
  let end = 0;
  for (const char of text) {
    const size = Buffer.byteLength(char, "utf-8");
    if (bytes + size > maxBytes) {
      break;
    }
    bytes += size;
    end += char.length;
  }
  return text.slice(0, end).replace(/\x1b(\[[0-9;?]*)?$/u, "");
}

/** The note built-in tools append to output they truncated, plus any status line after it. */
const MAIN_SESSION_CAP_NOTE = /\n+\[(?:Showing|Truncated:)[^\n]*\]\n*[^\n]*\n*$/u;

/** Splits off that note so capping the body cannot cut it off. */
function splitMainSessionCapNote(content: string): { body: string; note: string } {
  const match = MAIN_SESSION_CAP_NOTE.exec(content)?.[0];
  if (!match) {
    return { body: content, note: "" };
  }
  return { body: content.slice(0, -match.length), note: match.replace(/^\n+|\n+$/gu, "") };
}

function ensureToolCallEntry(
  state: BtwTranscriptState,
  turnId: number,
  toolCallId: string,
  toolName: string,
  args: string,
): { turnId: number; callEntryId: number; resultEntryId?: number } {
  const existing = state.toolCalls.get(toolCallId);
  if (existing) {
    return existing;
  }

  const callEntry = appendTranscriptEntry(state, {
    type: "tool-call",
    turnId,
    toolCallId,
    toolName,
    args,
  } as Omit<Extract<BtwTranscriptEntry, { type: "tool-call" }>, "id">);
  const record = { turnId, callEntryId: callEntry.id };
  state.toolCalls.set(toolCallId, record);
  return record;
}

function upsertToolResultEntry(
  state: BtwTranscriptState,
  turnId: number,
  toolCallId: string,
  toolName: string,
  content: string,
  truncated: boolean,
  isError: boolean,
  streaming: boolean,
): void {
  const toolCall = ensureToolCallEntry(state, turnId, toolCallId, toolName, "");
  const existing =
    toolCall.resultEntryId !== undefined
      ? state.entries.find((entry) => entry.id === toolCall.resultEntryId && entry.type === "tool-result")
      : undefined;

  if (existing && existing.type === "tool-result") {
    existing.content = content;
    existing.truncated = truncated;
    existing.isError = isError;
    existing.streaming = streaming;
    return;
  }

  const resultEntry = appendTranscriptEntry(state, {
    type: "tool-result",
    turnId,
    toolCallId,
    toolName,
    content,
    truncated,
    isError,
    streaming,
  } as Omit<Extract<BtwTranscriptEntry, { type: "tool-result" }>, "id">);
  toolCall.resultEntryId = resultEntry.id;
}

function applyAssistantMessageToTranscript(
  state: BtwTranscriptState,
  turnId: number,
  message: AssistantMessage,
  streaming: boolean,
): void {
  const assistantMessage = message;
  const thinking = extractThinking(assistantMessage);
  const answer = extractMessageText(assistantMessage);

  if (thinking) {
    upsertTranscriptTextEntry(state, turnId, "thinking", thinking, streaming);
  }

  if (answer) {
    upsertTranscriptTextEntry(state, turnId, "assistant-text", answer, streaming);
  }
}

function applyTranscriptEvent(state: BtwTranscriptState, event: AgentSessionEvent): void {
  switch (event.type) {
    case "turn_start": {
      ensureTranscriptTurn(state);
      return;
    }
    case "message_start": {
      if (event.message.role === "user") {
        const turnId = ensureTranscriptTurnForUserMessage(state);
        upsertUserMessageEntry(state, turnId, extractMessageText(event.message));
        return;
      }

      if (event.message.role === "assistant") {
        const turnId = ensureTranscriptTurn(state);
        applyAssistantMessageToTranscript(state, turnId, event.message, true);
      }
      return;
    }
    case "message_update": {
      if (event.message.role !== "assistant") {
        return;
      }

      const turnId = ensureTranscriptTurn(state);
      applyAssistantMessageToTranscript(state, turnId, event.message, true);
      return;
    }
    case "message_end": {
      if (event.message.role === "user") {
        const turnId = ensureTranscriptTurnForUserMessage(state);
        upsertUserMessageEntry(state, turnId, extractMessageText(event.message));
        return;
      }

      if (event.message.role === "assistant") {
        const turnId = ensureTranscriptTurn(state);
        applyAssistantMessageToTranscript(state, turnId, event.message, false);
      }
      return;
    }
    case "tool_execution_start": {
      const turnId = ensureTranscriptTurn(state);
      ensureToolCallEntry(state, turnId, event.toolCallId, event.toolName, formatToolPreview(event.args));
      return;
    }
    case "tool_execution_update": {
      const turnId = state.toolCalls.get(event.toolCallId)?.turnId ?? ensureTranscriptTurn(state);
      const result = capToolResult(event.partialResult);
      upsertToolResultEntry(
        state,
        turnId,
        event.toolCallId,
        event.toolName,
        result.content,
        result.truncated,
        false,
        true,
      );
      return;
    }
    case "tool_execution_end": {
      const turnId = state.toolCalls.get(event.toolCallId)?.turnId ?? ensureTranscriptTurn(state);
      const result = capToolResult(event.result);
      upsertToolResultEntry(
        state,
        turnId,
        event.toolCallId,
        event.toolName,
        result.content,
        result.truncated,
        event.isError,
        false,
      );
      return;
    }
    case "turn_end": {
      const stopReason = event.message.role === "assistant" ? event.message.stopReason : "stop";
      const outcome: BtwTurnOutcome =
        stopReason === "aborted" ? "aborted" : stopReason === "error" ? "failed" : "completed";
      finishTranscriptTurn(state, undefined, outcome);
      return;
    }
    default:
      return;
  }
}

function appendPersistedTranscriptTurn(state: BtwTranscriptState, details: BtwDetails): void {
  const turnId = ensureTranscriptTurn(state);
  upsertUserMessageEntry(state, turnId, details.question);
  if (details.thinking) {
    upsertTranscriptTextEntry(state, turnId, "thinking", details.thinking, false);
  }
  upsertTranscriptTextEntry(state, turnId, "assistant-text", details.answer, false);
  finishTranscriptTurn(state, turnId);
}

function setTranscriptFailure(state: BtwTranscriptState, message: string): void {
  const turnId = state.currentTurnId ?? state.lastTurnId ?? ensureTranscriptTurn(state);
  upsertTranscriptTextEntry(state, turnId, "assistant-text", `❌ ${message}`, false);
  finishTranscriptTurn(state, turnId, "failed");
}

function hasStreamingTranscriptEntry(entries: BtwTranscript): boolean {
  return entries.some(
    (entry) =>
      (entry.type === "thinking" || entry.type === "assistant-text" || entry.type === "tool-result") &&
      entry.streaming,
  );
}

function getCompletedExchangeCount(entries: BtwTranscript): number {
  const completedTurnIds = new Set(
    entries.flatMap((entry) =>
      entry.type === "turn-boundary" &&
      entry.phase === "end" &&
      (entry.outcome === undefined || entry.outcome === "completed")
        ? [entry.turnId]
        : [],
    ),
  );
  return entries.filter(
    (entry) => entry.type === "assistant-text" && !entry.streaming && completedTurnIds.has(entry.turnId),
  ).length;
}

// A collapsible block owns a contiguous run of transcript rows: its badge, its
// args, its body and its cut marker. Every one of them carries the block's ref,
// like the whole-region `MouseRegion` upstream puts around a thinking run or a
// tool result, so the block folds from whatever row the user aims at. Tool rows
// carry the entry id of the call that owns the fold.
type BtwBlockKind = "thinking" | "tool";
type BtwBlockRef = { kind: BtwBlockKind; entryId: number };

/** A transcript row, and the collapsible block it belongs to when it has one. */
type BtwRow = { text: string; ref?: BtwBlockRef };

/**
 * Wraps `text` at `width` and returns one entry per painted row, blank lines
 * included.
 *
 * `limit` bounds how many rows are produced, which is what a collapsed preview
 * needs: only the head that can fill them is wrapped, so a whole minified-JSON
 * result is not re-wrapped on every `message_update` delta. The head is measured in
 * visible width, since escape sequences and combining marks paint no columns.
 */
function wrapRows(
  text: string,
  width: number,
  limit: number = Number.POSITIVE_INFINITY,
): { rows: string[]; hidden: boolean } {
  // A cut head comes back closed and is never the text itself.
  const head = limit === Number.POSITIVE_INFINITY ? text : truncateToWidth(text, limit * width, "");
  const cut = head !== text;
  const rows = wrapTextWithAnsi(head, width);
  return { rows: rows.slice(0, limit), hidden: cut || rows.length > limit };
}

/**
 * Per-block click overrides over an overlay-scoped default, for one kind of
 * collapsible block.
 *
 * Both levels are named for what is on screen ("expanded"), so the two kinds
 * differ only in their base default: thinking follows the main thread's
 * `hideThinkingBlock`, while tool results start collapsed because the main session
 * has no setting to follow.
 */
class BtwCollapseState {
  private readonly overrides = new Map<number, boolean>();
  // null = follow baseDefault(); set only while an overlay-wide toggle sits outside
  // the main thread's own value, so landing back on it hands control over.
  private defaultOverride: boolean | null = null;
  // Memoized baseDefault() for one rebuild; see refreshDefault().
  private baseDefaultCache: boolean | undefined;

  constructor(private readonly baseDefault: () => boolean = () => false) {}

  get default(): boolean {
    return this.defaultOverride ?? (this.baseDefaultCache ??= this.baseDefault());
  }

  isExpanded(entryId: number): boolean {
    return this.overrides.get(entryId) ?? this.default;
  }

  toggle(entryId: number): void {
    this.overrides.set(entryId, !this.isExpanded(entryId));
  }

  /**
   * Overlay-wide toggle: drops the per-block clicks, and lands back on
   * `baseDefault()` when it can rather than latching the overlay.
   */
  toggleDefault(): void {
    const next = !this.default;
    const base = this.baseDefaultCache ??= this.baseDefault();
    this.defaultOverride = next === base ? null : next;
    this.overrides.clear();
  }

  /** Drops the memoized base default: what it reads can change between rebuilds. */
  refreshDefault(): void {
    this.baseDefaultCache = undefined;
  }

  reset(): void {
    this.overrides.clear();
    this.defaultOverride = null;
    this.baseDefaultCache = undefined;
  }
}

/** Last full wrap per expanded result, so a streaming rebuild re-wraps only what changed. */
type BtwWrapCache = Map<number, { content: string; width: number; view: { rows: string[]; hidden: boolean } }>;

/**
 * Wraps an expanded result body, reusing the previous wrap when neither the
 * content nor the width changed.
 *
 * An expanded body is the overlay's only unbounded wrap, and rebuilds run once per
 * message delta, so a long result the user opened would otherwise be wrapped
 * again on every delta; a collapsed preview is already bounded by
 * BTW_TOOL_PREVIEW_LINES and needs no cache.
 */
function wrapExpandedRows(
  cache: BtwWrapCache | undefined,
  entryId: number,
  content: string,
  width: number,
): { rows: string[]; hidden: boolean } {
  const cached = cache?.get(entryId);
  if (cached !== undefined && cached.content === content && cached.width === width) {
    return cached.view;
  }
  const view = wrapRows(content, width);
  cache?.set(entryId, { content, width, view });
  return view;
}

/**
 * What one painting of the transcript needs from the overlay: how to paint, at
 * which width, and whether a given block is expanded right now.
 */
type BtwTranscriptOptions = {
  theme: ExtensionContext["ui"]["theme"];
  markdownTheme: MarkdownTheme;
  contentWidth: number;
  /** Badge plus body, or badge plus cut marker, for one block. */
  isExpanded: (ref: BtwBlockRef) => boolean;
  /** Main keybinding named in the tool cut marker; undefined when the action is unbound. */
  toolExpandKey: string | undefined;
  /** Carried across rebuilds so an expanded body is not re-wrapped per delta. */
  wrapCache?: BtwWrapCache;
};

function buildOverlayTranscript(entries: BtwTranscript, options: BtwTranscriptOptions): BtwRow[] {
  const { theme, markdownTheme, contentWidth, isExpanded, toolExpandKey, wrapCache } = options;
  if (entries.length === 0) {
    return [{ text: theme.fg("dim", "No BTW thread yet. Ask a side question to start one.") }];
  }

  const rows: BtwRow[] = [];
  const userBadge = buildTranscriptBadge(theme, "You", "userMessageBg", "accent");
  const thinkingBadge = buildTranscriptBadge(theme, "Thinking", "toolPendingBg", "warning");
  const toolBadge = buildTranscriptBadge(theme, "Tool", "toolPendingBg", "warning");
  const assistantBadge = buildTranscriptBadge(theme, "Assistant", "customMessageBg", "success");
  const separator = theme.fg("borderMuted", "────────────────────────────────────────");
  const blockIndent = BTW_BLOCK_INDENT;

  const pushBlankLine = () => {
    if (rows.length > 0 && rows[rows.length - 1].text !== "") {
      rows.push({ text: "" });
    }
  };

  // A collapsible block is its own click target end to end, so every row it paints
  // carries its ref. Rows *between* blocks carry none, which keeps a click on the
  // gap from folding whichever block happens to be drawn next to it.
  const pushRow = (text: string, ref?: BtwBlockRef): void => {
    rows.push(ref === undefined ? { text } : { text, ref });
  };

  const pushInlineBlock = (
    header: string,
    text: string,
    blockOptions: { blankBefore?: boolean; style?: (value: string) => string } = {},
  ) => {
    const bodyLines = text.split("\n");
    const style = blockOptions.style ?? ((value: string) => value);
    if (blockOptions.blankBefore !== false) {
      pushBlankLine();
    }

    const firstLine = bodyLines.shift() ?? "";
    pushRow(`${header}${firstLine ? ` ${style(firstLine)}` : ""}`);
    for (const line of bodyLines) {
      pushRow(`${blockIndent}${style(line)}`);
    }
  };

  // Results are appended in completion order, so parallel calls finish out of order (#73).
  // Render each result under its own call, matched by toolCallId, not where it was appended:
  // one badge row per tool, heading a block whose every row folds it.
  const callIds = new Set<string>();
  const resultsByCallId = new Map<string, Extract<BtwTranscriptEntry, { type: "tool-result" }>>();
  const endedTurnIds = new Set<number>();
  for (const entry of entries) {
    if (entry.type === "tool-call") {
      callIds.add(entry.toolCallId);
    } else if (entry.type === "tool-result") {
      resultsByCallId.set(entry.toolCallId, entry);
    } else if (entry.type === "turn-boundary" && entry.phase === "end") {
      endedTurnIds.add(entry.turnId);
    }
  }

  const paintToolBlock = (
    callEntryId: number,
    toolName: string,
    args: string,
    result: Extract<BtwTranscriptEntry, { type: "tool-result" }> | undefined,
    running: boolean,
  ): void => {
    const expanded = isExpanded({ kind: "tool", entryId: callEntryId });
    // Only a result can be folded away, so a call that is still running has nothing
    // to click; upstream's result region ignores clicks until the result lands.
    const ref: BtwBlockRef | undefined = result ? { kind: "tool", entryId: callEntryId } : undefined;
    const toolLabel = theme.fg("warning", theme.bold(toolName));
    const argsLabel = args ? theme.fg("dim", ` · ${args}`) : "";
    pushBlankLine();
    pushRow(`${toolBadge} ${toolLabel}${argsLabel}`, ref);
    // Still writing, or a call whose turn has not ended.
    if (result?.streaming ?? running) {
      pushRow(theme.fg("warning", "↳ running…"), ref);
    }
    if (!result) {
      return;
    }

    // No header row unless the body needs a word: a failure, a capped result, or both.
    const colour = result.isError ? "error" : result.streaming ? "warning" : "dim";
    const words = [result.isError && "error", result.truncated && "truncated"].filter(Boolean).join(" · ");
    if (words) {
      pushRow(theme.fg(colour, `↳ ${words}`), ref);
    }

    // Rows are wrapped to contentWidth and then indented, so every continuation
    // row keeps the indent: the preview cut lands on a wrapped row (one long line
    // stays inside the budget, as upstream pi fixed) and the expanded body never
    // relies on wrapTranscript, which wraps at innerWidth without re-indenting.
    const view = expanded
      ? wrapExpandedRows(wrapCache, result.id, result.content, contentWidth)
      : wrapRows(result.content, contentWidth, BTW_TOOL_PREVIEW_LINES);
    const paintRow = (row: string) => `${blockIndent}${theme.fg(colour, row)}`;

    for (const row of view.rows) {
      pushRow(paintRow(row), ref);
    }
    if (view.hidden) {
      // Same marker the main session prints, minus the row count: an exact number
      // would mean wrapping the whole result on every rebuild. With no key bound,
      // the bare `...` still says rows follow.
      const hint = toolExpandKey ? `... (${toolExpandKey} to expand)` : "...";
      pushRow(`${blockIndent}${theme.fg("dim", hint)}`, ref);
    }
  };

  for (const entry of entries) {
    if (entry.type === "turn-boundary") {
      if (entry.phase === "start" && rows.length > 0) {
        pushBlankLine();
        pushRow(separator);
      }
      continue;
    }

    if (entry.type === "user-message") {
      pushInlineBlock(userBadge, entry.text, { blankBefore: false });
      continue;
    }

    if (entry.type === "thinking") {
      const ref: BtwBlockRef = { kind: "thinking", entryId: entry.id };
      const expanded = isExpanded(ref);
      const streamingCursor = entry.streaming ? ` ${theme.fg("warning", "▍")}` : "";
      // Same mark the main session puts on a hidden thinking run: one `...` after the
      // badge instead of an arrow, so a fold reads the same in both places.
      const foldMark = expanded ? "" : ` ${theme.fg("dim", "...")}`;
      pushBlankLine();
      pushRow(`${thinkingBadge}${foldMark}${streamingCursor}`, ref);
      if (expanded) {
        const markdownLines = new Markdown(entry.text, 0, 0, markdownTheme, {
          color: (text: string) => theme.fg("warning", text),
          italic: true,
        })
          .render(Math.max(1, contentWidth))
          .map((line) => line.replace(/\s+$/u, ""));
        for (const line of markdownLines) {
          pushRow(line ? `${blockIndent}${line}` : "", ref);
        }
      }
      continue;
    }

    if (entry.type === "tool-call") {
      const result = resultsByCallId.get(entry.toolCallId);
      paintToolBlock(entry.id, entry.toolName, entry.args, result, !endedTurnIds.has(entry.turnId));
      continue;
    }

    if (entry.type === "tool-result") {
      // Already painted under its own call. A result whose call entry is gone -
      // which no event sequence produces today, since every result arrives through
      // a call - still takes the badge slot rather than disappearing from the
      // transcript; defensive, and cheap to keep.
      if (!callIds.has(entry.toolCallId)) {
        paintToolBlock(entry.id, entry.toolName, "", entry, false);
      }
      continue;
    }

    if (entry.type === "assistant-text") {
      const assistantHeader = entry.streaming ? `${assistantBadge} ${theme.fg("warning", "▍")}` : assistantBadge;
      const markdownLines = new Markdown(entry.text, 0, 0, markdownTheme)
        .render(Math.max(1, contentWidth))
        .map((line) => line.replace(/\s+$/u, ""));
      pushBlankLine();
      pushRow(assistantHeader);
      for (const line of markdownLines) {
        pushRow(line ? `${blockIndent}${line}` : "");
      }
    }
  }

  return rows;
}

function getLastAssistantMessage(session: AgentSession): AssistantMessage | null {
  for (let i = session.state.messages.length - 1; i >= 0; i--) {
    const message = session.state.messages[i];
    if (message.role === "assistant") {
      return message as AssistantMessage;
    }
  }

  return null;
}

type BtwHandoffExchange = {
  user: string;
  assistant: string;
};

function buildBtwMessageContent(question: string, answer: string): string {
  return `**Question**\n\n${question}\n\n**Answer**\n\n${answer}`;
}

function formatThread(thread: BtwHandoffExchange[]): string {
  return thread.map((entry) => `User: ${entry.user.trim()}\nAssistant: ${entry.assistant.trim()}`).join("\n\n---\n\n");
}

function isThreadContinuationMarker(messages: Message[], index: number): boolean {
  const userMessage = messages[index];
  const assistantMessage = messages[index + 1];
  return (
    userMessage?.role === "user" &&
    extractMessageText(userMessage) === BTW_CONTINUE_THREAD_USER_TEXT &&
    assistantMessage?.role === "assistant" &&
    extractMessageText(assistantMessage) === BTW_CONTINUE_THREAD_ASSISTANT_TEXT
  );
}

function extractBtwHandoffThread(sessionRuntime: BtwSessionRuntime): BtwHandoffExchange[] {
  const handoffMessages = sessionRuntime.session.state.messages.slice(sessionRuntime.sideThreadStartIndex);
  const threadMessages = isThreadContinuationMarker(handoffMessages as Message[], 0) ? handoffMessages.slice(2) : handoffMessages;
  const exchanges: BtwHandoffExchange[] = [];
  let currentUser = "";
  let currentAssistant = "";
  let excludeCurrent = false;

  const pushCurrent = () => {
    if (!excludeCurrent && (currentUser || currentAssistant)) {
      exchanges.push({
        user: currentUser.trim() || "(No user prompt)",
        assistant: currentAssistant.trim() || "(No assistant response)",
      });
    }
    currentUser = "";
    currentAssistant = "";
    excludeCurrent = false;
  };

  for (const message of threadMessages) {
    if (message.role !== "user" && message.role !== "assistant") {
      continue;
    }

    if (message.role === "user") {
      const text = extractMessageText(message).trim();
      if (!text) {
        continue;
      }
      pushCurrent();
      currentUser = text;
      continue;
    }

    if (message.stopReason === "aborted" || message.stopReason === "error") {
      excludeCurrent = true;
      continue;
    }

    const text = extractMessageText(message).trim();
    if (text) {
      currentAssistant = currentAssistant ? `${currentAssistant}\n\n${text}` : text;
    }
  }

  pushCurrent();
  return exchanges;
}

function saveVisibleBtwNote(
  pi: ExtensionAPI,
  details: BtwDetails,
  saveRequested: boolean,
  wasBusy: boolean,
): SaveState {
  if (!saveRequested) {
    return "not-saved";
  }

  const message = {
    customType: BTW_MESSAGE_TYPE,
    content: buildBtwMessageContent(details.question, details.answer),
    display: true,
    details,
  };

  if (wasBusy) {
    pi.sendMessage(message, { deliverAs: "followUp" });
    return "queued";
  }

  pi.sendMessage(message);
  return "saved";
}

function canRenderBtwOverlay(ctx: ExtensionContext | ExtensionCommandContext): boolean {
  return ctx.hasUI && ctx.mode === "tui";
}

function notifyInlineQuestionRequired(
  ctx: ExtensionCommandContext,
  command: "/btw" | "/btw:tangent" | "/btw:new" | "/btw:ask",
): void {
  notify(ctx, `${command} cannot open its composer outside Pi's TUI. Pass the question inline instead.`, "warning");
}

function notify(ctx: ExtensionContext | ExtensionCommandContext, message: string, level: "info" | "warning" | "error"): void {
  if (ctx.hasUI) {
    ctx.ui.notify(message, level);
  }
}

/** Fixed overlay rows outside the transcript viewport (must match render() structure). */
const BTW_OVERLAY_CHROME_LINES = 9;
const BTW_MIN_TRANSCRIPT_ROWS = 1;
const BTW_FRAME_ROWS = BTW_OVERLAY_CHROME_LINES + BTW_MIN_TRANSCRIPT_ROWS;
/** The frame plus a two-row slash-completion menu. */
const BTW_MIN_DIALOG_ROWS = BTW_FRAME_ROWS + 2;
// 78% is the long-standing window height: unchanged on terminals up to ~42 rows, and only taller
// terminals grow past the old 32-row cap instead of leaving rows empty below the dialog.
const BTW_HEIGHT_PERCENT: Record<BtwOverlayLayoutMode, number> = { window: 78, full: 100 };
/** Today's 18-row floor for the window preset, kept while the terminal has room for it. */
const BTW_MIN_WINDOW_ROWS = 18;
/** Rows kept free for the main session, Pi's 1-row top margin included. */
const BTW_VISIBLE_MAIN_ROWS = 2;

function btwTerminalRows(terminalRows: number | undefined): number {
  return typeof terminalRows === "number" && Number.isFinite(terminalRows) && terminalRows > 0
    ? Math.floor(terminalRows) : 30;
}

/**
 * Rows the dialog occupies for `mode`: the mode's share of the terminal, clamped between that
 * mode's floor (18 for `window`, 12 for `full`) and the rows the overlay can use. At or below
 * BTW_FRAME_ROWS the terminal cannot hold the frame plus Pi's top margin, so Pi clips whatever
 * overflows.
 */
export function getBtwDialogRows(mode: BtwOverlayLayoutMode, terminalRows?: number): number {
  const rows = btwTerminalRows(terminalRows);
  const ceiling = Math.max(BTW_FRAME_ROWS, rows - (mode === "full" ? 1 : BTW_VISIBLE_MAIN_ROWS));
  const floor = mode === "window" ? BTW_MIN_WINDOW_ROWS : BTW_MIN_DIALOG_ROWS;
  const minRows = Math.min(floor, ceiling);
  return Math.min(ceiling, Math.max(minRows, Math.floor((rows * BTW_HEIGHT_PERCENT[mode]) / 100)));
}

/** Indent applied to transcript block bodies. */
const BTW_BLOCK_INDENT = "    ";
// Collapsed tool results preview this many wrapped rows, for every tool. Upstream
// pi previews 5 lines for tools that bring their own renderer (BASH_PREVIEW_LINES
// in core/tools/renderers/bash.js, passed as maxVisualLines); its 10-line default
// is only the fallback for renderer-less tools (FALLBACK_PREVIEW_LINES in
// modes/interactive/components/tool-execution.js). The overlay viewport is also
// about half the main session's height, so the renderer number is the match, and
// one budget for every tool keeps one thing the overlay does not make the user
// reason about.
const BTW_TOOL_PREVIEW_LINES = 5;

/**
 * The overlay's fold keybindings: the actions the main session already binds, one
 * per kind of collapsible block. Unknown actions match nothing, so a Pi that lacks
 * one (app.tools.expand predates this overlay code) just leaves that fold to clicks.
 */
const BTW_COLLAPSE_KEYS: ReadonlyArray<readonly [Keybinding, BtwBlockKind]> = [
  ["app.thinking.toggle", "thinking"],
  ["app.tools.expand", "tool"],
];

function getOverlayTitle(mode: BtwThreadMode): string {
  if (mode === "tangent") {
    return "BTW tangent";
  }
  if (mode === "readonly") {
    return "BTW ask · read-only";
  }
  return "BTW";
}

function buildTranscriptBadge(
  theme: ExtensionContext["ui"]["theme"],
  label: string,
  background: "userMessageBg" | "toolPendingBg" | "customMessageBg",
  foreground: "accent" | "warning" | "success",
): string {
  return theme.bg(background, theme.fg(foreground, theme.bold(` ${label} `)));
}

export class BtwOverlayComponent extends Container implements Focusable {
  private readonly input: Input;
  private readonly handleRawInput: (data: string) => void;
  private readonly readTranscriptEntries: () => BtwTranscript;
  private readonly getStatus: () => string | null;
  private readonly getMode: () => BtwThreadMode;
  private readonly getWidthMode: () => BtwOverlayLayoutMode;
  private readonly getHeightMode: () => BtwOverlayLayoutMode;
  private readonly getWorkspaceLabel: () => string;
  private readonly getHideThinkingBlock: () => boolean;
  private readonly onSubmitCallback: (value: string) => void;
  private readonly onDismissCallback: () => void;
  private readonly onUnfocusCallback: () => void;
  private readonly onToggleWidthCallback: () => void;
  private readonly onToggleHeightCallback: () => void;
  private readonly tui: TUI;
  private readonly theme: ExtensionContext["ui"]["theme"];
  private readonly markdownTheme: MarkdownTheme;
  private readonly managesMouseReporting: boolean;
  /** The painted transcript: one entry per row, refs included. */
  private transcriptRows: BtwRow[] = [];
  private transcriptScrollOffset = 0;
  private transcriptViewportHeight = 8;
  private contentWidth = 66;
  // Per-block click overrides over an overlay-scoped default, one state per kind of
  // collapsible block: thinking follows the main thread's hideThinkingBlock, tool
  // results start collapsed because the main session has no setting to follow.
  private readonly collapse: Record<BtwBlockKind, BtwCollapseState> = {
    thinking: new BtwCollapseState(() => !this.getHideThinkingBlock()),
    tool: new BtwCollapseState(),
  };
  /** Expanded result bodies, reused across rebuilds; see wrapExpandedRows(). */
  private readonly wrapCache: BtwWrapCache = new Map();
  // Frame row -> block ref, snapshotted with each rendered frame, so a click
  // toggles the block the user actually sees even if a refresh() or a scroll
  // already changed what the next frame will show.
  private renderedClickableRows = new Map<number, BtwBlockRef>();
  private lastTranscriptRef: BtwTranscript | null = null;
  private followTranscript = true;
  private _focused = false;
  private modeTextValue = "";
  private summaryTextValue = "";
  private statusTextValue = "";
  private hintsTextValue = "";
  private readonly keybindings: KeybindingsManager;
  /** Resolved once: the tool cut marker names it, and bindings cannot change while open. */
  private readonly toolExpandKey: string | undefined;
  private completionQuery = "";
  private completionDismissedFor: string | null = null;
  private completionItems: typeof BTW_COMMANDS[number][] = [];
  private completionIndex = 0;

  get focused(): boolean {
    return this._focused;
  }

  set focused(value: boolean) {
    this._focused = value;
    this.input.focused = value;
  }

  constructor(
    tui: TUI,
    theme: ExtensionContext["ui"]["theme"],
    keybindings: KeybindingsManager,
    readTranscriptEntries: () => BtwTranscript,
    getStatus: () => string | null,
    getMode: () => BtwThreadMode,
    getWidthMode: () => BtwOverlayLayoutMode,
    onSubmit: (value: string) => void,
    onDismiss: () => void,
    onUnfocus: () => void,
    onToggleWidth: () => void,
    getWorkspaceLabel: () => string = () => "local",
    getHideThinkingBlock: () => boolean = () => false,
    getHeightMode: () => BtwOverlayLayoutMode = () => "window",
    onToggleHeight: () => void = () => {},
  ) {
    super();
    this.tui = tui;
    this.theme = theme;
    this.keybindings = keybindings;
    this.toolExpandKey = keybindings.getKeys("app.tools.expand")[0];
    this.markdownTheme = getMarkdownTheme();
    // Fullscreen Pi owns mouse reporting for the entire terminal session. In
    // regular mode BTW manages it while the overlay exists.
    this.managesMouseReporting = tui.mode !== "fullscreen";
    this.readTranscriptEntries = readTranscriptEntries;
    this.getStatus = getStatus;
    this.getMode = getMode;
    this.getWidthMode = getWidthMode;
    this.getHeightMode = getHeightMode;
    this.getWorkspaceLabel = getWorkspaceLabel;
    this.getHideThinkingBlock = getHideThinkingBlock;
    this.onSubmitCallback = onSubmit;
    this.onDismissCallback = onDismiss;
    this.onUnfocusCallback = onUnfocus;
    this.onToggleWidthCallback = onToggleWidth;
    this.onToggleHeightCallback = onToggleHeight;

    this.input = new Input();
    this.input.onSubmit = (value) => {
      this.followTranscript = true;
      this.onSubmitCallback(value);
    };
    this.input.onEscape = () => {
      this.onDismissCallback();
    };

    if (this.managesMouseReporting) {
      this.tui.terminal?.write?.("\x1b[?1000h\x1b[?1006h");
    }

    const originalHandleInput = this.input.handleInput.bind(this.input);
    this.handleRawInput = originalHandleInput;
    this.input.handleInput = (data: string) => {
      if (keybindings.matches(data, "app.clear")) {
        if (this.input.getValue().length > 0) {
          this.setDraft("");
          return;
        }

        this.onDismissCallback();
        return;
      }

      if (this.handleCompletionInput(data)) return;

      if (keybindings.matches(data, "tui.select.cancel")) {
        this.onDismissCallback();
        return;
      }
      originalHandleInput(data);
      this.updateCompletions();
      this.tui.requestRender();
    };

    this.refresh();
  }

  private updateCompletions(): void {
    const value = this.input.getValue();
    if (value !== this.completionQuery) {
      this.completionQuery = value;
      this.completionIndex = 0;
      this.completionDismissedFor = null;
    }
    this.completionItems = /^\/[^\s]*$/.test(value) && value !== this.completionDismissedFor
      ? BTW_COMMANDS.filter((command) => `/${command.name}`.startsWith(value)) : [];
  }

  private handleCompletionInput(data: string): boolean {
    this.updateCompletions();
    // Gate on the matches, not the menu rows: a dialog too short to paint the menu still completes.
    if (!this.completionItems.length || this.keybindings.matches(data, "app.clear")) return false;
    if (matchesKey(data, Key.up) || matchesKey(data, Key.down)) {
      const delta = matchesKey(data, Key.up) ? -1 : 1;
      this.completionIndex = (this.completionIndex + delta + this.completionItems.length) % this.completionItems.length;
    } else if (matchesKey(data, Key.tab) || (matchesKey(data, Key.enter)
      && !BTW_COMMANDS.some((command) => `/${command.name}` === this.input.getValue()))) {
      this.setDraft(`/${this.completionItems[this.completionIndex].name} `);
    } else if (this.keybindings.matches(data, "tui.select.cancel")) {
      this.completionDismissedFor = this.input.getValue();
      this.completionItems = [];
    } else {
      return false;
    }
    this.tui.requestRender();
    return true;
  }

  private completionMenuBudget(): number {
    return this.getDialogHeight() - BTW_OVERLAY_CHROME_LINES - BTW_MIN_TRANSCRIPT_ROWS;
  }

  private completionRows(maxRows: number): string[] {
    this.updateCompletions();
    const count = Math.max(0, Math.min(5, maxRows, this.completionItems.length));
    if (!count) {
      return [];
    }
    const start = Math.min(
      Math.max(0, this.completionIndex - (count - 1)),
      Math.max(0, this.completionItems.length - count),
    );
    return this.completionItems.slice(start, start + count).map((command, index) => {
      const selected = start + index === this.completionIndex;
      return this.theme.fg(selected ? "accent" : "dim",
        `${selected ? "→" : " "} /${command.name}  ${command.description}`);
    });
  }

  private get borderless(): boolean {
    // Full-width mode drops the vertical bars and corner glyphs so a terminal
    // Shift+drag selection captures only the dialog's own text — with side
    // borders, the leftmost/rightmost columns would land inside the drag.
    return this.getWidthMode() === "full";
  }

  private frameLine(content: string, innerWidth: number): string {
    const truncated = truncateToWidth(content, innerWidth, "");
    const padding = Math.max(0, innerWidth - visibleWidth(truncated));
    if (this.borderless) {
      return `${truncated}${" ".repeat(padding)}`;
    }
    return `${this.theme.fg("border", "│")}${truncated}${" ".repeat(padding)}${this.theme.fg("border", "│")}`;
  }

  private ruleLine(innerWidth: number): string {
    if (this.borderless) {
      return this.theme.fg("border", "─".repeat(innerWidth));
    }
    return this.theme.fg("border", `├${"─".repeat(innerWidth)}┤`);
  }

  private borderLine(innerWidth: number, edge: "top" | "bottom"): string {
    if (this.borderless) {
      return this.theme.fg("border", "─".repeat(innerWidth));
    }
    const left = edge === "top" ? "┌" : "└";
    const right = edge === "top" ? "┐" : "┘";
    return this.theme.fg("border", `${left}${"─".repeat(innerWidth)}${right}`);
  }

  /** Wraps transcript rows for the frame and maps each wrapped row back to its block. */
  private wrapTranscript(innerWidth: number): { rows: string[]; refs: Map<number, BtwBlockRef> } {
    const rows: string[] = [];
    const refs = new Map<number, BtwBlockRef>();
    for (const row of this.transcriptRows) {
      // Block bodies arrive pre-wrapped at contentWidth, but a narrow frame can still
      // need a wrap; blank rows stay one row, so a gap is never a click target.
      for (const chunk of row.text ? wrapTextWithAnsi(row.text, Math.max(1, innerWidth)) : [""]) {
        rows.push(chunk);
        if (row.ref !== undefined) {
          refs.set(rows.length - 1, row.ref);
        }
      }
    }
    return { rows, refs };
  }

  private getDialogHeight(): number {
    // Pi slices the render to a maxHeight it resolves from this same terminal, so read its source.
    return getBtwDialogRows(this.getHeightMode(), this.tui.terminal?.rows ?? process.stdout.rows);
  }

  private scrollTranscript(delta: number): void {
    if (delta < 0) {
      this.followTranscript = false;
    }
    this.transcriptScrollOffset = Math.max(0, this.transcriptScrollOffset + delta);
    this.tui.requestRender();
  }

  dispose(): void {
    if (this.managesMouseReporting) {
      this.tui.terminal?.write?.("\x1b[?1000l\x1b[?1006l");
    }
  }

  // Fullscreen Pi dispatches normalized mouse input before handleInput.
  // Container handlers also return the target and coordinate transform.
  override handleMouse(event: TuiMouseEvent): ReturnType<Container["handleMouse"]> {
    if (event.type === "wheel") {
      if (event.wheelDelta) this.scrollTranscript(event.wheelDelta);
      // Consume even at a scroll boundary, otherwise Pi scrolls the transcript
      // underneath the overlay. Wheel input must not change keyboard focus.
      return this.handledMouse(event);
    }
    // Released clicks land here (presses fall through to text selection) and only
    // a single one toggles: the second click of a double click is Pi's word
    // selection and must not toggle the block back.
    if (event.type === "click" && event.button === "left" && (event.clickCount ?? 1) === 1
      && this.toggleClickableRowAt(event.y)) {
      return this.handledMouse(event);
    }
    return undefined;
  }

  private handledMouse(event: TuiMouseEvent): NonNullable<ReturnType<Container["handleMouse"]>> {
    return {
      handled: true,
      target: {
        component: this,
        originX: event.screenX - event.x,
        originY: event.screenY - event.y,
        width: event.width,
        height: event.height,
      },
    };
  }

  /** Toggles the block this frame row belongs to; false for a row outside any block. */
  private toggleClickableRowAt(frameRow: number): boolean {
    const ref = this.renderedClickableRows.get(frameRow);
    if (ref === undefined) {
      return false;
    }
    this.collapse[ref.kind].toggle(ref.entryId);
    this.refresh();
    return true;
  }

  private getMouseScrollDelta(data: string): number | null {
    const match = data.match(/^\x1b\[<(\d+);\d+;\d+[Mm]$/);
    if (!match) {
      return null;
    }

    const button = Number(match[1]);
    if ((button & 64) !== 64) {
      return null;
    }

    return (button & 1) === 0 ? -3 : 3;
  }

  handleInput(data: string): void {
    if (matchesBtwShortcut(data, "focus")) {
      this.onUnfocusCallback();
      return;
    }

    if (matchesBtwShortcut(data, "width")) {
      this.onToggleWidthCallback();
      return;
    }

    if (matchesBtwShortcut(data, "height")) {
      this.onToggleHeightCallback();
      return;
    }

    // Overlay-scoped folds, on the same action ids the main session binds (ctrl+t
    // for thinking, ctrl+o for tool output): each toggles one kind of block here,
    // decoupled from follow.
    const fold = BTW_COLLAPSE_KEYS.find(([action]) => this.keybindings.matches(data, action));
    if (fold !== undefined) {
      this.collapse[fold[1]].toggleDefault();
      this.refresh();
      return;
    }

    const mouseScrollDelta = this.getMouseScrollDelta(data);
    if (mouseScrollDelta !== null) {
      this.scrollTranscript(mouseScrollDelta);
      return;
    }

    if (this.handleCompletionInput(data)) return;

    if (matchesKey(data, Key.pageUp) || matchesKey(data, Key.up)) {
      const step = matchesKey(data, Key.pageUp) ? Math.max(1, this.transcriptViewportHeight - 1) : 1;
      this.scrollTranscript(-step);
      return;
    }

    if (matchesKey(data, Key.pageDown) || matchesKey(data, Key.down)) {
      const step = matchesKey(data, Key.pageDown) ? Math.max(1, this.transcriptViewportHeight - 1) : 1;
      this.scrollTranscript(step);
      return;
    }

    this.input.handleInput(data);
  }

  private inputFrameLine(dialogWidth: number): string {
    const borderColumns = this.borderless ? 0 : 2;
    const targetWidth = Math.max(1, dialogWidth - borderColumns);
    // Preserve Input's focused CURSOR_MARKER so Pi can position the real
    // terminal cursor (and IME candidates) at the BTW composer. Pi's width
    // helpers treat the marker as zero-width, including inside the frame.
    const renderedInputLine = this.input.render(targetWidth)[0] ?? "";
    const inputLine = truncateToWidth(renderedInputLine, targetWidth, "");
    const padding = Math.max(0, targetWidth - visibleWidth(inputLine));
    if (this.borderless) {
      return `${inputLine}${" ".repeat(padding)}`;
    }
    return `${this.theme.fg("border", "│")}${inputLine}${" ".repeat(padding)}${this.theme.fg("border", "│")}`;
  }

  private fitRenderedLine(line: string, width: number): string {
    return visibleWidth(line) > width ? truncateToWidth(line, width, "") : line;
  }

  override render(width: number): string[] {
    const dialogWidth = Math.max(24, width);
    const borderColumns = this.borderless ? 0 : 2;
    const innerWidth = Math.max(22, dialogWidth - borderColumns);
    const contentWidth = Math.max(1, innerWidth - BTW_BLOCK_INDENT.length);
    if (contentWidth !== this.contentWidth) {
      this.contentWidth = contentWidth;
      this.rebuildTranscriptLines();
    }
    const { rows: wrappedRows, refs } = this.wrapTranscript(innerWidth);
    const dialogHeight = this.getDialogHeight();
    const chromeHeight = BTW_OVERLAY_CHROME_LINES;
    const menuRows = this.completionRows(this.completionMenuBudget());
    const transcriptHeight = Math.max(BTW_MIN_TRANSCRIPT_ROWS, dialogHeight - chromeHeight - menuRows.length);
    this.transcriptViewportHeight = transcriptHeight;

    const maxScroll = Math.max(0, wrappedRows.length - transcriptHeight);
    if (this.followTranscript) {
      this.transcriptScrollOffset = maxScroll;
    } else {
      this.transcriptScrollOffset = Math.max(0, Math.min(this.transcriptScrollOffset, maxScroll));
      if (this.transcriptScrollOffset >= maxScroll) {
        this.followTranscript = true;
      }
    }

    const visibleTranscript = wrappedRows.slice(
      this.transcriptScrollOffset,
      this.transcriptScrollOffset + transcriptHeight,
    );
    const transcriptPadCount = Math.max(0, transcriptHeight - visibleTranscript.length);
    const hiddenAbove = this.transcriptScrollOffset;
    const hiddenBelow = Math.max(0, maxScroll - this.transcriptScrollOffset);
    const summary =
      hiddenAbove || hiddenBelow
        ? `${this.summaryTextValue.trim()} · ↑${hiddenAbove} ↓${hiddenBelow}`
        : this.summaryTextValue.trim();

    const lines = [this.borderLine(innerWidth, "top")];

    lines.push(this.frameLine(this.theme.fg("accent", this.theme.bold(this.modeTextValue.trim())), innerWidth));
    lines.push(this.frameLine(this.theme.fg("dim", summary), innerWidth));
    lines.push(this.ruleLine(innerWidth));

    // Click hit-test snapshot: the rows of the blocks the frame actually paints,
    // keyed by the frame row they draw on. Keyed off the real layout rather
    // than live state, so a click still resolves to what is on screen after
    // refresh() or scrollTranscript() already changed what the next frame will show.
    const transcriptTop = lines.length;
    const renderedClickableRows = new Map<number, BtwBlockRef>();
    for (const [wrappedRow, ref] of refs) {
      const frameRow = transcriptTop + wrappedRow - this.transcriptScrollOffset;
      if (frameRow >= transcriptTop && frameRow < transcriptTop + transcriptHeight) {
        renderedClickableRows.set(frameRow, ref);
      }
    }
    this.renderedClickableRows = renderedClickableRows;

    for (const line of visibleTranscript) {
      lines.push(this.frameLine(line, innerWidth));
    }
    for (let i = 0; i < transcriptPadCount; i++) {
      lines.push(this.frameLine("", innerWidth));
    }

    lines.push(this.ruleLine(innerWidth));
    lines.push(this.frameLine(this.theme.fg("warning", this.statusTextValue.trim()), innerWidth));
    for (const row of menuRows) lines.push(this.frameLine(row, innerWidth));
    lines.push(this.inputFrameLine(dialogWidth));
    lines.push(this.frameLine(this.theme.fg("dim", this.hintsTextValue.trim()), innerWidth));
    lines.push(this.borderLine(innerWidth, "bottom"));

    return lines.map((line) => this.fitRenderedLine(line, width));
  }

  setDraft(value: string): void {
    // Input.setValue preserves the cursor. Paste into an empty input so a
    // completed command leaves the cursor after its trailing space.
    this.input.setValue("");
    if (value) this.handleRawInput(`\x1b[200~${value}\x1b[201~`);
    this.updateCompletions();
    this.tui.requestRender();
  }

  getDraft(): string {
    return this.input.getValue();
  }

  getTranscriptEntries(): BtwTranscript {
    return this.readTranscriptEntries().map((entry) => ({ ...entry }));
  }

  private rebuildTranscriptLines(): void {
    const entries = this.readTranscriptEntries();
    // btw:clear / btw:new / restoreThread swap the entries array and restart ids, so
    // per-entry state and the hit-test snapshot must not carry onto a recycled id.
    if (this.lastTranscriptRef !== null && this.lastTranscriptRef !== entries) {
      this.resetFoldState();
    }
    this.lastTranscriptRef = entries;

    // The main thread's setting is read at most once per rebuild, and only when a
    // block without a click override asks for it: getSettings() deep-copies, and a
    // streaming rebuild runs once per frame.
    for (const state of Object.values(this.collapse)) {
      state.refreshDefault();
    }

    this.transcriptRows = buildOverlayTranscript(entries, {
      theme: this.theme,
      markdownTheme: this.markdownTheme,
      contentWidth: this.contentWidth,
      // Per-block click override, then the overlay-wide toggle, then the default.
      isExpanded: (ref) => this.collapse[ref.kind].isExpanded(ref.entryId),
      toolExpandKey: this.toolExpandKey,
      wrapCache: this.wrapCache,
    });
  }

  /** Drops the fold state a recycled entry id would otherwise inherit. */
  private resetFoldState(): void {
    for (const state of Object.values(this.collapse)) {
      state.reset();
    }
    this.wrapCache.clear();
    this.renderedClickableRows = new Map();
  }

  refresh(): void {
    this.modeTextValue = `${getOverlayTitle(this.getMode())} · ${this.getWorkspaceLabel()} · hidden thread preserved`;
    const entries = this.readTranscriptEntries();
    const exchanges = getCompletedExchangeCount(entries);
    const active = hasStreamingTranscriptEntry(entries) ? " · streaming" : " · idle";
    this.summaryTextValue = `${exchanges} exchange${exchanges === 1 ? "" : "s"}${active}`;

    this.rebuildTranscriptLines();

    const status = this.getStatus() ?? "Ready. Enter submits; Escape dismisses without clearing.";
    this.statusTextValue = status;
    this.hintsTextValue = buildBtwShortcutHint(BTW_SHORTCUT_BINDINGS);
    this.tui.requestRender();
  }
}

/**
 * Whether the main thread hides thinking blocks.
 *
 * `ExtensionAPI.getSettings` and `Settings.hideThinkingBlock` only exist from pi
 * 0.99.0, while this package supports pi >= 0.85.1, where neither is declared nor
 * present - a direct call is a typecheck error at the minimum supported version
 * and a TypeError at runtime. Read it structurally, and treat settings this Pi
 * cannot give us as "not hidden": thinking stays visible, which is what the
 * overlay did before it followed the main thread's setting.
 */
function readMainHideThinkingBlock(pi: ExtensionAPI): boolean {
  const settings = pi as { getSettings?: () => { hideThinkingBlock?: boolean } };
  if (typeof settings.getSettings !== "function") {
    return false;
  }
  return settings.getSettings().hideThinkingBlock === true;
}

export default function (pi: ExtensionAPI) {
  let pendingThread: BtwDetails[] = [];
  let pendingMode: BtwThreadMode = "contextual";
  let btwModelOverride: SessionModel | null = null;
  let btwThinkingOverride: SessionThinkingLevel | null = null;
  let transcriptState = createEmptyTranscriptState();
  let overlayStatus: string | null = null;
  let overlayDraft = "";
  let overlayWidthMode: BtwOverlayLayoutMode = "window";
  let overlayHeightMode: BtwOverlayLayoutMode = "window";
  let overlayRuntime: OverlayRuntime | null = null;
  let lastUiContext: ExtensionContext | ExtensionCommandContext | null = null;
  let activeBtwSession: BtwSessionRuntime | null = null;
  let btwLifecycleGeneration = 0;
  let btwSubmissionQueue = Promise.resolve();
  // Idle getSystemPrompt() lacks sections extensions add per turn; reuse the prompt the main model last saw.
  let lastTurnSystemPrompt: string | undefined;
  const parentSystemPrompt = (ctx: ExtensionCommandContext) => lastTurnSystemPrompt ?? ctx.getSystemPrompt();
  let btwSessionCreationQueue = Promise.resolve();

  function invalidateBtwLifecycle(): void {
    btwLifecycleGeneration += 1;
  }

  function syncUi(ctx?: ExtensionContext | ExtensionCommandContext): void {
    const activeCtx = ctx ?? lastUiContext;
    if (activeCtx?.hasUI) {
      activeCtx.ui.setWidget("btw", undefined);
      overlayRuntime?.refresh?.();
    }
  }

  function setOverlayStatus(status: string | null, ctx?: ExtensionContext | ExtensionCommandContext): void {
    overlayStatus = status;
    syncUi(ctx);
  }

  function setOverlayDraft(value: string): void {
    overlayDraft = value;
    overlayRuntime?.setDraft?.(value);
  }

  function dismissOverlay(): void {
    overlayRuntime?.close?.();
    overlayRuntime = null;
  }

  function toggleOverlayFocus(): void {
    const handle = overlayRuntime?.handle;
    if (!handle) {
      return;
    }

    handle.setHidden(false);
    if (handle.isFocused()) {
      handle.unfocus();
    } else {
      handle.focus();
    }
    overlayRuntime?.refresh?.();
  }

  function focusOverlay(): void {
    const handle = overlayRuntime?.handle;
    if (!handle) {
      return;
    }

    handle.setHidden(false);
    handle.focus();
    overlayRuntime?.refresh?.();
  }

  function getOverlayOptions(): OverlayOptions {
    const base: OverlayOptions = {
      minWidth: 72,
      // A ceiling only: getBtwDialogRows keeps the dialog under it, so a shrink never slices the bottom rule.
      maxHeight: "100%",
      anchor: "top-center",
      nonCapturing: true,
    };
    if (overlayWidthMode === "full") {
      // Edge-to-edge so a terminal Shift+drag selection captures only the
      // dialog's own text — nothing from the main screen sits beside it.
      return { ...base, width: "100%", margin: { top: 1 } };
    }
    // Framed "window" look: narrower, inset from the terminal edges.
    return { ...base, width: "78%", margin: { top: 1, left: 2, right: 2 } };
  }

  async function toggleOverlayWidth(ctx: ExtensionContext | ExtensionCommandContext): Promise<void> {
    overlayWidthMode = nextBtwPreset(BTW_LAYOUT_MODE_CYCLE, overlayWidthMode);

    // overlayOptions is resolved once at showOverlay time, so a width change
    // requires tearing down and re-opening the overlay. The close path persists
    // the draft into overlayDraft, and ensureOverlay restores it on reopen.
    const wasFocused = overlayRuntime?.handle?.isFocused() ?? true;
    dismissOverlay();
    await ensureOverlay(ctx);
    if (!wasFocused) {
      overlayRuntime?.handle?.unfocus();
      overlayRuntime?.refresh?.();
    }
    // Blank when the width toggle has no key left: never name a key that cannot fire.
    const widthLabel = getBtwPrimaryShortcutLabel("width", BTW_SHORTCUT_BINDINGS);
    const restoreHint = widthLabel ? ` ${widthLabel} to restore the window.` : "";
    const expandHint = widthLabel ? ` ${widthLabel} switches to full-width for clean copy selection.` : "";
    setOverlayStatus(
      overlayWidthMode === "full"
        ? `Full-width mode. Shift+drag now selects only the dialog.${restoreHint}`
        : `Window mode.${expandHint}`,
      ctx,
    );
  }

  function toggleOverlayHeight(ctx: ExtensionContext | ExtensionCommandContext): void {
    overlayHeightMode = nextBtwPreset(BTW_LAYOUT_MODE_CYCLE, overlayHeightMode);
    // Blank when the height toggle has no key left, like the width status line.
    const heightLabel = getBtwPrimaryShortcutLabel("height", BTW_SHORTCUT_BINDINGS);
    const restoreHint = heightLabel ? ` ${heightLabel} to restore the window height.` : "";
    const expandHint = heightLabel ? ` ${heightLabel} expands to the full height.` : "";
    setOverlayStatus(
      overlayHeightMode === "full" ? `Full height.${restoreHint}` : `Window height.${expandHint}`,
      ctx,
    );
  }

  function removeBtwSessionSubscription(sessionRuntime: BtwSessionRuntime, unsubscribe: () => void): void {
    if (!sessionRuntime.subscriptions.delete(unsubscribe)) {
      return;
    }

    try {
      unsubscribe();
    } catch {
      // Ignore unsubscribe errors during BTW session replacement/shutdown.
    }
  }

  function clearBtwSessionSubscriptions(sessionRuntime: BtwSessionRuntime): void {
    for (const unsubscribe of [...sessionRuntime.subscriptions]) {
      removeBtwSessionSubscription(sessionRuntime, unsubscribe);
    }
  }

  function handleBtwSessionEvent(
    sessionRuntime: BtwSessionRuntime,
    event: AgentSessionEvent,
    ctx?: ExtensionContext | ExtensionCommandContext,
  ): void {
    // Automatic compaction rewrites the child's messages too, so handoff falls back to the
    // recorded exchanges. This handler only runs while the session subscription exists, which
    // is the TUI overlay lifecycle, so non-TUI hosts never observe the flag.
    if (event.type === "compaction_end" && event.result && !event.aborted) {
      sessionRuntime.compacted = true;
    }

    if (activeBtwSession?.session !== sessionRuntime.session || !overlayRuntime) {
      return;
    }

    applyTranscriptEvent(transcriptState, event);

    // The only event a streaming tool sends before it ends.
    if (event.type === "tool_execution_update") {
      syncUi(ctx);
      return;
    }

    if (event.type === "tool_execution_start") {
      setOverlayStatus(`⏳ running tool: ${event.toolName}`, ctx);
      return;
    }

    if (event.type === "tool_execution_end") {
      setOverlayStatus(sessionRuntime.session.isStreaming ? `⏳ running tool: ${event.toolName}` : "⏳ streaming...", ctx);
      return;
    }

    if (event.type === "turn_end") {
      setOverlayStatus("⏳ streaming...", ctx);
      return;
    }

    if (
      event.type === "message_start" ||
      event.type === "message_update" ||
      event.type === "message_end" ||
      event.type === "turn_start"
    ) {
      syncUi(ctx);
    }
  }

  function subscribeOverlayToActiveBtwSession(ctx?: ExtensionContext | ExtensionCommandContext): void {
    const sessionRuntime = activeBtwSession;
    if (!sessionRuntime || sessionRuntime.subscriptions.size > 0) {
      return;
    }

    const unsubscribe = sessionRuntime.session.subscribe((event: AgentSessionEvent) => {
      handleBtwSessionEvent(sessionRuntime, event, ctx);
    });
    sessionRuntime.subscriptions.add(unsubscribe);
  }

  function requestBtwSessionAbort(sessionRuntime: BtwSessionRuntime): Promise<void> {
    sessionRuntime.abortPromise ??= Promise.resolve()
      .then(() => sessionRuntime.session.abort())
      .catch(() => {
        // Ignore abort errors during BTW cancellation/replacement/shutdown.
      });
    return sessionRuntime.abortPromise;
  }

  async function disposeBtwSession(): Promise<void> {
    const current = activeBtwSession;
    activeBtwSession = null;
    if (!current) {
      return;
    }

    clearBtwSessionSubscriptions(current);
    await requestBtwSessionAbort(current);
    await disposeChildSession(current.session, current.hasExtensions, current.workspace);
  }

  function parentExtensionPaths(): string[] {
    return [
      ...pi.getAllTools().map((tool) => tool.sourceInfo.path),
      ...pi.getCommands().flatMap((command) => command.sourceInfo ? [command.sourceInfo.path] : []),
    ];
  }

  /** Runs the child's extension lifecycle headlessly; startup errors stop child creation. */
  async function bindChildExtensions(ctx: ExtensionCommandContext, session: AgentSession): Promise<void> {
    const startupErrors: string[] = [];
    let starting = true;
    await session.bindExtensions({
      onError: (error) => {
        const message = `${error.extensionPath}: ${error.error}`;
        if (starting) startupErrors.push(message);
        else notify(ctx, `BTW extension error: ${message}`, "error");
      },
    });
    starting = false;
    if (startupErrors.length > 0) throw new Error(startupErrors.join("\n"));
  }

  async function disposeChildSession(session: AgentSession, hasExtensions: boolean, workspace?: BtwSshWorkspace): Promise<void> {
    try {
      if (hasExtensions) {
        await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
      }
    } finally {
      try {
        session.dispose();
      } finally {
        await workspace?.dispose();
      }
    }
  }

  async function dismissOverlaySession(): Promise<void> {
    invalidateBtwLifecycle();
    dismissOverlay();
    await disposeBtwSession();
  }

  /**
   * Escape behaves differently depending on whether the BTW side session is
   * currently doing work:
   *
   * - streaming: the first Escape aborts the in-flight request but keeps the
   *   overlay open (so the partial transcript stays readable and the thread
   *   remains usable). A second Escape dismisses, even while cancellation settles.
   * - idle: Escape dismisses the overlay immediately (previous behavior).
   */
  async function dismissOrAbortOverlaySession(): Promise<void> {
    const sessionRuntime = activeBtwSession;
    if (sessionRuntime?.session.isStreaming && !sessionRuntime.abortPromise) {
      setOverlayStatus("⏹ Aborting. Press Esc again to dismiss the BTW overlay.");
      await requestBtwSessionAbort(sessionRuntime);
      if (activeBtwSession === sessionRuntime && overlayRuntime) {
        setOverlayStatus("⏹ Aborted. Press Esc again to dismiss the BTW overlay.");
      }
      return;
    }
    await dismissOverlaySession();
  }

  async function resolveBtwModel(
    ctx: ExtensionCommandContext,
    notifyOnFallback = false,
  ): Promise<ResolvedBtwModel> {
    if (btwModelOverride) {
      const auth = await ctx.modelRegistry.getApiKeyAndHeaders(btwModelOverride);
      if (hasUsableModelAuth(ctx, btwModelOverride, auth)) {
        return {
          model: btwModelOverride,
          source: "override",
          configuredOverride: btwModelOverride,
        };
      }

      const fallbackReason = ctx.model
        ? `Configured BTW model ${formatModelRef(btwModelOverride)} has no credentials. Falling back to main model ${formatModelRef(
            ctx.model,
          )}.`
        : `Configured BTW model ${formatModelRef(btwModelOverride)} has no credentials, and no main model is active.`;
      if (notifyOnFallback) {
        notify(ctx, fallbackReason, "warning");
      }

      if (ctx.model) {
        return {
          model: ctx.model,
          source: "main",
          configuredOverride: btwModelOverride,
          fallbackReason,
        };
      }

      return {
        model: null,
        source: "none",
        configuredOverride: btwModelOverride,
        fallbackReason,
      };
    }

    if (ctx.model) {
      return {
        model: ctx.model,
        source: "main",
        configuredOverride: null,
      };
    }

    return {
      model: null,
      source: "none",
      configuredOverride: null,
    };
  }

  async function resolveBtwSettings(
    ctx: ExtensionCommandContext,
    notifyOnFallback = false,
  ): Promise<ResolvedBtwSettings> {
    const resolvedModel = await resolveBtwModel(ctx, notifyOnFallback);
    const thinkingLevel = btwThinkingOverride ?? (pi.getThinkingLevel() as SessionThinkingLevel);

    return {
      model: resolvedModel.model,
      modelSource: resolvedModel.source,
      configuredModelOverride: resolvedModel.configuredOverride,
      thinkingLevel,
      thinkingSource: btwThinkingOverride ? "override" : "main",
      fallbackReason: resolvedModel.fallbackReason,
    };
  }

  function describeResolvedModel(settings: ResolvedBtwSettings): string {
    if (!settings.model) {
      if (settings.configuredModelOverride && settings.fallbackReason) {
        return `BTW model unavailable. ${settings.fallbackReason}`;
      }
      return "BTW model unavailable. No active model selected.";
    }

    const source =
      settings.modelSource === "override"
        ? "override"
        : settings.configuredModelOverride
          ? "inherited fallback"
          : "inherits main thread";
    return `BTW model: ${formatModelRef(settings.model)} (${source}).${
      settings.fallbackReason ? ` ${settings.fallbackReason}` : ""
    }`;
  }

  function describeResolvedThinking(settings: ResolvedBtwSettings): string {
    const source = settings.thinkingSource === "override" ? "override" : "inherits main thread";
    return `BTW thinking: ${settings.thinkingLevel} (${source}).`;
  }

  async function setBtwModelOverride(ctx: ExtensionCommandContext, nextModel: SessionModel | null): Promise<void> {
    invalidateBtwLifecycle();
    btwModelOverride = nextModel;
    const details: BtwModelOverrideDetails = nextModel
      ? { action: "set", timestamp: Date.now(), provider: nextModel.provider, id: nextModel.id, api: nextModel.api }
      : { action: "clear", timestamp: Date.now() };
    pi.appendEntry(BTW_MODEL_OVERRIDE_TYPE, details);
    await disposeBtwSession();
    const settings = await resolveBtwSettings(ctx);
    const message = nextModel
      ? `BTW model override set to ${formatModelRef(nextModel)}.`
      : "BTW model override cleared. BTW now inherits the main thread model.";
    setOverlayStatus(message, ctx);
    notify(ctx, `${message} ${describeResolvedModel(settings)}`, "info");
  }

  async function setBtwThinkingOverride(
    ctx: ExtensionCommandContext,
    nextThinkingLevel: SessionThinkingLevel | null,
  ): Promise<void> {
    invalidateBtwLifecycle();
    btwThinkingOverride = nextThinkingLevel;
    const details: BtwThinkingOverrideDetails = nextThinkingLevel
      ? { action: "set", timestamp: Date.now(), thinkingLevel: nextThinkingLevel }
      : { action: "clear", timestamp: Date.now() };
    pi.appendEntry(BTW_THINKING_OVERRIDE_TYPE, details);
    await disposeBtwSession();
    const settings = await resolveBtwSettings(ctx);
    const message = nextThinkingLevel
      ? `BTW thinking override set to ${nextThinkingLevel}.`
      : "BTW thinking override cleared. BTW now inherits the main thread thinking level.";
    setOverlayStatus(message, ctx);
    notify(ctx, `${message} ${describeResolvedThinking(settings)}`, "info");
  }

  async function createBtwSubSession(
    ctx: ExtensionCommandContext,
    mode: BtwThreadMode,
    settings: ResolvedBtwSettings,
  ): Promise<BtwSessionRuntime> {
    if (!settings.model) {
      throw new Error(settings.fallbackReason || "No active model selected.");
    }

    const agentDir = getAgentDir();
    const sources = mode === "readonly" ? [] : await readBtwExtensionSources({
      cwd: ctx.cwd,
      agentDir,
      projectTrusted: ctx.isProjectTrusted(),
    });
    const providerSources = await readBtwProviderExtensionSources({
      cwd: ctx.cwd,
      agentDir,
      projectTrusted: ctx.isProjectTrusted(),
    });
    const modelRuntimeOptions = await createBtwModelRuntimeOptions(ctx, settings.model);
    const extensionResources = sources.length > 0 || providerSources.length > 0 ? await loadBtwExtensionResources({
      cwd: ctx.cwd,
      agentDir,
      sources,
      providerSources,
      parentExtensionPaths: parentExtensionPaths(),
    }) : undefined;
    const sessionManager = SessionManager.inMemory(ctx.cwd);
    const { messages: seedMessages, sideThreadStartIndex } = buildBtwSeedState(ctx, pendingThread, mode, settings.model);

    // The session manager is the source of provider context. Seed it before
    // creating the AgentSession so its initial context includes these messages.
    for (const message of seedMessages) {
      sessionManager.appendMessage(message);
    }

    const builtinTools = BTW_TOOLS_BY_MODE[mode];
    const workspaceMode = await readBtwWorkspaceMode({ cwd: ctx.cwd, agentDir, projectTrusted: ctx.isProjectTrusted() });
    const workspace = workspaceMode === "ssh" ? await createBtwSshWorkspace(pi, ctx, mode === "readonly") : undefined;
    const workspaceIdentity = workspace?.identity ?? `local:${ctx.cwd}`;
    if (pendingThread.some((entry) => (entry.workspaceIdentity ?? `local:${ctx.cwd}`) !== workspaceIdentity)) {
      await workspace?.dispose();
      throw new Error("BTW workspace differs from its saved thread. Run /btw:clear before continuing.");
    }
    let childSession: AgentSession | undefined;
    const sessionOptions: CreateAgentSessionOptions = {
      cwd: ctx.cwd,
      sessionManager,
      model: settings.model,
      ...modelRuntimeOptions,
      thinkingLevel: settings.thinkingLevel,
      ...(workspace ? { customTools: workspace.tools } : {}),
      // Extension tool sessions need a live registry for tools registered at startup
      // or later. Read-only and provider-only sessions keep the structural built-in allowlist.
      ...(sources.length > 0 ? { noTools: "builtin" as const } : { tools: [...builtinTools] }),
      resourceLoader: createBtwResourceLoader(
        ctx, parentSystemPrompt(ctx), () => childSession?.getActiveToolNames() ?? builtinTools, [BTW_SYSTEM_PROMPT], extensionResources, workspace?.label,
      ),
    };
    let created: Awaited<ReturnType<typeof createAgentSession>>;
    try {
      created = await createAgentSession(sessionOptions);
    } catch (error) {
      await workspace?.dispose();
      throw error;
    }
    const { session, extensionsResult } = created;
    childSession = session;
    const hasExtensions = !!extensionResources;
    if (hasExtensions) {
      try {
        if (extensionsResult.errors.length > 0) {
          throw new Error(extensionsResult.errors.map((error) => `${error.path}: ${error.error}`).join("\n"));
        }
        const collectToolNames = () => {
          const builtinNames = new Set(["read", "bash", "edit", "write", "grep", "find", "ls", "powershell"]);
          const extensionNames = new Set<string>();
          for (const extension of extensionsResult.extensions) {
            for (const name of extension.tools.keys()) {
              if (builtinNames.has(name) || extensionNames.has(name)) {
                throw new Error(`BTW extension tool name collision: ${name}.`);
              }
              extensionNames.add(name);
            }
          }
          return [...extensionNames];
        };
        session.setActiveToolsByName([...builtinTools, ...collectToolNames()]);
        await bindChildExtensions(ctx, session);
        collectToolNames();
      } catch (error) {
        try {
          await session.abort();
        } finally {
          await disposeChildSession(session, true, workspace);
        }
        throw error;
      }
    }

    return { session, mode, subscriptions: new Set(), sideThreadStartIndex, promptQueue: Promise.resolve(), hasExtensions, workspace, workspaceIdentity };
  }

  function ensureBtwSession(ctx: ExtensionCommandContext, mode: BtwThreadMode): Promise<BtwSessionRuntime | null> {
    const generation = btwLifecycleGeneration;
    // Composer-only commands can overlap while npm resolution is in flight.
    // Serialize creation so they reuse one child and never race package installs.
    const creation = btwSessionCreationQueue.then(() => createOrReuseBtwSession(ctx, mode, generation));
    btwSessionCreationQueue = creation.then(() => {}, () => {});
    return creation;
  }

  async function createOrReuseBtwSession(
    ctx: ExtensionCommandContext,
    mode: BtwThreadMode,
    generation: number,
  ): Promise<BtwSessionRuntime | null> {
    if (generation !== btwLifecycleGeneration) return null;
    const settings = await resolveBtwSettings(ctx, true);
    if (generation !== btwLifecycleGeneration || !settings.model) {
      return null;
    }

    if (activeBtwSession?.mode === mode) {
      try {
        activeBtwSession.workspace?.assertCurrent();
        return activeBtwSession;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        setOverlayStatus(message, ctx);
        notify(ctx, message, "error");
        return null;
      }
    }

    await disposeBtwSession();
    if (generation !== btwLifecycleGeneration) return null;
    try {
      const created = await createBtwSubSession(ctx, mode, settings);
      if (generation !== btwLifecycleGeneration) {
        await requestBtwSessionAbort(created);
        await disposeChildSession(created.session, created.hasExtensions, created.workspace);
        return null;
      }
      activeBtwSession = created;
    } catch (error) {
      if (generation !== btwLifecycleGeneration) return null;
      const message = `Could not start BTW session: ${error instanceof Error ? error.message : String(error)}`;
      setOverlayStatus(message, ctx);
      notify(ctx, message, "error");
      return null;
    }
    return activeBtwSession;
  }

  async function ensureOverlay(ctx: ExtensionCommandContext | ExtensionContext): Promise<void> {
    if (!canRenderBtwOverlay(ctx)) {
      return;
    }
    lastUiContext = ctx;

    if (overlayRuntime?.handle) {
      subscribeOverlayToActiveBtwSession(ctx);
      focusOverlay();
      return;
    }

    const runtime: OverlayRuntime = {};
    const closeRuntime = () => {
      if (runtime.closed) {
        return;
      }
      runtime.closed = true;
      if (activeBtwSession) {
        clearBtwSessionSubscriptions(activeBtwSession);
      }
      if (overlayRuntime === runtime) {
        overlayRuntime = null;
      }
      runtime.finish?.();
    };

    runtime.close = closeRuntime;
    overlayRuntime = runtime;

    void ctx.ui
      .custom<void>(
        async (tui, theme, keybindings, done) => {
          runtime.finish = () => {
            done();
          };

          const overlay = new BtwOverlayComponent(
            tui,
            theme,
            keybindings,
            () => transcriptState.entries,
            () => overlayStatus,
            () => pendingMode,
            () => overlayWidthMode,
            (value) => {
              void submitFromOverlay(ctx, value);
            },
            () => {
              void dismissOrAbortOverlaySession();
            },
            () => {
              overlayRuntime?.handle?.unfocus();
              overlayRuntime?.refresh?.();
            },
            () => {
              void toggleOverlayWidth(ctx);
            },
            () => activeBtwSession?.workspace?.label ?? "local",
            () => readMainHideThinkingBlock(pi),
            () => overlayHeightMode,
            () => toggleOverlayHeight(ctx),
          );

          overlay.focused = runtime.handle?.isFocused() ?? true;
          overlay.setDraft(overlayDraft);
          runtime.setDraft = (value) => {
            overlay.setDraft(value);
          };
          runtime.refresh = () => {
            overlay.focused = runtime.handle?.isFocused() ?? false;
            overlay.refresh();
          };
          runtime.close = () => {
            overlayDraft = overlay.getDraft();
            closeRuntime();
          };

          subscribeOverlayToActiveBtwSession(ctx);

          if (runtime.closed) {
            done();
          }

          return overlay;
        },
        {
          overlay: true,
          overlayOptions: getOverlayOptions(),
          onHandle: (handle) => {
            runtime.handle = handle;
            handle.focus();
            if (runtime.closed) {
              closeRuntime();
            }
          },
        },
      )
      .catch((error) => {
        if (overlayRuntime === runtime) {
          overlayRuntime = null;
        }
        notify(ctx, error instanceof Error ? error.message : String(error), "error");
      });
  }

  async function dispatchBtwCommand(name: string, args: string, ctx: ExtensionCommandContext): Promise<boolean> {
    const trimmedArgs = args.trim();

    if (name === "btw") {
      const { question, save } = parseBtwArgs(trimmedArgs);
      if (!question) {
        if (!canRenderBtwOverlay(ctx)) {
          notifyInlineQuestionRequired(ctx, "/btw");
          return true;
        }
        await ensureBtwSession(ctx, pendingMode);
        await ensureOverlay(ctx);
        return true;
      }

      if (pendingMode !== "contextual") {
        await resetThread(ctx, true, "contextual");
      }

      await startBtw(ctx, question, save, "contextual");
      return true;
    }

    if (name === "btw:tangent") {
      const { question, save } = parseBtwArgs(trimmedArgs);
      if (!question && !canRenderBtwOverlay(ctx)) {
        notifyInlineQuestionRequired(ctx, "/btw:tangent");
        return true;
      }
      if (pendingMode !== "tangent") {
        await resetThread(ctx, true, "tangent");
      }

      if (!question) {
        await ensureBtwSession(ctx, "tangent");
        await ensureOverlay(ctx);
        return true;
      }

      await startBtw(ctx, question, save, "tangent");
      return true;
    }

    if (name === "btw:ask") {
      const { question, save } = parseBtwArgs(trimmedArgs);
      if (!question && !canRenderBtwOverlay(ctx)) {
        notifyInlineQuestionRequired(ctx, "/btw:ask");
        return true;
      }

      // Read-only mode is a distinct capability boundary, so switching into it
      // resets the thread and lets ensureBtwSession recreate the child session.
      if (pendingMode !== "readonly") {
        await resetThread(ctx, true, "readonly");
      }

      if (!question) {
        await ensureBtwSession(ctx, "readonly");
        await ensureOverlay(ctx);
        return true;
      }

      await startBtw(ctx, question, save, "readonly");
      return true;
    }

    if (name === "btw:new") {
      const { question, save } = parseBtwArgs(trimmedArgs);
      if (!question && !canRenderBtwOverlay(ctx)) {
        notifyInlineQuestionRequired(ctx, "/btw:new");
        return true;
      }

      await resetThread(ctx, true, "contextual");
      if (question) {
        await startBtw(ctx, question, save, "contextual");
      } else {
        await ensureBtwSession(ctx, "contextual");
        setOverlayStatus("Started a fresh BTW thread.", ctx);
        await ensureOverlay(ctx);
        notify(ctx, "Started a fresh BTW thread.", "info");
      }
      return true;
    }

    if (name === "btw:clear") {
      await resetThread(ctx);
      dismissOverlay();
      notify(ctx, "Cleared BTW thread.", "info");
      return true;
    }

    if (name === "btw:copy") {
      // Wait for an in-flight turn so the copied answer is the one the user just saw.
      await btwSubmissionQueue;
      const copyAll = /(?:^|\s)--all(?=\s|$)/.test(trimmedArgs);
      const thread = getPendingThreadForHandoff();
      const text = copyAll ? formatThread(thread) : (pendingThread.at(-1)?.answer.trim() ?? "");

      if (!text) {
        notify(ctx, copyAll ? "No BTW thread to copy." : "No BTW answer to copy yet.", "warning");
        return true;
      }

      try {
        await copyToClipboard(text);
        const message = copyAll
          ? `Copied the BTW thread (${thread.length} exchange${thread.length === 1 ? "" : "s"}) to the clipboard.`
          : "Copied the last BTW answer to the clipboard.";
        setOverlayStatus(message, ctx);
        notify(ctx, message, "info");
      } catch (error) {
        const message = `Could not copy to the clipboard: ${error instanceof Error ? error.message : String(error)}`;
        setOverlayStatus(message, ctx);
        notify(ctx, message, "error");
      }
      return true;
    }

    if (name === "btw:compact") {
      await btwSubmissionQueue;
      if (pendingThread.length === 0 && !activeBtwSession) {
        notify(ctx, "No BTW thread to compact.", "warning");
        return true;
      }

      if (activeBtwSession?.compactionPromise) {
        notify(ctx, "A compaction is already running.", "warning");
        return true;
      }

      setOverlayStatus("⏳ compacting the BTW context...", ctx);
      await ensureOverlay(ctx);

      try {
        const sessionRuntime = activeBtwSession ?? (await ensureBtwSession(ctx, pendingMode));
        if (!sessionRuntime) {
          const message = "Compaction failed. Thread preserved.";
          setOverlayStatus(message, ctx);
          notify(ctx, message, "error");
          return true;
        }
        await sessionRuntime.promptQueue;
        await sessionRuntime.abortPromise;
        if (activeBtwSession !== sessionRuntime) {
          throw new Error("BTW session closed before compaction completed.");
        }

        const compaction = sessionRuntime.session.compact(trimmedArgs || undefined);
        // Publish the in-flight compaction before awaiting it so a turn submitted now
        // queues behind it instead of hitting pi's "compaction in progress" rejection.
        sessionRuntime.compactionPromise = compaction.then(
          () => {},
          () => {},
        );
        try {
          await compaction;
        } finally {
          sessionRuntime.compactionPromise = undefined;
        }

        // The hidden thread is the source of truth for handoff from now on: compaction
        // replaces the child's messages, so the seeded offset no longer lines up.
        sessionRuntime.compacted = true;
        const message = "Compacted the BTW session context. Hidden thread preserved.";
        setOverlayStatus(message, ctx);
        notify(ctx, message, "info");
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : String(error);
        if (/Nothing to compact/i.test(errorMessage)) {
          const message = "The BTW thread is too small to compact. Thread preserved.";
          setOverlayStatus(message, ctx);
          notify(ctx, message, "warning");
        } else if (/Already compacted/i.test(errorMessage)) {
          const message = "This BTW thread is already compacted.";
          setOverlayStatus(message, ctx);
          notify(ctx, message, "warning");
        } else {
          setOverlayStatus("Compaction failed. Thread preserved.", ctx);
          notify(ctx, errorMessage, "error");
        }
      }
      return true;
    }

    if (name === "btw:model") {
      const parsed = parseBtwModelArgs(trimmedArgs);
      if (parsed.action === "invalid") {
        setOverlayStatus(parsed.message, ctx);
        notify(ctx, parsed.message, "error");
        return true;
      }

      if (parsed.action === "show") {
        const settings = await resolveBtwSettings(ctx);
        const message = describeResolvedModel(settings);
        setOverlayStatus(message, ctx);
        notify(ctx, message, settings.model ? "info" : "warning");
        return true;
      }

      if (parsed.action === "clear") {
        await setBtwModelOverride(ctx, null);
        return true;
      }
      const ref = parsed.model;
      const resolved = ctx.modelRegistry.find(ref.provider, ref.id);
      if (!resolved) {
        const message = `Unknown model ${ref.provider}/${ref.id}. Use /login or /models to add it before setting it as the BTW override.`;
        setOverlayStatus(message, ctx);
        notify(ctx, message, "error");
        return true;
      }
      await setBtwModelOverride(ctx, resolved);
      return true;
    }

    if (name === "btw:thinking") {
      const parsed = parseBtwThinkingArgs(trimmedArgs);
      if (parsed.action === "show") {
        const settings = await resolveBtwSettings(ctx);
        const message = describeResolvedThinking(settings);
        setOverlayStatus(message, ctx);
        notify(ctx, message, "info");
        return true;
      }

      await setBtwThinkingOverride(ctx, parsed.action === "clear" ? null : parsed.thinkingLevel);
      return true;
    }

    if (name === "btw:inject") {
      await btwSubmissionQueue;
      if (pendingThread.length === 0) {
        notify(ctx, "No BTW thread to inject.", "warning");
        return true;
      }

      setOverlayStatus("⏳ injecting into the main session...", ctx);
      await ensureOverlay(ctx);

      try {
        const { thread } = await getBtwHandoffThread(ctx);
        const instructions = trimmedArgs;
        const content = instructions
          ? `Here is a side conversation I had. ${instructions}\n\n${formatThread(thread)}`
          : `Here is a side conversation I had for additional context:\n\n${formatThread(thread)}`;

        sendThreadToMain(ctx, content);
        const count = thread.length;
        await resetThread(ctx);
        dismissOverlay();
        notify(ctx, `Injected BTW thread (${count} exchange${count === 1 ? "" : "s"}).`, "info");
      } catch (error) {
        setOverlayStatus("Inject failed. Thread preserved for retry or summarize.", ctx);
        notify(ctx, error instanceof Error ? error.message : String(error), "error");
      }
      return true;
    }

    if (name === "btw:summarize") {
      await btwSubmissionQueue;
      if (pendingThread.length === 0) {
        notify(ctx, "No BTW thread to summarize.", "warning");
        return true;
      }

      setOverlayStatus("⏳ summarizing...", ctx);
      await ensureOverlay(ctx);

      try {
        const { thread } = await getBtwHandoffThread(ctx);
        const summary = await summarizeThread(ctx, thread);
        const instructions = trimmedArgs;
        const content = instructions
          ? `Here is a summary of a side conversation I had. ${instructions}\n\n${summary}`
          : `Here is a summary of a side conversation I had:\n\n${summary}`;

        sendThreadToMain(ctx, content);
        const count = thread.length;
        await resetThread(ctx);
        dismissOverlay();
        notify(ctx, `Injected BTW summary (${count} exchange${count === 1 ? "" : "s"}).`, "info");
      } catch (error) {
        setOverlayStatus("Summarize failed. Thread preserved for retry or injection.", ctx);
        notify(ctx, error instanceof Error ? error.message : String(error), "error");
      }
      return true;
    }

    return false;
  }

  function parseOverlayBtwCommand(value: string): { name: string; args: string } | null {
    const trimmed = value.trim();
    const match = trimmed.match(/^\/(\S+)(?:\s+([\s\S]*))?$/);
    if (!match || !BTW_COMMANDS.some((command) => command.name === match[1])) {
      return null;
    }

    return {
      name: match[1] === "side" ? "btw" : match[1],
      args: match[2]?.trim() ?? "",
    };
  }

  async function submitFromOverlay(ctx: ExtensionCommandContext | ExtensionContext, value: string): Promise<void> {
    const question = value.trim();
    if (!question) {
      setOverlayStatus("Enter a BTW prompt before submitting.", ctx);
      return;
    }

    if (!("getSystemPrompt" in ctx)) {
      setOverlayStatus("BTW overlay submit requires a command context. Reopen BTW from a command.", ctx);
      return;
    }

    const cmdCtx = ctx as ExtensionCommandContext;
    const btwCommand = parseOverlayBtwCommand(question);
    if (btwCommand) {
      setOverlayDraft("");
      await dispatchBtwCommand(btwCommand.name, btwCommand.args, cmdCtx);
      return;
    }

    setOverlayDraft("");
    setOverlayStatus("⏳ streaming...", ctx);
    syncUi(ctx);
    await runBtw(cmdCtx, question, false, pendingMode);
  }

  async function resetThread(
    ctx: ExtensionContext | ExtensionCommandContext,
    persist = true,
    mode: BtwThreadMode = "contextual",
  ): Promise<void> {
    invalidateBtwLifecycle();
    await disposeBtwSession();
    pendingThread = [];
    pendingMode = mode;
    transcriptState = createEmptyTranscriptState();
    setOverlayDraft("");
    setOverlayStatus(null, ctx);
    if (persist) {
      const details: BtwResetDetails = { timestamp: Date.now(), mode };
      pi.appendEntry(BTW_RESET_TYPE, details);
    }
    syncUi(ctx);
  }

  async function restoreThread(ctx: ExtensionContext): Promise<void> {
    invalidateBtwLifecycle();
    await disposeBtwSession();
    pendingThread = [];
    pendingMode = "contextual";
    btwModelOverride = null;
    btwThinkingOverride = null;
    transcriptState = createEmptyTranscriptState();
    overlayDraft = "";
    lastUiContext = ctx;
    overlayStatus = null;

    const branch = ctx.sessionManager.getBranch();
    let lastResetIndex = -1;

    for (let i = 0; i < branch.length; i++) {
      if (isCustomEntry(branch[i], BTW_MODEL_OVERRIDE_TYPE)) {
        const details = (branch[i] as unknown as { data?: BtwModelOverrideDetails }).data;
        if (details?.action === "set") {
          const resolved = ctx.modelRegistry.find(details.provider, details.id);
          if (resolved) {
            btwModelOverride = resolved;
          } else {
            // Configured override is no longer in the registry; drop it on restore.
            btwModelOverride = null;
          }
        } else if (details?.action === "clear") {
          btwModelOverride = null;
        }
      }

      if (isCustomEntry(branch[i], BTW_THINKING_OVERRIDE_TYPE)) {
        const details = (branch[i] as unknown as { data?: BtwThinkingOverrideDetails }).data;
        btwThinkingOverride =
          details?.action === "set"
            ? details.thinkingLevel
            : details?.action === "clear"
              ? null
              : btwThinkingOverride;
      }

      if (isCustomEntry(branch[i], BTW_RESET_TYPE)) {
        lastResetIndex = i;
        const details = (branch[i] as unknown as { data?: BtwResetDetails }).data;
        pendingMode = details?.mode ?? "contextual";
      }
    }

    for (const entry of branch.slice(lastResetIndex + 1)) {
      if (!isCustomEntry(entry, BTW_ENTRY_TYPE)) {
        continue;
      }

      const details = (entry as unknown as { data?: BtwDetails }).data;
      if (!details?.question || !details.answer) {
        continue;
      }

      const normalizedDetails: BtwDetails = {
        ...details,
        api: details.api || ctx.model?.api || "openai-responses",
      };

      pendingThread.push(normalizedDetails);
      appendPersistedTranscriptTurn(transcriptState, normalizedDetails);
    }

    syncUi(ctx);
  }

  // Pi's interactive loop awaits command handlers, so waiting for the answer here
  // would hold every main-editor submit until BTW finishes. The overlay shows the
  // turn in the TUI; other modes deliver the answer as a session note, so a one-shot
  // run has to wait for it.
  function startBtw(
    ctx: ExtensionCommandContext,
    question: string,
    saveRequested: boolean,
    mode: BtwThreadMode,
  ): Promise<void> {
    const turn = runBtw(ctx, question, saveRequested, mode);
    if (!canRenderBtwOverlay(ctx)) {
      return turn;
    }
    turn.catch((error) => notify(ctx, error instanceof Error ? error.message : String(error), "error"));
    return Promise.resolve();
  }

  async function runBtw(
    ctx: ExtensionCommandContext,
    question: string,
    saveRequested: boolean,
    mode: BtwThreadMode,
  ): Promise<void> {
    const generation = btwLifecycleGeneration;
    const submission = btwSubmissionQueue.then(async () => {
      if (generation !== btwLifecycleGeneration) {
        return;
      }
      await executeBtw(ctx, question, saveRequested, mode, generation);
    });
    btwSubmissionQueue = submission.catch(() => {});
    await submission;
  }

  async function executeBtw(
    ctx: ExtensionCommandContext,
    question: string,
    saveRequested: boolean,
    mode: BtwThreadMode,
    generation: number,
  ): Promise<void> {
    const isCurrentGeneration = () => generation === btwLifecycleGeneration;
    lastUiContext = ctx;
    const settings = await resolveBtwSettings(ctx);
    if (!isCurrentGeneration()) {
      return;
    }
    const model = settings.model;
    if (!model) {
      const message = settings.fallbackReason || "No active model selected.";
      setOverlayStatus(message, ctx);
      notify(ctx, message, "error");
      return;
    }

    const auth = await ctx.modelRegistry.getApiKeyAndHeaders(model);
    if (!isCurrentGeneration()) {
      return;
    }
    if (!hasUsableModelAuth(ctx, model, auth)) {
      const message = auth.ok ? `No credentials available for ${model.provider}/${model.id}.` : auth.error;
      setOverlayStatus(message, ctx);
      notify(ctx, message, "error");
      await ensureOverlay(ctx);
      return;
    }

    const sessionRuntime = await ensureBtwSession(ctx, mode);
    if (!isCurrentGeneration()) {
      if (sessionRuntime && activeBtwSession === sessionRuntime) {
        await disposeBtwSession();
      }
      return;
    }
    if (!sessionRuntime) {
      return;
    }

    const session = sessionRuntime.session;
    const wasBusy = !ctx.isIdle();
    const overlayAvailable = canRenderBtwOverlay(ctx);
    pendingMode = mode;
    const thinkingLevel = settings.thinkingLevel;

    let releasePromptTurn!: () => void;
    const previousPromptTurns = sessionRuntime.promptQueue;
    const currentPromptTurn = new Promise<void>((resolve) => {
      releasePromptTurn = resolve;
    });
    sessionRuntime.promptQueue = previousPromptTurns.then(() => currentPromptTurn);

    if (session.isStreaming || sessionRuntime.abortPromise) {
      setOverlayStatus("⏳ waiting for the current BTW turn to finish...", ctx);
    }
    await previousPromptTurns;
    if (activeBtwSession !== sessionRuntime) {
      releasePromptTurn();
      return;
    }

    if (sessionRuntime.abortPromise) {
      setOverlayStatus("⏳ waiting for cancellation to finish...", ctx);
      await sessionRuntime.abortPromise;
      if (activeBtwSession !== sessionRuntime) {
        releasePromptTurn();
        return;
      }
    }

    // pi rejects prompt() while a manual compaction is in progress.
    await sessionRuntime.compactionPromise;
    if (activeBtwSession !== sessionRuntime) {
      releasePromptTurn();
      return;
    }

    if (!isCurrentGeneration()) {
      releasePromptTurn();
      return;
    }

    sessionRuntime.abortPromise = undefined;
    setOverlayStatus("⏳ streaming...", ctx);
    await ensureOverlay(ctx);

    try {
      sessionRuntime.workspace?.assertCurrent();
      await session.prompt(question, { source: "extension" });
      if (!isCurrentGeneration()) {
        return;
      }

      const response = getLastAssistantMessage(session);
      if (!response) {
        throw new Error("BTW request finished without a response.");
      }
      if (response.stopReason === "aborted") {
        const abortedTurnId = transcriptState.currentTurnId ?? transcriptState.lastTurnId;
        finishTranscriptTurn(transcriptState, abortedTurnId, "aborted");
        setOverlayStatus("⏹ Aborted. Press Esc again to dismiss the BTW overlay.", ctx);
        return;
      }
      if (response.stopReason === "error") {
        throw new Error(explainProviderOwnershipError(response.errorMessage || "BTW request failed."));
      }

      const completedTurnId = transcriptState.lastTurnId ?? transcriptState.currentTurnId;
      const streamedThinking =
        completedTurnId !== null ? findLatestTranscriptEntry(transcriptState, completedTurnId, "thinking")?.text : "";
      const answer = extractAnswer(response);
      const thinking = extractThinking(response) || streamedThinking || "";

      const details: BtwDetails = {
        question,
        thinking,
        answer,
        provider: model.provider,
        model: model.id,
        api: model.api,
        thinkingLevel,
        timestamp: Date.now(),
        usage: response.usage,
        workspaceIdentity: sessionRuntime.workspaceIdentity,
      };

      pendingThread.push(details);
      pi.appendEntry(BTW_ENTRY_TYPE, details);

      const saveState = saveVisibleBtwNote(pi, details, saveRequested || !overlayAvailable, wasBusy);
      if (!overlayAvailable) {
        const message =
          saveState === "queued"
            ? "BTW response queued to display after the current turn finishes."
            : "Displayed BTW response in the session.";
        notify(ctx, message, "info");
        setOverlayStatus(message, ctx);
      } else if (saveState === "saved") {
        notify(ctx, "Saved BTW note to the session.", "info");
        setOverlayStatus("Saved BTW note to the session.", ctx);
      } else if (saveState === "queued") {
        notify(ctx, "BTW note queued to save after the current turn finishes.", "info");
        setOverlayStatus("BTW note queued to save after the current turn finishes.", ctx);
      } else {
        setOverlayStatus("Ready for a follow-up. Hidden BTW thread updated.", ctx);
      }
    } catch (error) {
      if (!isCurrentGeneration()) {
        return;
      }
      const errorMessage = error instanceof Error ? error.message : String(error);
      setTranscriptFailure(transcriptState, errorMessage);
      setOverlayStatus("Request failed. Thread preserved for retry or follow-up.", ctx);
      notify(ctx, errorMessage, "error");
      await disposeBtwSession();
    } finally {
      releasePromptTurn();
      syncUi(ctx);
    }
  }

  function getPendingThreadForHandoff(): BtwHandoffExchange[] {
    return pendingThread.map((entry) => ({ user: entry.question, assistant: entry.answer }));
  }

  async function getBtwHandoffThread(
    ctx: ExtensionCommandContext,
  ): Promise<{ sessionRuntime: BtwSessionRuntime | null; thread: BtwHandoffExchange[] }> {
    const pendingSubmissions = btwSubmissionQueue;
    await pendingSubmissions;

    const sessionRuntime = activeBtwSession ?? (await ensureBtwSession(ctx, pendingMode));
    if (sessionRuntime) {
      const pendingPromptTurns = sessionRuntime.promptQueue;
      const pendingAbort = sessionRuntime.abortPromise;
      const pendingCompaction = sessionRuntime.compactionPromise;
      await pendingPromptTurns;
      await pendingAbort;
      await pendingCompaction;
      if (activeBtwSession !== sessionRuntime) {
        throw new Error("BTW session closed before handoff completed.");
      }
    }

    const thread = sessionRuntime && !sessionRuntime.compacted ? extractBtwHandoffThread(sessionRuntime) : [];
    const resolvedThread = thread.length > 0 ? thread : getPendingThreadForHandoff();

    if (resolvedThread.length === 0) {
      throw new Error("No BTW thread available for handoff.");
    }

    return { sessionRuntime, thread: resolvedThread };
  }

  async function summarizeThread(ctx: ExtensionCommandContext, thread: BtwHandoffExchange[]): Promise<string> {
    const settings = await resolveBtwSettings(ctx, true);
    const model = settings.model;
    if (!model) {
      throw new Error(settings.fallbackReason || "No active model selected.");
    }

    const auth = await ctx.modelRegistry.getApiKeyAndHeaders(model);
    if (!hasUsableModelAuth(ctx, model, auth)) {
      throw new Error(auth.ok ? `No credentials available for ${model.provider}/${model.id}.` : auth.error);
    }

    const modelRuntimeOptions = await createBtwModelRuntimeOptions(ctx, model);
    const agentDir = getAgentDir();
    const providerSources = await readBtwProviderExtensionSources({
      cwd: ctx.cwd,
      agentDir,
      projectTrusted: ctx.isProjectTrusted(),
    });
    // Summaries stay tool-free: provider extensions contribute only their model provider.
    const providerResources = providerSources.length > 0 ? await loadBtwExtensionResources({
      cwd: ctx.cwd,
      agentDir,
      sources: [],
      providerSources,
      parentExtensionPaths: parentExtensionPaths(),
    }) : undefined;

    const sessionOptions: CreateAgentSessionOptions = {
      sessionManager: SessionManager.inMemory(),
      model,
      ...modelRuntimeOptions,
      thinkingLevel: "off",
      tools: [],
      resourceLoader: createBtwResourceLoader(ctx, parentSystemPrompt(ctx), [], [BTW_SUMMARIZE_SYSTEM_PROMPT], providerResources),
    };
    const { session, extensionsResult } = await createAgentSession(sessionOptions);

    try {
      if (providerResources) {
        if (extensionsResult.errors.length > 0) {
          throw new Error(extensionsResult.errors.map((error) => `${error.path}: ${error.error}`).join("\n"));
        }
        await bindChildExtensions(ctx, session);
      }
      await session.prompt(formatThread(thread), { source: "extension" });

      const response = getLastAssistantMessage(session);
      if (!response) {
        throw new Error("BTW summarize finished without a response.");
      }
      if (response.stopReason === "error") {
        throw new Error(explainProviderOwnershipError(response.errorMessage || "Failed to summarize BTW thread."));
      }
      if (response.stopReason === "aborted") {
        throw new Error("BTW summarize aborted.");
      }

      return extractAnswer(response);
    } finally {
      try {
        await session.abort();
      } catch {
        // Ignore abort errors during summarize session shutdown.
      }
      await disposeChildSession(session, !!providerResources);
    }
  }

  function sendThreadToMain(ctx: ExtensionCommandContext, content: string): void {
    if (ctx.isIdle()) {
      pi.sendUserMessage(content);
    } else {
      pi.sendUserMessage(content, { deliverAs: "followUp" });
    }
  }

  pi.registerMessageRenderer(BTW_MESSAGE_TYPE, (message, { expanded }, theme) => {
    const details = message.details as BtwDetails | undefined;
    const content = details
      ? buildBtwMessageContent(details.question, details.answer)
      : typeof message.content === "string"
        ? message.content
        : "[non-text btw message]";

    const box = new Box(1, 1, (text) => theme.bg("customMessageBg", text));
    box.addChild(new Text(theme.fg("accent", theme.bold("[BTW]")), 0, 0));
    box.addChild(
      new Markdown(content, 0, 0, getMarkdownTheme(), {
        color: (text: string) => theme.fg("customMessageText", text),
      }),
    );

    if (expanded && details) {
      box.addChild(
        new Text(
          theme.fg(
            "dim",
            `model: ${details.provider}/${details.model} (${details.api ?? "openai-responses"}) · thinking: ${details.thinkingLevel}`,
          ),
          0,
          0,
        ),
      );

      if (details.usage) {
        box.addChild(
          new Text(
            theme.fg(
              "dim",
              `tokens: in ${details.usage.input} · out ${details.usage.output} · total ${details.usage.totalTokens}`,
            ),
            0,
            0,
          ),
        );
      }
    }

    return box;
  });

  pi.on("context", async (event) => {
    return {
      messages: event.messages.filter((message) => !isVisibleBtwMessage(message)),
    };
  });

  pi.on("turn_start", (_event, ctx) => {
    lastTurnSystemPrompt = ctx.getSystemPrompt();
  });

  pi.on("session_start", async (_event, ctx) => {
    lastTurnSystemPrompt = undefined;
    await restoreThread(ctx);
  });

  pi.on("session_tree", async (_event, ctx) => {
    await restoreThread(ctx);
  });

  pi.on("session_shutdown", async () => {
    invalidateBtwLifecycle();
    await disposeBtwSession();
    dismissOverlay();
  });

  for (const shortcut of BTW_SHORTCUT_BINDINGS.focus) {
    pi.registerShortcut(shortcut, {
      description: "Toggle BTW overlay focus while leaving it open.",
      handler: async (_ctx) => {
        toggleOverlayFocus();
      },
    });
  }

  for (const shortcut of BTW_SHORTCUT_BINDINGS.width) {
    pi.registerShortcut(shortcut, {
      description: "Toggle the BTW overlay between window and full-width layouts.",
      handler: async () => {
        if (!overlayRuntime || !lastUiContext) {
          return;
        }
        await toggleOverlayWidth(lastUiContext);
      },
    });
  }

  for (const shortcut of BTW_SHORTCUT_BINDINGS.height) {
    pi.registerShortcut(shortcut, {
      description: "Toggle the BTW overlay between its window and full heights.",
      handler: async () => {
        if (!overlayRuntime || !lastUiContext) {
          return;
        }
        toggleOverlayHeight(lastUiContext);
      },
    });
  }

  for (const command of BTW_COMMANDS) {
    pi.registerCommand(command.name, {
      description: command.description,
      handler: async (args, ctx) => {
        await dispatchBtwCommand(command.name === "side" ? "btw" : command.name, args, ctx);
      },
    });
  }

}
