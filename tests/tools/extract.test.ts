import { AuthError, RateLimitError } from "@diffbot/typescript";
import { asSchema } from "ai";
import { describe, expect, it } from "vitest";
import { diffbotExtract } from "../../src/tools/extract.js";
import { EXTRACT_APIS } from "../../src/validate.js";
import { createMockFetch, jsonResponse, type MockHandler } from "../helpers/mock-fetch.js";
import { toolExecOptions } from "../helpers/tool-exec.js";

async function runExtract(
  handler: MockHandler,
  input: Parameters<NonNullable<ReturnType<typeof diffbotExtract>["execute"]>>[0],
  options?: Parameters<typeof diffbotExtract>[0],
) {
  const tool = diffbotExtract({
    apiKey: "test-token",
    fetch: createMockFetch(handler),
    ...options,
  });
  return tool.execute!(input, toolExecOptions());
}

describe("diffbotExtract", () => {
  it("calls api.diffbot.com/v3/analyze with ?token=", async () => {
    await runExtract(
      (req) => {
        expect(req.url).toBe("https://api.diffbot.com/v3/analyze");
        expect(req.params.get("token")).toBe("test-token");
        expect(req.params.get("url")).toBe("https://example.com");
        expect(req.params.get("mode")).toBe("llm");
        return jsonResponse({ objects: [{ text: "Body." }] });
      },
      { url: "https://example.com" },
    );
  });

  it("applies model → factory → default precedence for api and fmt", async () => {
    await runExtract(
      (req) => {
        expect(req.url).toBe("https://api.diffbot.com/v3/article");
        expect(req.params.get("mode")).toBeNull();
        return jsonResponse({ objects: [{ text: "Body." }] });
      },
      { url: "https://example.com", api: "article", fmt: "json" },
      { api: "analyze", fmt: "markdown" },
    );
  });

  it("threads factory extractOptions onto the wire", async () => {
    await runExtract(
      (req) => {
        expect(req.url).toBe("https://api.diffbot.com/v3/article");
        expect(req.params.get("timeout")).toBe("45000");
        expect(req.params.get("paging")).toBe("false");
        expect(req.params.get("fields")).toBe("links,meta");
        expect(req.params.get("mode")).toBeNull();
        return jsonResponse({ objects: [{ text: "Body." }] });
      },
      { url: "https://example.com", api: "article", fmt: "json" },
      { extractOptions: { timeout: 45_000, paging: false, fields: ["links", "meta"] } },
    );
  });

  it("keeps markdown mode and default timeout when no extractOptions are set", async () => {
    await runExtract(
      (req) => {
        expect(req.params.get("mode")).toBe("llm");
        expect(req.params.get("timeout")).toBe("30000");
        expect(req.params.has("fields")).toBe(false);
        return jsonResponse({ objects: [{ text: "Body." }] });
      },
      { url: "https://example.com" },
    );
  });

  it("shapes successful responses", async () => {
    const out = await runExtract(
      () =>
        jsonResponse({
          objects: [
            {
              text: "Hello",
              title: "Example",
              pageUrl: "https://example.com",
              type: "article",
            },
          ],
        }),
      { url: "https://example.com" },
    );
    expect(out).toMatchObject({ content: "Hello", title: "Example" });
  });

  it("returns structured data on ExtractionError", async () => {
    const out = await runExtract(() => jsonResponse({ errorCode: 500, error: "could not fetch" }), {
      url: "https://example.com",
    });
    expect(out).toMatchObject({ errorCode: 500 });
    expect((out as { error: string }).error).toContain("could not fetch");
  });

  it("rethrows AuthError and RateLimitError", async () => {
    await expect(
      runExtract(() => jsonResponse({ message: "bad token" }, 401), { url: "https://example.com" }),
    ).rejects.toBeInstanceOf(AuthError);

    await expect(
      runExtract(() => jsonResponse({ message: "slow down" }, 429), { url: "https://example.com" }),
    ).rejects.toBeInstanceOf(RateLimitError);
  });
});

const BAD_APIS = [
  "../v4/account",
  "%2e%2e/v4/account",
  "..%2fv4/account",
  "article/../x",
  "crawl",
  "bulk",
  "crawl?name=x&delete=1",
  "article#",
  "",
];

/* Counts requests; every one answers with a minimal extract body. */
function countingTool(options?: Parameters<typeof diffbotExtract>[0]) {
  const urls: string[] = [];
  const tool = diffbotExtract({
    apiKey: "test-token",
    fetch: createMockFetch((req) => {
      urls.push(`${req.url} ${req.params.get("url")}`);
      return jsonResponse({ objects: [{ text: "Body." }] });
    }),
    ...options,
  });
  const run = (input: { url: string; api?: string; fmt?: string }) =>
    tool.execute!(input as Parameters<NonNullable<typeof tool.execute>>[0], toolExecOptions());
  return { tool, run, urls };
}

async function isValidInput(input: unknown): Promise<boolean> {
  const result = await asSchema(countingTool().tool.inputSchema).validate!(input);
  return result.success;
}

describe("diffbotExtract `api` lockdown", () => {
  it.each(BAD_APIS)("rejects %j from the model, in the schema and in execute", async (api) => {
    const { run, urls } = countingTool();
    expect(await isValidInput({ url: "https://example.com", api })).toBe(false);
    await expect(run({ url: "https://example.com", api })).rejects.toThrow(/Invalid extract `api`/);
    expect(urls).toEqual([]);
  });

  it.each([...EXTRACT_APIS])("accepts the built-in %s", async (api) => {
    const { run, urls } = countingTool();
    expect(await isValidInput({ url: "https://example.com", api })).toBe(true);
    await run({ url: "https://example.com", api });
    expect(urls).toEqual([`https://api.diffbot.com/v3/${api} https://example.com`]);
  });

  it("lets only the developer name a custom API", async () => {
    const { run, urls } = countingTool({ api: "my_custom-api" });
    await run({ url: "https://example.com" });
    expect(urls).toEqual(["https://api.diffbot.com/v3/my_custom-api https://example.com"]);
    await expect(run({ url: "https://example.com", api: "my_custom-api" })).rejects.toThrow(
      /Invalid extract `api`/,
    );
  });

  it.each(["crawl", "Bulk", "../v4/account", ""])("rejects a factory api of %j", async (api) => {
    const { run, urls } = countingTool({ api });
    await expect(run({ url: "https://example.com" })).rejects.toThrow(/Invalid extract `api`/);
    expect(urls).toEqual([]);
  });

  it("limits fmt to markdown or json", async () => {
    expect(await isValidInput({ url: "https://example.com", fmt: "json" })).toBe(true);
    expect(await isValidInput({ url: "https://example.com", fmt: "html" })).toBe(false);
  });
});

describe("diffbotExtract `url` validation", () => {
  it.each([
    "",
    "   ",
    "ftp://x/y",
    "file:///etc/passwd",
    "javascript:alert(1)",
    "https://u:p@h/",
    "u:p@example.com",
    "https://exa\nmple.com",
    "https:///nohost",
    `https://example.com/${"a".repeat(2048)}`,
  ])("rejects %j without a request", async (url) => {
    const { run, urls } = countingTool();
    await expect(run({ url })).rejects.toThrow(/Extract `url`/);
    expect(urls).toEqual([]);
  });

  it.each([
    ["  https://example.com/a  ", "https://example.com/a"],
    ["example.com/a?b=1", "https://example.com/a?b=1"],
    ["httpbin.org", "https://httpbin.org"],
    ["HTTP://example.com", "http://example.com"],
    ["localhost:8080/x", "https://localhost:8080/x"],
  ])("sends %j as %j", async (input, sent) => {
    const { run, urls } = countingTool();
    await run({ url: input });
    expect(urls).toEqual([`https://api.diffbot.com/v3/analyze ${sent}`]);
  });
});

describe("diffbotExtract structured page types", () => {
  async function extractBody(body: unknown) {
    return runExtract(() => jsonResponse(body), { url: "https://example.com", fmt: "json" });
  }

  it.each([
    ["list", { items: [{ title: "First item" }] }, "First item"],
    ["discussion", { posts: [{ author: "Ann" }] }, "Ann"],
    ["image", { url: "https://example.com/i.png" }, "i.png"],
    ["product", { offerPrice: "$9" }, "$9"],
  ])("renders a %s body as JSON without tokens", async (type, fields, expected) => {
    const out = (await extractBody({
      objects: [{ type, token: "echoed-secret", ...fields, nested: { token: "echoed-secret" } }],
    })) as { content: string };
    expect(out.content).toContain(expected);
    expect(out.content).not.toContain("echoed-secret");
    expect(() => JSON.parse(out.content) as unknown).not.toThrow();
  });

  it("trims an oversized rendering to valid JSON and says so", async () => {
    const items = Array.from({ length: 2_000 }, (_, i) => ({ title: `item ${i}`.repeat(10) }));
    const out = (await extractBody({ objects: [{ type: "list", items }] })) as {
      content: string;
      note?: string;
    };
    expect(out.content.length).toBeLessThanOrEqual(60_000);
    const parsed = JSON.parse(out.content) as { items: unknown[] };
    expect(parsed.items.length).toBeGreaterThan(0);
    expect(parsed.items.length).toBeLessThan(items.length);
    expect(out.note).toContain("trimmed");
  });

  it("says when there was nothing to extract", async () => {
    expect(await extractBody({ objects: [] })).toMatchObject({
      content: "",
      note: "No content could be extracted from this URL.",
    });
  });
});
