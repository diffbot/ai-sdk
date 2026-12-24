# Changelog

## [Unreleased]

### Security

- `diffbotExtract`'s model-facing `api` is now an enum of the built-in extract APIs. A free string
  allowed path traversal and query injection with your token, including state-changing endpoints.
  **Models can no longer choose a custom API; developers still can** (factory `api`, `loadExtract`,
  `streamExtract`: letters, digits, `_`, `-`, and not `crawl` or `bulk`).
- Extract URLs must be http(s), without embedded credentials or control characters, and at most
  2,048 characters. A bare domain gets `https://`.
- Ontology `search` and `search` filters are matched as literal text (`|` for alternatives, 100
  characters at most), not as regular expressions, so a model-supplied pattern can no longer hang the
  process.
- A blank `apiKey` now throws instead of falling back to `DIFFBOT_API_TOKEN`, in the tools, helpers
  and provider. Only an omitted `apiKey` falls back.
- A custom crawl `recordMapper` no longer receives the token the server echoes in each record.

### Changed

- Tool output sent to the model is capped by the new `maxOutputChars` option (default 60,000), with a
  truncation note. `execute` results are unchanged by the cap.
- `diffbotDqlProbe` accepts at most 10 queries and 8 workers, reports a failed query as
  `{ query, hits: null, error }` instead of rejecting the whole probe, and stops on authentication or
  rate-limit errors. A factory `workers` below 1 throws.
- `diffbotAsk` removes `<think>` blocks and throws on an empty answer instead of returning `""`.
- `diffbotExtract` returns structured page types (list, discussion, image, product, …) as JSON in
  `content`, and says so in `note` when nothing was extracted. `fmt` is now `markdown` or `json`.
- Web search and Knowledge Graph tools and retrievers throw on an HTTP 200 `errorCode` body instead
  of returning an empty result.
- `query`, `question`, `text` and `url` must be non-blank; `question` and entity `text` have length
  limits.
- `diffbotTools()` throws on an unknown tool name, and its return type contains only the tools named
  in `only`.
- The live suite is one 7-request smoke file.

### Fixed

- Every tool honors an already-aborted `abortSignal` without sending a request.
- Provider errors include Diffbot's `detail` message instead of only the status text.
- Unnamed crawls started in the same second no longer share a job name.
- `examples/mastra` reads only `DIFFBOT_API_TOKEN`.

### Added

- `retry` on the auth options, `maxWaitMs` and `abortSignal` on `loadCrawl` / `streamCrawl`, and
  `toolOptions` on `diffbotTools()`.
- `examples/mastra`: a runnable Mastra research agent that passes
  `diffbotTools({ only: ["diffbot_web_search", "diffbot_extract"] })` straight into
  `new Agent({ tools })`. Self-contained (own `package.json`), Node 22.13+.
- README "Use with Mastra" guide: install, the bundle or individual factories in a Mastra `Agent`
  with no adapter, and an MCP alternative via `@mastra/mcp`'s `MCPClient` against
  `https://mcp.diffbot.com/mcp`.

## [0.1.0] - 2026-11-17

First API of `@diffbot/ai-sdk`: Diffbot tools, retrieval helpers, and an OpenAI-compatible provider
for the Vercel AI SDK (`ai` ^6 or ^7).

### Added

- Seven model-facing tools — `diffbotWebSearch`, `diffbotExtract`, `diffbotKnowledgeGraph`,
  `diffbotEntities`, `diffbotOntology`, `diffbotDqlProbe`, and `diffbotAsk` — plus `diffbotTools()`,
  which exposes them under `diffbot_*` keys and shares one client across the bundle.
- Retrieval and loaders for manual RAG and batch ingestion: `retrieveKnowledgeGraph`,
  `retrieveWebSearch`, `loadExtract`, `streamExtract`, `loadCrawl`, `streamCrawl`, and
  `defaultCrawlMapper`. Crawl stays a helper. `dictToDocument`, `shapeExtractResponse`,
  `DEFAULT_KG_CONTENT_FIELDS`, and `DEFAULT_WEB_CONTENT_FIELDS` shape the helper results. `k` is per
  call.
- `createDiffbot` and a default `diffbot` instance on `@diffbot/ai-sdk/provider`, over
  `https://llm.diffbot.com/rag/v1`, with model ids `diffbot-small-xl` and `diffbot-small`. The
  optional `@ai-sdk/openai-compatible` peer is `^2` with `ai@6` and `^3` with `ai@7`.
- Auth resolved when a call runs: an injected `DiffbotClient`, an `apiKey`, or `DIFFBOT_API_TOKEN`
  from the process environment or a Workers-style `env` bag. `diffbotAsk` uses a 120 second client
  timeout when this package builds the client; a bundle that includes `diffbot_ask` shares that
  timeout.
- Examples: `examples/company-research` (tool-calling agent), `examples/manual-rag` (retrieve
  helpers, no tool loop), and `examples/worker` (Workers `env` bag and streamed RAG).
- `extractOptions` on `diffbotExtract`, `loadExtract`, and `streamExtract` passes the SDK's
  `ExtractOptions` (`timeout`, `mode`, `fields`, `fallback`, `discussion`, `paging`, …) through to
  `extract`. The tool's model-facing input schema is unchanged, and `api`/`fmt` defaults stay.
- Opt-in `download` on `loadCrawl` / `streamCrawl`: start the job without watching, poll it, and
  map the records from `crawlDownload` to documents (`defaultCrawlRecordMapper`). The default watch
  stream is unchanged.

### Changed

- Depends on `@diffbot/typescript` `^0.6.0` (cumulative 0.4.0–0.6.0). DQL is POST with a JSON body; the token stays the query parameter. Unit-test mocks already assert that body. The dev-only `.pnpmfile.cjs` sibling link is removed. Refresh `pnpm-lock.yaml` from the registry once 0.6.0 is on npm; do not commit a `link:` or `file:` override.
- `retrieveKnowledgeGraph` takes `nonCanonicalFacts` as a named boolean. Passing that key through `extra` throws, matching the SDK.
