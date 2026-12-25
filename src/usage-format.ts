/** Terminal text helpers: money in both currencies the account moves in, tokens, and width-correct composition. */

import type { Theme } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";

const BAR_CELLS = 8;

/** `$` above this is not worth cents. */
const WHOLE_DOLLARS = 1000;

export function formatUsd(micros: number): string {
    const value = micros / 1_000_000;
    if (value === 0) return "$0.00";
    const size = Math.abs(value);
    if (size < 0.001) return `$${value.toFixed(6)}`;
    if (size < 0.01) return `$${value.toFixed(4)}`;
    // Round first: 999.999 cents of a dollar would otherwise print "$1000.00" beside "$1,000".
    if (Math.round(size) < WHOLE_DOLLARS) return `$${value.toFixed(2)}`;
    return `$${Math.round(value).toLocaleString("en-US")}`;
}

/** Days left at the current burn: hours matter below a day, days below ten, years once the number gets silly. */
export function formatRunway(days: number): string {
    if (!Number.isFinite(days)) return "?";
    if (days < 1) return "<1d";
    if (days < 10) return `~${days.toFixed(1)}d`;
    if (days < 365) return `~${Math.round(days)}d`;
    const years = days / 365;
    return years >= 10 ? ">10y" : `~${years.toFixed(1)}y`;
}

/**
 * The same micro-USDC at `idrPerUsd`, written the Indonesian way: a dot every three digits. Rupiah has no
 * cents in practice, but a single request costs a fraction of one, so below a rupiah two decimals stay.
 */
export function formatIdr(micros: number, idrPerUsd: number): string {
    const value = (micros / 1_000_000) * idrPerUsd;
    if (value === 0) return "Rp0";
    const size = Math.abs(value);
    if (size < 0.01) return "<Rp0,01";
    if (size < 1) {
        const cents = size.toFixed(2);
        // 0,999 rupiah would otherwise read "Rp1,00" next to a rupiah that reads "Rp1".
        return cents === "1.00" ? "Rp1" : `Rp${cents.replace(".", ",")}`;
    }
    return `Rp${Math.round(size).toLocaleString("id-ID")}`;
}

export function formatCount(value: number): string {
    return Math.round(value).toLocaleString("en-US");
}

export function formatTokens(value: number): string {
    if (value < 1_000) return String(Math.round(value));
    if (value < 10_000) return `${(value / 1_000).toFixed(1)}k`;
    if (value < 1_000_000) return `${Math.round(value / 1_000)}k`;
    if (value < 10_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
    if (value < 1_000_000_000) return `${Math.round(value / 1_000_000)}M`;
    return `${(value / 1_000_000_000).toFixed(1)}B`;
}

export function formatMillis(value: number | undefined): string {
    if (value === undefined) return "-";
    return value < 1_000 ? `${value}ms` : `${(value / 1_000).toFixed(1)}s`;
}

/** A rate or share as a percentage, tinted by how good it is: `good` above `high`. */
export function goodPct(fraction: number | undefined, theme: Theme, high = 0.9, low = 0.75, digits = 1): string {
    if (fraction === undefined) return "-";
    const pct = 100 * fraction;
    const tint = pct >= 100 * high ? "success" : pct >= 100 * low ? "warning" : "error";
    return theme.fg(tint, `${pct.toFixed(digits)}%`);
}

/** A rate that is good when it is low: `success` at or below `low`, `warning` at or below `high`. */
export function badPct(fraction: number | undefined, theme: Theme, low = 0.05, high = 0.1, digits = 1): string {
    if (fraction === undefined) return "-";
    const pct = 100 * fraction;
    const tint = pct <= 100 * low ? "success" : pct <= 100 * high ? "warning" : "error";
    return theme.fg(tint, `${pct.toFixed(digits)}%`);
}

export function padWidth(text: string, width: number): string {
    return text + " ".repeat(Math.max(0, width - visibleWidth(text)));
}

export function fitLabel(name: string, width: number): string {
    return visibleWidth(name) > width ? truncateToWidth(name, width, "…") : name;
}

/** Heavy for the filled part, light for the rest, so a row reads as a line rather than a block. */
export function shareBar(part: number, total: number, theme: Theme): string {
    const share = total > 0 ? Math.min(1, Math.max(0, part / total)) : 0;
    const halves = Math.round(share * BAR_CELLS * 2);
    const full = Math.floor(halves / 2);
    const half = halves % 2 === 1 ? "╸" : "";
    return (
        theme.fg("accent", "━".repeat(full) + half) +
        theme.fg("borderMuted", "─".repeat(BAR_CELLS - full - half.length)) +
        " " +
        `${Math.round(100 * share)}%`.padStart(4)
    );
}

export function clip(lines: string[], width: number, rows: number): string[] {
    return lines.slice(0, rows).map((line) => (visibleWidth(line) > width ? truncateToWidth(line, width) : line));
}

/** `2026-12-19T20:29:19Z` reads as `20:29`, the API's own UTC clock. */
export function clock(iso: string | undefined): string {
    return iso !== undefined && iso.length >= 16 ? iso.slice(11, 16) : "-";
}

export function day(iso: string | undefined): string {
    return iso !== undefined && iso.length >= 10 ? iso.slice(0, 10) : "-";
}
