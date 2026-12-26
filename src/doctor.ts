/**
 * `/inferhub doctor`: checks the pieces the dashboard and the footer depend on — the API key, the stored catalog,
 * the statusline settings, and whether every endpoint answers. It is explicit, so it may spend one request per
 * endpoint; nothing here runs on its own.
 */

import { readFileSync } from "node:fs";
import { INFERENCE_URL, MANAGEMENT_URL } from "./endpoints.ts";
import {
    MAX_INTERVAL_MS,
    MAX_WIDTH,
    MIN_INTERVAL_MS,
    MIN_WIDTH,
    readStatusConfig,
    type StatusConfig,
} from "./status-line.ts";
import { RANGES, type Range } from "./usage-api.ts";

const PROBE_TIMEOUT_MS = 10_000;
const NAME_WIDTH = 10;
const LABEL_WIDTH = 24;

export type DoctorCheck = { name: string; ok: boolean; detail: string };

export type DoctorEndpoint = { label: string; ok: boolean; status?: number; ms: number; error?: string };

export type DoctorReport = { ok: boolean; checks: DoctorCheck[]; endpoints: DoctorEndpoint[]; lines: string[] };

export type DoctorOptions = {
    apiKey: string | undefined;
    settings: unknown;
    /** `models-store.json` inside pi's agent dir. */
    storePath: string;
    /** Injected for tests; the real command uses the global fetch. */
    send?: typeof fetch;
    now?: number;
};

type Probe = { label: string; url: (range: Range) => string };

/** One request per endpoint the dashboard reads, plus the two the provider reads. */
const PROBES: Probe[] = [
    { label: "/v1/models", url: () => `${INFERENCE_URL}/models` },
    {
        label: "/v1/me/usage",
        url: (range) => `${INFERENCE_URL}/me/usage?window=${range === "today" ? "day" : range}`,
    },
    { label: "/api/usage/breakdown", url: (range) => `${MANAGEMENT_URL}/usage/breakdown?range=${range}` },
    { label: "/api/usage/cache-stats", url: (range) => `${MANAGEMENT_URL}/usage/cache-stats?range=${range}` },
    { label: "/api/usage/logs", url: (range) => `${MANAGEMENT_URL}/usage/logs?range=${range}&pageSize=1` },
    { label: "/api/topups", url: () => `${MANAGEMENT_URL}/topups` },
    { label: "/api/combos", url: () => `${MANAGEMENT_URL}/combos` },
];

const STATUS_KEYS = ["enabled", "range", "intervalMs", "maxWidth", "lowBalanceUsd", "highSpendUsd", "currency"];

function record(value: unknown): Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : {};
}

function message(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/** `just now`, `4m ago`, `2h ago`, `3d ago`: enough to tell a fresh catalog from a stale one. */
function age(ms: number): string {
    const minutes = Math.round(Math.max(0, ms) / 60_000);
    if (minutes < 1) return "just now";
    if (minutes < 60) return `${minutes}m ago`;
    const hours = Math.round(minutes / 60);
    if (hours < 48) return `${hours}h ago`;
    return `${Math.round(hours / 24)}d ago`;
}

function catalogCheck(storePath: string, now: number): { ok: boolean; detail: string } {
    let text: string;
    try {
        text = readFileSync(storePath, "utf8");
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
            return { ok: true, detail: "no stored catalog yet; the next interactive session refreshes it" };
        }
        return { ok: false, detail: `cannot read ${storePath}: ${message(error)}` };
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(text);
    } catch {
        return { ok: false, detail: `${storePath} is not valid JSON` };
    }
    const entry = record(record(parsed).inferhub);
    if (Object.keys(entry).length === 0) {
        return { ok: true, detail: "no inferhub entry yet; the next interactive session refreshes it" };
    }
    const models = Array.isArray(entry.models) ? entry.models : [];
    if (models.length === 0) return { ok: false, detail: `0 models stored in ${storePath}` };
    const checked = typeof entry.checkedAt === "number" ? ` · checked ${age(now - entry.checkedAt)}` : "";
    return { ok: true, detail: `${models.length} models${checked}` };
}

function within(value: unknown, min: number, max: number): boolean {
    return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;
}

/** What `readStatusConfig` had to ignore or clamp, in the user's own words, so a typo is visible. */
export function settingsNotes(settings: unknown): string[] {
    const inferhub = record(record(settings).inferhub);
    if (!("statusline" in inferhub)) return [];
    const value = inferhub.statusline;
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
        return ["inferhub.statusline is not an object, so the defaults are in use"];
    }
    const raw = value as Record<string, unknown>;
    const config = readStatusConfig(settings);
    const notes: string[] = [];
    for (const key of Object.keys(raw)) {
        if (!STATUS_KEYS.includes(key)) notes.push(`unknown key ignored: ${key}`);
    }
    if ("enabled" in raw && typeof raw.enabled !== "boolean") {
        notes.push(`enabled is not a boolean; using ${config.enabled}`);
    }
    if ("range" in raw && !RANGES.includes(raw.range as Range)) {
        notes.push(`range ${JSON.stringify(raw.range)} is not one of ${RANGES.join("|")}; using ${config.range}`);
    }
    if ("intervalMs" in raw && !within(raw.intervalMs, MIN_INTERVAL_MS, MAX_INTERVAL_MS)) {
        notes.push(
            `intervalMs ${JSON.stringify(raw.intervalMs)} is outside ${MIN_INTERVAL_MS}…${MAX_INTERVAL_MS}; using ${config.intervalMs}`,
        );
    }
    if ("maxWidth" in raw && !within(raw.maxWidth, MIN_WIDTH, MAX_WIDTH)) {
        notes.push(
            `maxWidth ${JSON.stringify(raw.maxWidth)} is outside ${MIN_WIDTH}…${MAX_WIDTH}; using ${config.maxWidth}`,
        );
    }
    for (const key of ["lowBalanceUsd", "highSpendUsd"] as const) {
        const value = raw[key];
        if (key in raw && (typeof value !== "number" || !Number.isFinite(value) || value < 0)) {
            notes.push(`${key} is not a non-negative number; using ${config[key]}`);
        }
    }
    if ("currency" in raw && raw.currency !== "usd" && raw.currency !== "idr") {
        notes.push(`currency ${JSON.stringify(raw.currency)} is not usd or idr; using ${config.currency}`);
    }
    return notes;
}

function settingsLine(config: StatusConfig): string {
    return [
        `statusline ${config.enabled ? "on" : "off"}`,
        `range ${config.range}`,
        `every ${config.intervalMs}ms`,
        `maxWidth ${config.maxWidth}`,
        `lowBalanceUsd ${config.lowBalanceUsd}`,
        `highSpendUsd ${config.highSpendUsd}`,
    ].join(" · ");
}

async function probe(probe: Probe, range: Range, apiKey: string, send: typeof fetch): Promise<DoctorEndpoint> {
    const started = Date.now();
    try {
        const response = await send(probe.url(range), {
            headers: { Accept: "application/json", Authorization: `Bearer ${apiKey}` },
            signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
        });
        // The body is drained so the connection can be reused; the status code is all this check needs.
        await response.arrayBuffer().catch(() => undefined);
        const ms = Date.now() - started;
        return response.ok
            ? { label: probe.label, ok: true, status: response.status, ms }
            : { label: probe.label, ok: false, status: response.status, ms, error: `HTTP ${response.status}` };
    } catch (error) {
        return { label: probe.label, ok: false, ms: Date.now() - started, error: message(error) };
    }
}

function formatLines(checks: DoctorCheck[], endpoints: DoctorEndpoint[], hasKey: boolean): string[] {
    const lines = ["InferHub doctor"];
    for (const check of checks) {
        lines.push(`${check.ok ? "✓" : "✗"} ${check.name.padEnd(NAME_WIDTH)} ${check.detail}`);
    }
    if (!hasKey) {
        lines.push(`Endpoints  skipped — no API key`);
        return lines;
    }
    const answered = endpoints.filter((endpoint) => endpoint.ok).length;
    lines.push(`Endpoints  ${answered}/${endpoints.length} answered`);
    for (const endpoint of endpoints) {
        const status = endpoint.status === undefined ? "---" : String(endpoint.status);
        const detail = endpoint.ok ? "" : `  ${endpoint.error ?? "failed"}`;
        lines.push(
            `  ${endpoint.ok ? "✓" : "✗"} ${endpoint.label.padEnd(LABEL_WIDTH)} ${status.padStart(3)} ${String(endpoint.ms).padStart(5)}ms${detail}`,
        );
    }
    return lines;
}

/** Runs every check. A failing endpoint fails the report but never hides the rest. */
export async function runDoctor(options: DoctorOptions): Promise<DoctorReport> {
    const config = readStatusConfig(options.settings);
    const notes = settingsNotes(options.settings);
    const checks: DoctorCheck[] = [
        options.apiKey
            ? { name: "API key", ok: true, detail: "present" }
            : { name: "API key", ok: false, detail: "missing — run /login inferhub first" },
        { name: "Catalog", ...catalogCheck(options.storePath, options.now ?? Date.now()) },
        {
            name: "Settings",
            ok: notes.length === 0,
            detail: [settingsLine(config), ...notes].join("\n  "),
        },
    ];
    const endpoints = options.apiKey
        ? await Promise.all(PROBES.map((entry) => probe(entry, config.range, options.apiKey!, options.send ?? fetch)))
        : [];
    const ok = checks.every((check) => check.ok) && endpoints.every((endpoint) => endpoint.ok);
    return { ok, checks, endpoints, lines: formatLines(checks, endpoints, options.apiKey !== undefined) };
}
