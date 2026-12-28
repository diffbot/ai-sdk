import { DiffbotClient, resolveTokenFromEnv, type RetryPolicy } from "@diffbot/typescript";

/** Auth surface mixed into every factory's options. */
export interface DiffbotAuth {
  /** A pre-built client. Keep `@diffbot/typescript` on the same minor as ours (see README). */
  client?: DiffbotClient;
  apiKey?: string;
  timeout?: number;
  /**
   * The SDK's retry policy; `false` disables retries. By default a request that times out or
   * fails is attempted up to 3 times, so the worst case is about `timeout` × attempts.
   */
  retry?: RetryPolicy | false;
  fetch?: typeof globalThis.fetch;
  /** Workers-style env bag, forwarded to the SDK's `resolveTokenFromEnv`. */
  env?: Record<string, string | undefined>;
}

const NO_TOKEN_MESSAGE =
  "No Diffbot API token. Pass `client`, pass `apiKey`, or set DIFFBOT_API_TOKEN.";

const BLANK_KEY_MESSAGE =
  "`apiKey` was provided but is blank. Pass a non-empty token, or omit `apiKey` to use " +
  "DIFFBOT_API_TOKEN.";

function usableToken(value: string | undefined): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/** Returns a lazy, memoized resolver. Never touches the token at call time. */
export function createClientResolver(auth?: DiffbotAuth): () => DiffbotClient {
  let memo: DiffbotClient | undefined;

  return () => {
    if (memo) return memo;

    if (auth?.client) {
      // timeout, retry and fetch on DiffbotAuth are ignored — the injected client owns them.
      memo = auth.client;
      return memo;
    }

    /* A blank key is a mistake (a missing tenant key, say), not a request to fall back to the
       environment token. Only an omitted key falls back. */
    if (auth?.apiKey !== undefined && !usableToken(auth.apiKey)) {
      throw new Error(`${NO_TOKEN_MESSAGE} ${BLANK_KEY_MESSAGE}`);
    }

    const token =
      usableToken(auth?.apiKey) ?? usableToken(resolveTokenFromEnv(undefined, auth?.env));

    if (!token) {
      throw new Error(NO_TOKEN_MESSAGE);
    }

    memo = new DiffbotClient({
      token,
      ...(auth?.timeout !== undefined ? { timeout: auth.timeout } : {}),
      ...(auth?.retry !== undefined ? { retry: auth.retry } : {}),
      ...(auth?.fetch !== undefined ? { fetch: auth.fetch } : {}),
    });
    return memo;
  };
}

export { NO_TOKEN_MESSAGE };
