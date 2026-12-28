import { describe, expect, it } from "vitest";
import { diffbotWebSearch, diffbotWebSearchInputSchema } from "../../src/tools/web-search.js";
import { createMockFetch, jsonResponse, type MockHandler } from "../helpers/mock-fetch.js";
import { toolExecOptions } from "../helpers/tool-exec.js";

async function runSearch(
  handler: MockHandler,
  input: {
    query: string;
    numResults?: number;
    snippetLength?: "short" | "medium" | "long" | "full";
  },
  options?: Parameters<typeof diffbotWebSearch>[0],
) {
  const tool = diffbotWebSearch({
    apiKey: "test-token",
    fetch: createMockFetch(handler),
    ...options,
  });
  return tool.execute!(input, toolExecOptions());
}

describe("diffbotWebSearch", () => {
  it("calls llm.diffbot.com with Bearer auth and no token query param", async () => {
    await runSearch(
      (req) => {
        expect(req.url).toBe("https://llm.diffbot.com/api/v1/web_search");
        expect(req.params.has("token")).toBe(false);
        expect(req.headers.get("Authorization")).toBe("Bearer test-token");
        return jsonResponse({ search_results: [] });
      },
      { query: "anything" },
    );
  });

  it("model numResults and snippetLength override factory options", async () => {
    await runSearch(
      (req) => {
        expect(req.params.get("size")).toBe("3");
        expect(req.params.get("snippetLength")).toBe("LONG");
        expect(req.params.get("maxTokens")).toBe("500");
        return jsonResponse({ search_results: [] });
      },
      { query: "anything", numResults: 3, snippetLength: "long" },
      { numResults: 10, snippetLength: "short", maxTokens: 500 },
    );
  });

  it("maxTokens comes only from factory options", async () => {
    await runSearch(
      (req) => {
        expect(req.params.get("maxTokens")).toBe("500");
        return jsonResponse({ search_results: [] });
      },
      { query: "anything" },
      { maxTokens: 500 },
    );
  });

  it("returns search_results or an empty list", async () => {
    const rows = [{ title: "A", pageUrl: "https://a.example" }];
    const out = await runSearch(() => jsonResponse({ search_results: rows }), { query: "q" });
    expect(out).toEqual(rows);

    const empty = await runSearch(() => jsonResponse({}), { query: "q" });
    expect(empty).toEqual([]);
  });

  it("rejects numResults outside 1–50", () => {
    expect(diffbotWebSearchInputSchema.safeParse({ query: "q", numResults: 0 }).success).toBe(
      false,
    );
    expect(diffbotWebSearchInputSchema.safeParse({ query: "q", numResults: 51 }).success).toBe(
      false,
    );
  });

  it("exposes description and execute", () => {
    const tool = diffbotWebSearch({ apiKey: "t", fetch: createMockFetch(() => jsonResponse({})) });
    expect(tool.description?.length).toBeGreaterThan(0);
    expect(typeof tool.execute).toBe("function");
    expect(tool.inputSchema).toBeDefined();
  });
});

describe("diffbotWebSearch bounded output and error bodies", () => {
  const rows = Array.from({ length: 500 }, (_, i) => ({
    name: `row ${i}`,
    text: "x".repeat(1_000),
  }));

  async function run(body: unknown, maxOutputChars?: number) {
    const tool = diffbotWebSearch({
      apiKey: "t",
      fetch: createMockFetch(() => jsonResponse(body)),
      ...(maxOutputChars !== undefined ? { maxOutputChars } : {}),
    });
    const out = await tool.execute!({ query: "q" }, toolExecOptions());
    const model = (await tool.toModelOutput!({
      toolCallId: "t",
      input: { query: "q" },
      output: out as never,
    })) as { type: string; value: unknown };
    return { out, model };
  }

  it("trims what the model sees to whole rows with a note, keeping execute's result", async () => {
    const { out, model } = await run({ search_results: rows });
    expect(out).toHaveLength(500);
    expect(model.type).toBe("json");
    expect(JSON.stringify(model.value).length).toBeLessThanOrEqual(60_000);
    const value = model.value as { results: unknown[]; truncated: boolean };
    const kept = value.results;
    expect(value.truncated).toBe(true);
    expect(kept.length).toBeGreaterThan(0);
    expect(kept).toEqual(rows.slice(0, kept.length));
    expect(JSON.stringify(value)).toContain("truncated to fit 60000 characters");
  });

  it("shortens strings inside a single row that alone is too large", async () => {
    const big = [{ name: "only", text: "y".repeat(5_000) }];
    const { model } = await run({ search_results: big }, 1_000);
    const serialized = JSON.stringify(model.value);
    expect(serialized.length).toBeLessThanOrEqual(1_000);
    expect(serialized).toContain('"name":"only"');
    expect(serialized).toContain("yyy");
  });

  it("throws on an HTTP 200 error body", async () => {
    await expect(run({ errorCode: 500, error: "backend down" })).rejects.toThrow("backend down");
  });
});
