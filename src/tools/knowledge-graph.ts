import { dql, type DiffbotClient, type JsonObject } from "@diffbot/typescript";
import { tool, type Tool } from "ai";
import { z } from "zod";
import { type DiffbotAuth, createClientResolver } from "../client.js";
import { assertNoErrorBody } from "../errors.js";
import { type OutputLimitOptions, cappedModelOutput, resolveMaxOutputChars } from "../output.js";

export interface DiffbotKnowledgeGraphOptions extends DiffbotAuth, OutputLimitOptions {
  size?: number;
  from?: number;
  filter?: string;
}

export const diffbotKnowledgeGraphInputSchema = z.object({
  query: z.string().trim().min(1).describe('DQL query, e.g. `type:Organization name:"Diffbot"`.'),
  size: z.number().int().min(1).max(100).optional().describe("Max results."),
  from: z.number().int().min(0).optional().describe("Result offset."),
  filter: z.string().optional().describe("Optional DQL filter expression."),
});

export function diffbotKnowledgeGraph(
  options?: DiffbotKnowledgeGraphOptions,
): Tool<z.infer<typeof diffbotKnowledgeGraphInputSchema>, JsonObject> {
  return createKnowledgeGraphTool(options, createClientResolver(options));
}

/** Internal: lets `diffbotTools()` share one resolver across the bundle. */
export function createKnowledgeGraphTool(
  options: DiffbotKnowledgeGraphOptions | undefined,
  resolveClient: () => DiffbotClient,
): Tool<z.infer<typeof diffbotKnowledgeGraphInputSchema>, JsonObject> {
  const maxChars = resolveMaxOutputChars(options?.maxOutputChars);

  return tool({
    description:
      "Query the Diffbot Knowledge Graph with a DQL expression " +
      '(e.g. `type:Organization location.city.name:"Boston"`). ' +
      "Returns the raw response — use only if you know DQL syntax.",
    inputSchema: diffbotKnowledgeGraphInputSchema,
    toModelOutput: cappedModelOutput(maxChars),
    execute: async (input, execution) => {
      execution?.abortSignal?.throwIfAborted();
      const client = resolveClient();
      const size = input.size ?? options?.size ?? 10;
      const from = input.from ?? options?.from ?? 0;
      const filter = input.filter ?? options?.filter;

      const body = await dql(client, input.query, {
        size,
        from,
        ...(filter !== undefined ? { filter } : {}),
      });

      if (body instanceof Uint8Array) {
        throw new Error("Unexpected non-JSON DQL response.");
      }
      if (typeof body !== "object" || body === null) {
        throw new Error("Unexpected non-JSON DQL response.");
      }
      assertNoErrorBody(body, "data");
      return body as JsonObject;
    },
  });
}
