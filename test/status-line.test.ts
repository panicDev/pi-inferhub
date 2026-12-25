import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "vitest";
import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import type { Theme } from "@earendil-works/pi-coding-agent";
import {
    budgetAlerts,
    plainStatusLine,
    readStatusConfig,
    renderStatusLine,
    startStatusLine,
    statusSegments,
    type StatusFacts,
} from "../src/status-line.ts";

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), "utf8"));

const FACTS: StatusFacts = {
    range: "7d",
    fetchedAt: Date.UTC(2025, 2, 14, 9, 30, 0),
    balanceMicros: 42_500_000,
    spendMicros: 8_250_000,
    sessionMicros: 125_000,
    cacheHit: 0.9318181818181818,
    failureRate: 250 / 4_000,
};

/** A theme that returns the text and records the tone it was asked for. */
function recordingTheme() {
    const tones: { tone: string; text: string }[] = [];
    const theme = new Proxy({} as Theme, {
        get: () => (first: string, second?: string) => {
            const [tone, text] = second === undefined ? ["", first] : [first, second];
            tones.push({ tone, text });
            return text;
        },
    });
    return { theme, tones };
}

const plain = (facts: StatusFacts) => plainStatusLine(statusSegments(facts));

describe("statusSegments", () => {
    it("reads the account in the order the footer shows it", () => {
        assert.equal(plain(FACTS), "$42.50 · 7d $8.25 · CH 93% · 6.3% fail · ses $0.13");
    });

    it("keeps the precision a small rate needs and rounds a large one", () => {
        assert.equal(
            plain({ ...FACTS, cacheHit: 0.9, failureRate: 0.0042 }),
            "$42.50 · 7d $8.25 · CH 90% · 0.4% fail · ses $0.13",
        );
    });

    it("drops a fact the API did not answer instead of printing a zero", () => {
        const bare = plain({ ...FACTS, cacheHit: undefined, failureRate: undefined, sessionMicros: undefined });
        assert.equal(bare, "$42.50 · 7d $8.25");
        assert.equal(plain({ ...FACTS, sessionMicros: 0 }), "$42.50 · 7d $8.25 · CH 93% · 6.3% fail");
    });

    it("colors a rate by whether it is good news", () => {
        const healthy = recordingTheme();
        renderStatusLine(statusSegments(FACTS), { theme: healthy.theme, maxWidth: 200 });
        const cache = healthy.tones.find((entry) => entry.text === "93%");
        const failures = healthy.tones.find((entry) => entry.text === "6.3%");
        assert.equal(cache?.tone, "success");
        assert.equal(failures?.tone, "warning");

        const unhealthy = recordingTheme();
        renderStatusLine(statusSegments({ ...FACTS, cacheHit: 0.4, failureRate: 0.3 }), {
            theme: unhealthy.theme,
            maxWidth: 200,
        });
        assert.equal(unhealthy.tones.find((entry) => entry.text === "40%")?.tone, "error");
        assert.equal(unhealthy.tones.find((entry) => entry.text === "30%")?.tone, "error");
    });
});

describe("budget thresholds", () => {
    const tonesFor = (facts: StatusFacts, thresholds: Parameters<typeof statusSegments>[1]) => {
        const recorded = recordingTheme();
        renderStatusLine(statusSegments(facts, thresholds), { theme: recorded.theme, maxWidth: 200 });
        return recorded.tones;
    };

    it("leaves the colors alone when no threshold is set", () => {
        const tones = tonesFor(FACTS, {});
        assert.equal(tones.find((entry) => entry.text === "$42.50")?.tone, "text");
        assert.equal(tones.find((entry) => entry.text === "$8.25")?.tone, "text");
    });

    it("paints the balance and the spend red at or past their thresholds", () => {
        const low = tonesFor(FACTS, { lowBalanceUsd: 50 });
        assert.equal(low.find((entry) => entry.text === "$42.50")?.tone, "error");
        assert.equal(low.find((entry) => entry.text === "$8.25")?.tone, "text");

        const high = tonesFor(FACTS, { highSpendUsd: 8.25 });
        assert.equal(high.find((entry) => entry.text === "$42.50")?.tone, "text");
        assert.equal(high.find((entry) => entry.text === "$8.25")?.tone, "error");
    });

    it("paints the balance amber between the threshold and twice the threshold", () => {
        const balanceTone = (lowBalanceUsd: number) =>
            tonesFor(FACTS, { lowBalanceUsd }).find((entry) => entry.text === "$42.50")?.tone;
        assert.equal(balanceTone(50), "error");
        assert.equal(balanceTone(42.5), "error", "at the threshold is red");
        assert.equal(balanceTone(42.49), "warning", "just above the threshold is amber");
        assert.equal(balanceTone(21.25), "warning", "exactly twice the threshold is still amber");
        assert.equal(balanceTone(20), "text", "beyond twice the threshold is normal");
    });

    it("notifies once per crossing and re-arms after the number recovers", () => {
        const state = { lowBalance: false, highSpend: false };
        const thresholds = { lowBalanceUsd: 50, highSpendUsd: 8 };

        const first = budgetAlerts(FACTS, thresholds, state);
        assert.deepEqual(
            first.map((alert) => alert.level),
            ["error", "warning"],
        );
        assert.match(first[0]!.text, /\$42\.50.*\$50\.00/);
        assert.match(first[1]!.text, /7d spend \$8\.25.*\$8\.00/);

        assert.deepEqual(budgetAlerts(FACTS, thresholds, state), [], "a still-low balance does not repeat");
        assert.deepEqual(budgetAlerts({ ...FACTS, balanceMicros: 100_000_000 }, thresholds, state), []);
        assert.equal(budgetAlerts(FACTS, thresholds, state).length, 1, "crossing again after recovery notifies again");
    });
});

describe("runway segment", () => {
    it("shows the days left at the range's burn after the spend", () => {
        assert.equal(
            plain({ ...FACTS, runwayDays: 36.06 }),
            "$42.50 · 7d $8.25 · ~36d left · CH 93% · 6.3% fail · ses $0.13",
        );
    });

    it("tints a short runway by how close the end is", () => {
        const tonesFor = (days: number) => {
            const recorded = recordingTheme();
            renderStatusLine(statusSegments({ ...FACTS, runwayDays: days }), {
                theme: recorded.theme,
                maxWidth: 200,
            });
            return recorded.tones;
        };
        assert.equal(tonesFor(36).find((entry) => entry.text === "~36d")?.tone, "text");
        assert.equal(tonesFor(5).find((entry) => entry.text === "~5.0d")?.tone, "warning");
        assert.equal(tonesFor(1.5).find((entry) => entry.text === "~1.5d")?.tone, "error");
    });

    it("drops the session first and the runway second when the line is narrow", () => {
        const { theme } = recordingTheme();
        const segments = statusSegments({ ...FACTS, runwayDays: 36.06 });
        assert.equal(
            renderStatusLine(segments, { theme, maxWidth: 56 }),
            "$42.50 · 7d $8.25 · ~36d left · CH 93% · 6.3% fail",
        );
        assert.equal(renderStatusLine(segments, { theme, maxWidth: 40 }), "$42.50 · 7d $8.25 · CH 93% · 6.3% fail");
    });
});

describe("renderStatusLine", () => {
    const at = (maxWidth: number, facts: StatusFacts = FACTS) => {
        const { theme } = recordingTheme();
        const line = renderStatusLine(statusSegments(facts), { theme, maxWidth });
        assert.ok(visibleWidth(line) <= maxWidth, `${visibleWidth(line)} columns do not fit ${maxWidth}`);
        return line;
    };

    it("keeps every fact when the line fits", () => {
        assert.equal(at(50), "$42.50 · 7d $8.25 · CH 93% · 6.3% fail · ses $0.13");
    });

    it("drops the least important fact first and the balance never", () => {
        assert.equal(at(49), "$42.50 · 7d $8.25 · CH 93% · 6.3% fail");
        assert.equal(at(26), "$42.50 · 7d $8.25 · CH 93%");
        assert.equal(at(17), "$42.50 · 7d $8.25");
        assert.equal(at(16), "$42.50", "the balance is the last thing to go");
    });

    it("truncates rather than overflowing when even the balance is too wide", () => {
        const line = at(4, { ...FACTS, balanceMicros: 1_234_567_890_000 });
        assert.equal(visibleWidth(line), 4);
        assert.ok(stripTerminalSequences(line).endsWith("…"));
    });
});

describe("readStatusConfig", () => {
    it("falls back to the defaults when nothing is configured", () => {
        for (const settings of [{}, undefined, null, { inferhub: "yes" }, { inferhub: { statusline: 7 } }]) {
            assert.deepEqual(readStatusConfig(settings), {
                enabled: true,
                range: "7d",
                intervalMs: 60_000,
                maxWidth: 56,
                lowBalanceUsd: 0,
                highSpendUsd: 0,
            });
        }
    });

    it("reads what the user set", () => {
        assert.deepEqual(
            readStatusConfig({
                inferhub: {
                    statusline: {
                        enabled: false,
                        range: "30d",
                        intervalMs: 90_000,
                        maxWidth: 40,
                        lowBalanceUsd: 5.5,
                        highSpendUsd: 25,
                    },
                },
            }),
            {
                enabled: false,
                range: "30d",
                intervalMs: 90_000,
                maxWidth: 40,
                lowBalanceUsd: 5.5,
                highSpendUsd: 25,
            },
        );
    });

    it("treats a negative or non-numeric threshold as off", () => {
        for (const bad of [-1, "5", null, Number.NaN, Number.POSITIVE_INFINITY]) {
            const config = readStatusConfig({ inferhub: { statusline: { lowBalanceUsd: bad, highSpendUsd: bad } } });
            assert.equal(config.lowBalanceUsd, 0);
            assert.equal(config.highSpendUsd, 0);
        }
    });

    it("clamps a poll that would hammer the API or a width a footer cannot hold", () => {
        const wild = readStatusConfig({ inferhub: { statusline: { intervalMs: 1, maxWidth: 4_000 } } });
        assert.equal(wild.intervalMs, 15_000);
        assert.equal(wild.maxWidth, 200);
        const slow = readStatusConfig({ inferhub: { statusline: { intervalMs: 86_400_000, maxWidth: 1 } } });
        assert.equal(slow.intervalMs, 600_000);
        assert.equal(slow.maxWidth, 16);
    });

    it("ignores a range the API does not offer", () => {
        assert.equal(readStatusConfig({ inferhub: { statusline: { range: "year" } } }).range, "7d");
    });
});

function serveStatus(overrides: Record<string, unknown> = {}) {
    const routes: Record<string, unknown> = {
        "/me/usage": fixture("account"),
        "/usage/logs": fixture("logs"),
        "/usage/logs?status=error": fixture("failures"),
        "/usage/cache-stats": fixture("cache"),
        ...overrides,
    };
    const calls: string[] = [];
    const send = (async (input: string | URL) => {
        const url = new URL(String(input));
        const path = url.pathname.replace(/^\/api/, "").replace(/^\/v1/, "");
        const key = url.searchParams.get("status") === "error" ? `${path}?status=error` : path;
        calls.push(key);
        const body = routes[key];
        if (body instanceof Error) throw body;
        return new Response(JSON.stringify(body ?? {}), {
            status: 200,
            headers: { "content-type": "application/json" },
        });
    }) as typeof fetch;
    return { send, calls };
}

function runner(send: typeof fetch, overrides: Partial<Parameters<typeof startStatusLine>[0]> = {}) {
    const published: (string | undefined)[] = [];
    const status = startStatusLine({
        apiKey: "test",
        config: { enabled: true, range: "7d", intervalMs: 600_000, maxWidth: 56, lowBalanceUsd: 0, highSpendUsd: 0 },
        theme: recordingTheme().theme,
        setStatus: (text) => published.push(text),
        send,
        ...overrides,
    });
    return { status, published };
}

describe("startStatusLine", () => {
    it("publishes the account once and reports it in plain text", async () => {
        const { send } = serveStatus();
        const { status, published } = runner(send);
        try {
            await status.refresh();
            assert.deepEqual(published, ["$42.50 · 7d $8.25 · ~36d left · CH 93% · 6.3% fail"]);
            assert.match(
                status.report(),
                /^\$42\.50 · 7d \$8\.25 · ~36d left · CH 93% · 6\.3% fail · ses \$0\.13 \(fetched \d+s ago\)$/,
            );
        } finally {
            status.stop();
        }
    });

    it("does not repaint the footer when the numbers are unchanged", async () => {
        const { send, calls } = serveStatus();
        const { status, published } = runner(send);
        try {
            await status.refresh();
            await status.refresh(true);
            assert.equal(published.length, 1, "one publish for two identical polls");
            assert.equal(calls.length, 8, "both polls still asked the API");
        } finally {
            status.stop();
        }
    });

    it("survives an endpoint that fails, then publishes when it recovers", async () => {
        const { send } = serveStatus({ "/me/usage": new Error("503 Service Unavailable on /me/usage") });
        const { status, published } = runner(send);
        try {
            await status.refresh();
            assert.deepEqual(published, [], "a failed balance is not a balance of zero");
            assert.match(status.report(), /503 Service Unavailable on \/me\/usage/);
        } finally {
            status.stop();
        }
    });

    it("keeps the balance when only a rate endpoint is down", async () => {
        const { send } = serveStatus({ "/usage/cache-stats": new Error("502 Bad Gateway on /usage/cache-stats") });
        const { status, published } = runner(send);
        try {
            await status.refresh();
            assert.deepEqual(published, ["$42.50 · 7d $8.25 · ~36d left · 6.3% fail · ses $0.13"]);
        } finally {
            status.stop();
        }
    });

    it("notifies once when a poll crosses a threshold", async () => {
        const { send } = serveStatus();
        const notes: { text: string; level: string }[] = [];
        const { status } = runner(send, {
            config: {
                enabled: true,
                range: "7d",
                intervalMs: 600_000,
                maxWidth: 56,
                lowBalanceUsd: 50,
                highSpendUsd: 0,
            },
            notify: (text, level) => notes.push({ text, level }),
        });
        try {
            await status.refresh();
            await status.refresh(true);
            assert.equal(notes.length, 1, "one notification for two polls below the threshold");
            assert.equal(notes[0]!.level, "error");
            assert.match(notes[0]!.text, /balance \$42\.50/);
        } finally {
            status.stop();
        }
    });

    it("skips a poll a moment after the last one, unless it is forced", async () => {
        const { send, calls } = serveStatus();
        const { status } = runner(send);
        try {
            await status.refresh();
            await status.refresh();
            assert.equal(calls.length, 4, "four requests, not eight");
            await status.refresh(true);
            assert.equal(calls.length, 8, "an explicit status check always asks");
        } finally {
            status.stop();
        }
    });

    it("collapses a burst of refreshes into one request set", async () => {
        let release = () => {};
        const gate = new Promise<void>((resolve) => (release = resolve));
        const { send } = serveStatus();
        const waited = (async (input: string | URL, init?: RequestInit) => {
            await gate;
            return send(input as never, init);
        }) as typeof fetch;
        const { status, published } = runner(waited);
        try {
            const first = status.refresh(true);
            const second = status.refresh(true);
            const third = status.refresh(true);
            release();
            await Promise.all([first, second, third]);
            assert.equal(published.length, 1);
        } finally {
            status.stop();
        }
    });

    it("stops polling and clears the fact when the session ends", async () => {
        const { send, calls } = serveStatus();
        const { status, published } = runner(send);
        await status.refresh();
        const before = calls.length;
        status.stop();
        await status.refresh();
        assert.equal(calls.length, before, "a stopped runner does not poll");
        assert.equal(published.at(-1), undefined, "stopping clears the footer fact");
    });
});
