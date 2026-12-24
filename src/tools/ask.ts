import { ask, type DiffbotClient } from "@diffbot/typescript";
import { tool, type Tool } from "ai";
import { z } from "zod";
import { type DiffbotAuth, createClientResolver } from "../client.js";
import { type OutputLimitOptions, cappedModelOutput, resolveMaxOutputChars } from "../output.js";

export const MAX_ASK_QUESTION_LENGTH = 10_000;

/** The RAG endpoint routinely runs 15–30 s; the SDK's 30 s client default is too tight. */
export const DEFAULT_ASK_TIMEOUT_MS = 120_000;

/**
 * Internal: default `timeout` to {@link DEFAULT_ASK_TIMEOUT_MS} when this package will build
 * the client. An injected client keeps its own timeout.
 */
export function withAskTimeout<T extends DiffbotAuth>(auth: T): T {
  if (auth.client || auth.timeout !== undefined) return auth;
  return { ...auth, timeout: DEFAULT_ASK_TIMEOUT_MS };
}

export const diffbotAskInputSchema = z.object({
  question: z
    .string()
    .trim()
    .min(1)
    .max(MAX_ASK_QUESTION_LENGTH)
    .describe("Natural-language question for Diffbot's RAG LLM."),
});

export type DiffbotAskOptions = DiffbotAuth & OutputLimitOptions;

/* Reasoning blocks are not part of the answer. The second form is a block the stream cut off. */
function stripThinking(text: string): string {
  return text
    .replace(/<think>[\s\S]*?<\/think>/g, "")
    .replace(/^\s*<think>[\s\S]*$/, "")
    .trim();
}

export function diffbotAsk(
  options?: DiffbotAskOptions,
): Tool<z.infer<typeof diffbotAskInputSchema>, string> {
  return createAskTool(options, createClientResolver(withAskTimeout(options ?? {})));
}

/** Internal: lets `diffbotTools()` share one resolver across the bundle. */
export function createAskTool(
  options: DiffbotAskOptions | undefined,
  resolveClient: () => DiffbotClient,
): Tool<z.infer<typeof diffbotAskInputSchema>, string> {
  const maxChars = resolveMaxOutputChars(options?.maxOutputChars);

  return tool({
    description:
      "Ask Diffbot's LLM a natural-language question. It answers using " +
      "Diffbot's Knowledge Graph and a live web search, returning a synthesized " +
      "answer with sources. Use for open-ended questions you can't express as a " +
      "precise Knowledge Graph (DQL) query.",
    inputSchema: diffbotAskInputSchema,
    toModelOutput: cappedModelOutput(maxChars),
    execute: async (input, execution) => {
      execution?.abortSignal?.throwIfAborted();
      const client = resolveClient();
      const parts: string[] = [];
      for await (const chunk of ask(client, [{ role: "user", content: input.question }])) {
        execution?.abortSignal?.throwIfAborted();
        parts.push(chunk);
      }
      /* The SDK drops stream lines it cannot parse, error frames included, so an empty
         answer is a failure rather than a result. */
      const answer = stripThinking(parts.join(""));
      if (!answer) {
        throw new Error("Diffbot ask returned no answer text; the stream may have failed.");
      }
      return answer;
    },
  });
}
