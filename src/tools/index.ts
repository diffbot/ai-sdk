import type { OntologyStore } from "@diffbot/typescript";
import type { Tool } from "ai";
import { type DiffbotAuth, createClientResolver } from "../client.js";
import type { OutputLimitOptions } from "../output.js";
import { createAskTool, withAskTimeout, type DiffbotAskOptions } from "./ask.js";
import { createDqlProbeTool, type DiffbotDqlProbeOptions } from "./dql-probe.js";
import { createEntitiesTool, type DiffbotEntitiesOptions } from "./entities.js";
import { createExtractTool, type DiffbotExtractOptions } from "./extract.js";
import { createKnowledgeGraphTool, type DiffbotKnowledgeGraphOptions } from "./knowledge-graph.js";
import { createOntologyTool, type DiffbotOntologyOptions } from "./ontology.js";
import { createWebSearchTool, type DiffbotWebSearchOptions } from "./web-search.js";

export type DiffbotToolName =
  | "diffbot_web_search"
  | "diffbot_extract"
  | "diffbot_knowledge_graph"
  | "diffbot_entities"
  | "diffbot_ontology"
  | "diffbot_dql_probe"
  | "diffbot_ask";

/* The bundle shares one client, so auth is set once on the bundle and not per tool. */
type PerTool<T> = Omit<T, keyof DiffbotAuth>;

/** Per-tool settings for `diffbotTools()`: each factory's options, minus auth. */
export interface DiffbotPerToolOptions {
  diffbot_web_search?: PerTool<DiffbotWebSearchOptions>;
  diffbot_extract?: PerTool<DiffbotExtractOptions>;
  diffbot_knowledge_graph?: PerTool<DiffbotKnowledgeGraphOptions>;
  diffbot_entities?: PerTool<DiffbotEntitiesOptions>;
  diffbot_ontology?: PerTool<DiffbotOntologyOptions>;
  diffbot_dql_probe?: PerTool<DiffbotDqlProbeOptions>;
  diffbot_ask?: PerTool<DiffbotAskOptions>;
}

export interface DiffbotToolsOptions extends DiffbotAuth, OutputLimitOptions {
  only?: readonly DiffbotToolName[];
  /** Forwarded to `diffbot_ontology`; pass a `KVOntologyStore` in Workers. */
  ontologyStore?: OntologyStore;
  /** Settings for individual tools, keyed like the bundle. */
  toolOptions?: DiffbotPerToolOptions;
}

const TOOL_ORDER: readonly DiffbotToolName[] = [
  "diffbot_web_search",
  "diffbot_extract",
  "diffbot_knowledge_graph",
  "diffbot_entities",
  "diffbot_ontology",
  "diffbot_dql_probe",
  "diffbot_ask",
];

/* Plain JavaScript callers get no type check, and a typo would silently drop a tool. */
function assertToolNames(names: readonly string[], option: string): void {
  const unknown = names.filter((name) => !(TOOL_ORDER as readonly string[]).includes(name));
  if (unknown.length > 0) {
    throw new Error(
      `Unknown tool name in \`${option}\`: ${unknown.join(", ")}. ` +
        `Valid names: ${TOOL_ORDER.join(", ")}.`,
    );
  }
}

/** The result type has only the tools named in `only`; all seven when it is omitted. */
export function diffbotTools<N extends DiffbotToolName = DiffbotToolName>(
  options?: DiffbotToolsOptions & { only?: readonly N[] },
): Record<N, Tool> {
  const { only, ontologyStore, toolOptions, maxOutputChars, ...baseAuth } = options ?? {};
  if (only) assertToolNames(only, "only");
  if (toolOptions) assertToolNames(Object.keys(toolOptions), "toolOptions");
  const names = only
    ? TOOL_ORDER.filter((name) => (only as readonly DiffbotToolName[]).includes(name))
    : TOOL_ORDER;

  /* SDK timeouts are per client, and the bundle shares one, so ask's default covers it all. */
  const auth = names.includes("diffbot_ask") ? withAskTimeout(baseAuth) : baseAuth;
  const resolveClient = createClientResolver(auth);
  const shared = { ...auth, maxOutputChars };

  const out = {} as Record<DiffbotToolName, Tool>;
  for (const name of names) {
    switch (name) {
      case "diffbot_web_search":
        out[name] = createWebSearchTool({ ...shared, ...toolOptions?.[name] }, resolveClient);
        break;
      case "diffbot_extract":
        out[name] = createExtractTool({ ...shared, ...toolOptions?.[name] }, resolveClient);
        break;
      case "diffbot_knowledge_graph":
        out[name] = createKnowledgeGraphTool({ ...shared, ...toolOptions?.[name] }, resolveClient);
        break;
      case "diffbot_entities":
        out[name] = createEntitiesTool({ ...shared, ...toolOptions?.[name] }, resolveClient);
        break;
      case "diffbot_ontology":
        out[name] = createOntologyTool(
          { ...shared, ontologyStore, ...toolOptions?.[name] },
          resolveClient,
        );
        break;
      case "diffbot_dql_probe":
        out[name] = createDqlProbeTool({ ...shared, ...toolOptions?.[name] }, resolveClient);
        break;
      case "diffbot_ask":
        out[name] = createAskTool({ ...shared, ...toolOptions?.[name] }, resolveClient);
        break;
    }
  }
  return out;
}
