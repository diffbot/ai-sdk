import { entities, type DiffbotClient, type JsonObject } from "@diffbot/typescript";
import { tool, type Tool } from "ai";
import { z } from "zod";
import { type DiffbotAuth, createClientResolver } from "../client.js";
import { type OutputLimitOptions, cappedModelOutput, resolveMaxOutputChars } from "../output.js";

export const MAX_ENTITIES_TEXT_LENGTH = 100_000;

export const diffbotEntitiesInputSchema = z.object({
  text: z
    .string()
    .trim()
    .min(1)
    .max(MAX_ENTITIES_TEXT_LENGTH)
    .describe("Text to extract entities and sentiment from."),
  lang: z.string().optional().describe("Language hint (`auto` to detect). Defaults to `auto`."),
});

export interface DiffbotEntitiesOptions extends DiffbotAuth, OutputLimitOptions {
  lang?: string;
}

export function diffbotEntities(
  options?: DiffbotEntitiesOptions,
): Tool<z.infer<typeof diffbotEntitiesInputSchema>, JsonObject> {
  return createEntitiesTool(options, createClientResolver(options));
}

/** Internal: lets `diffbotTools()` share one resolver across the bundle. */
export function createEntitiesTool(
  options: DiffbotEntitiesOptions | undefined,
  resolveClient: () => DiffbotClient,
): Tool<z.infer<typeof diffbotEntitiesInputSchema>, JsonObject> {
  const maxChars = resolveMaxOutputChars(options?.maxOutputChars);

  return tool({
    description:
      "Identify entities (people, organizations, places, ...) and sentiment " +
      "in a piece of text. Returns entity IDs that can be looked up in the " +
      "Diffbot Knowledge Graph.",
    inputSchema: diffbotEntitiesInputSchema,
    toModelOutput: cappedModelOutput(maxChars),
    execute: async (input, execution) => {
      execution?.abortSignal?.throwIfAborted();
      const client = resolveClient();
      const lang = input.lang ?? options?.lang ?? "auto";
      return entities(client, input.text, lang);
    },
  });
}
