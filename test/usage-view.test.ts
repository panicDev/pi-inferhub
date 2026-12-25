import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, describe, it } from "vitest";
import { visibleWidth } from "@earendil-works/pi-tui";
import { usageView } from "../src/usage-view.ts";

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), "utf8"));
const realFetch = globalThis.fetch;

/**
 * Serves each endpoint from `test/fixtures`, so a rendered screen is a fixed snapshot of the real API. The
 * failure page is its own route because it differs from the request page only by query string.
 */
function serve(overrides: Record<string, unknown> = {}) {
    const routes: Record<string, unknown> = {
        "/me/usage": fixture("account"),
        "/usage/breakdown": fixture("breakdown"),
        "/usage/cache-stats": fixture("cache"),
        "/usage/logs": fixture("logs"),
        "/usage/logs?status=error": fixture("failures"),
        "/topups": fixture("topups"),
        ...overrides,
    };
    globalThis.fetch = (async (input: string | URL) => {
        const url = new URL(String(input));
        const path = url.pathname.replace(/^\/api/, "").replace(/^\/v1/, "");
        const key = url.searchParams.get("status") === "error" ? `${path}?status=error` : path;
        const body = routes[key];
        return body instanceof Response
            ? body
            : new Response(JSON.stringify(body ?? {}), {
                  status: 200,
                  headers: { "content-type": "application/json" },
              });
    }) as typeof fetch;
}

/** A theme that keeps the text and drops the escapes; `fg(tint, text)` and `bold(text)` both land here. */
const theme = new Proxy({} as never, {
    get: () => (first: string, second?: string) => second ?? first,
}) as never;

const keys = { matches: () => false } as never;

async function loaded(width: number, rows = 24) {
    const view = usageView({
        tui: { terminal: { rows, columns: width }, requestRender: () => {} } as never,
        theme,
        keys,
        done: () => {},
        apiKey: "test",
        initialRange: "7d",
    });
    await view.refresh();
    return view;
}

afterEach(() => {
    globalThis.fetch = realFetch;
});

describe("usageView", () => {
    for (const width of [60, 80, 100, 132]) {
        it(`keeps every line inside ${width} columns on every tab`, async () => {
            serve();
            const view = await loaded(width);
            for (const tab of ["Summary", "Models", "Providers", "Cache", "Logs"]) {
                const lines = view.render(width);
                assert.equal(lines.length, 24, `${tab} fills the screen`);
                for (const line of lines) {
                    assert.equal(
                        visibleWidth(line) <= width,
                        true,
                        `${tab} at ${width}: ${visibleWidth(line)} columns`,
                    );
                }
                view.handleInput("\t");
            }
            view.dispose();
        });
    }

    /** Narrower budgets drop Saved then Share; the name column takes the rest, never below 12. */
    for (const [width, kept, dropped] of [
        [70, ["Cost", "Share", "Reqs", "In", "Out"], ["Saved"]],
        [60, ["Cost", "Reqs", "In", "Out"], ["Saved", "Share"]],
        [120, ["Cost", "Saved", "Share", "Reqs", "In", "Out"], []],
    ] as const) {
        it(`drops columns of the models tab by rank at ${width} and keeps the rest whole`, async () => {
            serve();
            const view = await loaded(width);
            view.handleInput("\t");
            const header = view.render(width).find((line) => line.includes("Cost"))!;
            for (const label of kept) assert.match(header, new RegExp(`\\b${label}\\b`));
            for (const label of dropped) assert.doesNotMatch(header, new RegExp(label));
            assert.doesNotMatch(header, /…/, "a column label is never cut in half");
            const text = view.render(width).join("\n");
            assert.match(text, /Total\s+\$6\.40\s+.*3,100/, "the totals row keeps both its numbers");
            view.dispose();
        });
    }

    it("scrolls a table taller than the screen down to its totals row", async () => {
        serve();
        for (const width of [60, 90]) {
            const view = await loaded(width, 6);
            view.handleInput("\t");
            view.render(width);
            view.handleInput("G");
            assert.match(view.render(width).join("\n"), /Total/, `${width} columns reaches the end`);
            view.dispose();
        }
    });

    it("keeps every hint on a wide terminal and drops whole hints on a narrow one", async () => {
        serve();
        const wide = await loaded(120, 8);
        assert.match(
            wide.render(120).at(-1)!,
            /\[ \] range · tab\/←→ view · c rupiah · ↑↓ scroll · r refresh · q close/,
        );
        wide.dispose();
        const narrow = await loaded(24, 8);
        const footer = narrow.render(24).at(-1)!;
        assert.ok(visibleWidth(footer) <= 24, `${visibleWidth(footer)} fits in 24`);
        assert.doesNotMatch(footer, /\.\.\.$/, "a hint is dropped whole, never truncated");
        assert.match(footer, /q close/);
        narrow.dispose();
    });

    it("shows the balance, the window spend, the cache rate and the failure rate", async () => {
        serve();
        const view = await loaded(120);
        const text = view.render(120).join("\n");
        assert.match(text, /Balance\s+\$42\.50 USDC/);
        assert.match(text, /Window\s+\$8\.25 · 4,000 reqs/);
        assert.match(text, /Runway\s+\$1\.18\/day · balance lasts ~36d at this rate/);
        assert.match(text, /Top model ac\/demo-model-large · \$95\.50 · 18,000 reqs · all time/);
        assert.match(text, /Cache\s+93\.2% of cacheable prompt tokens · 98\.0% of cacheable requests/);
        assert.match(text, /Saved\s+\$15\.50 · 70\.8% off without cache \(\$21\.90\)/);
        assert.match(text, /Failures\s+6\.25% of 4,000 requests in this range \(250 failed\)/);
        assert.match(text, /providers_at_capacity 60 · rate_limited 25 · client_closed 10/);
        view.dispose();
    });

    it("omits the Saved line when the breakdown reports no savings", async () => {
        const breakdown = fixture("breakdown");
        for (const row of breakdown.byModel) row.savedUsdc = "0";
        serve({ "/usage/breakdown": breakdown });
        const view = await loaded(120);
        const text = view.render(120).join("\n");
        assert.doesNotMatch(text, /Saved\s+\$/);
        view.dispose();
    });

    it("tints a failure rate by severity, not the other way round", async () => {
        serve();
        const tints: string[] = [];
        const recording = new Proxy({} as never, {
            get: () => (first: string, second?: string) => {
                if (second !== undefined) tints.push(`${first}:${second}`);
                return second ?? first;
            },
        }) as never;
        const view = usageView({
            tui: { terminal: { rows: 24, columns: 120 }, requestRender: () => {} } as never,
            theme: recording,
            keys,
            done: () => {},
            apiKey: "test",
            initialRange: "7d",
        });
        await view.refresh();
        view.render(120);
        assert.ok(tints.includes("warning:6.25%"), "6.25% failures is a warning, not an emergency");
        assert.ok(tints.includes("success:93.2%"), "a 93% cache hit rate stays green");
        assert.ok(!tints.some((entry) => entry.startsWith("error:")), "no figure reads as an error");
        view.dispose();
    });

    it("prints how far the breakdown falls short of the account total", async () => {
        serve();
        const view = await loaded(120);
        assert.match(view.render(120).join("\n"), /the same range from \/usage\/breakdown adds up to \$6\.40/);
        view.dispose();
    });

    it("switches every amount to rupiah at the rate of the last paid top-up, and back", async () => {
        serve();
        const view = await loaded(120);
        assert.match(view.render(120).join("\n"), /Balance\s+\$42\.50 USDC/);
        view.handleInput("c");
        const text = view.render(120).join("\n");
        assert.match(text, /Balance\s+Rp680\.000 USDC/);
        assert.match(text, /Window\s+Rp132\.000/);
        assert.match(text, /All time\s+Rp4\.012\.000/);
        assert.match(text, /Top model ac\/demo-model-large · Rp1\.528\.000 · 18,000 reqs · all time/);
        assert.match(text, /Rp16\.000 per USDC, the rate of the last paid top-up/);
        view.handleInput("c");
        assert.match(view.render(120).join("\n"), /Balance\s+\$42\.50 USDC/);
        view.dispose();
    });

    it("keeps every rupiah amount in its own column", async () => {
        serve();
        const view = await loaded(120);
        view.handleInput("\t");
        const dollars = view.render(120).find((line) => line.startsWith("Demo Model Large V1"))!;
        assert.match(dollars, /\$4\.80/);
        assert.doesNotMatch(dollars, /Rp/);
        view.handleInput("c");
        const rows = view.render(120).filter((line) => line.includes("Rp"));
        assert.match(
            rows.find((line) => line.startsWith("Demo Model Large V1"))!,
            /Rp76\.800/,
        );
        assert.doesNotMatch(rows.join("\n"), /\$/, "no dollar amount survives the switch");
        const starts = rows.map((line) => line.indexOf("Rp"));
        assert.equal(new Set(starts).size, 1, "one column for every rupiah amount");
        view.dispose();
    });

    it("says why rupiah is unavailable instead of inventing a rate", async () => {
        serve({ "/topups": [] });
        const view = await loaded(120);
        view.handleInput("c");
        const text = view.render(120).join("\n");
        assert.match(text, /no paid QRIS top-up on this account/);
        assert.doesNotMatch(text, /Rp\d/);
        assert.doesNotMatch(text, /c dollars/, "the footer never offers a state the screen is not in");
        assert.match(text, /Balance\s+\$42\.50 USDC/, "c left the currency alone");
        view.dispose();
    });

    it("keeps the account visible when one endpoint fails", async () => {
        serve({ "/usage/cache-stats": new Response("nope", { status: 500, statusText: "Internal Server Error" }) });
        const view = await loaded(120);
        const text = view.render(120).join("\n");
        assert.match(text, /✗ 500 Internal Server Error on \S*\/usage\/cache-stats/);
        assert.match(text, /Balance\s+\$42\.50 USDC/);
        assert.doesNotMatch(text, /93\.2%/);
        view.dispose();
    });

    it("names the newest requests and the failure count on the logs tab", async () => {
        serve();
        const view = await loaded(120);
        for (let tab = 0; tab < 4; tab += 1) view.handleInput("\t");
        const text = view.render(120).join("\n");
        assert.match(text, /\[Logs\]/);
        assert.match(text, /newest 3 of 4,000 requests · 250 failed in this range/);
        assert.match(text, /ac\/demo-model-large/);
        view.dispose();
    });

    it("moves the tab and the range from the keyboard", async () => {
        serve();
        const view = await loaded(120);
        view.handleInput("\t");
        assert.match(view.render(120).join("\n"), /\[Models\]/);
        view.handleInput("]");
        await view.refresh();
        assert.match(view.render(120).join("\n"), /InferHub › 30d/);
        view.dispose();
    });

    it("reports a failing top-up request instead of claiming the account never paid", async () => {
        serve({ "/topups": new Response("nope", { status: 500, statusText: "Internal Server Error" }) });
        const view = await loaded(120);
        const text = view.render(120).join("\n");
        assert.match(text, /✗ 500 Internal Server Error on \S*\/topups/);
        assert.doesNotMatch(text, /no paid QRIS top-up/);
        assert.doesNotMatch(text, /c rupiah/, "no toggle without a rate");
        view.dispose();
    });

    it("falls back to dollars when a reload loses the rate", async () => {
        serve();
        const view = await loaded(120);
        view.handleInput("c");
        assert.match(view.render(120).join("\n"), /Balance\s+Rp680\.000/);
        serve({ "/topups": [] });
        await view.refresh();
        const text = view.render(120).join("\n");
        assert.match(text, /Balance\s+\$42\.50 USDC/, "the amounts match the currency on screen");
        assert.doesNotMatch(text, /Rp\d/);
        assert.doesNotMatch(text, /c dollars/, "the footer offers no state the screen is not in");
        assert.match(text, /no paid QRIS top-up on this account/);
        view.dispose();
    });

    it("reads the keys a Kitty-protocol terminal sends", async () => {
        serve();
        const view = await loaded(120);
        view.handleInput("\x1b[99u");
        assert.match(view.render(120).join("\n"), /Balance\s+Rp680\.000/, "c toggled rupiah");
        view.handleInput("\x1b[93u");
        assert.match(view.render(120).join("\n"), /InferHub › 30d/, "] moved the range");
        let closed = false;
        const quitting = usageView({
            tui: { terminal: { rows: 24, columns: 120 }, requestRender: () => {} } as never,
            theme,
            keys,
            done: () => {
                closed = true;
            },
            apiKey: "test",
        });
        quitting.handleInput("\x1b[113u");
        assert.equal(closed, true, "q closed the screen");
        view.dispose();
        quitting.dispose();
    });

    it("aborts the request of a superseded reload", async () => {
        const signals: AbortSignal[] = [];
        serve();
        const realFetch = globalThis.fetch;
        globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
            if (init?.signal !== undefined && init.signal !== null) signals.push(init.signal);
            return realFetch(input as never, init);
        }) as typeof fetch;
        const view = await loaded(120);
        const before = signals.length;
        const first = view.refresh();
        const second = view.refresh();
        await Promise.all([first, second]);
        const [older] = signals.slice(before);
        assert.equal(older?.aborted, true, "the superseded load stops asking for its data");
        view.dispose();
    });

    it("lazy-loads Catalog only when opened and swaps range controls for sort/filter", async () => {
        const requested: string[] = [];
        const catalogPayload = {
            data: [
                {
                    id: "deepseek/deepseek-chat",
                    owned_by: "deepseek",
                    input_token_limit: 128_000,
                    reasoning_levels: [],
                    pricing: { min_ask_in: 0.14, min_ask_out: 0.28, official_in: 0.27, official_out: 1.1 },
                },
                {
                    id: "google/gemini-2.5-flash",
                    owned_by: "google",
                    input_token_limit: 1_000_000,
                    reasoning_levels: ["low", "medium", "high"],
                    pricing: { min_ask_in: 0.15, min_ask_out: 0.6, official_in: 0.3, official_out: 1.2 },
                },
            ],
        };
        const combosPayload = [
            {
                slug: "fast-cheap",
                name: "Fast Cheap",
                members: [{ kind: "model", model: "deepseek/deepseek-chat" }],
            },
        ];
        serve({ "/models": catalogPayload, "/combos": combosPayload });
        const wrappedFetch = globalThis.fetch;
        globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
            requested.push(new URL(String(input)).pathname);
            return wrappedFetch(input as never, init);
        }) as typeof fetch;

        const view = await loaded(100);
        assert.equal(
            requested.some((path) => path.endsWith("/models")),
            false,
            "Catalog is not fetched until the tab is opened",
        );

        // Shift+Tab from Summary (index 0) wraps directly onto Catalog (last tab).
        view.handleInput("\x1b[Z");
        await new Promise((resolve) => setTimeout(resolve, 20));
        assert.equal(
            requested.some((path) => path.endsWith("/models")),
            true,
            "opening Catalog triggers live fetch",
        );

        const wide = view.render(100);
        assert.match(wide[0] ?? "", /InferHub › live/, "header displays live instead of a range");
        assert.match(wide.at(-1) ?? "", /s sort · f filter/, "footer shows sort and filter hints");
        assert.equal((wide.at(-1) ?? "").includes("[ ] range"), false, "footer hides range hint on Catalog");
        assert.match(wide.join("\n"), /Sort: Cheapest \(in\+out\) · Filter: All · 2 models · 1 combos/);

        // Cycle sort with `s` and filter with `f`.
        view.handleInput("s");
        assert.match(view.render(100).join("\n"), /Sort: Discount%/);
        view.handleInput("f");
        assert.match(view.render(100).join("\n"), /Filter: Discounted/);
        view.handleInput("f");
        assert.match(view.render(100).join("\n"), /Filter: Reasoning/);
        view.handleInput("f");
        assert.match(view.render(100).join("\n"), /Filter: Combos/);
        assert.match(view.render(100).join("\n"), /combo\/fast-cheap/);

        // Narrow terminal drops By before Off%.
        const narrow = view.render(52).join("\n");
        assert.equal(narrow.includes("By"), false, "By drops first on narrow screens");
        assert.equal(narrow.includes("Off%"), true, "Off% survives after By drops");

        // Pressing `[` or `]` on Catalog does not trigger a usage reload.
        const beforeBracket = requested.length;
        view.handleInput("]");
        assert.equal(requested.length, beforeBracket, "range keys are ignored on Catalog");

        // Keeps every line inside width.
        for (const line of view.render(60)) {
            assert.equal(visibleWidth(line) <= 60, true);
        }
        view.dispose();
    });
});
