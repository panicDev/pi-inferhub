/** InferHub's account, spend, cache, request-log and top-up endpoints, normalized for the dashboard. */

import { INFERENCE_URL, MANAGEMENT_URL } from "./endpoints.ts";

export const RANGES = ["today", "24h", "7d", "30d"] as const;
export type Range = (typeof RANGES)[number];

/** The account endpoint calls a calendar day "day"; every other range names itself. */
const WINDOWS: Record<Range, string> = { today: "day", "24h": "24h", "7d": "7d", "30d": "30d" };

/** A range's nominal length, used only when a response omits its window boundaries. */
const RANGE_MS: Record<Range, number> = {
    today: 86_400_000,
    "24h": 86_400_000,
    "7d": 7 * 86_400_000,
    "30d": 30 * 86_400_000,
};

const TIMEOUT_MS = 15_000;

/** The API caps a page at 100, and the dashboard shows one screen of requests rather than a cursor. */
const LOG_PAGE = 60;
const FAILURE_PAGE = 100;

/** One endpoint's outcome: a partial dashboard beats no dashboard, so a failure is data, not a throw. */
export type Part<T> = { ok: true; value: T } | { ok: false; error: string };

/** Money stays in integer micro-USDC, the precision the API prints, so sums never drift. */
export type Counts = {
    requests: number;
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
    spendMicros: number;
};

export type UsageWindow = Counts & { kind: string; tz?: string; since?: string; until?: string };
export type Session = Counts & { since?: string; until?: string };
export type TopModel = { model: string; requests: number; tokens: number; spendMicros: number };

export type Account = {
    currency: string;
    balanceMicros: number;
    balanceUpdatedAt?: string;
    window: UsageWindow;
    allTime: Counts;
    session?: Session;
    topModel?: TopModel;
};

export type UsageRow = {
    label: string;
    requests: number;
    inputTokens: number;
    outputTokens: number;
    costMicros: number;
    savedMicros: number;
};

export type Breakdown = { byModel: UsageRow[]; byProvider: UsageRow[] };

export type CacheRow = {
    label: string;
    requests: number;
    eligibleRequests: number;
    hits: number;
    promptTokens: number;
    cachedTokens: number;
    eligiblePromptTokens: number;
    eligibleCachedTokens: number;
};

export type Cache = { rows: CacheRow[]; totals?: CacheRow };

export type LogRow = {
    at: string;
    ok: boolean;
    httpStatus: number;
    model: string;
    promptTokens: number;
    completionTokens: number;
    costMicros: number;
    ttftMs?: number;
    durationMs?: number;
    failure?: { code: string; summary: string };
};

/**
 * `total` counts every request the filter matched; `rows` is one page of them. Codes are counted over the page
 * that was fetched, which the view says out loud rather than implying they cover the range.
 */
export type Logs = {
    rows: LogRow[];
    total: number;
    rangeTotal: number;
    failures: { total: number; codes: { code: string; count: number }[] };
};

/**
 * InferHub charges in USDC and lets you pay in rupiah, but publishes no exchange rate. The rate a paid QRIS
 * top-up implies is the rate the platform actually charged, so that is the one rupiah is shown at.
 */
export type Rate = { idrPerUsd: number; observedAt: string };

export type Usage = {
    range: Range;
    fetchedAt: number;
    account: Part<Account>;
    breakdown: Part<Breakdown>;
    cache: Part<Cache>;
    logs: Part<Logs>;
    rate: Part<Rate | undefined>;
};

function asRecord(value: unknown): Record<string, unknown> {
    return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

function integer(value: unknown): number {
    const parsed = typeof value === "number" ? value : Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
}

function micros(value: unknown): number {
    return Math.round(Number(value) * 1_000_000) || 0;
}

function positive(value: unknown): number | undefined {
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

function text(value: unknown): string | undefined {
    return typeof value === "string" && value.length > 0 ? value : undefined;
}

function counts(source: Record<string, unknown>): Counts {
    return {
        requests: integer(source.requests),
        promptTokens: integer(source.prompt_tokens),
        completionTokens: integer(source.completion_tokens),
        totalTokens: integer(source.total_tokens),
        spendMicros: micros(source.spend_usdc),
    };
}

function list<T>(source: unknown, map: (entry: Record<string, unknown>) => T | undefined): T[] {
    if (!Array.isArray(source)) return [];
    return source
        .map(asRecord)
        .map(map)
        .filter((row): row is T => row !== undefined);
}

function usageRow(entry: Record<string, unknown>, label: string | undefined): UsageRow | undefined {
    if (label === undefined) return undefined;
    return {
        label,
        requests: integer(entry.reqs),
        inputTokens: integer(entry.inputTokens),
        outputTokens: integer(entry.outputTokens),
        costMicros: micros(entry.costUsdc),
        savedMicros: micros(entry.savedUsdc),
    };
}

function cacheRow(entry: Record<string, unknown>): CacheRow {
    return {
        label: text(entry.label) ?? "all",
        requests: integer(entry.reqs),
        eligibleRequests: integer(entry.eligibleReqs),
        hits: integer(entry.hitReqs),
        promptTokens: integer(entry.promptTokens),
        cachedTokens: integer(entry.cachedTokens),
        eligiblePromptTokens: integer(entry.eligiblePromptTokens),
        eligibleCachedTokens: integer(entry.eligibleCachedTokens),
    };
}

function logRow(entry: Record<string, unknown>): LogRow {
    const failure = entry.failure == null ? undefined : asRecord(entry.failure);
    const code = text(failure?.code);
    return {
        at: text(entry.ts) ?? "",
        ok: entry.status === "ok",
        httpStatus: integer(entry.http_status),
        model: text(entry.model) ?? "-",
        promptTokens: integer(entry.prompt_tokens),
        completionTokens: integer(entry.completion_tokens),
        costMicros: micros(entry.cost_consumer_usdc),
        ttftMs: positive(entry.ttft_ms),
        durationMs: positive(entry.duration_ms),
        failure: code === undefined ? undefined : { code, summary: text(failure?.summary) ?? "" },
    };
}

const byCost = (a: UsageRow, b: UsageRow) => b.costMicros - a.costMicros;

export function parseAccount(payload: unknown): Account {
    const root = asRecord(payload);
    const balance = asRecord(root.balance);
    const window = asRecord(root.window);
    const session = root.session == null ? undefined : asRecord(root.session);
    const top = root.top_model == null ? undefined : asRecord(root.top_model);
    const topModel = text(top?.model);
    return {
        currency: text(root.currency) ?? "USDC",
        balanceMicros: micros(balance.amount_usdc),
        balanceUpdatedAt: text(balance.updated_at),
        window: {
            ...counts(window),
            kind: text(window.kind) ?? "day",
            tz: text(window.tz),
            since: text(window.since),
            until: text(window.until),
        },
        allTime: counts(asRecord(root.all_time)),
        session:
            session === undefined
                ? undefined
                : { ...counts(session), since: text(session.since), until: text(session.until) },
        topModel:
            topModel === undefined
                ? undefined
                : {
                      model: topModel,
                      requests: integer(top?.requests),
                      tokens: integer(top?.tokens),
                      spendMicros: micros(top?.spend_usdc),
                  },
    };
}

export function parseBreakdown(payload: unknown): Breakdown {
    const root = asRecord(payload);
    return {
        byModel: list(root.byModel, (entry) => usageRow(entry, text(entry.label) ?? text(entry.key))).sort(byCost),
        byProvider: list(root.byProvider, (entry) =>
            usageRow(entry, text(entry.providerLabel) ?? text(entry.prefix)),
        ).sort(byCost),
    };
}

export function parseCache(payload: unknown): Cache {
    const root = asRecord(payload);
    return {
        rows: list(root.rows, cacheRow).sort((a, b) => b.requests - a.requests),
        totals: root.totals == null ? undefined : cacheRow(asRecord(root.totals)),
    };
}

/** `running` is the unfiltered page, `failed` the same range filtered to failures, which carries their count. */
export function parseLogs(running: unknown, failed: unknown): Logs {
    const all = asRecord(running);
    const errors = asRecord(failed);
    const codes = new Map<string, number>();
    const failures = list(errors.rows, logRow).filter((row) => row.failure !== undefined);
    for (const row of failures) codes.set(row.failure!.code, (codes.get(row.failure!.code) ?? 0) + 1);
    return {
        rows: list(all.rows, logRow),
        total: integer(all.total),
        rangeTotal: integer(all.rangeTotal),
        failures: {
            total: integer(errors.total),
            codes: [...codes].map(([code, count]) => ({ code, count })).sort((a, b) => b.count - a.count),
        },
    };
}

/**
 * The newest paid QRIS top-up that states both sides of the charge. A paid entry missing its date or an amount
 * is skipped rather than masking an older one that has both.
 */
export function parseRate(payload: unknown): Rate | undefined {
    let latest: { idrPerUsd: number; observedAt: string } | undefined;
    for (const entry of Array.isArray(payload) ? payload : []) {
        const row = asRecord(entry);
        if (row.status !== "paid" || row.paymentMethod !== "qris") continue;
        const idr = positive(row.amountIdr);
        const usd = positive(row.amountUsdc);
        const observedAt = text(row.createdAt);
        if (idr === undefined || usd === undefined || observedAt === undefined) continue;
        if (latest !== undefined && observedAt <= latest.observedAt) continue;
        latest = { idrPerUsd: Math.round(idr / usd), observedAt };
    }
    return latest;
}

export function totalRows(rows: UsageRow[]): UsageRow {
    return rows.reduce<UsageRow>(
        (total, row) => ({
            label: "Total",
            requests: total.requests + row.requests,
            inputTokens: total.inputTokens + row.inputTokens,
            outputTokens: total.outputTokens + row.outputTokens,
            costMicros: total.costMicros + row.costMicros,
            savedMicros: total.savedMicros + row.savedMicros,
        }),
        { label: "Total", requests: 0, inputTokens: 0, outputTokens: 0, costMicros: 0, savedMicros: 0 },
    );
}

/** Cache reads as a share of the prompts that could have been cached, so uneligible turns don't dilute it. */
export function hitRate(row: CacheRow): number | undefined {
    return row.eligiblePromptTokens > 0 ? row.eligibleCachedTokens / row.eligiblePromptTokens : undefined;
}

export function requestHitRate(row: CacheRow): number | undefined {
    return row.eligibleRequests > 0 ? row.hits / row.eligibleRequests : undefined;
}

/** Matches the API's own `avgCachedTokensPerHit`: the cacheable side of the cached tokens only. */
export function averageCachedTokens(row: CacheRow): number | undefined {
    return row.hits > 0 ? Math.round(row.eligibleCachedTokens / row.hits) : undefined;
}

async function attempt<T>(load: () => Promise<T>): Promise<Part<T>> {
    try {
        return { ok: true, value: await load() };
    } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
}

type LoadOptions = { apiKey: string; range: Range; signal?: AbortSignal; send?: typeof fetch };

/** One JSON request, with the path named in the error so a failure says which endpoint went down. */
async function request(options: LoadOptions, url: string): Promise<unknown> {
    const send = options.send ?? globalThis.fetch;
    const timeout = AbortSignal.timeout(TIMEOUT_MS);
    const response = await send(url, {
        headers: { Accept: "application/json", Authorization: `Bearer ${options.apiKey}` },
        signal: options.signal ? AbortSignal.any([options.signal, timeout]) : timeout,
    });
    if (!response.ok) {
        const path = new URL(url).pathname.replace(/^\/api/, "").replace(/^\/v1/, "");
        throw new Error(`${response.status} ${response.statusText} on ${path}`);
    }
    return response.json();
}

export async function loadUsage(options: LoadOptions): Promise<Usage> {
    const get = (url: string) => request(options, url);
    const range = options.range;
    const [account, breakdown, cache, logs, rate] = await Promise.all([
        attempt(async () => parseAccount(await get(`${INFERENCE_URL}/me/usage?window=${WINDOWS[range]}`))),
        attempt(async () => parseBreakdown(await get(`${MANAGEMENT_URL}/usage/breakdown?range=${range}`))),
        attempt(async () => parseCache(await get(`${MANAGEMENT_URL}/usage/cache-stats?range=${range}`))),
        attempt(async () => {
            const [running, failed] = await Promise.all([
                get(`${MANAGEMENT_URL}/usage/logs?range=${range}&pageSize=${LOG_PAGE}`),
                get(`${MANAGEMENT_URL}/usage/logs?range=${range}&status=error&pageSize=${FAILURE_PAGE}`),
            ]);
            return parseLogs(running, failed);
        }),
        attempt(async () => parseRate(await get(`${MANAGEMENT_URL}/topups`))),
    ]);
    return { range, fetchedAt: Date.now(), account, breakdown, cache, logs, rate };
}

/**
 * How much time the window actually covers. A response carries its own boundaries, which is what makes "today"
 * honest at 09:00 instead of being treated as a full day; the nominal range length is only a fallback.
 */
export function windowElapsedMs(window: { since?: string; until?: string }, range: Range, now = Date.now()): number {
    const start = window.since === undefined ? Number.NaN : Date.parse(window.since);
    const end = window.until === undefined ? now : Date.parse(window.until);
    const elapsed = end - start;
    return Number.isFinite(elapsed) && elapsed > 0 ? elapsed : RANGE_MS[range];
}

/** Days the balance lasts at the window's burn rate. No spend or no elapsed time means no projection. */
export function runwayDays(balanceMicros: number, spendMicros: number, elapsedMs: number): number | undefined {
    if (spendMicros <= 0 || !Number.isFinite(elapsedMs) || elapsedMs <= 0) return undefined;
    return (balanceMicros / spendMicros) * (elapsedMs / 86_400_000);
}

/** What a footer fact needs: the balance it protects and the three rates that explain where the money went. */
export type StatusFacts = {
    range: Range;
    fetchedAt: number;
    balanceMicros: number;
    spendMicros: number;
    sessionMicros?: number;
    cacheHit?: number;
    failureRate?: number;
    /** Days left at this range's burn, absent when there is nothing to project from. */
    runwayDays?: number;
};

/**
 * The dashboard loads five endpoints because a screen can show what each one knows. A footer fact shows four
 * numbers, so it asks the same endpoints for one row each: the API reports its own totals beside the page, which
 * keeps this to four small responses instead of a full screen's worth.
 */
export async function loadStatus(options: LoadOptions): Promise<StatusFacts> {
    const range = options.range;
    const [account, page, failed, cache] = await Promise.all([
        request(options, `${INFERENCE_URL}/me/usage?window=${WINDOWS[range]}`).then(parseAccount),
        request(options, `${MANAGEMENT_URL}/usage/logs?range=${range}&pageSize=1`).then(asRecord),
        // A rate that needs a failure is optional: the balance is the fact that must survive a bad endpoint.
        attempt(() => request(options, `${MANAGEMENT_URL}/usage/logs?range=${range}&status=error&pageSize=1`)),
        attempt(() => request(options, `${MANAGEMENT_URL}/usage/cache-stats?range=${range}`).then(parseCache)),
    ]);
    const rangeTotal = integer(page.rangeTotal) || account.window.requests;
    const failures = failed.ok ? integer(asRecord(failed.value).total) : undefined;
    const totals = cache.ok ? cache.value.totals : undefined;
    return {
        range,
        fetchedAt: Date.now(),
        balanceMicros: account.balanceMicros,
        spendMicros: account.window.spendMicros,
        sessionMicros: account.session?.spendMicros,
        cacheHit: totals === undefined ? undefined : hitRate(totals),
        failureRate: failures === undefined || rangeTotal <= 0 ? undefined : failures / rangeTotal,
        runwayDays: runwayDays(
            account.balanceMicros,
            account.window.spendMicros,
            windowElapsedMs(account.window, range),
        ),
    };
}
