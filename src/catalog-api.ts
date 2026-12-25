/**
 * Live catalog fetcher and view-model helpers for the `/inferhub` Catalog tab.
 *
 * Uses the same `/v1/models` and `/api/combos` endpoints as provider refresh, keeping combos best-effort so a
 * management API hiccup never hides the model catalog.
 */

import { fetchModelList } from "./catalog.ts";
import { INFERENCE_URL, MANAGEMENT_URL } from "./endpoints.ts";

export type CatalogEntry = {
    id?: unknown;
    owned_by?: unknown;
    modality?: unknown;
    output_modality?: unknown;
    input_token_limit?: unknown;
    max_output_tokens?: unknown;
    reasoning_levels?: unknown;
    upstream_label?: unknown;
    pricing?: {
        min_ask_in?: unknown;
        min_ask_out?: unknown;
        official_in?: unknown;
        official_out?: unknown;
    };
};

export type ComboEntry = {
    slug?: unknown;
    name?: unknown;
    members?: { kind?: unknown; model?: unknown; alias?: unknown }[];
};

export const CATALOG_SORTS = ["cheapest", "discount", "context", "name"] as const;
export type CatalogSort = (typeof CATALOG_SORTS)[number];

export const CATALOG_FILTERS = ["all", "discounted", "reasoning", "combos"] as const;
export type CatalogFilter = (typeof CATALOG_FILTERS)[number];

export const CATALOG_SORT_LABELS: Record<CatalogSort, string> = {
    cheapest: "Cheapest (in+out)",
    discount: "Discount%",
    context: "Context",
    name: "Name",
};

export const CATALOG_FILTER_LABELS: Record<CatalogFilter, string> = {
    all: "All",
    discounted: "Discounted",
    reasoning: "Reasoning",
    combos: "Combos",
};

export type CatalogRow = {
    id: string;
    isCombo: boolean;
    /** USD per 1M input tokens when advertised. */
    askIn?: number;
    /** USD per 1M output tokens when advertised. */
    askOut?: number;
    /** Percentage discount vs official price (0..100) when ask < official. */
    discountPct?: number;
    contextWindow?: number;
    reasoningLevels: string[];
    by: string;
};

export type CatalogData = {
    rows: CatalogRow[];
    modelsCount: number;
    combosCount: number;
};

function finiteNonNegative(value: unknown): number | undefined {
    return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function finitePositive(value: unknown): number | undefined {
    return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

function smallest(sources: CatalogEntry[], value: (entry: CatalogEntry) => unknown): number | undefined {
    const numbers = sources
        .map(value)
        .filter((entry): entry is number => typeof entry === "number" && Number.isFinite(entry) && entry >= 0);
    return numbers.length > 0 ? Math.min(...numbers) : undefined;
}

function commonLevels(sources: CatalogEntry[]): string[] {
    const [first = [], ...rest] = sources.map((entry): string[] =>
        Array.isArray(entry.reasoning_levels)
            ? entry.reasoning_levels.filter((level): level is string => typeof level === "string" && level.length > 0)
            : [],
    );
    return first.filter((level) => rest.every((levels) => levels.includes(level)));
}

function normalizeName(id: string): string {
    return (id.split("/").pop() ?? id).toLowerCase().replace(/[^a-z0-9]/g, "");
}

function groupByName(entries: CatalogEntry[]): Map<string, CatalogEntry[]> {
    const byName = new Map<string, CatalogEntry[]>();
    for (const entry of entries) {
        if (typeof entry.id !== "string" || entry.owned_by === "alias") continue;
        const key = normalizeName(entry.id);
        const list = byName.get(key);
        if (list) list.push(entry);
        else byName.set(key, [entry]);
    }
    return byName;
}

function sourcesFor(entry: CatalogEntry, byName: Map<string, CatalogEntry[]>): CatalogEntry[] {
    const group =
        entry.owned_by === "alias" && typeof entry.id === "string" ? byName.get(normalizeName(entry.id)) : undefined;
    return group?.length ? group : [entry];
}

function computeDiscountPct(
    askIn: number | undefined,
    askOut: number | undefined,
    officialIn: number | undefined,
    officialOut: number | undefined,
): number | undefined {
    const hasBothOfficial = officialIn !== undefined && officialOut !== undefined;
    const hasBothAsk = askIn !== undefined && askOut !== undefined;
    if (hasBothOfficial && hasBothAsk) {
        const officialSum = officialIn + officialOut;
        const askSum = askIn + askOut;
        if (officialSum <= 0 || askSum >= officialSum) return undefined;
        return ((officialSum - askSum) / officialSum) * 100;
    }
    if (officialIn !== undefined && askIn !== undefined && officialIn > 0 && askIn < officialIn) {
        return ((officialIn - askIn) / officialIn) * 100;
    }
    if (officialOut !== undefined && askOut !== undefined && officialOut > 0 && askOut < officialOut) {
        return ((officialOut - askOut) / officialOut) * 100;
    }
    return undefined;
}

function toCatalogRow(id: string, sources: CatalogEntry[], isCombo: boolean, by: string): CatalogRow {
    const askIn = smallest(sources, (source) =>
        finitePositive(source.pricing?.min_ask_in ?? source.pricing?.official_in),
    );
    const askOut = smallest(sources, (source) =>
        finitePositive(source.pricing?.min_ask_out ?? source.pricing?.official_out),
    );
    const officialIn = smallest(sources, (source) => finiteNonNegative(source.pricing?.official_in));
    const officialOut = smallest(sources, (source) => finiteNonNegative(source.pricing?.official_out));
    const contextWindow = smallest(sources, (source) => finitePositive(source.input_token_limit));

    return {
        id,
        isCombo,
        askIn,
        askOut,
        discountPct: computeDiscountPct(askIn, askOut, officialIn, officialOut),
        contextWindow,
        reasoningLevels: commonLevels(sources),
        by,
    };
}

/** Converts raw `/v1/models` and `/api/combos` payloads into display rows for the Catalog tab. */
export function buildCatalogRows(entries: CatalogEntry[], combos: ComboEntry[]): CatalogData {
    const byName = groupByName(entries);
    const byId = new Map(
        entries.flatMap((entry) => (typeof entry.id === "string" && entry.id ? [[entry.id, entry] as const] : [])),
    );

    const models: CatalogRow[] = [];
    for (const entry of entries) {
        if (typeof entry.id !== "string" || !entry.id || entry.output_modality === "image") continue;
        const sources = sourcesFor(entry, byName);
        const owner = typeof entry.owned_by === "string" && entry.owned_by ? entry.owned_by : "-";
        models.push(toCatalogRow(entry.id, sources, false, owner));
    }

    const comboRows: CatalogRow[] = [];
    for (const combo of combos) {
        if (typeof combo.slug !== "string" || !combo.slug) continue;
        const rawMembers = Array.isArray(combo.members) ? combo.members : [];
        const members = rawMembers.flatMap((member) => {
            const id = member.kind === "alias" ? member.alias : member.model;
            const entry = typeof id === "string" ? byId.get(id) : undefined;
            return entry ? sourcesFor(entry, byName) : [];
        });
        if (members.length === 0) continue;
        comboRows.push(toCatalogRow(`combo/${combo.slug}`, members, true, `combo (${rawMembers.length})`));
    }

    return {
        rows: [...models, ...comboRows],
        modelsCount: models.length,
        combosCount: comboRows.length,
    };
}

function isPriced(row: CatalogRow): boolean {
    return row.askIn !== undefined || row.askOut !== undefined;
}

function priceSum(row: CatalogRow): number {
    if (!isPriced(row)) return Number.POSITIVE_INFINITY;
    return (row.askIn ?? 0) + (row.askOut ?? 0);
}

/** Filters and sorts catalog rows. Unpriced rows always sink to the bottom for price-based sorts. */
export function filterAndSortCatalog(rows: CatalogRow[], filter: CatalogFilter, sort: CatalogSort): CatalogRow[] {
    const filtered = rows.filter((row) => {
        if (filter === "discounted") return row.discountPct !== undefined && row.discountPct > 0;
        if (filter === "reasoning") return row.reasoningLevels.length > 0;
        if (filter === "combos") return row.isCombo;
        return true;
    });

    return [...filtered].sort((a, b) => {
        if (sort === "name") return a.id.localeCompare(b.id);
        if (sort === "context") {
            const diff = (b.contextWindow ?? -1) - (a.contextWindow ?? -1);
            return diff !== 0 ? diff : a.id.localeCompare(b.id);
        }
        if (sort === "discount") {
            const aPriced = isPriced(a);
            const bPriced = isPriced(b);
            if (aPriced !== bPriced) return aPriced ? -1 : 1;
            const diff = (b.discountPct ?? -1) - (a.discountPct ?? -1);
            if (diff !== 0) return diff;
            const sumDiff = priceSum(a) - priceSum(b);
            return sumDiff !== 0 ? sumDiff : a.id.localeCompare(b.id);
        }
        // "cheapest": 1:1 sum of askIn + askOut; unpriced rows always last.
        const diff = priceSum(a) - priceSum(b);
        return diff !== 0 ? diff : a.id.localeCompare(b.id);
    });
}

const THINK_SHORT: Record<string, string> = {
    minimal: "Min",
    low: "L",
    medium: "M",
    high: "H",
    xhigh: "XH",
    max: "Max",
};

/** Short compact label for advertised reasoning levels, e.g. `["low","medium","high"]` → `"L/M/H"`. */
export function formatThinkLevels(levels: string[]): string {
    if (levels.length === 0) return "-";
    return levels.map((level) => THINK_SHORT[level.toLowerCase()] ?? level).join("/");
}

/** Formats a USD-per-1M-tokens price in dollars or rupiah. */
export function formatCatalogPrice(usd: number | undefined, idrPerUsd: number | undefined, useIdr: boolean): string {
    if (usd === undefined) return "-";
    if (useIdr && idrPerUsd !== undefined) {
        const value = Math.round(usd * idrPerUsd);
        return `Rp${value.toLocaleString("id-ID")}`;
    }
    if (usd === 0) return "$0.00";
    if (usd < 0.01) return `$${usd.toFixed(4)}`;
    return `$${usd.toFixed(2)}`;
}

async function fetchCombos(apiKey: string, signal: AbortSignal): Promise<ComboEntry[]> {
    const response = await fetch(`${MANAGEMENT_URL}/combos`, {
        headers: { Accept: "application/json", Authorization: `Bearer ${apiKey}` },
        signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
    });
    if (!response.ok) return [];
    const payload: unknown = await response.json();
    return Array.isArray(payload) ? payload : [];
}

/** Fetches the live catalog and (best-effort) combos using the caller's API key and abort signal. */
export async function loadCatalog(options: { apiKey: string; signal: AbortSignal }): Promise<CatalogData> {
    const [entries, combos] = await Promise.all([
        fetchModelList<CatalogEntry>(`${INFERENCE_URL}/models`, "InferHub model catalog", options),
        fetchCombos(options.apiKey, options.signal).catch(() => []),
    ]);
    return buildCatalogRows(entries, combos);
}
