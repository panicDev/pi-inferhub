/** The `/inferhub` dashboard: one title bar, six views, a shared range, and money in dollars or rupiah. */

import type { KeybindingsManager, Theme } from "@earendil-works/pi-coding-agent";
import { matchesKey, truncateToWidth, visibleWidth, type TUI, type TuiMouseEvent } from "@earendil-works/pi-tui";
import {
    CATALOG_FILTER_LABELS,
    CATALOG_FILTERS,
    CATALOG_SORT_LABELS,
    CATALOG_SORTS,
    filterAndSortCatalog,
    formatCatalogPrice,
    formatThinkLevels,
    loadCatalog,
    type CatalogData,
    type CatalogFilter,
    type CatalogRow,
    type CatalogSort,
} from "./catalog-api.ts";
import {
    averageCachedTokens,
    hitRate,
    loadUsage,
    RANGES,
    requestHitRate,
    runwayDays,
    totalRows,
    windowElapsedMs,
    type CacheRow,
    type LogRow,
    type Logs,
    type Part,
    type Range,
    type Usage,
    type UsageRow,
} from "./usage-api.ts";
import {
    badPct,
    clock,
    clip,
    day,
    fitLabel,
    formatCount,
    formatIdr,
    formatMillis,
    formatRunway,
    formatTokens,
    formatUsd,
    goodPct,
    padWidth,
    shareBar,
} from "./usage-format.ts";

const TABS = ["Summary", "Models", "Providers", "Cache", "Logs", "Catalog"] as const;
type Tab = (typeof TABS)[number];

/** The account holds USDC; rupiah is the same money at the rate the platform last charged. */
type Money = { currency: "usd" | "idr"; idrPerUsd?: number };

/** One table column: how wide it is, when to drop it on a narrow terminal, and how to fill it. */
type Column<T> = {
    label: string;
    width: number;
    drop?: number;
    cell: (row: T, total: T, theme: Theme) => string;
};

const MIN_NAME_WIDTH = 12;
const LABEL_WIDTH = 10;

function money(micros: number, shown: Money): string {
    if (shown.currency === "idr" && shown.idrPerUsd !== undefined) return formatIdr(micros, shown.idrPerUsd);
    return formatUsd(micros);
}

/** The cost column grows by the two digits a rupiah needs before its thousand separators start. */
function moneyWidth(shown: Money): number {
    return shown.currency === "idr" && shown.idrPerUsd !== undefined ? 13 : 10;
}

function spendColumns(shown: Money): Column<UsageRow>[] {
    const width = moneyWidth(shown);
    return [
        { label: "Cost", width, cell: (row) => money(row.costMicros, shown) },
        { label: "Saved", width, drop: 1, cell: (row) => money(row.savedMicros, shown) },
        {
            label: "Share",
            width: 13,
            drop: 2,
            cell: (row, total, theme) => shareBar(row.costMicros, total.costMicros, theme),
        },
        { label: "Reqs", width: 7, drop: 4, cell: (row) => formatCount(row.requests) },
        { label: "In", width: 7, drop: 5, cell: (row) => formatTokens(row.inputTokens) },
        { label: "Out", width: 7, drop: 6, cell: (row) => formatTokens(row.outputTokens) },
    ];
}

const CACHE_COLUMNS: Column<CacheRow>[] = [
    { label: "Reqs", width: 7, cell: (row) => formatCount(row.requests) },
    { label: "Hit%", width: 6, drop: 1, cell: (row, _total, theme) => goodPct(hitRate(row), theme) },
    { label: "Req%", width: 6, drop: 2, cell: (row, _total, theme) => goodPct(requestHitRate(row), theme, 0.97, 0.9) },
    { label: "Cached", width: 8, drop: 3, cell: (row) => formatTokens(row.cachedTokens) },
    {
        label: "Avg/hit",
        width: 8,
        drop: 4,
        cell: (row) => {
            const average = averageCachedTokens(row);
            return average === undefined ? "-" : formatTokens(average);
        },
    },
];

function logColumns(shown: Money): Column<LogRow>[] {
    return [
        { label: "Cost", width: moneyWidth(shown), cell: (row) => money(row.costMicros, shown) },
        {
            label: "Status",
            width: 6,
            drop: 1,
            cell: (row, _total, theme) =>
                row.ok ? theme.fg("success", "ok") : theme.fg("error", String(row.httpStatus)),
        },
        { label: "In", width: 6, drop: 2, cell: (row) => formatTokens(row.promptTokens) },
        { label: "Out", width: 6, drop: 3, cell: (row) => formatTokens(row.completionTokens) },
        { label: "TTFT", width: 6, drop: 4, cell: (row) => formatMillis(row.ttftMs) },
        { label: "Time", width: 5, drop: 5, cell: (row) => clock(row.at) },
    ];
}

function catalogColumns(shown: Money): Column<CatalogRow>[] {
    const useIdr = shown.currency === "idr" && shown.idrPerUsd !== undefined;
    const priceWidth = useIdr ? 12 : 7;
    return [
        { label: "In", width: priceWidth, cell: (row) => formatCatalogPrice(row.askIn, shown.idrPerUsd, useIdr) },
        { label: "Out", width: priceWidth, cell: (row) => formatCatalogPrice(row.askOut, shown.idrPerUsd, useIdr) },
        {
            label: "Off%",
            width: 5,
            drop: 4,
            cell: (row, _total, theme) =>
                row.discountPct !== undefined && row.discountPct > 0
                    ? theme.fg("success", `-${Math.round(row.discountPct)}%`)
                    : theme.fg("dim", "-"),
        },
        {
            label: "Ctx",
            width: 5,
            drop: 3,
            cell: (row, _total, theme) =>
                row.contextWindow !== undefined ? formatTokens(row.contextWindow) : theme.fg("dim", "-"),
        },
        {
            label: "Think",
            width: 8,
            drop: 2,
            cell: (row, _total, theme) =>
                row.reasoningLevels.length > 0 ? formatThinkLevels(row.reasoningLevels) : theme.fg("dim", "-"),
        },
        { label: "By", width: 11, drop: 1, cell: (row) => row.by },
    ];
}

type Frame = { tab: number; range: number; top: number; viewHeight: number; rows: number; idr: boolean };

/** Drop the least useful counters first, so the names keep a readable column. */
function layout<T>(width: number, all: Column<T>[]): { nameWidth: number; columns: Column<T>[] } {
    const used = (columns: Column<T>[]) => columns.reduce((sum, column) => sum + column.width + 1, 0);
    let columns = all;
    for (const column of all.filter((entry) => entry.drop !== undefined).sort((a, b) => a.drop! - b.drop!)) {
        if (width - used(columns) >= MIN_NAME_WIDTH) break;
        columns = columns.filter((entry) => entry !== column);
    }
    return { nameWidth: Math.max(4, width - used(columns)), columns };
}

function table<T>(options: {
    width: number;
    theme: Theme;
    title: string;
    rows: T[];
    columns: Column<T>[];
    total: T;
    name: (row: T) => string;
    totals?: string;
}): string[] {
    const { width, theme, rows, total } = options;
    const { nameWidth, columns } = layout(width, options.columns);
    const line = (name: string, row: T) =>
        [
            padWidth(fitLabel(name, nameWidth), nameWidth),
            ...columns.map((column) => padWidth(fitLabel(column.cell(row, total, theme), column.width), column.width)),
        ]
            .join(" ")
            .trimEnd();
    const header = [
        padWidth(fitLabel(options.title, nameWidth), nameWidth),
        ...columns.map((column) => padWidth(column.label, column.width)),
    ]
        .join(" ")
        .trimEnd();
    const narrowest = nameWidth + columns.reduce((sum, column) => sum + column.width + 1, 0);
    const lines = [
        theme.fg("muted", truncateToWidth(header, narrowest, "…")),
        ...rows.map((row) => truncateToWidth(line(options.name(row), row), width)),
    ];
    if (options.totals !== undefined) lines.push(theme.bold(truncateToWidth(line(options.totals, total), width)));
    return lines;
}

function failure(part: Part<unknown>, theme: Theme): string {
    return part.ok ? "" : theme.fg("error", `  ✗ ${part.error}`);
}

function summaryLines(usage: Usage, shown: Money, width: number, theme: Theme): string[] {
    const lines: string[] = [];
    const label = (name: string) => theme.fg("muted", padWidth(name, LABEL_WIDTH));
    const spacer = theme.fg("dim", " · ");
    const push = (text: string) => lines.push(truncateToWidth(text, width));

    if (!usage.account.ok) {
        push(failure(usage.account, theme));
    } else {
        const account = usage.account.value;
        const window = account.window;
        push(
            `${label("Balance")}${theme.fg("accent", theme.bold(money(account.balanceMicros, shown)))} ${theme.fg("dim", account.currency)}${spacer}${theme.fg("dim", `updated ${clock(account.balanceUpdatedAt)} UTC`)}`,
        );
        push(
            `${label("Window")}${money(window.spendMicros, shown)}${spacer}${formatCount(window.requests)} reqs${spacer}${formatTokens(window.totalTokens)} tokens${spacer}${theme.fg("dim", `${window.kind} ${day(window.since)} → ${clock(window.until)}Z`)}`,
        );
        const elapsed = windowElapsedMs(window, usage.range);
        const runway = runwayDays(account.balanceMicros, window.spendMicros, elapsed);
        if (runway !== undefined) {
            const burnPerDay = Math.round((window.spendMicros * 86_400_000) / elapsed);
            const tone = runway < 3 ? "warning" : "dim";
            push(
                `${label("Runway")}${money(burnPerDay, shown)}/day${spacer}${theme.fg(tone, `balance lasts ${formatRunway(runway)} at this rate`)}`,
            );
        }
        push(
            `${label("All time")}${money(account.allTime.spendMicros, shown)}${spacer}${formatCount(account.allTime.requests)} reqs${spacer}${formatTokens(account.allTime.promptTokens)} in${spacer}${formatTokens(account.allTime.completionTokens)} out`,
        );
        if (account.session !== undefined) {
            push(
                `${label("Session")}${money(account.session.spendMicros, shown)}${spacer}${formatCount(account.session.requests)} reqs${spacer}${theme.fg("dim", `${clock(account.session.since)} → ${clock(account.session.until)}Z`)}`,
            );
        }
        if (account.topModel !== undefined) {
            push(
                `${label("Top model")}${account.topModel.model}${spacer}${money(account.topModel.spendMicros, shown)}${spacer}${formatCount(account.topModel.requests)} reqs${theme.fg("dim", " · all time")}`,
            );
        }
    }

    if (usage.cache.ok && usage.cache.value.totals !== undefined) {
        const totals = usage.cache.value.totals;
        push(
            `${label("Cache")}${goodPct(hitRate(totals), theme)}${theme.fg("dim", " of cacheable prompt tokens")}${spacer}${goodPct(requestHitRate(totals), theme, 0.97, 0.9)} of cacheable requests`,
        );
    } else if (!usage.cache.ok) {
        push(failure(usage.cache, theme));
    }

    if (usage.breakdown.ok) {
        const spendTotal = totalRows(usage.breakdown.value.byModel);
        if (spendTotal.savedMicros > 0) {
            const full = spendTotal.costMicros + spendTotal.savedMicros;
            const share = (100 * spendTotal.savedMicros) / full;
            push(
                `${label("Saved")}${money(spendTotal.savedMicros, shown)}${spacer}${theme.fg("dim", `${share.toFixed(1)}% off without cache (${money(full, shown)})`)}`,
            );
        }
    }

    if (usage.logs.ok) {
        const logs = usage.logs.value;
        const rate = logs.rangeTotal > 0 ? logs.failures.total / logs.rangeTotal : 0;
        push(
            `${label("Failures")}${badPct(rate, theme, 0.05, 0.1, 2)}${theme.fg("dim", ` of ${formatCount(logs.rangeTotal)} requests in this range (${formatCount(logs.failures.total)} failed)`)}`,
        );
        const sampled = logs.failures.codes.reduce((sum, code) => sum + code.count, 0);
        const worst = logs.failures.codes.slice(0, 3);
        if (worst.length > 0) {
            push(
                `${label("")}${theme.fg(
                    "dim",
                    `by code, newest ${formatCount(sampled)}: ${worst.map((code) => `${code.code} ${formatCount(code.count)}`).join(" · ")}`,
                )}`,
            );
        }
    } else {
        push(failure(usage.logs, theme));
    }

    if (!usage.rate.ok) {
        push(failure(usage.rate, theme));
    } else if (shown.idrPerUsd === undefined) {
        push(
            `${label("Rupiah")}${theme.fg("dim", "no paid QRIS top-up on this account, so there is no rate to convert at")}`,
        );
    } else if (shown.currency === "idr") {
        push(
            `${label("Rupiah")}${theme.fg("dim", `Rp${shown.idrPerUsd.toLocaleString("id-ID")} per USDC, the rate of the last paid top-up`)}`,
        );
    }

    if (!usage.breakdown.ok) {
        push(failure(usage.breakdown, theme));
        return lines;
    }
    const rows = usage.breakdown.value.byModel;
    if (rows.length === 0) return lines;

    const total = totalRows(rows);
    const { nameWidth } = layout(width, spendColumns(shown));
    if (usage.account.ok && usage.account.value.window.spendMicros !== total.costMicros) {
        push(
            `${label("")}${theme.fg(
                "warning",
                `the same range from /usage/breakdown adds up to ${money(total.costMicros, shown)}`,
            )}`,
        );
    }
    push("");
    push(theme.fg("muted", "Top models by spend"));
    for (const row of rows.slice(0, 5)) {
        push(
            `${padWidth(fitLabel(row.label, nameWidth), nameWidth)} ${shareBar(row.costMicros, total.costMicros, theme)} ${money(row.costMicros, shown).padStart(moneyWidth(shown))}`,
        );
    }
    return lines;
}

function spendLines(usage: Usage, tab: Tab, shown: Money, width: number, theme: Theme): string[] {
    if (!usage.breakdown.ok) return [failure(usage.breakdown, theme)];
    const provider = tab === "Providers";
    const rows = provider ? usage.breakdown.value.byProvider : usage.breakdown.value.byModel;
    if (rows.length === 0) return [theme.fg("dim", "  No spend in this range")];
    return table({
        width,
        theme,
        title: provider ? "Provider" : "Model",
        rows,
        columns: spendColumns(shown),
        total: totalRows(rows),
        name: (row) => row.label,
        totals: "Total",
    });
}

function cacheLines(usage: Usage, width: number, theme: Theme): string[] {
    if (!usage.cache.ok) return [failure(usage.cache, theme)];
    const { rows, totals } = usage.cache.value;
    if (rows.length === 0) return [theme.fg("dim", "  No cache activity in this range")];
    return table({
        width,
        theme,
        title: "Route",
        rows,
        columns: CACHE_COLUMNS,
        total: totals ?? rows[0]!,
        name: (row) => row.label,
    });
}

function logLines(usage: Usage, shown: Money, width: number, theme: Theme): string[] {
    if (!usage.logs.ok) return [failure(usage.logs, theme)];
    const logs: Logs = usage.logs.value;
    const head = theme.fg(
        "muted",
        `  newest ${formatCount(logs.rows.length)} of ${formatCount(logs.total)} requests · ${formatCount(logs.failures.total)} failed in this range`,
    );
    if (logs.rows.length === 0) return [truncateToWidth(head, width), theme.fg("dim", "  No requests in this range")];
    return [
        truncateToWidth(head, width),
        "",
        ...table({
            width,
            theme,
            title: "Model",
            rows: logs.rows,
            columns: logColumns(shown),
            total: logs.rows[0]!,
            name: (row) => row.model,
        }),
    ];
}

function catalogLines(
    data: CatalogData,
    sort: CatalogSort,
    filter: CatalogFilter,
    shown: Money,
    width: number,
    theme: Theme,
): string[] {
    const rows = filterAndSortCatalog(data.rows, filter, sort);
    const counts =
        data.combosCount > 0
            ? `${formatCount(data.modelsCount)} models · ${formatCount(data.combosCount)} combos`
            : `${formatCount(data.modelsCount)} models`;
    const head = theme.fg(
        "muted",
        `  Sort: ${CATALOG_SORT_LABELS[sort]} · Filter: ${CATALOG_FILTER_LABELS[filter]} · ${counts} · per 1M tokens`,
    );
    if (rows.length === 0) {
        return [
            truncateToWidth(head, width),
            "",
            theme.fg("dim", `  No models match filter "${CATALOG_FILTER_LABELS[filter]}"`),
        ];
    }
    return [
        truncateToWidth(head, width),
        "",
        ...table({
            width,
            theme,
            title: "Model",
            rows,
            columns: catalogColumns(shown),
            total: rows[0]!,
            name: (row) => row.id,
        }),
    ];
}

export type UsageViewOptions = {
    tui: TUI;
    theme: Theme;
    keys: KeybindingsManager;
    done: (result: undefined) => void;
    apiKey: string;
    initialRange?: Range;
};

/** One screen owns the range, the tab, the currency, the scroll offset and the requests in flight. */
export function usageView(options: UsageViewOptions) {
    const { tui, theme, keys, done, apiKey } = options;
    const frame: Frame = {
        tab: 0,
        range: Math.max(0, RANGES.indexOf(options.initialRange ?? "7d")),
        top: 0,
        viewHeight: 1,
        rows: 0,
        idr: false,
    };
    let usage: Usage | undefined;
    let error: string | undefined;
    let loading = false;
    let generation = 0;
    const inFlight = new Set<AbortController>();
    let catalog: CatalogData | undefined;
    let catalogError: string | undefined;
    let catalogLoading = false;
    let catalogLoaded = false;
    let catalogGeneration = 0;
    const catalogInFlight = new Set<AbortController>();
    let catalogSortIndex = 0;
    let catalogFilterIndex = 0;

    const currentTab = () => TABS[frame.tab]!;
    const currentRange = () => RANGES[frame.range]!;
    const currentCatalogSort = (): CatalogSort => CATALOG_SORTS[catalogSortIndex]!;
    const currentCatalogFilter = (): CatalogFilter => CATALOG_FILTERS[catalogFilterIndex]!;
    const isCatalog = () => currentTab() === "Catalog";
    /**
     * `frame.idr` is the intent, not the state: a reload can lose the rate, and the screen then has to read in
     * dollars. Deriving the currency here keeps that consistent everywhere without a correction pass after the load.
     */
    const shown = (): Money => {
        const idrPerUsd = usage?.rate.ok === true ? usage.rate.value?.idrPerUsd : undefined;
        return { currency: frame.idr && idrPerUsd !== undefined ? "idr" : "usd", idrPerUsd };
    };

    /** Resolves when this generation lands, so a host can await a reload instead of guessing a delay. */
    function load(): Promise<void> {
        const mine = ++generation;
        for (const superseded of inFlight) superseded.abort();
        inFlight.clear();
        const controller = new AbortController();
        inFlight.add(controller);
        loading = true;
        error = undefined;
        return loadUsage({ apiKey, range: currentRange(), signal: controller.signal })
            .then((result) => {
                if (mine !== generation) return;
                usage = result;
            })
            .catch((cause: unknown) => {
                if (mine !== generation) return;
                usage = undefined;
                error = cause instanceof Error ? cause.message : String(cause);
            })
            .finally(() => {
                inFlight.delete(controller);
                if (mine !== generation) return;
                loading = false;
                tui.requestRender();
            });
    }

    /** Lazy-loaded the first time the Catalog tab is opened, and refreshed only when `r` is pressed there. */
    function loadCatalogData(): Promise<void> {
        const mine = ++catalogGeneration;
        for (const superseded of catalogInFlight) superseded.abort();
        catalogInFlight.clear();
        const controller = new AbortController();
        catalogInFlight.add(controller);
        catalogLoaded = true;
        catalogLoading = true;
        catalogError = undefined;
        return loadCatalog({ apiKey, signal: controller.signal })
            .then((result) => {
                if (mine !== catalogGeneration) return;
                catalog = result;
            })
            .catch((cause: unknown) => {
                if (mine !== catalogGeneration) return;
                catalog = undefined;
                catalogError = cause instanceof Error ? cause.message : String(cause);
            })
            .finally(() => {
                catalogInFlight.delete(controller);
                if (mine !== catalogGeneration) return;
                catalogLoading = false;
                tui.requestRender();
            });
    }

    function ensureCatalog(): void {
        if (isCatalog() && !catalogLoaded && !catalogLoading) void loadCatalogData();
    }

    function stop(): void {
        generation += 1;
        for (const controller of inFlight) controller.abort();
        inFlight.clear();
        catalogGeneration += 1;
        for (const controller of catalogInFlight) controller.abort();
        catalogInFlight.clear();
    }

    function close(): void {
        stop();
        done(undefined);
    }

    /** Tabs around the active one that fit `budget`; the active tab is never dropped. */
    function windowTabs(budget: number): string[] {
        const tabs = TABS.map((tab, index) =>
            index === frame.tab ? theme.fg("accent", `[${tab}]`) : theme.fg("muted", ` ${tab} `),
        );
        let lo = frame.tab;
        let hi = frame.tab;
        let used = visibleWidth(tabs[frame.tab]!);
        while (true) {
            const next = tabs[hi + 1];
            const previous = tabs[lo - 1];
            if (next !== undefined && used + 1 + visibleWidth(next) <= budget) {
                hi += 1;
                used += 1 + visibleWidth(next);
            } else if (previous !== undefined && used + 1 + visibleWidth(previous) <= budget) {
                lo -= 1;
                used += 1 + visibleWidth(previous);
            } else break;
        }
        return tabs.slice(lo, hi + 1);
    }

    function title(width: number): string {
        const subtitle = isCatalog() ? "live" : currentRange();
        const busy = isCatalog() ? catalogLoading : loading;
        const left = `${theme.fg("accent", theme.bold("InferHub"))}${theme.fg("muted", ` › ${subtitle}`)}${busy ? theme.fg("warning", " ⟳") : ""}`;
        const tabs = windowTabs(Math.max(1, width - visibleWidth(left) - 1)).join(" ");
        const hint = theme.fg("dim", " (tab/←→)");
        const right = tabs + (visibleWidth(left) + visibleWidth(tabs) + visibleWidth(hint) + 1 <= width ? hint : "");
        const head = truncateToWidth(left, Math.max(0, width - visibleWidth(right) - 1), "…");
        return truncateToWidth(
            head + " ".repeat(Math.max(1, width - visibleWidth(head) - visibleWidth(right))) + right,
            width,
        );
    }

    /** Drops a whole hint before cutting one, so `q close` is the last to go and no word is halved. */
    function footer(width: number): string {
        const hints = isCatalog() ? ["s sort", "f filter", "tab/←→ view"] : ["[ ] range", "tab/←→ view"];
        if (shown().idrPerUsd !== undefined) hints.push(frame.idr ? "c dollars" : "c rupiah");
        hints.push("↑↓ scroll", "r refresh", "q close");
        while (hints.length > 2 && visibleWidth(hints.join(" · ")) > width) hints.splice(hints.length - 2, 1);
        return truncateToWidth(theme.fg("dim", hints.join(" · ")), width);
    }

    function body(width: number): string[] {
        if (isCatalog()) {
            if (catalog === undefined) {
                return [
                    catalogError === undefined
                        ? theme.fg("muted", "  Loading catalog …")
                        : theme.fg("error", `  ${catalogError}`),
                ];
            }
            return catalogLines(catalog, currentCatalogSort(), currentCatalogFilter(), shown(), width, theme);
        }
        if (usage === undefined) {
            return [
                error === undefined
                    ? theme.fg("muted", `  Loading ${currentRange()} …`)
                    : theme.fg("error", `  ${error}`),
            ];
        }
        const current = shown();
        if (currentTab() === "Summary") return summaryLines(usage, current, width, theme);
        if (currentTab() === "Cache") return cacheLines(usage, width, theme);
        if (currentTab() === "Logs") return logLines(usage, current, width, theme);
        return spendLines(usage, currentTab(), current, width, theme);
    }

    function scrollTo(top: number): void {
        frame.top = Math.max(0, Math.min(top, Math.max(0, frame.rows - frame.viewHeight)));
    }

    void load();

    return {
        /** The reload `r` triggers, exposed so a host can drive and await one. */
        refresh: load,
        render(width: number): string[] {
            const rows = tui.terminal.rows;
            const rule = theme.fg("borderMuted", "─".repeat(Math.max(0, width)));
            const content = body(width);
            const viewHeight = Math.max(1, rows - 4);
            frame.viewHeight = viewHeight;
            frame.rows = content.length;
            scrollTo(frame.top);
            const padding = Math.max(0, viewHeight - Math.min(viewHeight, content.length - frame.top));
            return clip(
                [
                    title(width),
                    rule,
                    ...content.slice(frame.top, frame.top + viewHeight),
                    ...Array<string>(padding).fill(""),
                    rule,
                    footer(width),
                ],
                width,
                rows,
            );
        },
        invalidate() {},
        dispose: stop,
        /**
         * Every plain key goes through `matchesKey`, never `data === "c"`. Under the Kitty keyboard protocol a
         * printable key arrives as a CSI-u sequence (`c` is `\x1b[99u`), which only the matcher decodes.
         */
        handleInput(data: string) {
            if (matchesKey(data, "q") || keys.matches(data, "tui.select.cancel")) return close();
            if (matchesKey(data, "tab") || matchesKey(data, "right")) {
                frame.tab = (frame.tab + 1) % TABS.length;
                scrollTo(0);
                ensureCatalog();
            } else if (matchesKey(data, "shift+tab") || matchesKey(data, "left")) {
                frame.tab = (frame.tab + TABS.length - 1) % TABS.length;
                scrollTo(0);
                ensureCatalog();
            } else if (matchesKey(data, "]") || matchesKey(data, "[")) {
                if (isCatalog()) return;
                frame.range = (frame.range + (matchesKey(data, "]") ? 1 : RANGES.length - 1)) % RANGES.length;
                scrollTo(0);
                void load();
            } else if (matchesKey(data, "s")) {
                if (!isCatalog()) return;
                catalogSortIndex = (catalogSortIndex + 1) % CATALOG_SORTS.length;
                scrollTo(0);
            } else if (matchesKey(data, "f")) {
                if (!isCatalog()) return;
                catalogFilterIndex = (catalogFilterIndex + 1) % CATALOG_FILTERS.length;
                scrollTo(0);
            } else if (matchesKey(data, "c")) {
                if (shown().idrPerUsd === undefined) return;
                frame.idr = !frame.idr;
            } else if (matchesKey(data, "r")) {
                void (isCatalog() ? loadCatalogData() : load());
            } else if (keys.matches(data, "tui.select.up") || matchesKey(data, "k")) {
                scrollTo(frame.top - 1);
            } else if (keys.matches(data, "tui.select.down") || matchesKey(data, "j")) {
                scrollTo(frame.top + 1);
            } else if (matchesKey(data, "pageUp")) {
                scrollTo(frame.top - frame.viewHeight);
            } else if (matchesKey(data, "pageDown")) {
                scrollTo(frame.top + frame.viewHeight);
            } else if (matchesKey(data, "home") || matchesKey(data, "g")) {
                scrollTo(0);
            } else if (matchesKey(data, "end") || matchesKey(data, "shift+g")) {
                scrollTo(frame.rows);
            } else {
                return;
            }
            tui.requestRender();
        },
        handleMouse(event: TuiMouseEvent) {
            if (event.type !== "wheel" || !event.wheelDelta) return;
            scrollTo(frame.top + event.wheelDelta);
            tui.requestRender();
            return { handled: true };
        },
    };
}
