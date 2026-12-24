import { AuthError, dql, RateLimitError, type DiffbotClient } from "@diffbot/typescript";
import { tool, type Tool } from "ai";
import { z } from "zod";
import { type DiffbotAuth, createClientResolver } from "../client.js";
import { assertNoErrorBody } from "../errors.js";
import { type OutputLimitOptions, cappedModelOutput, resolveMaxOutputChars } from "../output.js";

export const MAX_PROBE_QUERIES = 10;
export const MAX_PROBE_WORKERS = 8;

export const diffbotDqlProbeInputSchema = z.object({
  queries: z
    .array(z.string().trim().min(1))
    .max(MAX_PROBE_QUERIES)
    .describe(
      `DQL query variants to probe (at most ${MAX_PROBE_QUERIES}). ` +
        "Each is run with size=0 (hit count only).",
    ),
  workers: z
    .number()
    .int()
    .min(1)
    .max(MAX_PROBE_WORKERS)
    .optional()
    .describe(`Max concurrent requests. Defaults to ${MAX_PROBE_WORKERS}.`),
});

export interface DqlProbeResult {
  query: string;
  hits: unknown;
  /** Why this query failed; absent when it ran. */
  error?: string;
}

export interface DiffbotDqlProbeOptions extends DiffbotAuth, OutputLimitOptions {
  /** Default concurrency, 1 or more; values above 8 are capped at 8. */
  workers?: number;
}

export function diffbotDqlProbe(
  options?: DiffbotDqlProbeOptions,
): Tool<z.infer<typeof diffbotDqlProbeInputSchema>, DqlProbeResult[]> {
  return createDqlProbeTool(options, createClientResolver(options));
}

/** Internal: lets `diffbotTools()` share one resolver across the bundle. */
export function createDqlProbeTool(
  options: DiffbotDqlProbeOptions | undefined,
  resolveClient: () => DiffbotClient,
): Tool<z.infer<typeof diffbotDqlProbeInputSchema>, DqlProbeResult[]> {
  /* With no workers every result would be `hits: null` and nothing would be sent. */
  if (options?.workers !== undefined && !(options.workers >= 1)) {
    throw new RangeError(`\`workers\` must be at least 1, got ${String(options.workers)}.`);
  }
  const maxChars = resolveMaxOutputChars(options?.maxOutputChars);

  return tool({
    description:
      "Probe one or more DQL query variants in parallel and get the hit count " +
      "for each (size=0, no entity data). Use to validate that a query is " +
      "well-shaped — not matching zero results or millions — before running it. " +
      "A query that fails reports `error` and leaves the others' counts intact.",
    inputSchema: diffbotDqlProbeInputSchema,
    toModelOutput: cappedModelOutput(maxChars),
    execute: async (input, execution) => {
      const signal = execution?.abortSignal;
      signal?.throwIfAborted();

      const queries = input.queries;
      if (queries.length > MAX_PROBE_QUERIES) {
        throw new RangeError(`At most ${MAX_PROBE_QUERIES} queries per probe.`);
      }
      if (queries.length === 0) {
        return [];
      }

      const client = resolveClient();
      const requested = input.workers ?? options?.workers ?? MAX_PROBE_WORKERS;
      // At least one worker, or nothing would be sent.
      const workers = Math.max(1, Math.min(Math.floor(requested), MAX_PROBE_WORKERS) || 1);
      return probeAll(client, queries, workers, signal);
    },
  });
}

/*
  `dqlParallel` rejects on the first failure and leaves its other workers running, so the pool
  lives here: one bad query is reported in its row, while an auth or rate-limit failure (which
  every other query would hit too) stops the pool and is rethrown.
*/
async function probeAll(
  client: DiffbotClient,
  queries: string[],
  workers: number,
  signal: AbortSignal | undefined,
): Promise<DqlProbeResult[]> {
  const results = new Array<DqlProbeResult>(queries.length);
  let next = 0;
  let stopped = false;

  const worker = async (): Promise<void> => {
    while (!stopped && next < queries.length) {
      const index = next++;
      const query = queries[index]!;
      try {
        signal?.throwIfAborted();
        const body: unknown = await dql(client, query, { size: 0 });
        results[index] = toResult(query, body);
      } catch (error) {
        if (error instanceof AuthError || error instanceof RateLimitError || signal?.aborted) {
          stopped = true;
          throw error;
        }
        const message = error instanceof Error ? error.message : String(error);
        results[index] = { query, hits: null, error: message.split(client.token).join("***") };
      }
    }
  };

  /* Settled, not raced: nothing is left in flight when the tool returns or throws. */
  const settled = await Promise.allSettled(
    Array.from({ length: Math.min(workers, queries.length) }, worker),
  );
  const failed = settled.find((outcome) => outcome.status === "rejected");
  if (failed) throw failed.reason;
  return results;
}

function toResult(query: string, body: unknown): DqlProbeResult {
  if (!body || typeof body !== "object" || body instanceof Uint8Array) {
    return { query, hits: null };
  }
  assertNoErrorBody(body, "hits");
  return { query, hits: (body as Record<string, unknown>).hits ?? null };
}
