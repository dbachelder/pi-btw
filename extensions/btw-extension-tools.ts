import { readFile, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import {
  DefaultPackageManager,
  DefaultResourceLoader,
  SettingsManager,
  type ResourceLoader,
} from "@earendil-works/pi-coding-agent";

/** Resolve local paths relative to the config that owns them, not process.cwd(). */
function resolveSource(source: string, configPath: string): string {
  if (source.startsWith("npm:") || source.startsWith("git:")) return source;
  if (source.startsWith("~/")) return join(homedir(), source.slice(2));
  return resolve(dirname(configPath), source);
}

type BtwSourceList = "extensions" | "providerExtensions";
/** A model named in btw.json, looked up in Pi's model registry by provider and id. */
export type BtwDefaultModel = { provider: string; id: string; configPath: string };
type BtwConfig = {
  extensions?: string[];
  providerExtensions?: string[];
  workspace?: "local" | "ssh";
  model?: BtwDefaultModel;
};
const BTW_CONFIG_KEYS = ["extensions", "providerExtensions", "workspace", "model"];

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function readModel(value: unknown, path: string): BtwDefaultModel {
  const fields = value && typeof value === "object" && !Array.isArray(value) ? Object.keys(value) : undefined;
  const model = value as Record<string, unknown>;
  if (!fields || fields.some((field) => field !== "provider" && field !== "id") || !isNonEmptyString(model.provider) || !isNonEmptyString(model.id)) {
    throw new Error(`Invalid BTW config ${path}: "model" must be {"provider": "<provider>", "id": "<model id>"}.`);
  }
  return { provider: model.provider.trim(), id: model.id.trim(), configPath: path };
}

/** Only the named source lists are validated, so an unrelated bad list cannot break this read. */
async function readConfig(path: string, lists: readonly BtwSourceList[]): Promise<BtwConfig | undefined> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new Error(`Cannot read BTW config ${path}: ${error instanceof Error ? error.message : String(error)}`);
  }

  let config: unknown;
  try {
    config = JSON.parse(text);
  } catch {
    throw new Error(`Invalid BTW config ${path}: expected JSON.`);
  }
  if (!config || typeof config !== "object" || Array.isArray(config)) {
    throw new Error(`Invalid BTW config ${path}: expected an object.`);
  }
  const fields = Object.keys(config);
  if (fields.some((field) => !BTW_CONFIG_KEYS.includes(field))) {
    throw new Error(`Invalid BTW config ${path}: only "extensions", "providerExtensions", "workspace" and "model" keys are supported.`);
  }
  if ("workspace" in config && config.workspace !== "local" && config.workspace !== "ssh") {
    throw new Error(`Invalid BTW config ${path}: "workspace" must be "local" or "ssh".`);
  }
  const result: BtwConfig = "workspace" in config ? { workspace: config.workspace as "local" | "ssh" } : {};
  if ("model" in config) result.model = readModel(config.model, path);
  for (const list of lists) {
    if (!(list in config)) continue;
    const sources: unknown = (config as Record<string, unknown>)[list];
    if (!Array.isArray(sources) || sources.some((source) => typeof source !== "string" || !source.trim())) {
      throw new Error(`Invalid BTW config ${path}: "${list}" must be an array of nonempty source strings.`);
    }
    result[list] = [...new Set(sources.map((source: string) => resolveSource(source.trim(), path)))];
  }
  return result;
}

/** Project lists replace global lists, including an explicit empty list. */
async function readSourceList(list: BtwSourceList, options: { cwd: string; agentDir: string; projectTrusted: boolean }): Promise<string[]> {
  const globalConfig = await readConfig(join(options.agentDir, "btw.json"), [list]);
  const projectConfig = options.projectTrusted
    ? await readConfig(join(options.cwd, ".pi", "btw.json"), [list])
    : undefined;
  return projectConfig?.[list] ?? globalConfig?.[list] ?? [];
}

export async function readBtwExtensionSources(options: {
  cwd: string;
  agentDir: string;
  projectTrusted: boolean;
}): Promise<string[]> {
  return readSourceList("extensions", options);
}

/**
 * Extensions whose model provider must be registered in the child itself. Providers
 * such as pi-cursor-sdk only serve requests from a session where their extension is bound.
 */
export async function readBtwProviderExtensionSources(options: {
  cwd: string;
  agentDir: string;
  projectTrusted: boolean;
}): Promise<string[]> {
  return readSourceList("providerExtensions", options);
}

/** Workspace selection is independent of extension tool loading, including ask mode. */
export async function readBtwWorkspaceMode(options: {
  cwd: string;
  agentDir: string;
  projectTrusted: boolean;
}): Promise<"local" | "ssh"> {
  const globalConfig = await readConfig(join(options.agentDir, "btw.json"), []);
  const projectConfig = options.projectTrusted ? await readConfig(join(options.cwd, ".pi", "btw.json"), []) : undefined;
  return projectConfig?.workspace ?? globalConfig?.workspace ?? "local";
}

/**
 * The model BTW uses when no /btw:model override is set. A trusted project's model
 * replaces the global one. Read on every resolution, so edits apply to new children.
 */
export async function readBtwDefaultModel(options: {
  cwd: string;
  agentDir: string;
  projectTrusted: boolean;
}): Promise<BtwDefaultModel | undefined> {
  const globalConfig = await readConfig(join(options.agentDir, "btw.json"), []);
  const projectConfig = options.projectTrusted ? await readConfig(join(options.cwd, ".pi", "btw.json"), []) : undefined;
  return projectConfig?.model ?? globalConfig?.model;
}

async function canonicalPath(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch {
    return resolve(path);
  }
}

/** Drops every tool a provider extension registers, at load time or later. */
class DiscardedToolMap<K, V> extends Map<K, V> {
  override set(): this {
    return this;
  }
}

/**
 * Resolve the allowlist before running any extension factories. Remote packages
 * have a BTW-owned install root so Pi's factory cache cannot reuse the parent's
 * module globals. Local sources already loaded by the parent are rejected.
 */
export async function loadBtwExtensionResources(options: {
  cwd: string;
  agentDir: string;
  sources: string[];
  /** Loaded for their model providers and lifecycle only; their tools are never registered. */
  providerSources?: string[];
  parentExtensionPaths: string[];
}): Promise<ResourceLoader> {
  const agentDir = join(options.agentDir, "btw");
  const settingsManager = SettingsManager.inMemory();
  const packages = new DefaultPackageManager({ cwd: options.cwd, agentDir, settingsManager });
  const resolveSources = async (sources: readonly string[]) => {
    const selected = new Set<string>();
    for (const source of sources) {
      const resolved = await packages.resolveExtensionSources([source], { temporary: true });
      const paths = resolved.extensions.filter((resource) => resource.enabled).map((resource) => resource.path);
      if (paths.length === 0) throw new Error(`BTW source ${source} did not resolve to any extensions.`);
      for (const path of paths) selected.add(path);
    }
    return selected;
  };
  const toolPaths = await resolveSources(options.sources);
  const providerPaths = await resolveSources(options.providerSources ?? []);
  const paths = [...new Set([...toolPaths, ...providerPaths])];
  const parentPaths = new Set(await Promise.all(options.parentExtensionPaths.map(canonicalPath)));
  for (const path of paths) {
    if (parentPaths.has(await canonicalPath(path))) {
      throw new Error(
        `BTW cannot reload the parent's extension ${path}: Pi can share its module state. Use an npm: or git: source for a separate BTW install.`,
      );
    }
  }
  const loader = new DefaultResourceLoader({
    cwd: options.cwd,
    agentDir,
    settingsManager,
    noExtensions: true,
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: true,
    additionalExtensionPaths: paths,
  });
  await loader.reload();
  // An extension listed in both lists keeps its tools.
  const toolExtensionPaths = new Set(await Promise.all([...toolPaths].map(canonicalPath)));
  const providerOnlyPaths = new Set(
    (await Promise.all([...providerPaths].map(canonicalPath))).filter((path) => !toolExtensionPaths.has(path)),
  );
  for (const extension of loader.getExtensions().extensions) {
    if (providerOnlyPaths.has(await canonicalPath(extension.path))) {
      extension.tools = new DiscardedToolMap();
    }
  }
  return loader;
}
