import {
  extract,
  ExtractionError,
  type DiffbotClient,
  type ExtractOptions,
  type JsonObject,
} from "@diffbot/typescript";
import { tool, type Tool } from "ai";
import { z } from "zod";
import { type DiffbotAuth, createClientResolver } from "../client.js";
import { shapeExtractResponse, type ShapedExtractResponse } from "../documents.js";
import { type OutputLimitOptions, cappedModelOutput, resolveMaxOutputChars } from "../output.js";
import {
  assertExtractApi,
  EXTRACT_APIS,
  MAX_EXTRACT_URL_LENGTH,
  normalizeExtractUrl,
} from "../validate.js";

export interface DiffbotExtractOptions extends DiffbotAuth, OutputLimitOptions {
  /**
   * Default extract API when the model names none. May be a custom API name; the model itself
   * can only pick a built-in one.
   */
  api?: string;
  fmt?: string;
  /**
   * Extra `@diffbot/typescript` extract options (`timeout`, `mode`, `fields`, `fallback`,
   * `discussion`, `paging`, `extra`, …) applied to every call. Set by the developer, not the
   * model; the tool's input schema is unchanged.
   */
  extractOptions?: ExtractOptions;
}

export interface DiffbotExtractToolError {
  error: string;
  errorCode: number;
}

export type DiffbotExtractToolOutput = ShapedExtractResponse | DiffbotExtractToolError;

const inputSchema = z.object({
  url: z
    .string()
    .trim()
    .min(1)
    .max(MAX_EXTRACT_URL_LENGTH)
    .describe("URL (http or https) to extract structured content from."),
  api: z
    .enum(EXTRACT_APIS)
    .optional()
    .describe("Diffbot extract API to call. Defaults to `analyze` (auto-detects content type)."),
  fmt: z
    .enum(["markdown", "json"])
    .optional()
    .describe("Output format. `markdown` uses Diffbot's LLM-optimized mode."),
});

export function diffbotExtract(
  options?: DiffbotExtractOptions,
): Tool<z.infer<typeof inputSchema>, DiffbotExtractToolOutput> {
  return createExtractTool(options, createClientResolver(options));
}

/** Internal: lets `diffbotTools()` share one resolver across the bundle. */
export function createExtractTool(
  options: DiffbotExtractOptions | undefined,
  resolveClient: () => DiffbotClient,
): Tool<z.infer<typeof inputSchema>, DiffbotExtractToolOutput> {
  const maxChars = resolveMaxOutputChars(options?.maxOutputChars);

  return tool({
    description:
      "Extract structured content (title, text, type, resolved URL) from a " +
      "single web page. Use for reading the contents of a known URL.",
    inputSchema,
    toModelOutput: cappedModelOutput(maxChars),
    execute: async (input, execution) => {
      execution?.abortSignal?.throwIfAborted();
      // The model is held to the built-in APIs; only the developer may name a custom one.
      const api =
        input.api !== undefined
          ? assertExtractApi(input.api)
          : assertExtractApi(options?.api ?? "analyze", { allowCustom: true });
      const url = normalizeExtractUrl(input.url);
      const fmt = input.fmt ?? options?.fmt ?? "markdown";
      const client = resolveClient();

      try {
        const raw = (await extract(
          client,
          url,
          api,
          fmt,
          // `api` is a runtime string, so the per-API option union cannot be narrowed here.
          options?.extractOptions as Parameters<typeof extract<string>>[4],
        )) as JsonObject;
        return shapeExtractResponse(raw);
      } catch (e) {
        if (e instanceof ExtractionError) {
          return { error: e.message, errorCode: e.errorCode };
        }
        throw e;
      }
    },
  });
}
