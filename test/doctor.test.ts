import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "vitest";
import { runDoctor, settingsNotes } from "../src/doctor.ts";

const NOW = Date.UTC(2025, 2, 14, 9, 30, 0);

let scratch: string | undefined;

function store(content: string | undefined): string {
    scratch = mkdtempSync(join(tmpdir(), "inferhub-doctor-"));
    const path = join(scratch, "models-store.json");
    if (content !== undefined) writeFileSync(path, content);
    return path;
}

afterEach(() => {
    if (scratch !== undefined) rmSync(scratch, { recursive: true, force: true });
    scratch = undefined;
});

const healthyStore = () =>
    store(
        JSON.stringify({
            inferhub: {
                models: [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }, { id: "e" }],
                checkedAt: NOW - 2 * 3_600_000,
            },
        }),
    );

function serve(routes: Record<string, number | Error> = {}) {
    const seen: { url: string; auth: string | undefined }[] = [];
    const send = (async (input: string | URL, init?: RequestInit) => {
        const url = new URL(String(input));
        const path = url.pathname.replace(/^\/api/, "").replace(/^\/v1/, "");
        seen.push({ url: String(input), auth: (init?.headers as Record<string, string> | undefined)?.Authorization });
        const answer = routes[path] ?? 200;
        if (answer instanceof Error) throw answer;
        return new Response(JSON.stringify({ data: [] }), {
            status: answer,
            headers: { "content-type": "application/json" },
        });
    }) as typeof fetch;
    return { send, seen };
}

describe("runDoctor", () => {
    it("passes when the key, catalog, settings and every endpoint are healthy", async () => {
        const { send, seen } = serve();
        const report = await runDoctor({
            apiKey: "test-key",
            settings: { inferhub: { statusline: { range: "30d" } } },
            storePath: healthyStore(),
            send,
            now: NOW,
        });
        assert.equal(report.ok, true);
        assert.equal(report.endpoints.length, 7);
        assert.equal(seen.length, 7, "one request per endpoint");
        assert.ok(seen.every((call) => call.auth === "Bearer test-key"));
        assert.ok(
            seen.some((call) => call.url.includes("/me/usage?window=30d")),
            "the probe follows the configured range",
        );
        const text = report.lines.join("\n");
        assert.match(text, /^InferHub doctor$/m);
        assert.match(text, /✓ API key\s+present/);
        assert.match(text, /✓ Catalog\s+5 models · checked 2h ago/);
        assert.match(text, /✓ Settings\s+statusline on · range 30d/);
        assert.match(text, /Endpoints\s+7\/7 answered/);
        assert.match(text, /✓ \/v1\/models\s+200/);
    });

    it("fails the report on a bad endpoint without hiding the rest", async () => {
        const { send } = serve({ "/topups": 502 });
        const report = await runDoctor({ apiKey: "k", settings: {}, storePath: healthyStore(), send, now: NOW });
        assert.equal(report.ok, false);
        const topups = report.endpoints.find((endpoint) => endpoint.label === "/api/topups")!;
        assert.equal(topups.ok, false);
        assert.equal(topups.status, 502);
        assert.match(report.lines.join("\n"), /✗ \/api\/topups\s+502.*HTTP 502/);
        assert.match(report.lines.join("\n"), /Endpoints\s+6\/7 answered/);
    });

    it("reports a network failure with its message and no status", async () => {
        const { send } = serve({ "/models": new Error("getaddrinfo ENOTFOUND api.inferhub.dev") });
        const report = await runDoctor({ apiKey: "k", settings: {}, storePath: healthyStore(), send, now: NOW });
        assert.equal(report.ok, false);
        const models = report.endpoints.find((endpoint) => endpoint.label === "/v1/models")!;
        assert.equal(models.status, undefined);
        assert.match(report.lines.join("\n"), /✗ \/v1\/models\s+---.*ENOTFOUND/);
    });

    it("skips the endpoints when there is no key", async () => {
        const { send, seen } = serve();
        const report = await runDoctor({ apiKey: undefined, settings: {}, storePath: healthyStore(), send, now: NOW });
        assert.equal(report.ok, false);
        assert.equal(seen.length, 0, "no key means no requests");
        assert.deepEqual(report.endpoints, []);
        const text = report.lines.join("\n");
        assert.match(text, /✗ API key\s+missing/);
        assert.match(text, /Endpoints\s+skipped — no API key/);
    });

    it("treats a missing or empty catalog entry as not yet refreshed, not as a failure", async () => {
        const missing = await runDoctor({
            apiKey: "k",
            settings: {},
            storePath: store(undefined),
            send: serve().send,
            now: NOW,
        });
        assert.match(missing.lines.join("\n"), /✓ Catalog\s+no stored catalog yet/);

        const other = await runDoctor({
            apiKey: "k",
            settings: {},
            storePath: store(JSON.stringify({ other: { models: [{}] } })),
            send: serve().send,
            now: NOW,
        });
        assert.match(other.lines.join("\n"), /✓ Catalog\s+no inferhub entry yet/);
    });

    it("flags a corrupt store or an empty model list", async () => {
        const corrupt = await runDoctor({
            apiKey: "k",
            settings: {},
            storePath: store("{not json"),
            send: serve().send,
            now: NOW,
        });
        assert.equal(corrupt.ok, false);
        assert.match(corrupt.lines.join("\n"), /✗ Catalog\s+.* not valid JSON/);

        const empty = await runDoctor({
            apiKey: "k",
            settings: {},
            storePath: store(JSON.stringify({ inferhub: { models: [] } })),
            send: serve().send,
            now: NOW,
        });
        assert.equal(empty.ok, false);
        assert.match(empty.lines.join("\n"), /✗ Catalog\s+0 models stored/);
    });

    it("puts a settings problem in the report without hiding the effective values", async () => {
        const report = await runDoctor({
            apiKey: "k",
            settings: { inferhub: { statusline: { intervalMs: 1, nope: true } } },
            storePath: healthyStore(),
            send: serve().send,
            now: NOW,
        });
        assert.equal(report.ok, false);
        const text = report.lines.join("\n");
        assert.match(text, /✗ Settings\s+statusline on · range 7d · every 15000ms/);
        assert.match(text, /unknown key ignored: nope/);
        assert.match(text, /intervalMs 1 is outside 15000…600000; using 15000/);
    });
});

describe("settingsNotes", () => {
    it("says nothing about an absent or valid statusline block", () => {
        for (const settings of [
            {},
            undefined,
            { inferhub: {} },
            { inferhub: { statusline: {} } },
            {
                inferhub: {
                    statusline: {
                        enabled: false,
                        range: "30d",
                        intervalMs: 90_000,
                        maxWidth: 40,
                        lowBalanceUsd: 5,
                        highSpendUsd: 0,
                    },
                },
            },
        ]) {
            assert.deepEqual(settingsNotes(settings), []);
        }
    });

    it("names a statusline block that is not an object", () => {
        assert.deepEqual(settingsNotes({ inferhub: { statusline: 7 } }), [
            "inferhub.statusline is not an object, so the defaults are in use",
        ]);
    });

    it("names each value that fell back to its default", () => {
        const notes = settingsNotes({
            inferhub: {
                statusline: {
                    enabled: "yes",
                    range: "year",
                    intervalMs: 86_400_000,
                    maxWidth: 4,
                    lowBalanceUsd: -1,
                    highSpendUsd: "10",
                },
            },
        });
        assert.equal(notes.length, 6);
        assert.ok(notes.some((note) => /enabled is not a boolean; using true/.test(note)));
        assert.ok(notes.some((note) => /range "year" is not one of today\|24h\|7d\|30d; using 7d/.test(note)));
        assert.ok(notes.some((note) => /intervalMs 86400000 is outside 15000…600000; using 600000/.test(note)));
        assert.ok(notes.some((note) => /maxWidth 4 is outside 16…200; using 16/.test(note)));
        assert.ok(notes.some((note) => /lowBalanceUsd is not a non-negative number; using 0/.test(note)));
        assert.ok(notes.some((note) => /highSpendUsd is not a non-negative number; using 0/.test(note)));
    });
});
