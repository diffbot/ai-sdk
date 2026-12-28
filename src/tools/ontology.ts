import { Ontology, OntologyStore, type DiffbotClient } from "@diffbot/typescript";
import { tool, type Tool } from "ai";
import { z } from "zod";
import { type DiffbotAuth, createClientResolver } from "../client.js";
import { type OutputLimitOptions, cappedModelOutput, resolveMaxOutputChars } from "../output.js";

export const MAX_ONTOLOGY_SEARCH_LENGTH = 100;

const opEnum = z.enum([
  "types",
  "composites",
  "enums",
  "taxonomies",
  "fields",
  "taxonomy",
  "enum",
  "search",
] as const);

export const diffbotOntologyInputSchema = z.object({
  op: opEnum.describe(
    "Which part of the ontology to inspect: `types`/`composites`/`enums`/" +
      "`taxonomies` list names; `fields` lists the fields of a type or " +
      "composite; `taxonomy`/`enum` list a named taxonomy's/enum's values; " +
      "`search` matches any name anywhere in the ontology by substring.",
  ),
  name: z
    .string()
    .optional()
    .describe(
      "Target name for `fields` (a type/composite), `taxonomy`, or `enum`; " +
        "the text to look for with `search` (case-insensitive literal substring, " +
        "`|` separates alternatives, 100 characters at most). Unused by the list ops.",
    ),
  search: z
    .string()
    .optional()
    .describe(
      "Optional filter for `fields` or `taxonomy` results: case-insensitive literal " +
        "substring, `|` separates alternatives, 100 characters at most.",
    ),
  refresh: z
    .boolean()
    .optional()
    .describe(
      "Discard the cached ontology and re-fetch it before running this op. " +
        "The ontology changes rarely; leave this unset unless a previous " +
        "answer looks stale.",
    ),
});

export interface OntologyLookupError {
  error: string;
  hint: string;
}

export type OntologyLookupResult = string[] | OntologyLookupError;

const HINT =
  "Valid ops: types, composites, enums, taxonomies, fields, " +
  "taxonomy, enum, search. List names first (e.g. op='types') " +
  "before drilling into fields/taxonomy/enum.";

/*
  The SDK compiles these strings with `new RegExp`, and matching is synchronous: a
  backtracking pattern from the model would block the event loop with no way to interrupt it.
  So the input is treated as literal text, with `|` as the only operator.
*/
function literalPattern(text: string): string {
  if (text.length > MAX_ONTOLOGY_SEARCH_LENGTH) {
    throw new Error(`Search text must be at most ${MAX_ONTOLOGY_SEARCH_LENGTH} characters.`);
  }
  const alternatives = text
    .split("|")
    .filter(Boolean)
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  if (alternatives.length === 0) {
    throw new Error("Search text is empty.");
  }
  return alternatives.join("|");
}

function ontologyLookup(
  ont: Ontology,
  op: string,
  name: string | undefined,
  search: string | undefined,
): OntologyLookupResult {
  try {
    const filter = search ? literalPattern(search) : undefined;
    switch (op) {
      case "types":
        return ont.types();
      case "composites":
        return ont.composites();
      case "enums":
        return ont.enums();
      case "taxonomies":
        return ont.taxonomies();
      case "fields": {
        if (!name) {
          throw new Error("op='fields' requires `name` (the entity type or composite).");
        }
        const fields = ont.fieldsFor(name);
        return Ontology.filterFields(fields, filter).map(([n, m]) => Ontology.formatField(n, m));
      }
      case "taxonomy": {
        if (!name) {
          throw new Error("op='taxonomy' requires `name` (the taxonomy).");
        }
        return ont.taxonomyValues(name, filter);
      }
      case "enum": {
        if (!name) {
          throw new Error("op='enum' requires `name` (the enum).");
        }
        return ont.enumValues(name);
      }
      case "search": {
        if (!name) {
          throw new Error("op='search' requires `name` (the text to match).");
        }
        return ont.findNamed(literalPattern(name));
      }
      default:
        throw new Error(`Unknown op '${op}'.`);
    }
  } catch (exc) {
    return {
      error: exc instanceof Error ? exc.message : String(exc),
      hint: HINT,
    };
  }
}

export interface DiffbotOntologyOptions extends DiffbotAuth, OutputLimitOptions {
  ontologyStore?: OntologyStore;
}

export function diffbotOntology(
  options?: DiffbotOntologyOptions,
): Tool<z.infer<typeof diffbotOntologyInputSchema>, OntologyLookupResult> {
  return createOntologyTool(options, createClientResolver(options));
}

/** Internal: lets `diffbotTools()` share one resolver across the bundle. */
export function createOntologyTool(
  options: DiffbotOntologyOptions | undefined,
  resolveClient: () => DiffbotClient,
): Tool<z.infer<typeof diffbotOntologyInputSchema>, OntologyLookupResult> {
  let defaultStore: OntologyStore | undefined;
  const maxChars = resolveMaxOutputChars(options?.maxOutputChars);

  return tool({
    description:
      "Inspect the Diffbot Knowledge Graph schema to build valid DQL. Ops: " +
      "`types`/`composites`/`enums`/`taxonomies` (list names), `fields` " +
      "(fields of a type/composite — pass `name`), `taxonomy`/`enum` (values " +
      "of a named taxonomy/enum — pass `name`), `search` (literal substring over " +
      "all names, `|` for alternatives — pass the text as `name`). Look fields up here before " +
      "writing a DQL query.",
    inputSchema: diffbotOntologyInputSchema,
    toModelOutput: cappedModelOutput(maxChars),
    execute: async (input, execution) => {
      execution?.abortSignal?.throwIfAborted();
      /*
        An injected store owns its own client, so auth is only resolved when we
        have to build the default store — `diffbotOntology({ ontologyStore })`
        works in a process with no DIFFBOT_API_TOKEN.
      */
      const store = options?.ontologyStore ?? (defaultStore ??= new OntologyStore(resolveClient()));
      const ont = await store.load({ refresh: input.refresh });
      return ontologyLookup(ont, input.op, input.name, input.search);
    },
  });
}
