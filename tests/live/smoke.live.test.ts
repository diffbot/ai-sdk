/*
  The whole live suite: one request per test, 7 in total. It checks that each endpoint still
  answers with real content; behavior is covered offline. The retrievers, loaders and DQL probe
  call the same endpoints as the first three rows, so they have no row of their own.
*/
import type { DiffbotClient, JsonObject } from "@diffbot/typescript";
import { streamText } from "ai";
import { createDiffbot } from "../../src/provider.js";
import { diffbotAsk } from "../../src/tools/ask.js";
import { diffbotEntities } from "../../src/tools/entities.js";
import { diffbotExtract } from "../../src/tools/extract.js";
import { diffbotKnowledgeGraph } from "../../src/tools/knowledge-graph.js";
import { diffbotOntology } from "../../src/tools/ontology.js";
import { diffbotWebSearch } from "../../src/tools/web-search.js";
import { toolExecOptions } from "../helpers/tool-exec.js";
import { hasToken, makeClient } from "./helpers.js";

describe.skipIf(!hasToken)("live smoke", () => {
  let client: DiffbotClient;
  beforeAll(() => {
    client = makeClient();
  });

  it("extract returns the page text", async () => {
    const out = (await diffbotExtract({ client }).execute!(
      { url: "https://en.wikipedia.org/wiki/Knowledge_graph" },
      toolExecOptions(),
    )) as { content?: string; error?: string };
    expect(out.error).toBeUndefined();
    expect(out.content).toMatch(/knowledge graph/i);
    expect(out.content!.length).toBeGreaterThan(200);
  });

  it("web search returns a result with a URL and content", async () => {
    const out = (await diffbotWebSearch({ client }).execute!(
      { query: "Diffbot Knowledge Graph", numResults: 3 },
      toolExecOptions(),
    )) as JsonObject[];
    expect(out.length).toBeGreaterThanOrEqual(1);
    expect(out[0]!.pageUrl).toBeTruthy();
    expect(out[0]!.content).toBeTruthy();
  });

  it("Knowledge Graph finds a named entity", async () => {
    const out = (await diffbotKnowledgeGraph({ client }).execute!(
      { query: 'name:"Diffbot"', size: 1 },
      toolExecOptions(),
    )) as { hits?: number; data?: Array<{ entity?: { name?: string }; name?: string }> };
    expect(out.hits).toBeGreaterThan(0);
    const first = out.data?.[0];
    expect((first?.entity ?? first)?.name).toBeTruthy();
  });

  it("entities identifies a named organization", async () => {
    const out = (await diffbotEntities({ client }).execute!(
      { text: "Diffbot is a company based in California." },
      toolExecOptions(),
    )) as { entities?: Array<{ name?: string }> };
    expect(out.entities?.length).toBeGreaterThan(0);
    expect(out.entities![0]!.name).toBeTruthy();
  });

  it("ask answers a question", async () => {
    const out = (await diffbotAsk({ client }).execute!(
      { question: "What is Diffbot?" },
      toolExecOptions(),
    )) as string;
    expect(out.trim()).toMatch(/diffbot/i);
  });

  /* `createDiffbot()` with no `apiKey` also covers reading DIFFBOT_API_TOKEN on the request. */
  it("the provider streams text", async () => {
    const result = streamText({
      model: createDiffbot()("diffbot-small-xl"),
      prompt: "What is Diffbot?",
      maxRetries: 0,
    });
    let text = "";
    for await (const delta of result.textStream) text += delta;
    expect(text.trim().length).toBeGreaterThan(0);
  });

  it("ontology lists the fields of Organization", async () => {
    const out = (await diffbotOntology({ client }).execute!(
      { op: "fields", name: "Organization" },
      toolExecOptions(),
    )) as string[];
    expect(Array.isArray(out)).toBe(true);
    expect(out.some((field) => field.startsWith("name:"))).toBe(true);
  });
});
