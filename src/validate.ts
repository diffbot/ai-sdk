/*
  Internal input checks, called right before a request is made. Tool schemas enforce the
  same rules, but `execute` and the loaders can be called directly, so the schema alone is
  not a boundary.
*/

/** The built-in extract APIs. The only values the model may choose. */
export const EXTRACT_APIS = [
  "analyze",
  "article",
  "product",
  "discussion",
  "job",
  "image",
  "video",
  "list",
  "event",
] as const;

export type ExtractApiName = (typeof EXTRACT_APIS)[number];

export const MAX_EXTRACT_URL_LENGTH = 2048;

const CUSTOM_API_NAME = /^[A-Za-z0-9_-]+$/;

/* Real `/v3/<name>` endpoints that manage jobs rather than extract a page. */
const NON_EXTRACT_APIS: ReadonlySet<string> = new Set(["crawl", "bulk"]);

/**
 * The SDK interpolates `api` into the request path (`/v3/<api>`) with the token in the query
 * string, so a free string allows path traversal and query injection.
 *
 * With `allowCustom` (developer-supplied values only) a custom API name is accepted too.
 */
export function assertExtractApi(api: unknown, { allowCustom = false } = {}): string {
  if (typeof api === "string") {
    if ((EXTRACT_APIS as readonly string[]).includes(api)) return api;
    if (allowCustom && CUSTOM_API_NAME.test(api) && !NON_EXTRACT_APIS.has(api.toLowerCase())) {
      return api;
    }
  }
  const allowed = EXTRACT_APIS.join(", ");
  throw new Error(
    allowCustom
      ? `Invalid extract \`api\` ${JSON.stringify(api)}. Use one of ${allowed}, or a custom API ` +
          "name made of letters, digits, `_` and `-` (not `crawl` or `bulk`)."
      : `Invalid extract \`api\` ${JSON.stringify(api)}. Use one of ${allowed}.`,
  );
}

/**
 * Trims, adds `https://` to a bare domain, and requires an http(s) URL with no embedded
 * credentials or control characters. Returns the string to send, not a re-serialized URL.
 */
export function normalizeExtractUrl(url: unknown): string {
  if (typeof url !== "string") throw new TypeError("Extract `url` must be a string.");

  const trimmed = url.trim();
  if (!trimmed) throw new Error("Extract `url` is empty.");
  // eslint-disable-next-line no-control-regex -- rejecting them is the point
  if (/[\u0000-\u001f\u007f-\u009f]/.test(trimmed)) {
    throw new Error("Extract `url` contains control characters.");
  }

  /* The SDK only adds a scheme when the value does not start with "http", which mangles both
     `HTTP://x` and the bare domain `httpbin.org`, so the scheme is always settled here. */
  const scheme = /^([A-Za-z][A-Za-z0-9+.-]*):\/\//.exec(trimmed);
  const normalized = scheme
    ? `${scheme[1]!.toLowerCase()}${trimmed.slice(scheme[1]!.length)}`
    : `https://${trimmed}`;

  if (normalized.length > MAX_EXTRACT_URL_LENGTH) {
    throw new Error(`Extract \`url\` is longer than ${MAX_EXTRACT_URL_LENGTH} characters.`);
  }
  if (!/^https?:\/\/[^/?#\\]/.test(normalized)) {
    throw new Error("Extract `url` must be an http or https URL.");
  }

  let parsed: URL;
  try {
    parsed = new URL(normalized);
  } catch {
    throw new Error("Extract `url` is not a valid URL.");
  }
  if (parsed.username || parsed.password) {
    throw new Error("Extract `url` must not contain a username or password.");
  }
  return normalized;
}
