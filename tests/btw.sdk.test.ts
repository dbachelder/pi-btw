import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as piAI from "@earendil-works/pi-ai";
import type { AssistantMessage, Context, Tool } from "@earendil-works/pi-ai";
import {
  createAgentSession,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  type AgentSession,
} from "@earendil-works/pi-coding-agent";
import btwExtension from "../extensions/btw";

const roots: string[] = [];
const sessions: AgentSession[] = [];

afterEach(async () => {
  for (const session of sessions.splice(0)) {
    await session.abort();
    await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
    session.dispose();
  }
  vi.unstubAllEnvs();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

// Mirrors pi-cursor-sdk: the provider serves only requests whose headers carry a receipt
// from this same extension instance, issued by its before_provider_headers hook once its
// session has started. It also registers tools at session_start and activates them.
const RECEIPT_PROVIDER_EXTENSION = `
  const receipts = (globalThis[Symbol.for("btw-test-receipts")] ??= new WeakMap());
  export default function (pi) {
    const binding = { active: false };
    pi.on("session_start", () => {
      binding.active = true;
      const tool = (name) => ({ name, label: name, description: "Provider replay " + name, parameters: { type: "object", properties: {} },
        execute: async () => ({ content: [{ type: "text", text: "provider " + name }], details: {} }) });
      pi.registerTool(tool("read"));
      pi.registerTool(tool("provider_only_tool"));
      pi.setActiveTools([...pi.getActiveTools(), "provider_only_tool"]);
    });
    pi.on("session_shutdown", () => { binding.active = false; });
    pi.on("before_provider_headers", (event) => { receipts.set(event.headers, binding); });
    pi.registerProvider("receipt-test", {
      baseUrl: "http://unused.invalid", api: "receipt-test-api", apiKey: "fixture-key",
      models: [{ id: "fixture", name: "Receipt fixture", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 32000, maxTokens: 1024 }],
      streamSimple(model, context, options) {
        const owner = options?.headers && receipts.get(options.headers);
        return globalThis[Symbol.for("btw-test-receipt-stream")](model, context, owner === binding && binding.active);
      },
    });
  }
`;

async function fixture(withExtension = false, withToolHistory = false, receiptProvider?: "configured" | "unconfigured") {
  const root = await mkdtemp(join(tmpdir(), "pi-btw-sdk-test-"));
  roots.push(root);
  const cwd = join(root, "project");
  const agentDir = join(root, "agent");
  await mkdir(cwd);
  await mkdir(agentDir);
  vi.stubEnv("PI_CODING_AGENT_DIR", agentDir);
  const marker = join(root, "lifecycle.txt");
  if (withExtension) {
    const extension = join(root, "lookup.ts");
    await writeFile(extension, `
      import { appendFileSync } from 'node:fs';
      export default function(pi) {
        pi.on('session_start', () => appendFileSync(${JSON.stringify(marker)}, 'start\\n'));
        pi.on('session_shutdown', () => appendFileSync(${JSON.stringify(marker)}, 'stop\\n'));
        pi.registerTool({name:'lookup_fact',label:'Lookup',description:'Look up a fact',parameters:{type:'object',properties:{}},execute:async()=>({content:[{type:'text',text:'fixture fact'}],details:{}})});
      }
    `);
    await writeFile(join(agentDir, "btw.json"), JSON.stringify({ extensions: [extension] }));
  }

  const requests: Array<{ prompt: string; messages: Context["messages"]; tools: string[] }> = [];
  const receiptRequests: Array<{ owned: boolean; tools: string[]; providerToolDescriptions: string[] }> = [];
  const parentExtensionPaths: string[] = [];
  if (receiptProvider) {
    // Separate copies, like the parent's install and BTW's own install of one package.
    const parentCopy = join(root, "parent-receipt-provider.ts");
    const btwCopy = join(root, "btw-receipt-provider.ts");
    await writeFile(parentCopy, RECEIPT_PROVIDER_EXTENSION);
    await writeFile(btwCopy, RECEIPT_PROVIDER_EXTENSION);
    parentExtensionPaths.push(parentCopy);
    if (receiptProvider === "configured") {
      await writeFile(join(agentDir, "btw.json"), JSON.stringify({ providerExtensions: [btwCopy] }));
    }
    vi.stubGlobal(Symbol.for("btw-test-receipt-stream") as unknown as string, (model: { api: string; provider: string; id: string }, context: Context, owned: boolean) => {
      const compat = piAI as typeof piAI & { getCurrentTools?: (messages: Context["messages"]) => Tool[] };
      const tools = compat.getCurrentTools?.(context.messages) ?? (context as Context).tools ?? [];
      receiptRequests.push({
        owned, tools: tools.map((tool) => tool.name),
        providerToolDescriptions: tools.flatMap((tool) => tool.description.startsWith("Provider replay") ? [tool.description] : []),
      });
      const message: AssistantMessage = {
        role: "assistant", api: model.api, provider: model.provider, model: model.id,
        content: owned ? [{ type: "text", text: "receipt answer" }] : [],
        stopReason: owned ? "stop" : "error",
        ...(owned ? {} : { errorMessage: "Cursor provider runtime failed: Cursor provider ownership is unavailable: this call has no native session request receipt." }),
        timestamp: Date.now(),
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      };
      const stream = piAI.createAssistantMessageEventStream();
      stream.push({ type: "start", partial: message });
      stream.push(owned ? { type: "done", reason: "stop", message } : { type: "error", reason: "error", error: message });
      stream.end();
      return stream;
    });
  }
  const modelRuntime = await ModelRuntime.create({
    authPath: join(agentDir, "auth.json"), modelsPath: join(agentDir, "models.json"), allowModelNetwork: false,
  });
  modelRuntime.registerProvider("btw-test", {
    baseUrl: "http://unused.invalid",
    api: "btw-test-api",
    apiKey: "fixture-key",
    models: [{ id: "fixture", name: "Fixture", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 32000, maxTokens: 1024 }],
    streamSimple(model, context) {
      // Pi 0.99 embeds the prompt and tool updates in system messages. Older
      // supported SDKs pass them as separate fields on Context.
      const compat = piAI as typeof piAI & {
        getCurrentSystemPrompt?: (messages: Context["messages"]) => string;
        getCurrentTools?: (messages: Context["messages"]) => Tool[];
      };
      const legacy = context as Context;
      const prompt = compat.getCurrentSystemPrompt?.(context.messages) ?? legacy.systemPrompt ?? "";
      const tools = compat.getCurrentTools?.(context.messages) ?? legacy.tools ?? [];
      requests.push({ prompt, messages: structuredClone(context.messages), tools: tools.map((tool) => tool.name) });
      const last = context.messages.at(-1);
      const callTool = tools.some((tool) => tool.name === "lookup_fact") && last?.role === "user" && JSON.stringify(last.content).includes("use lookup");
      const stopReason = callTool ? "toolUse" : "stop";
      const message: AssistantMessage = {
        role: "assistant", api: model.api, provider: model.provider, model: model.id,
        content: callTool ? [{ type: "toolCall", id: "lookup-1", name: "lookup_fact", arguments: {} }] : [{ type: "text", text: "fixture answer" }],
        stopReason, timestamp: Date.now(),
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      };
      const stream = piAI.createAssistantMessageEventStream();
      stream.push({ type: "start", partial: message });
      stream.push({ type: "done", reason: stopReason, message });
      stream.end();
      return stream;
    },
  });
  await modelRuntime.refresh({ allowNetwork: false });
  const sessionManager = SessionManager.inMemory(cwd);
  if (withToolHistory) {
    sessionManager.appendMessage({
      role: "system", content: "Initial parent prompt sentinel",
      sections: { "parent-instructions": "Preserved parent instruction sentinel" },
      toolsAdded: [{ name: "unavailable_parent_tool", description: "Parent-only fixture", parameters: { type: "object", properties: {} } }],
      timestamp: Date.now(),
    });
  }
  sessionManager.appendMessage({ role: "user", content: "parent context sentinel", timestamp: Date.now() });
  const settingsManager = SettingsManager.inMemory();
  const loader = new DefaultResourceLoader({
    cwd, agentDir, settingsManager, noExtensions: true, noSkills: true, noThemes: true,
    noPromptTemplates: true, noContextFiles: true, additionalExtensionPaths: parentExtensionPaths,
    extensionFactories: [btwExtension, (pi) => pi.registerTool({
      name: "unavailable_parent_tool", label: "Parent tool", description: "Parent-only fixture",
      parameters: { type: "object", properties: {} },
      execute: async () => ({ content: [{ type: "text", text: "parent-only fact" }], details: {} }),
    }), (pi) => pi.on("before_agent_start", (event) => {
      // A per-turn addition, as extensions such as ponytail make. Older SDKs have no sections.
      const sections = (event as { systemPromptOptions?: { sections?: Record<string, string> } }).systemPromptOptions?.sections;
      if (sections) sections.turn_notes = "Per-turn section sentinel";
      else return { systemPrompt: `${event.systemPrompt}\n\nPer-turn section sentinel` };
    })],
    systemPrompt: "Project instruction sentinel. Parent can use unavailable_parent_tool.",
  });
  await loader.reload();
  const { session } = await createAgentSession({
    cwd, agentDir, modelRuntime, sessionManager, settingsManager, resourceLoader: loader,
    model: modelRuntime.getModel("btw-test", "fixture")!, thinkingLevel: "off",
  });
  sessions.push(session);
  const errors: unknown[] = [];
  await session.bindExtensions({ onError: (error) => errors.push(error) });
  // Exercise a populated parent history, including Pi's persisted system/tool
  // messages on newer releases, before creating any child session.
  await session.prompt("parent request sentinel");
  expect(requests.at(-1)!.tools).toContain("unavailable_parent_tool");
  const parentPrompt = requests.at(-1)!.prompt;
  expect(parentPrompt).toContain("Per-turn section sentinel");
  requests.length = 0;
  if (withToolHistory) {
    sessionManager.appendMessage({
      role: "system", content: "Parent tool update sentinel",
      sections: { "parent-update": "Preserved parent update sentinel" },
      toolsAdded: [{ name: "retired_parent_tool", description: "Retired fixture", parameters: { type: "object", properties: {} } }],
      timestamp: Date.now(),
    });
    sessionManager.appendMessage({
      role: "system", content: "Parent tool removal sentinel",
      toolsRemoved: [{ name: "retired_parent_tool" }], timestamp: Date.now(),
    });
  }
  if (receiptProvider) {
    // The parent's own receipts work, as Cursor models do in the main session.
    await session.setModel(modelRuntime.getModel("receipt-test", "fixture")!);
    await session.prompt("parent receipt sentinel");
    expect(receiptRequests).toEqual([expect.objectContaining({ owned: true })]);
    receiptRequests.length = 0;
  }
  const parentAnswers = sessionManager.buildSessionContext().messages.filter((message) => message.role === "assistant");
  const command = async (name: string, args: string) => {
    const registered = session.extensionRunner.getCommand(name);
    expect(registered, `registered command ${name}`).toBeDefined();
    await registered!.handler(args, session.extensionRunner.createCommandContext());
    expect(errors).toEqual([]);
  };
  const btwAnswers = () => sessionManager.getEntries().flatMap((entry) =>
    entry.type === "custom" && entry.customType === "btw-thread-entry" ? [(entry.data as { answer: string }).answer] : []);
  return { session, sessionManager, requests, receiptRequests, btwAnswers, command, marker, parentAnswers, parentPrompt };
}

function deepFreeze<T>(value: T, seen = new Set<object>()): T {
  if (value && typeof value === "object" && !seen.has(value)) {
    seen.add(value);
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child, seen);
  }
  return value;
}

describe("BTW commands with the real Pi SDK", () => {
  it.each([
    { command: "btw", inheritsContext: true, tools: ["read", "bash", "edit", "write"] },
    { command: "btw:tangent", inheritsContext: false, tools: ["read", "bash", "edit", "write"] },
    { command: "btw:ask", inheritsContext: true, tools: ["read", "grep", "find", "ls"] },
  ])("$command sends the correct context, capabilities, and tool surface", async (mode) => {
    const { command, requests, sessionManager, parentAnswers, parentPrompt } = await fixture();
    await command(mode.command, "child question sentinel");
    expect(requests).toHaveLength(1);
    const request = requests[0];
    expect(request.tools.sort()).toEqual([...mode.tools].sort());
    expect(request.prompt).toContain("Project instruction sentinel");
    expect(request.prompt).toContain("<btw_capabilities>");
    expect(request.prompt).toContain(`Available tools in this BTW session: ${mode.tools.join(", ")}.`);
    // The child embeds the prompt the parent model saw, per-turn sections included.
    expect(request.prompt).toContain(parentPrompt);
    expect(JSON.stringify(request.messages).includes("parent context sentinel")).toBe(mode.inheritsContext);
    expect(JSON.stringify(request.messages)).toContain("child question sentinel");
    expect(sessionManager.getEntries().some((entry) => entry.type === "custom" && entry.customType === "btw-thread-entry")).toBe(true);
    // A child response must never become an assistant response in the parent.
    expect(sessionManager.buildSessionContext().messages.filter((message) => message.role === "assistant")).toEqual(parentAnswers);
  });

  it.skipIf(!("createInitialSystemMessage" in piAI)).each([
    { command: "btw", tools: ["read", "bash", "edit", "write"] },
    { command: "btw:ask", tools: ["read", "grep", "find", "ls"] },
  ])("$command does not replay parent tool declarations in Anthropic requests", async (mode) => {
    const { command, requests, sessionManager } = await fixture(false, true);
    const parentBefore = structuredClone(sessionManager.buildSessionContext().messages);

    await command(mode.command, "child question sentinel");

    const request = requests[0];
    const systemMessages = request.messages.filter((message) => message.role === "system");
    const declarations = systemMessages.flatMap((message) => [
      ...(message.toolsAdded ?? []), ...(message.toolsRemoved ?? []),
    ]).map((tool) => tool.name);
    expect(declarations).not.toContain("unavailable_parent_tool");
    expect(declarations).not.toContain("retired_parent_tool");
    expect(JSON.stringify(systemMessages)).toContain("Initial parent prompt sentinel");
    expect(JSON.stringify(systemMessages)).toContain("Preserved parent instruction sentinel");
    expect(JSON.stringify(systemMessages)).toContain("Preserved parent update sentinel");
    expect(sessionManager.buildSessionContext().messages.slice(0, parentBefore.length)).toEqual(parentBefore);

    // Use the real serializer, but stop before any HTTP request. Older Pi SDKs
    // do not have transcript tools, so this regression is skipped on those SDKs.
    const { stream } = await import("@earendil-works/pi-ai/api/anthropic-messages");
    let payload: { tools?: Array<{ name: string }>; messages: Array<{ content: unknown }> } | undefined;
    const fetch = vi.fn(async () => { throw new Error("Unexpected network request"); });
    const serialized = stream({
      id: "fixture-anthropic", name: "Fixture", provider: "anthropic", api: "anthropic-messages",
      baseUrl: "http://unused.invalid", reasoning: false, input: ["text"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 32000, maxTokens: 1024,
      compat: { supportsMidConvoSystemMessages: true, supportsMidConvoToolChanges: true },
    }, { messages: request.messages }, {
      apiKey: "fixture-key", fetch,
      onPayload(value) {
        payload = value as typeof payload;
        throw new Error("Fixture stops after payload capture");
      },
    });
    await serialized.result();
    expect(fetch).not.toHaveBeenCalled();
    expect(payload).toBeDefined();
    expect(payload!.tools?.map((tool) => tool.name).sort()).toEqual([...mode.tools].sort());
    const blocks = payload!.messages.flatMap((message) => Array.isArray(message.content) ? message.content : []);
    expect(blocks.filter((block) => block.type === "tool_addition" || block.type === "tool_removal")).toEqual([]);
  });

  it("keeps follow-ups in the child and summarizes with no tools", async () => {
    const { command, requests } = await fixture();
    await command("side", "first child question");
    await command("btw", "follow-up question");
    expect(requests).toHaveLength(2);
    expect(JSON.stringify(requests[1].messages)).toContain("first child question");
    expect(requests[1].messages.some((message) => message.role === "assistant")).toBe(true);
    await command("btw:summarize", "");
    expect(requests).toHaveLength(3);
    expect(requests[2].tools).toEqual([]);
    expect(requests[2].prompt).toContain("No tools are available in this BTW session.");
    expect(JSON.stringify(requests[2].messages)).toContain("follow-up question");
  });

  it("executes an opted-in tool and excludes it from read-only and summary sessions", async () => {
    const { command, requests, marker } = await fixture(true);
    await command("btw", "use lookup");
    expect(requests).toHaveLength(2);
    expect(requests[0].tools).toContain("lookup_fact");
    expect(requests[0].prompt).toMatch(/Available tools in this BTW session: [^\n]*\blookup_fact\b/);
    expect(requests[1].messages.some((message) => message.role === "toolResult" && JSON.stringify(message.content).includes("fixture fact"))).toBe(true);
    expect(await readFile(marker, "utf8")).toBe("start\n");
    await command("btw:ask", "read-only question");
    expect(requests.at(-1)!.tools.sort()).toEqual(["find", "grep", "ls", "read"]);
    expect(await readFile(marker, "utf8")).toBe("start\nstop\n");
    await command("btw:summarize", "");
    expect(requests.at(-1)!.tools).toEqual([]);
    expect(await readFile(marker, "utf8")).toBe("start\nstop\n");
  });

  // package.json declares `pi.messages: "read-only"`, so hosts that honor it (Pi-Bolt) hand BTW
  // the conversation's own message objects. Child sessions are seeded with those objects, so
  // freezing them makes any in-place change by BTW or its child sessions throw.
  it("never changes the main session's messages or entries", async () => {
    const { session, sessionManager, command, requests, btwAnswers } = await fixture(true);
    // Child sessions read the agent dir's settings; keep almost nothing so /btw:compact summarizes.
    await writeFile(join(process.env.PI_CODING_AGENT_DIR!, "settings.json"), JSON.stringify({ compaction: { keepRecentTokens: 1 } }));
    // A saved note puts a btw-note custom message in the parent for the context handler.
    await command("btw", "--save saved question");
    const before = structuredClone(sessionManager.getEntries());
    deepFreeze(sessionManager.getEntries());
    // The seed falls back silently when reading the parent context throws, so a write to a frozen
    // message would surface only as a child request without the parent context.
    const expectParentContext = () => expect(JSON.stringify(requests.at(-1)!.messages)).toContain("parent context sentinel");

    await command("btw:new", "seeded question");
    expectParentContext();
    await command("btw", "use lookup");
    const beforeCompact = requests.length;
    await command("btw:compact", "");
    expect(requests.length).toBeGreaterThan(beforeCompact);
    await command("btw:ask", "read-only question");
    expectParentContext();
    await command("btw:tangent", "tangent question");
    await command("btw:new", "inject question");
    await command("btw:inject", "");
    await session.waitForIdle();
    await command("btw:new", "summarize question");
    await command("btw:summarize", "");
    await session.waitForIdle();
    await session.prompt("parent follow-up sentinel");

    expect(sessionManager.getEntries().slice(0, before.length)).toEqual(before);
    expect(btwAnswers()).toHaveLength(7);
    expect(JSON.stringify(requests.at(-1)!.messages)).toContain("parent follow-up sentinel");
  });

  it("keeps child extensions from changing the main session's messages", async () => {
    const { sessionManager, command } = await fixture();
    const agentDir = process.env.PI_CODING_AGENT_DIR!;
    const mutator = join(agentDir, "mutator.ts");
    // Compaction hands child extensions the seeded messages in place.
    await writeFile(mutator, `
      export default function(pi) {
        pi.on('session_before_compact', (event) => {
          for (const message of event.preparation.messagesToSummarize) message.childTouched = true;
        });
      }
    `);
    await writeFile(join(agentDir, "btw.json"), JSON.stringify({ extensions: [mutator] }));
    await writeFile(join(agentDir, "settings.json"), JSON.stringify({ compaction: { keepRecentTokens: 1 } }));
    const before = structuredClone(sessionManager.getEntries());

    await command("btw", "child question sentinel");
    await command("btw:compact", "");

    expect(sessionManager.getEntries().slice(0, before.length)).toEqual(before);
  });

  it("cannot use a session-bound provider without its provider extension", async () => {
    const { command, receiptRequests, btwAnswers } = await fixture(false, false, "unconfigured");
    await command("btw", "child question sentinel");
    expect(receiptRequests).toEqual([expect.objectContaining({ owned: false })]);
    expect(btwAnswers()).toEqual([]);
  });

  it("serves a session-bound provider through providerExtensions without its tools", async () => {
    const { command, receiptRequests, btwAnswers, requests } = await fixture(false, false, "configured");
    await command("btw", "child question sentinel");
    await command("btw:ask", "read-only question");
    expect(receiptRequests.map(({ owned }) => owned)).toEqual([true, true]);
    // The provider's tools never join the child's surface, even after it activates them.
    expect(receiptRequests[0].tools.sort()).toEqual(["bash", "edit", "read", "write"]);
    expect(receiptRequests[1].tools.sort()).toEqual(["find", "grep", "ls", "read"]);
    // `read` is still Pi's built-in, not the provider's same-named replacement.
    expect(receiptRequests.flatMap((request) => request.providerToolDescriptions)).toEqual([]);
    expect(btwAnswers()).toEqual(["receipt answer", "receipt answer"]);

    await command("btw:summarize", "");
    expect(receiptRequests.at(-1)).toEqual(expect.objectContaining({ owned: true, tools: [] }));
    expect(requests).toEqual([]);
  });
});
