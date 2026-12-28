import {
  crawl,
  crawlDownload,
  crawlGetJob,
  CrawlEventType,
  type DiffbotClient,
  JobError,
  type CrawlDataRecord,
  type CrawlEvent,
  type CrawlOptions,
} from "@diffbot/typescript";
import { type DiffbotAuth, createClientResolver } from "../client.js";
import type { DiffbotDocument } from "../documents.js";
import { stripTokens } from "../output.js";

export type CrawlEventMapper = (event: CrawlEvent) => DiffbotDocument | null;

export function defaultCrawlMapper(event: CrawlEvent): DiffbotDocument | null {
  if (event.eventType !== CrawlEventType.UrlProcessed) {
    return null;
  }
  const url = typeof event.details.url === "string" ? event.details.url : "";
  return {
    content: url,
    metadata: {
      url,
      status: event.details.status,
      crawl_timestamp: event.timestamp,
    },
  };
}

export type CrawlRecordMapper = (record: CrawlDataRecord) => DiffbotDocument | null;

/**
 * Maps one `crawlDownload` JSON record. `content` is the extracted body (falling back to the
 * title), and metadata is picked field by field: the server echoes the caller's token in each
 * record, so the record is never spread wholesale.
 */
export function defaultCrawlRecordMapper(record: CrawlDataRecord): DiffbotDocument {
  const url = typeof record.pageUrl === "string" ? record.pageUrl : "";
  const body = typeof record.content === "string" && record.content ? record.content : undefined;
  const title = typeof record.title === "string" ? record.title : undefined;
  return {
    content: body ?? title ?? url,
    metadata: {
      url,
      title,
      type: record.type,
      parentUrl: record.parentUrl,
      id: record.id,
      crawl_timestamp: record.timestamp,
    },
  };
}

/** Options for the opt-in poll + download path (`crawlDownload`). */
export interface CrawlDownloadLoadOptions {
  /** Only the N most recently processed URLs (the SDK's `num`). */
  num?: number;
  /** Downloaded record type, passed through as the SDK's `type`. */
  type?: string;
  /** Maps each downloaded record (with `token` removed); return `null` to drop it. */
  recordMapper?: CrawlRecordMapper;
}

export interface StreamCrawlOptions extends DiffbotAuth {
  site: string;
  crawlOptions?: CrawlOptions;
  eventMapper?: CrawlEventMapper;
  /**
   * Opt in to the non-watch path: start the job without watching, poll `crawlGetJob` until it
   * reaches a terminal status, then fetch the extracted records with `crawlDownload` (JSON).
   * Yields one document per record instead of one per crawled URL. Omit for the default
   * watch-stream behavior, where `eventMapper` applies; `eventMapper` is ignored here.
   */
  download?: true | CrawlDownloadLoadOptions;
  /**
   * Stop waiting after this many milliseconds of wall-clock time and throw a `TimeoutError`.
   * The crawl job itself keeps running on Diffbot. Unbounded by default.
   */
  maxWaitMs?: number;
  /** Stops waiting and polling when aborted. The crawl job itself keeps running on Diffbot. */
  abortSignal?: AbortSignal;
}

function resolvedCrawlOptions(crawlOptions?: CrawlOptions): CrawlOptions {
  const opts = { ...(crawlOptions ?? {}) };
  if (opts.watch === undefined) {
    opts.watch = true;
  }
  opts.jobName ??= randomJobName();
  return opts;
}

/*
  The SDK's default name is `crawl-<unix seconds>`, so two crawls started in the same second
  would target one job. The API caps names at 30 characters; this is 25.
*/
function randomJobName(): string {
  const seconds = Math.floor(Date.now() / 1000);
  return `crawl-${seconds}-${globalThis.crypto.randomUUID().slice(0, 8)}`;
}

/** One signal for `maxWaitMs` and `abortSignal`; `dispose` clears the timer and listener. */
function createDeadline({ maxWaitMs, abortSignal }: StreamCrawlOptions) {
  if (maxWaitMs !== undefined && !(maxWaitMs > 0)) {
    throw new RangeError(`\`maxWaitMs\` must be greater than 0, got ${String(maxWaitMs)}.`);
  }
  const controller = new AbortController();
  const onAbort = () => controller.abort(abortSignal?.reason);
  if (abortSignal?.aborted) onAbort();
  else abortSignal?.addEventListener("abort", onAbort, { once: true });

  // Timers overflow above 2^31-1 ms; anything that long is unbounded in practice.
  const timer =
    maxWaitMs !== undefined && maxWaitMs <= 2_147_483_647
      ? setTimeout(() => {
          const error = new Error(`Crawl did not finish within maxWaitMs=${maxWaitMs}.`);
          error.name = "TimeoutError";
          controller.abort(error);
        }, maxWaitMs)
      : undefined;

  return {
    signal: controller.signal,
    dispose() {
      clearTimeout(timer);
      abortSignal?.removeEventListener("abort", onAbort);
    },
  };
}

/** Rejects as soon as `signal` aborts, without waiting for `work` to settle. */
function untilAborted<T>(signal: AbortSignal, work: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    signal.throwIfAborted();
    const onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    work()
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", onAbort));
  });
}

/*
  The SDK takes no signal, and its watch loop only hands control back when it has an event. A
  client that refuses further requests once aborted ends that loop at its next poll.
*/
function stoppableClient(client: DiffbotClient, signal: AbortSignal): DiffbotClient {
  const get: DiffbotClient["http"]["get"] = async (url, options) => {
    signal.throwIfAborted();
    return client.http.get(url, options);
  };
  return Object.create(client, { http: { value: { get } } }) as DiffbotClient;
}

async function* crawlEvents(
  client: DiffbotClient,
  site: string,
  options: CrawlOptions,
  signal: AbortSignal,
): AsyncGenerator<CrawlEvent, void, undefined> {
  const events = crawl(client, site, options);
  try {
    for (;;) {
      const next = await untilAborted(signal, () => events.next());
      if (next.done) return;
      yield next.value;
    }
  } finally {
    // Not awaited: after an abort the generator may still be mid-poll.
    void events.return(undefined).catch(() => {});
  }
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  let timer: ReturnType<typeof setTimeout>;
  return untilAborted(
    signal,
    () => new Promise<void>((resolve) => (timer = setTimeout(resolve, ms))),
  ).finally(() => clearTimeout(timer));
}

async function* streamCrawlDownload(
  options: StreamCrawlOptions,
): AsyncGenerator<DiffbotDocument, void, undefined> {
  // `createClientResolver` reads only the `DiffbotAuth` keys, so the options pass through whole.
  const { site, crawlOptions, download } = options;
  const { num, type, recordMapper }: CrawlDownloadLoadOptions =
    download === true ? {} : (download ?? {});
  if (type === "urls") {
    // The URL report is CSV text, not records; the default watch path already covers it.
    throw new TypeError('`download.type` "urls" returns CSV, not records; omit `download` instead');
  }
  const resolved = createClientResolver(options)();
  const mapper = recordMapper ?? defaultCrawlRecordMapper;
  const pollInterval = crawlOptions?.pollInterval ?? 2000;
  const deadline = createDeadline(options);
  const { signal } = deadline;

  let records: CrawlDataRecord[];
  try {
    const client = stoppableClient(resolved, signal);
    let jobName = crawlOptions?.jobName ?? randomJobName();
    const create = { ...crawlOptions, jobName, watch: false };
    for await (const event of crawlEvents(client, site, create, signal)) {
      if (
        event.eventType === CrawlEventType.JobCreated &&
        typeof event.details.job_name === "string"
      ) {
        jobName = event.details.job_name;
      }
    }

    for (;;) {
      const job = await untilAborted(signal, () => crawlGetJob(client, jobName));
      if (!job) {
        throw new JobError(jobName, "Crawler job not found while polling");
      }
      const status = job.jobStatus?.status ?? 0;
      if (status !== 0 && status !== 7) {
        const message = job.jobStatus?.message ?? "";
        if (/fail|error/i.test(message)) {
          throw new JobError(jobName, `Crawler job failed: ${message}`);
        }
        break;
      }
      await sleep(pollInterval, signal);
    }

    records = (await untilAborted(signal, () =>
      crawlDownload(client, jobName, {
        ...(type !== undefined ? { type } : {}),
        ...(num !== undefined ? { num } : {}),
      }),
    )) as CrawlDataRecord[];
  } finally {
    deadline.dispose();
  }

  for (const record of records) {
    // The server echoes the caller's token in each record; a custom mapper never sees it.
    const doc = mapper(stripTokens(record));
    if (doc !== null) {
      yield doc;
    }
  }
}

export async function* streamCrawl(
  options: StreamCrawlOptions,
): AsyncGenerator<DiffbotDocument, void, undefined> {
  if (options.download) {
    yield* streamCrawlDownload(options);
    return;
  }
  const { site, crawlOptions, eventMapper } = options;
  const client = createClientResolver(options)();
  const mapper = eventMapper ?? defaultCrawlMapper;
  const opts = resolvedCrawlOptions(crawlOptions);
  const deadline = createDeadline(options);

  try {
    const stoppable = stoppableClient(client, deadline.signal);
    for await (const event of crawlEvents(stoppable, site, opts, deadline.signal)) {
      const doc = mapper(event);
      if (doc !== null) {
        yield doc;
      }
    }
  } finally {
    deadline.dispose();
  }
}

export async function loadCrawl(options: StreamCrawlOptions): Promise<DiffbotDocument[]> {
  const docs: DiffbotDocument[] = [];
  for await (const doc of streamCrawl(options)) {
    docs.push(doc);
  }
  return docs;
}
