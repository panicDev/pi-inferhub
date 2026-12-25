/**
 * The account, compressed into one footer fact and published through `ctx.ui.setStatus`.
 *
 * Deliberately not a footer: pi's built-in footer and pi-statusline both read extension statuses, so one string
 * reaches either of them without owning the surface. A line the host cannot fit is the host's problem; what this
 * module guarantees is that the cheapest facts leave first and the balance never does.
 */

import type { Theme } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { formatRunway, formatUsd } from "./usage-format.ts";
import { loadStatus, RANGES, type Range, type StatusFacts } from "./usage-api.ts";

export type { StatusFacts };

export type StatusTone = "text" | "dim" | "success" | "warning" | "error";

export type StatusPart = { text: string; tone: StatusTone };

/** One fact about the account: parts share a segment because they share a slot in the line. */
export type StatusSegment = { id: string; parts: StatusPart[]; priority: number };

export type StatusConfig = {
    enabled: boolean;
    range: Range;
    intervalMs: number;
    /** Columns this line allows itself. The host's own width is unknown at publish time. */
    maxWidth: number;
    /** Warn when the balance drops to this many USD; 0 turns the warning off. */
    lowBalanceUsd: number;
    /** Warn when the selected range's spend reaches this many USD; 0 turns the warning off. */
    highSpendUsd: number;
};

export type StatusThresholds = Pick<StatusConfig, "lowBalanceUsd" | "highSpendUsd">;

const DEFAULTS: StatusConfig = {
    enabled: true,
    range: "7d",
    intervalMs: 60_000,
    maxWidth: 56,
    lowBalanceUsd: 0,
    highSpendUsd: 0,
};
export const MIN_INTERVAL_MS = 15_000;
export const MAX_INTERVAL_MS = 600_000;
export const MIN_WIDTH = 16;
export const MAX_WIDTH = 200;
const SEPARATOR = " · ";
/** A settle right after a poll must not buy the same numbers again. */
const MIN_GAP_MS = 5_000;

/** `93.2%` and `6.25%` both read at the precision that matters for their size. */
function percent(fraction: number): string {
    const value = 100 * fraction;
    return value >= 10 ? `${Math.round(value)}%` : `${value.toFixed(1)}%`;
}

function thresholdMicros(usd: number | undefined): number | undefined {
    return usd !== undefined && usd > 0 ? Math.round(usd * 1_000_000) : undefined;
}

/** A threshold of 0 is off; "low" trips at or below it, "high" at or above it. */
function breached(micros: number, usd: number | undefined, direction: "low" | "high"): boolean {
    const limit = thresholdMicros(usd);
    if (limit === undefined) return false;
    return direction === "low" ? micros <= limit : micros >= limit;
}

export type BudgetAlert = { text: string; level: "warning" | "error" };

/**
 * Crossings of the configured thresholds since the previous poll. A breach notifies once; the state re-arms when
 * the number comes back inside the threshold, so a low balance does not repeat itself every tick.
 */
export function budgetAlerts(
    facts: StatusFacts,
    thresholds: Partial<StatusThresholds>,
    state: { lowBalance: boolean; highSpend: boolean },
): BudgetAlert[] {
    const alerts: BudgetAlert[] = [];
    const low = breached(facts.balanceMicros, thresholds.lowBalanceUsd, "low");
    const high = breached(facts.spendMicros, thresholds.highSpendUsd, "high");
    if (low && !state.lowBalance) {
        alerts.push({
            text: `InferHub balance ${formatUsd(facts.balanceMicros)} is at or below ${formatUsd(thresholdMicros(thresholds.lowBalanceUsd)!)}`,
            level: "error",
        });
    }
    if (high && !state.highSpend) {
        alerts.push({
            text: `InferHub ${facts.range} spend ${formatUsd(facts.spendMicros)} reached ${formatUsd(thresholdMicros(thresholds.highSpendUsd)!)}`,
            level: "warning",
        });
    }
    state.lowBalance = low;
    state.highSpend = high;
    return alerts;
}

/**
 * Balance goes amber at twice the low threshold and red at the threshold itself, so there is a warning before the
 * alarm; a threshold of 0 turns both off.
 */
function balanceTone(micros: number, lowBalanceUsd: number | undefined): StatusTone {
    const limit = thresholdMicros(lowBalanceUsd);
    if (limit === undefined) return "text";
    if (micros <= limit) return "error";
    return micros <= limit * 2 ? "warning" : "text";
}

export function statusSegments(facts: StatusFacts, thresholds: Partial<StatusThresholds> = {}): StatusSegment[] {
    const balance = balanceTone(facts.balanceMicros, thresholds.lowBalanceUsd);
    const spendTone: StatusTone = breached(facts.spendMicros, thresholds.highSpendUsd, "high") ? "error" : "text";
    const segments: StatusSegment[] = [
        {
            id: "balance",
            priority: 100,
            parts: [{ text: formatUsd(facts.balanceMicros), tone: balance }],
        },
        {
            id: "spend",
            priority: 80,
            parts: [
                { text: `${facts.range} `, tone: "dim" },
                { text: formatUsd(facts.spendMicros), tone: spendTone },
            ],
        },
    ];
    if (facts.runwayDays !== undefined) {
        const tone: StatusTone = facts.runwayDays < 3 ? "error" : facts.runwayDays < 7 ? "warning" : "text";
        segments.push({
            id: "runway",
            priority: 45,
            parts: [
                { text: formatRunway(facts.runwayDays), tone },
                { text: " left", tone: "dim" },
            ],
        });
    }
    if (facts.cacheHit !== undefined) {
        const tone: StatusTone = facts.cacheHit >= 0.9 ? "success" : facts.cacheHit >= 0.75 ? "warning" : "error";
        segments.push({
            id: "cache",
            priority: 60,
            parts: [
                { text: "CH ", tone: "dim" },
                { text: percent(facts.cacheHit), tone },
            ],
        });
    }
    if (facts.failureRate !== undefined) {
        const tone: StatusTone = facts.failureRate <= 0.05 ? "success" : facts.failureRate <= 0.1 ? "warning" : "error";
        segments.push({
            id: "failures",
            priority: 50,
            parts: [
                { text: percent(facts.failureRate), tone },
                { text: " fail", tone: "dim" },
            ],
        });
    }
    if (facts.sessionMicros !== undefined && facts.sessionMicros > 0) {
        segments.push({
            id: "session",
            priority: 40,
            parts: [
                { text: "ses ", tone: "dim" },
                { text: formatUsd(facts.sessionMicros), tone: "text" },
            ],
        });
    }
    return segments;
}

function paint(segment: StatusSegment, theme: Theme): string {
    return segment.parts.map((part) => theme.fg(part.tone, part.text)).join("");
}

function visible(segments: StatusSegment[]): number {
    const body = segments.reduce((sum, segment) => sum + visibleWidth(segment.parts.map((p) => p.text).join("")), 0);
    return body + Math.max(0, segments.length - 1) * visibleWidth(SEPARATOR);
}

/** Joins the segments that fit `maxWidth`, dropping the least important fact first. */
export function renderStatusLine(segments: StatusSegment[], options: { theme: Theme; maxWidth: number }): string {
    const kept = [...segments];
    while (kept.length > 1 && visible(kept) > options.maxWidth) {
        const lowest = kept.reduce((min, segment) => (segment.priority < min.priority ? segment : min), kept[0]!);
        kept.splice(kept.indexOf(lowest), 1);
    }
    const line = kept.map((segment) => paint(segment, options.theme)).join(options.theme.fg("dim", SEPARATOR));
    return visibleWidth(line) > options.maxWidth ? truncateToWidth(line, options.maxWidth, "…") : line;
}

/** The same facts without color, for `/inferhub status`: a notification is not a styled surface. */
export function plainStatusLine(segments: StatusSegment[]): string {
    return segments.map((segment) => segment.parts.map((part) => part.text).join("")).join(SEPARATOR);
}

function record(value: unknown): Record<string, unknown> {
    return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

function clamp(value: unknown, fallback: number, min: number, max: number): number {
    if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
    return Math.min(max, Math.max(min, Math.round(value)));
}

/** A USD threshold: any finite non-negative number, kept as written so cents survive. */
function amount(value: unknown, fallback: number): number {
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return fallback;
    return value;
}

/**
 * `inferhub.statusline` in pi's settings. Unknown keys and wrong types fall back to the defaults rather than
 * failing the extension, and a settings read that throws is not worth a crash either.
 */
export function readStatusConfig(settings: unknown): StatusConfig {
    const raw = record(record(record(settings).inferhub).statusline);
    const range = RANGES.find((candidate) => candidate === raw.range) ?? DEFAULTS.range;
    return {
        enabled: typeof raw.enabled === "boolean" ? raw.enabled : DEFAULTS.enabled,
        range,
        intervalMs: clamp(raw.intervalMs, DEFAULTS.intervalMs, MIN_INTERVAL_MS, MAX_INTERVAL_MS),
        maxWidth: clamp(raw.maxWidth, DEFAULTS.maxWidth, MIN_WIDTH, MAX_WIDTH),
        lowBalanceUsd: amount(raw.lowBalanceUsd, DEFAULTS.lowBalanceUsd),
        highSpendUsd: amount(raw.highSpendUsd, DEFAULTS.highSpendUsd),
    };
}

export type StatusRunner = {
    /**
     * Poll now. A poll already in flight wins, so a burst of settles costs one request set, and a poll younger
     * than `MIN_GAP_MS` is skipped unless forced, which keeps `/inferhub status` the one way to spend a request.
     */
    refresh(force?: boolean): Promise<void>;
    /** The line as last published, with color. Undefined until the first successful poll. */
    current(): string | undefined;
    /** The same line without color, or why there is none yet. */
    report(): string;
    stop(): void;
};

export type StatusSource = {
    apiKey: string;
    config: StatusConfig;
    theme: Theme;
    /** `ctx.ui.setStatus`; passing undefined clears the fact. */
    setStatus(text: string | undefined): void;
    /** A threshold crossing is worth one notification; without this the footer only changes color. */
    notify?(text: string, level: "warning" | "error"): void;
    /** Injected for tests; the real poller uses the global fetch. */
    send?: typeof fetch;
};

/**
 * Polls the account on an interval and republishes only when the line changed. Rendering in the host is
 * synchronous and frequent, so nothing here may run on the render path; a poll is always background work.
 */
export function startStatusLine(source: StatusSource): StatusRunner {
    let stopped = false;
    let line: string | undefined;
    let lastPoll = 0;
    let note = "the first poll has not answered yet";
    let pending: Promise<void> | undefined;
    const alerts = { lowBalance: false, highSpend: false };

    async function poll(): Promise<void> {
        try {
            const facts = await loadStatus({ apiKey: source.apiKey, range: source.config.range, send: source.send });
            if (stopped) return;
            for (const alert of budgetAlerts(facts, source.config, alerts)) source.notify?.(alert.text, alert.level);
            const segments = statusSegments(facts, source.config);
            const next = renderStatusLine(segments, {
                theme: source.theme,
                maxWidth: source.config.maxWidth,
            });
            note = `${plainStatusLine(segments)} (fetched ${Math.round((Date.now() - facts.fetchedAt) / 1000)}s ago)`;
            if (next === line) return;
            line = next;
            source.setStatus(next);
        } catch (error) {
            // The next tick retries. A footer fact is never worth interrupting the session over.
            note = `the last poll failed: ${error instanceof Error ? error.message : String(error)}`;
        }
    }

    /**
     * A caller that arrives mid-poll joins it instead of returning empty-handed: `/inferhub status` then answers
     * with the numbers the tick already asked for, and pays nothing for the answer.
     */
    function refresh(force = false): Promise<void> {
        if (stopped) return Promise.resolve();
        if (pending) return pending;
        if (!force && Date.now() - lastPoll < MIN_GAP_MS) return Promise.resolve();
        lastPoll = Date.now();
        pending = poll().finally(() => {
            pending = undefined;
        });
        return pending;
    }

    // No poll here: the caller polls when the session starts, so a runner built for a test never fetches on its own.
    const timer = setInterval(() => void refresh(), source.config.intervalMs);
    timer.unref?.();

    return {
        refresh,
        current: () => line,
        report: () => note,
        stop() {
            stopped = true;
            clearInterval(timer);
            source.setStatus(undefined);
        },
    };
}
