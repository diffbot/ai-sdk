/*
  Bounds what a tool puts into model context. Values are trimmed structurally (whole array
  elements, then string contents) and serialized afterwards, so JSON is never cut mid-string.
*/

export const DEFAULT_MAX_OUTPUT_CHARS = 60_000;

export interface OutputLimitOptions {
  /**
   * Most characters of this tool's output that reach the model. Longer output is trimmed and
   * carries a truncation note. Applied through `toModelOutput`, so `execute` still returns the
   * full result to your code. Defaults to 60,000; `Infinity` turns it off.
   */
  maxOutputChars?: number;
}

export function resolveMaxOutputChars(value: number | undefined): number {
  if (value === undefined) return DEFAULT_MAX_OUTPUT_CHARS;
  if (typeof value !== "number" || !(value >= 1)) {
    throw new RangeError(`\`maxOutputChars\` must be a number >= 1, got ${String(value)}.`);
  }
  return value;
}

function jsonLength(value: unknown): number {
  return JSON.stringify(value)?.length ?? 0;
}

/**
 * Returns `value`, or a trimmed copy, whose JSON is at most `budget` characters; `undefined`
 * when nothing of it fits.
 */
export function fitValue(value: unknown, budget: number): unknown {
  if (jsonLength(value) <= budget) return value;
  if (typeof value === "string") return fitString(value, budget);
  if (Array.isArray(value)) return fitArray(value, budget);
  if (typeof value === "object" && value !== null) return fitObject(value, budget);
  return undefined;
}

/* Keeps whole leading elements; only when not even the first fits is that one trimmed. */
function fitArray(items: unknown[], budget: number): unknown[] | undefined {
  if (budget < 2) return undefined;
  const out: unknown[] = [];
  let used = 2;
  for (const item of items) {
    const length = jsonLength(item) + (out.length > 0 ? 1 : 0);
    if (used + length > budget) break;
    out.push(item);
    used += length;
  }
  if (out.length === 0 && items.length > 0) {
    const first = fitValue(items[0], budget - 2);
    if (first !== undefined) out.push(first);
  }
  return out;
}

/* Shares the budget smallest-field-first, so short fields survive and the large ones shrink. */
function fitObject(source: object, budget: number): Record<string, unknown> | undefined {
  if (budget < 2) return undefined;
  const entries = Object.entries(source)
    .filter(([, v]) => v !== undefined)
    .map(([key, v]) => ({ key, value: v, size: jsonLength(v) }))
    .sort((a, b) => a.size - b.size);

  const kept = new Map<string, unknown>();
  let remaining = budget - 2;
  entries.forEach(({ key, value }, i) => {
    const overhead = jsonLength(key) + 2; // the colon and a comma
    const share = Math.floor(remaining / (entries.length - i));
    const fitted = fitValue(value, share - overhead);
    if (fitted === undefined) return;
    kept.set(key, fitted);
    remaining -= jsonLength(fitted) + overhead;
  });

  return Object.fromEntries(
    Object.keys(source)
      .filter((key) => kept.has(key))
      .map((key) => [key, kept.get(key)]),
  );
}

function fitString(text: string, budget: number): string | undefined {
  /* A string that is itself a JSON document is trimmed as data, never sliced. */
  if (/^[[{]/.test(text)) {
    const parsed = parseJson(text);
    if (parsed !== undefined) {
      for (let inner = budget - 2; inner >= 2; inner = Math.floor(inner * 0.8)) {
        const rendered = JSON.stringify(fitValue(parsed, inner));
        if (rendered !== undefined && jsonLength(rendered) <= budget) return rendered;
      }
      return undefined;
    }
  }

  if (budget < 3) return undefined;
  let low = 0;
  let high = Math.min(text.length, budget);
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (jsonLength(slice(text, mid)) <= budget) low = mid;
    else high = mid - 1;
  }
  return slice(text, low);
}

/* Never splits a surrogate pair. */
function slice(text: string, length: number): string {
  const code = text.charCodeAt(length - 1);
  const end = code >= 0xd800 && code <= 0xdbff ? length - 1 : length;
  return `${text.slice(0, end)}…`;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

function truncationNote(maxChars: number, detail?: string): string {
  return (
    `Output truncated to fit ${maxChars} characters${detail ? ` (${detail})` : ""}. ` +
    "Narrow the request to see the rest."
  );
}

type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

/**
 * A `toModelOutput` for any tool. Mirrors the AI SDK default (strings as text, everything else
 * as JSON) and trims output over `maxChars`, adding an explicit note. Takes the positional
 * options object of `ai@6` and `ai@7`.
 */
export function cappedModelOutput(maxChars: number) {
  return ({
    output,
  }: {
    output: unknown;
  }): { type: "text"; value: string } | { type: "json"; value: JsonValue } => {
    if (typeof output === "string") {
      if (output.length <= maxChars) return { type: "text", value: output };
      const note = `\n\n[${truncationNote(maxChars)}]`;
      const length = Math.max(0, maxChars - note.length - 1);
      return { type: "text", value: `${slice(output, length)}${note}` };
    }

    const value = JSON.parse(JSON.stringify(output ?? null)) as JsonValue;
    const total = jsonLength(value);
    if (total <= maxChars) return { type: "json", value };

    /* Room for the note and the wrapper around it. */
    const budget = Math.max(2, maxChars - 200);
    const fitted = (fitValue(value, budget) ?? null) as JsonValue;

    if (Array.isArray(value)) {
      const shown = Array.isArray(fitted) ? fitted.length : 0;
      return {
        type: "json",
        value: {
          results: fitted,
          truncated: true,
          note: truncationNote(maxChars, `showing ${shown} of ${value.length} results`),
        },
      };
    }
    return {
      type: "json",
      value: {
        ...(fitted as Record<string, JsonValue>),
        truncated: true,
        truncationNote: truncationNote(maxChars),
      },
    };
  };
}

/** Drops every `token` key: some Diffbot payloads echo the caller's API token. */
export function stripTokens<T>(value: T): T {
  if (Array.isArray(value)) return value.map(stripTokens) as T;
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => key !== "token")
      .map(([key, v]) => [key, stripTokens(v)]),
  ) as T;
}
