/*
  Mastra research agent on @diffbot/ai-sdk.

  The Diffbot tools are plain AI SDK `tool()` objects, and Mastra's Agent takes
  those as-is — no adapter. The agent searches the web, extracts the pages it
  picks, and answers with the URLs it read.

  Nothing here reads a secret from anywhere but the environment.
*/
import { Agent, type ToolsInput } from "@mastra/core/agent";
import { diffbotTools } from "@diffbot/ai-sdk";

const DEFAULT_QUESTION = "What has Diffbot announced recently, and where was it reported?";
const question = process.argv.slice(2).join(" ") || DEFAULT_QUESTION;

/* A Mastra model-router string. The default reads OPENAI_API_KEY itself. */
const model = process.env.EXAMPLE_MODEL ?? "openai/gpt-5-mini";

/* This package reads DIFFBOT_API_TOKEN on its own; this example passes it
   explicitly as `apiKey`. DIFFBOT_TOKEN is still accepted but deprecated. */
const apiKey = process.env.DIFFBOT_API_TOKEN || process.env.DIFFBOT_TOKEN;
if (!apiKey) {
  console.error("Set DIFFBOT_API_TOKEN first (see examples/mastra/.env.example).");
  process.exit(1);
}
if (!process.env.DIFFBOT_API_TOKEN) {
  console.warn("DIFFBOT_TOKEN is deprecated; set DIFFBOT_API_TOKEN instead.");
}

const researcher = new Agent({
  id: "diffbot-researcher",
  name: "Diffbot researcher",
  instructions: [
    "You are a research assistant.",
    "Use diffbot_web_search to find sources, then diffbot_extract to read the most relevant ones.",
    "Answer concisely and list every URL you relied on.",
  ].join(" "),
  model,
  /* Type-only assertion: Mastra's `ToolsInput` is declared against AI SDK v5
     tool types, so AI SDK v6/v7 tools need it under strict TypeScript. At
     runtime Mastra takes these tools as-is. */
  tools: diffbotTools({
    apiKey,
    only: ["diffbot_web_search", "diffbot_extract"],
  }) as ToolsInput,
});

const result = await researcher.generate(question, { maxSteps: 8 });
console.log(result.text);
