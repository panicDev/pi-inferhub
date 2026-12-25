import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "vitest";
import {
    averageCachedTokens,
    hitRate,
    parseAccount,
    parseBreakdown,
    parseCache,
    parseLogs,
    parseRate,
    requestHitRate,
    runwayDays,
    totalRows,
    windowElapsedMs,
} from "../src/usage-api.ts";
import { formatCount, formatIdr, formatMillis, formatRunway, formatTokens, formatUsd } from "../src/usage-format.ts";

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), "utf8"));
const micros = (usd: string) => Math.round(Number(usd) * 1_000_000);

describe("formatUsd", () => {
    it("keeps cents until the amount is a fraction of one, then widens", () => {
        assert.equal(formatUsd(0), "$0.00");
        assert.equal(formatUsd(42_500_000), "$42.50");
        assert.equal(formatUsd(34), "$0.000034");
        assert.equal(formatUsd(1_234), "$0.0012");
        assert.equal(formatUsd(3_400_000_000), "$3,400");
    });

    it("rounds before choosing the shape, so cents never collide with the grouped form", () => {
        assert.equal(formatUsd(999_499_999), "$999.50");
        assert.equal(formatUsd(999_999_999), "$1,000", "not $1000.00 beside $1,000");
    });
});

describe("formatIdr", () => {
    it("groups thousands the Indonesian way", () => {
        assert.equal(formatIdr(1_000_000, 16_000), "Rp16.000");
        assert.equal(formatIdr(42_500_000, 16_000), "Rp680.000");
        assert.equal(formatIdr(250_750_000, 16_000), "Rp4.012.000");
        assert.equal(formatIdr(0, 16_000), "Rp0");
    });

    it("keeps two decimals under a rupiah, where one request lands", () => {
        assert.equal(formatIdr(30, 16_000), "Rp0,48");
        assert.equal(formatIdr(1, 16_000), "Rp0,02");
        assert.equal(formatIdr(1, 1), "<Rp0,01");
        assert.equal(formatIdr(999, 1_000), "Rp1", "0,999 is one rupiah, not Rp1,00");
        assert.equal(formatIdr(994, 1_000), "Rp0,99");
    });
});

describe("formatTokens", () => {
    it("keeps three digits and one unit above a thousand", () => {
        assert.equal(formatTokens(999), "999");
        assert.equal(formatTokens(9_653), "9.7k");
        assert.equal(formatTokens(108_345), "108k");
        assert.equal(formatTokens(482_000_000), "482M");
        assert.equal(formatCount(4_000), "4,000");
        assert.equal(formatMillis(2_104), "2.1s");
        assert.equal(formatMillis(undefined), "-");
    });
});

describe("parseRate", () => {
    it("reads the rate from the newest paid QRIS top-up", () => {
        const topups = fixture("topups");
        const newest = topups
            .filter((entry: any) => entry.status === "paid" && entry.paymentMethod === "qris")
            .sort((a: any, b: any) => b.createdAt.localeCompare(a.createdAt))[0];
        assert.deepEqual(parseRate(topups), {
            idrPerUsd: Math.round(newest.amountIdr / Number(newest.amountUsdc)),
            observedAt: newest.createdAt,
        });
    });

    it("skips a paid top-up that is missing a side, instead of reporting no rate at all", () => {
        const older = {
            amountUsdc: "2.00000000",
            amountIdr: 44000,
            paymentMethod: "qris",
            status: "paid",
            createdAt: "2026-01-01T00:00:00.000Z",
        };
        const newest = {
            amountIdr: 45000,
            paymentMethod: "qris",
            status: "paid",
            createdAt: "2026-02-01T00:00:00.000Z",
        };
        assert.deepEqual(parseRate([older, newest]), { idrPerUsd: 22_000, observedAt: older.createdAt });
        assert.equal(parseRate([newest]), undefined, "nothing reliable to read");
    });

    it("states no rate when nothing was ever paid in rupiah", () => {
        const paypal = fixture("topups").map((entry: any) => ({ ...entry, paymentMethod: "paypal" }));
        assert.equal(parseRate(paypal), undefined);
        assert.equal(parseRate([]), undefined);
        assert.equal(parseRate(undefined), undefined);
    });
});

describe("parseAccount", () => {
    const account = parseAccount(fixture("account"));
    const raw = fixture("account");

    it("reads the balance, the three windows and the top model as micro-USDC", () => {
        assert.equal(account.currency, "USDC");
        assert.equal(account.balanceMicros, micros(raw.balance.amount_usdc));
        assert.equal(account.window.spendMicros, micros(raw.window.spend_usdc));
        assert.equal(account.window.requests, raw.window.requests);
        assert.equal(account.allTime.spendMicros, micros(raw.all_time.spend_usdc));
        assert.equal(account.topModel?.model, raw.top_model.model);
        assert.equal(account.topModel?.spendMicros, micros(raw.top_model.spend_usdc));
    });
});

describe("parseBreakdown", () => {
    const breakdown = parseBreakdown(fixture("breakdown"));
    const raw = fixture("breakdown");

    it("keeps both groupings sorted by spend, summing to the rows", () => {
        const sum = raw.byModel.reduce((total: number, row: any) => total + Number(row.costUsdc), 0);
        assert.equal(breakdown.byModel.length, raw.byModel.length);
        assert.equal(breakdown.byProvider.length, raw.byProvider.length);
        assert.equal(breakdown.byModel[0]?.label, raw.byModel[0].label);
        assert.equal(totalRows(breakdown.byModel).costMicros, micros(String(sum)));
        assert.equal(totalRows([]).costMicros, 0);
    });
});

describe("parseCache", () => {
    const cache = parseCache(fixture("cache"));
    const raw = fixture("cache");

    it("reads the rows and the totals, computing a hit rate over cacheable tokens only", () => {
        assert.equal(cache.rows.length, raw.rows.length);
        assert.equal(cache.rows[0]?.label, raw.rows[0].label);
        assert.equal(cache.rows[0]?.requests, raw.rows[0].reqs);
        assert.equal(hitRate(cache.rows[0]!), raw.rows[0].eligibleCachedTokens / raw.rows[0].eligiblePromptTokens);
        assert.equal(requestHitRate(cache.rows[0]!), raw.rows[0].hitReqs / raw.rows[0].eligibleReqs);
        assert.equal(
            averageCachedTokens(cache.rows[0]!),
            Math.round(raw.rows[0].eligibleCachedTokens / raw.rows[0].hitReqs),
        );
        assert.equal(
            averageCachedTokens(cache.totals!),
            Math.round(raw.totals.avgCachedTokensPerHit),
            "the API's own figure",
        );
        assert.equal(cache.totals?.requests, raw.totals.reqs);
    });
});

describe("parseLogs", () => {
    const logs = parseLogs(fixture("logs"), fixture("failures"));
    const raw = fixture("failures");

    it("keeps the newest page and the range totals apart", () => {
        assert.equal(logs.total, fixture("logs").total);
        assert.equal(logs.rangeTotal, fixture("logs").rangeTotal);
        assert.equal(logs.rows.length, fixture("logs").rows.length);
        assert.equal(logs.rows[0]?.model, fixture("logs").rows[0].model);
        assert.equal(logs.rows[0]?.ok, fixture("logs").rows[0].http_status < 400);
    });

    it("counts the sampled failures by code, most common first", () => {
        const codes = new Map<string, number>();
        for (const row of raw.rows) {
            if (row.failure !== null) codes.set(row.failure.code, (codes.get(row.failure.code) ?? 0) + 1);
        }
        assert.equal(logs.failures.total, raw.total);
        assert.deepEqual(
            logs.failures.codes,
            [...codes].map(([code, count]) => ({ code, count })).sort((a, b) => b.count - a.count),
        );
        assert.equal(Object.keys(logs.failures.codes[0]!).includes("code"), true);
    });

    it("marks a failed row with its status and failure summary", () => {
        const failed = raw.rows.find((row: any) => row.failure !== null);
        const parsed = parseLogs({ rows: [failed], total: 1 }, { rows: [failed], total: 1 }).rows[0]!;
        assert.equal(parsed.ok, false);
        assert.equal(parsed.httpStatus, failed.http_status);
        assert.equal(parsed.failure?.code, failed.failure.code);
    });
});

describe("runwayDays", () => {
    it("projects days left from the balance and the window's burn", () => {
        assert.equal(runwayDays(42_500_000, 8_250_000, 7 * 86_400_000), (42.5 / 8.25) * 7);
    });

    it("has nothing to project without spend or elapsed time", () => {
        assert.equal(runwayDays(42_500_000, 0, 7 * 86_400_000), undefined);
        assert.equal(runwayDays(42_500_000, 8_250_000, 0), undefined);
        assert.equal(runwayDays(42_500_000, 8_250_000, Number.NaN), undefined);
    });

    it("reads a zero balance as zero days, not as missing", () => {
        assert.equal(runwayDays(0, 8_250_000, 86_400_000), 0);
    });
});

describe("windowElapsedMs", () => {
    it("uses the window's own boundaries when the response carries them", () => {
        const window = { since: "2025-03-14T00:00:00Z", until: "2025-03-14T06:00:00Z" };
        assert.equal(windowElapsedMs(window, "today"), 6 * 3_600_000, "today at 06:00 is six hours, not a full day");
    });

    it("falls back to the nominal range length when a boundary is missing or backwards", () => {
        assert.equal(windowElapsedMs({}, "7d"), 7 * 86_400_000);
        assert.equal(
            windowElapsedMs({ since: "2025-03-14T06:00:00Z" }, "24h", Date.parse("2025-03-14T12:00:00Z")),
            6 * 3_600_000,
        );
        assert.equal(
            windowElapsedMs({ since: "2025-03-14T06:00:00Z", until: "2025-03-14T05:00:00Z" }, "30d"),
            30 * 86_400_000,
        );
    });
});

describe("formatRunway", () => {
    it("keeps decimals below ten days and whole days above", () => {
        assert.equal(formatRunway(0.4), "<1d");
        assert.equal(formatRunway(1.54), "~1.5d");
        assert.equal(formatRunway(5), "~5.0d");
        assert.equal(formatRunway(36.06), "~36d");
        assert.equal(formatRunway(400), "~1.1y");
        assert.equal(formatRunway(5000), ">10y");
        assert.equal(formatRunway(Number.NaN), "?");
    });
});
