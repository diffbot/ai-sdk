import { diffbotDqlProbe, diffbotDqlProbeInputSchema } from "../../src/tools/dql-probe.js";
import { AuthError, RateLimitError } from "@diffbot/typescript";
import { describe, expect, it } from "vitest";
import { createMockFetch, jsonResponse, type MockHandler } from "../helpers/mock-fetch.js";
import { toolExecOptions } from "../helpers/tool-exec.js";

const DQL_URL = "https://kg.diffbot.com/kg/v3/dql";

async function runProbe(
  handler: MockHandler,
  input: { queries: string[]; workers?: number },
  options?: Parameters<typeof diffbotDqlProbe>[0],
) {
  const tool = diffbotDqlProbe({
    apiKey: "test-token",
    fetch: createMockFetch(handler),
    ...options,
  });
  return tool.execute!(input, toolExecOptions());
}

describe("diffbotDqlProbe", () => {
  it("probes each variant at size=0 and returns hit counts in input order", async () => {
    const out = await runProbe(
      (req) => {
        expect(req.url).toBe(DQL_URL);
        expect(req.method).toBe("POST");
        expect(req.params.get("token")).toBe("test-token");
        expect(req.json?.size).toBe(0);
        const query = String(req.json?.query ?? "");
        const hits = query.includes("Diffbot") ? 5 : 100;
        return jsonResponse({ hits, results: 0 });
      },
      {
        queries: ['type:Organization name:"Diffbot"', "type:Organization"],
      },
    );

    expect(out).toEqual([
      { query: 'type:Organization name:"Diffbot"', hits: 5 },
      { query: "type:Organization", hits: 100 },
    ]);
  });

  it("preserves input order when responses come back out of order", async () => {
    const queries = ["q0", "q1", "q2", "q3"];
    const out = await runProbe(
      async (req) => {
        const query = String(req.json?.query ?? "");
        const delay = (queries.length - queries.indexOf(query)) * 5;
        await new Promise((resolve) => setTimeout(resolve, delay));
        return jsonResponse({ hits: queries.indexOf(query) });
      },
      { queries, workers: 4 },
    );

    expect(out).toEqual([
      { query: "q0", hits: 0 },
      { query: "q1", hits: 1 },
      { query: "q2", hits: 2 },
      { query: "q3", hits: 3 },
    ]);
  });

  it("reports null when a response carries no hit count", async () => {
    const out = await runProbe(() => jsonResponse({ results: 0 }), {
      queries: ["type:Organization"],
    });
    expect(out).toEqual([{ query: "type:Organization", hits: null }]);
  });

  it("returns an empty list for no queries without hitting the network", async () => {
    let calls = 0;
    const out = await runProbe(
      () => {
        calls += 1;
        return jsonResponse({ hits: 1 });
      },
      { queries: [] },
    );
    expect(out).toEqual([]);
    expect(calls).toBe(0);
  });

  it("caps concurrency at the factory `workers` when the model omits it", async () => {
    let inFlight = 0;
    let peak = 0;
    await runProbe(
      async () => {
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 10));
        inFlight -= 1;
        return jsonResponse({ hits: 1 });
      },
      { queries: ["q0", "q1", "q2", "q3", "q4", "q5"] },
      { workers: 2 },
    );
    expect(peak).toBe(2);
  });

  it("lets model input override the factory `workers`", async () => {
    let inFlight = 0;
    let peak = 0;
    await runProbe(
      async () => {
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 10));
        inFlight -= 1;
        return jsonResponse({ hits: 1 });
      },
      { queries: ["q0", "q1", "q2", "q3", "q4", "q5"], workers: 3 },
      { workers: 2 },
    );
    expect(peak).toBe(3);
  });

  it("defers the missing-token error to execute", async () => {
    const saved = process.env.DIFFBOT_API_TOKEN;
    delete process.env.DIFFBOT_API_TOKEN;
    try {
      const tool = diffbotDqlProbe();
      await expect(
        tool.execute!({ queries: ["type:Organization"] }, toolExecOptions()),
      ).rejects.toThrow("No Diffbot API token.");
    } finally {
      if (saved === undefined) delete process.env.DIFFBOT_API_TOKEN;
      else process.env.DIFFBOT_API_TOKEN = saved;
    }
  });

  it("validates its input schema", () => {
    expect(diffbotDqlProbeInputSchema.safeParse({}).success).toBe(false);
    expect(diffbotDqlProbeInputSchema.safeParse({ queries: "q" }).success).toBe(false);
    expect(diffbotDqlProbeInputSchema.safeParse({ queries: [1] }).success).toBe(false);
    expect(diffbotDqlProbeInputSchema.safeParse({ queries: ["q"], workers: 0 }).success).toBe(
      false,
    );
    expect(diffbotDqlProbeInputSchema.safeParse({ queries: ["q"], workers: 1.5 }).success).toBe(
      false,
    );
    expect(diffbotDqlProbeInputSchema.safeParse({ queries: ["q"] }).success).toBe(true);
  });
});

describe("diffbotDqlProbe limits and failures", () => {
  it("caps queries at 10 and workers at 8", () => {
    const parse = (value: unknown) => diffbotDqlProbeInputSchema.safeParse(value).success;
    expect(parse({ queries: Array(10).fill("q"), workers: 8 })).toBe(true);
    expect(parse({ queries: Array(11).fill("q") })).toBe(false);
    expect(parse({ queries: ["q"], workers: 9 })).toBe(false);
    expect(parse({ queries: ["  "] })).toBe(false);
  });

  it("enforces the caps when execute is called directly", async () => {
    let inFlight = 0;
    let peak = 0;
    const handler: MockHandler = async () => {
      peak = Math.max(peak, ++inFlight);
      await Promise.resolve();
      inFlight -= 1;
      return jsonResponse({ hits: 1 });
    };
    await expect(runProbe(handler, { queries: Array(11).fill("q") })).rejects.toThrow(/At most 10/);
    expect(peak).toBe(0);

    await runProbe(handler, { queries: Array(10).fill("q"), workers: 50 }, { workers: 50 });
    expect(peak).toBeLessThanOrEqual(8);

    expect(await runProbe(handler, { queries: ["q"], workers: 0 })).toEqual([
      { query: "q", hits: 1 },
    ]);
  });

  it("reports one bad query in place without failing the others", async () => {
    const out = await runProbe(
      (req) =>
        req.json?.query === "bad"
          ? jsonResponse({ message: "parse error near test-token" }, 400)
          : jsonResponse({ hits: 3 }),
      { queries: ["a", "bad", "c"] },
    );
    expect(out).toEqual([
      { query: "a", hits: 3 },
      { query: "bad", hits: null, error: "Diffbot API error 400: parse error near ***" },
      { query: "c", hits: 3 },
    ]);
  });

  it("reports an HTTP 200 error body as that query's error", async () => {
    const out = await runProbe(() => jsonResponse({ errorCode: 400, error: "bad DQL" }), {
      queries: ["a"],
    });
    expect(out).toEqual([{ query: "a", hits: null, error: "Diffbot API error 400: bad DQL" }]);
  });

  it.each([
    [401, AuthError],
    [429, RateLimitError],
  ])("rejects on %i and starts no further queries", async (status, errorClass) => {
    let calls = 0;
    await expect(
      runProbe(
        () => {
          calls += 1;
          return jsonResponse({ message: "no" }, status);
        },
        { queries: ["a", "b", "c", "d"], workers: 1 },
        { retry: false },
      ),
    ).rejects.toBeInstanceOf(errorClass);
    expect(calls).toBe(1);
  });

  it.each([0, -1, Number.NaN])("throws on a factory `workers` of %s", (workers) => {
    expect(() => diffbotDqlProbe({ workers })).toThrow(/at least 1/);
  });

  it("stops between queries once the call is aborted", async () => {
    const controller = new AbortController();
    let calls = 0;
    const tool = diffbotDqlProbe({
      apiKey: "t",
      fetch: createMockFetch(() => {
        calls += 1;
        controller.abort();
        return jsonResponse({ hits: 1 });
      }),
    });
    await expect(
      tool.execute!(
        { queries: ["a", "b", "c"], workers: 1 },
        { ...toolExecOptions(), abortSignal: controller.signal },
      ),
    ).rejects.toThrow(/abort/i);
    expect(calls).toBe(1);
  });
});
