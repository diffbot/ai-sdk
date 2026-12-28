import {
  diffbotKnowledgeGraph,
  diffbotKnowledgeGraphInputSchema,
} from "../../src/tools/knowledge-graph.js";
import type * as DiffbotSdk from "@diffbot/typescript";
import { describe, expect, it, vi } from "vitest";
import { createMockFetch, jsonResponse, type MockHandler } from "../helpers/mock-fetch.js";
import { toolExecOptions } from "../helpers/tool-exec.js";

async function runDql(
  handler: MockHandler,
  input: { query: string; size?: number; from?: number; filter?: string },
  options?: Parameters<typeof diffbotKnowledgeGraph>[0],
) {
  const tool = diffbotKnowledgeGraph({
    apiKey: "test-token",
    fetch: createMockFetch(handler),
    ...options,
  });
  return tool.execute!(input, toolExecOptions());
}

describe("diffbotKnowledgeGraph", () => {
  it("calls kg.diffbot.com with ?token=", async () => {
    await runDql(
      (req) => {
        expect(req.url).toBe("https://kg.diffbot.com/kg/v3/dql");
        expect(req.method).toBe("POST");
        expect(req.params.get("token")).toBe("test-token");
        return jsonResponse({ data: [] });
      },
      { query: "type:Organization" },
    );
  });

  it("sends size, from, and filter on the wire", async () => {
    await runDql(
      (req) => {
        expect(req.json).toMatchObject({
          query: "type:Organization",
          size: 5,
          from: 20,
          filter: "nbEmployees>100",
        });
        expect(req.params.has("query")).toBe(false);
        return jsonResponse({ data: [] });
      },
      { query: "type:Organization", size: 5, from: 20, filter: "nbEmployees>100" },
    );
  });

  it("defaults size to 10", async () => {
    await runDql(
      (req) => {
        expect(req.json?.size).toBe(10);
        return jsonResponse({ data: [] });
      },
      { query: "type:Organization" },
    );
  });

  it("returns the raw body", async () => {
    const body = { hits: 1, data: [{ entity: { id: "E1" } }] };
    const out = await runDql(() => jsonResponse(body), { query: "type:Organization", size: 1 });
    expect(out).toEqual(body);
  });

  it("throws when the SDK hands back a non-JSON body", async () => {
    vi.resetModules();
    vi.doMock("@diffbot/typescript", async (importOriginal) => {
      const mod = (await importOriginal()) as typeof DiffbotSdk;
      return { ...mod, dql: async () => new Uint8Array([1, 2, 3]) };
    });
    try {
      const { diffbotKnowledgeGraph: mocked } = await import("../../src/tools/knowledge-graph.js");
      const tool = mocked({ apiKey: "test-token" });
      await expect(
        tool.execute!({ query: "type:Organization" }, toolExecOptions()),
      ).rejects.toThrow("Unexpected non-JSON DQL response.");
    } finally {
      vi.doUnmock("@diffbot/typescript");
      vi.resetModules();
    }
  });

  it("rejects from < 0", () => {
    expect(diffbotKnowledgeGraphInputSchema.safeParse({ query: "q", from: -1 }).success).toBe(
      false,
    );
  });
});

describe("diffbotKnowledgeGraph bounded output and error bodies", () => {
  const rows = Array.from({ length: 500 }, (_, i) => ({
    name: `row ${i}`,
    text: "x".repeat(1_000),
  }));

  async function run(body: unknown, maxOutputChars?: number) {
    const tool = diffbotKnowledgeGraph({
      apiKey: "t",
      fetch: createMockFetch(() => jsonResponse(body)),
      ...(maxOutputChars !== undefined ? { maxOutputChars } : {}),
    });
    const out = await tool.execute!({ query: "type:Organization" }, toolExecOptions());
    const model = (await tool.toModelOutput!({
      toolCallId: "t",
      input: { query: "type:Organization" },
      output: out as never,
    })) as { type: string; value: unknown };
    return { out, model };
  }

  it("trims what the model sees to whole rows with a note, keeping execute's result", async () => {
    const { out, model } = await run({ hits: 500, data: rows });
    expect((out as unknown as { data: unknown[] }).data).toHaveLength(500);
    expect(model.type).toBe("json");
    expect(JSON.stringify(model.value).length).toBeLessThanOrEqual(60_000);
    const value = model.value as { hits: number; data: unknown[]; truncated: boolean };
    expect(value.hits).toBe(500);
    const kept = value.data;
    expect(value.truncated).toBe(true);
    expect(kept.length).toBeGreaterThan(0);
    expect(kept).toEqual(rows.slice(0, kept.length));
    expect(JSON.stringify(value)).toContain("truncated to fit 60000 characters");
  });

  it("shortens strings inside a single row that alone is too large", async () => {
    const big = [{ name: "only", text: "y".repeat(5_000) }];
    const { model } = await run({ hits: 500, data: big }, 1_000);
    const serialized = JSON.stringify(model.value);
    expect(serialized.length).toBeLessThanOrEqual(1_000);
    expect(serialized).toContain('"name":"only"');
    expect(serialized).toContain("yyy");
  });

  it("throws on an HTTP 200 error body", async () => {
    await expect(run({ errorCode: 500, error: "backend down" })).rejects.toThrow("backend down");
  });
});
