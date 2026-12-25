import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, beforeAll, beforeEach, describe, it, vi } from "vitest";
import extension from "../index.ts";

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), "utf8"));

const BASE_URL = "https://api.inferhub.dev/v1";
const MODELS_URL = `${BASE_URL}/models`;
const COMBOS_URL = "https://inferhub.dev/api/combos";
const realFetch = globalThis.fetch;
const signal = new AbortController().signal;
const calls: { url: string; auth: string | undefined }[] = [];

// One entry per catalog rule: priced, namespaced, native api, alias, plain, image output, no id.
const catalog = {
    data: [
        {
            id: "glm-5.3",
            owned_by: "zhipu",
            modality: "text+image",
            input_token_limit: 200000,
            max_output_tokens: 32000,
            reasoning_levels: ["low", "medium", "high"],
            upstream_label: "GLM 5.3",
            pricing: { min_ask_in: 0.3, min_ask_out: 1.2, official_in: 0.5, official_out: 2 },
        },
        {
            id: "zhipu/glm-5.3",
            owned_by: "zhipu",
            modality: "text",
            input_token_limit: 100000,
            max_output_tokens: 16000,
            reasoning_levels: ["medium", "high", "max"],
            pricing: { min_ask_in: 0, official_in: 0.2, official_out: 0.8 },
        },
        {
            id: "cc/claude-haiku-4-5",
            owned_by: "cc",
            modality: "text",
            input_token_limit: 200000,
            max_output_tokens: 32000,
        },
        { id: "cx/gpt-6.1-sol", owned_by: "cx", modality: "text", reasoning_levels: ["low", "medium", "high"] },
        { id: "gpt-oss-20b", owned_by: "other", modality: "text" },
        { id: "alias/glm-5.3", owned_by: "alias" },
        { id: "plain", owned_by: "other", modality: "text", input_token_limit: 0, max_output_tokens: 0 },
        { id: "image-out", output_modality: "image" },
        { owned_by: "no-id" },
    ],
};

// A combo is not in /v1/models: it comes from the management API and lists its members by id or alias.
const comboFixture = [
    {
        slug: "fast",
        name: "Fast Combo",
        members: [
            { kind: "model", model: "zhipu/glm-5.3" },
            { kind: "alias", alias: "glm-5.3" },
            { kind: "model", model: "gone/removed" },
        ],
    },
    { slug: "empty", name: "Empty Combo", members: [{ kind: "model", model: "gone/removed" }] },
    { name: "Combo without a slug" },
];

let combos: unknown[] = [];
let combosStatus = 200;

/** Replaces fetch with a stub that serves `body` for the catalog and the `combos` variable for combos. */
function stubFetch(body: unknown, status = 200): void {
    globalThis.fetch = async (url: any, init: any) => {
        calls.push({ url, auth: init?.headers?.Authorization });
        const isCombos = url === COMBOS_URL;
        return new Response(JSON.stringify(isCombos ? combos : body), { status: isCombos ? combosStatus : status });
    };
}

type Handler = (event: any, context: any) => unknown;

/** What the fake host was handed: the provider, the command, and the lifecycle handlers. */
type Installed = { name: string; config: any; command: any; handlers: Map<string, Handler> };

/** Settings the fake host reports. */
let settings: Record<string, unknown> = {};

async function install(): Promise<Installed> {
    let provider: any;
    let command: any;
    const handlers = new Map<string, Handler>();
    await extension({
        registerProvider: (name: string, config: any) => (provider = { name, config }),
        registerCommand: (_name: string, registration: any) => (command = registration),
        on: (event: string, handler: Handler) => {
            handlers.set(event, handler);
            return () => {};
        },
        getSettings: () => settings,
    } as any);
    return { ...provider, command, handlers };
}

type Host = {
    /** Every `setStatus` call, in order: the line, then `undefined` when the runner stops. */
    statuses: (string | undefined)[];
    notifications: { message: string; type?: string }[];
    ctx: any;
};

/** The parts of `ExtensionCommandContext` the status wiring reads, plus what it published. */
function hostContext(mode: "tui" | "print" = "tui", apiKey: string | null = "test-key"): Host {
    const statuses: (string | undefined)[] = [];
    const notifications: { message: string; type?: string }[] = [];
    return {
        statuses,
        notifications,
        ctx: {
            mode,
            modelRegistry: { getApiKeyForProvider: async () => apiKey ?? undefined },
            ui: {
                theme: { fg: (_tone: string, text: string) => text, bold: (text: string) => text },
                setStatus: (_key: string, text: string | undefined) => statuses.push(text),
                notify: (message: string, type?: string) => notifications.push({ message, type }),
            },
        },
    };
}

/** Serves the four endpoints a status poll asks, from the same fixtures the dashboard uses. */
function serveStatus(overrides: Record<string, unknown> = {}): { urls: string[] } {
    const routes: Record<string, unknown> = {
        "/me/usage": fixture("account"),
        "/usage/logs": fixture("logs"),
        "/usage/logs?status=error": fixture("failures"),
        "/usage/cache-stats": fixture("cache"),
        ...overrides,
    };
    const urls: string[] = [];
    globalThis.fetch = (async (input: string | URL) => {
        const url = new URL(String(input));
        urls.push(url.href);
        const path = url.pathname.replace(/^\/api/, "").replace(/^\/v1/, "");
        const key = url.searchParams.get("status") === "error" ? `${path}?status=error` : path;
        return new Response(JSON.stringify(routes[key] ?? {}), {
            status: 200,
            headers: { "content-type": "application/json" },
        });
    }) as typeof fetch;
    return { urls };
}

/** Register the provider, then run the keyed refresh pi does right after startup. */
async function installWithCatalog(): Promise<{ name: string; config: any; models: any[] }> {
    stubFetch(catalog);
    const provider = await install();
    const models = await provider.config.refreshModels({
        allowNetwork: true,
        signal,
        credential: { type: "api_key", key: "startup-key" },
        publish: async () => {},
    });
    return { ...provider, models };
}

const noPublish = () => assert.fail("refresh must not publish without a network fetch");

beforeEach(() => {
    calls.length = 0;
    combos = [];
    combosStatus = 200;
    settings = {};
});

afterEach(() => {
    globalThis.fetch = realFetch;
});

describe("registration", () => {
    it("registers the provider without fetching models", async () => {
        stubFetch(catalog);
        const provider = await install();
        assert.equal(provider.name, "inferhub");
        assert.deepEqual(
            {
                name: provider.config.name,
                baseUrl: provider.config.baseUrl,
                apiKey: provider.config.apiKey,
                api: provider.config.api,
            },
            { name: "InferHub", baseUrl: BASE_URL, apiKey: "$INFERHUB_API_KEY", api: "openai-completions" },
        );
        assert.equal(provider.config.models, undefined);
        assert.deepEqual(calls, []);
    });

    it("fetches models and combos with the startup refresh key", async () => {
        combos = comboFixture;
        await installWithCatalog();
        assert.deepEqual(calls, [
            { url: MODELS_URL, auth: "Bearer startup-key" },
            { url: COMBOS_URL, auth: "Bearer startup-key" },
        ]);
    });

    it("keeps the catalog when the combos call fails", async () => {
        combos = [{ slug: "dropped" }];
        combosStatus = 500;
        const { models } = await installWithCatalog();
        assert.deepEqual(
            models.filter((model: any) => model.id.startsWith("combo/")),
            [],
        );
        assert.equal(models.length, 7);
    });
});

describe("model catalog", () => {
    let models: Record<string, any>;

    /** The mapped fields every catalog test pins, minus the api routing. */
    const shape = ({ name, input, cost, contextWindow, maxTokens, thinkingLevelMap }: any) => ({
        name,
        input,
        cost,
        contextWindow,
        maxTokens,
        thinkingLevelMap,
    });

    beforeAll(async () => {
        combos = comboFixture;
        combosStatus = 200;
        models = Object.fromEntries((await installWithCatalog()).models.map((model: any) => [model.id, model]));
    });

    it("lists one model per usable entry and resolvable combo", () => {
        assert.deepEqual(Object.keys(models), [
            "glm-5.3",
            "zhipu/glm-5.3",
            "cc/claude-haiku-4-5",
            "cx/gpt-6.1-sol",
            "gpt-oss-20b",
            "alias/glm-5.3",
            "plain",
            "combo/fast",
        ]);
    });

    it("maps limits, cheapest prices, modalities and advertised thinking levels", () => {
        assert.deepEqual(shape(models["glm-5.3"]), {
            name: "GLM 5.3",
            input: ["text", "image"],
            cost: { input: 0.3, output: 1.2, cacheRead: 0, cacheWrite: 0 },
            contextWindow: 200000,
            maxTokens: 32000,
            thinkingLevelMap: {
                off: "none",
                minimal: null,
                low: "low",
                medium: "medium",
                high: "high",
                xhigh: null,
                max: null,
            },
        });
    });

    it("defaults missing or zero limits and advertises the standard levels", () => {
        assert.deepEqual(shape(models["plain"]), {
            name: "plain",
            input: ["text"],
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
            contextWindow: 128000,
            maxTokens: 16384,
            thinkingLevelMap: {
                off: "none",
                minimal: "minimal",
                low: "low",
                medium: "medium",
                high: "high",
                xhigh: null,
                max: null,
            },
        });
    });

    it("routes Claude and GPT models through their native APIs", () => {
        assert.deepEqual(
            ["cc/claude-haiku-4-5", "cx/gpt-6.1-sol", "gpt-oss-20b", "glm-5.3"].map((id) => [
                models[id].api,
                models[id].baseUrl,
            ]),
            [
                ["anthropic-messages", "https://api.inferhub.dev"],
                ["openai-responses", undefined],
                [undefined, undefined],
                [undefined, undefined],
            ],
        );
    });

    it("keeps a namespaced duplicate as a model of its own", () => {
        assert.deepEqual(
            [models["zhipu/glm-5.3"].name, models["zhipu/glm-5.3"].thinkingLevelMap.max],
            ["zhipu/glm-5.3", "max"],
        );
    });

    it("merges an alias or a combo from its resolvable sources", () => {
        const merged = {
            input: ["text"], // every source must accept images
            cost: { input: 0, output: 0.8, cacheRead: 0, cacheWrite: 0 }, // 0 is a real price
            contextWindow: 100000,
            maxTokens: 16000,
            thinkingLevelMap: {
                off: "none",
                minimal: null,
                low: null,
                medium: "medium",
                high: "high",
                xhigh: null,
                max: null,
            },
        };
        assert.deepEqual(shape(models["alias/glm-5.3"]), { name: "GLM 5.3", ...merged });
        assert.deepEqual(shape(models["combo/fast"]), { name: "Fast Combo", ...merged });
    });
});

describe("refreshModels", () => {
    const apiKey = { type: "api_key", key: "secret" };

    it("serves the stored models offline without touching the network", async () => {
        stubFetch(catalog);
        const { config } = await install();
        assert.deepEqual(
            await config.refreshModels({
                allowNetwork: false,
                signal,
                stored: { models: [{ provider: "inferhub", id: "cached", name: "Cached" }] },
                publish: noPublish,
            }),
            [{ id: "cached", name: "Cached" }],
        );
        assert.deepEqual(calls, []);
    });

    it("keeps the known catalog without an api key", async () => {
        const { config, models } = await installWithCatalog();
        const before = calls.length;
        assert.deepEqual(
            await config.refreshModels({
                allowNetwork: true,
                signal,
                credential: { type: "oauth" },
                publish: noPublish,
            }),
            models,
        );
        assert.equal(calls.length, before);
    });

    it("keeps the known catalog when the signal is already aborted", async () => {
        const { config, models } = await installWithCatalog();
        const before = calls.length;
        const aborted = new AbortController();
        aborted.abort();
        assert.deepEqual(
            await config.refreshModels({
                allowNetwork: true,
                signal: aborted.signal,
                credential: apiKey,
                publish: noPublish,
            }),
            models,
        );
        assert.equal(calls.length, before);
    });

    it("keeps the previous models when every fetched entry maps away", async () => {
        const { config, models } = await installWithCatalog();
        stubFetch({ data: [{ id: "image-out", output_modality: "image" }, { owned_by: "no-id" }] });
        const published: unknown[] = [];
        assert.deepEqual(
            await config.refreshModels({
                allowNetwork: true,
                signal,
                credential: apiKey,
                publish: async (publication: unknown) => void published.push(publication),
            }),
            models,
        );
        assert.deepEqual(published, []);
    });

    it("publishes an empty catalog when upstream lists no entry", async () => {
        const { config } = await installWithCatalog();
        stubFetch({ data: [] });
        const published: any[] = [];
        assert.deepEqual(
            await config.refreshModels({
                allowNetwork: true,
                signal,
                credential: apiKey,
                publish: async (publication: any) => void published.push(publication),
            }),
            [],
        );
        assert.deepEqual(published[0].persist.models, []);
    });

    it("throws when the /v1/models fetch fails, so pi keeps the previous models", async () => {
        stubFetch({}, 500);
        const { config } = await install();
        await assert.rejects(
            config.refreshModels({ allowNetwork: true, signal, credential: apiKey, publish: noPublish }),
            /InferHub model catalog failed: 500/,
        );
    });

    it("fetches, persists and replaces the catalog with a keyed refresh", async () => {
        const { config } = await installWithCatalog();
        stubFetch({
            data: [
                { id: "fresh", owned_by: "x" },
                { id: "cc/claude-fresh", owned_by: "cc" },
            ],
        });
        const published: any[] = [];
        const refreshed = await config.refreshModels({
            allowNetwork: true,
            signal,
            credential: apiKey,
            publish: async (publication: any) => published.push(publication),
        });

        assert.deepEqual(
            refreshed.map((model: any) => model.id),
            ["fresh", "cc/claude-fresh"],
        );
        assert.deepEqual(
            calls.map((call) => [call.url, call.auth]),
            [
                [MODELS_URL, "Bearer startup-key"],
                [COMBOS_URL, "Bearer startup-key"],
                [MODELS_URL, "Bearer secret"],
                [COMBOS_URL, "Bearer secret"],
            ],
        );
        // The persist keeps each model's native api and only defaults the provider api and base url.
        assert.deepEqual(
            published[0].persist.models.map(({ id, api, baseUrl, provider }: any) => ({ id, api, baseUrl, provider })),
            [
                { id: "fresh", api: "openai-completions", baseUrl: BASE_URL, provider: "inferhub" },
                {
                    id: "cc/claude-fresh",
                    api: "anthropic-messages",
                    baseUrl: "https://api.inferhub.dev",
                    provider: "inferhub",
                },
            ],
        );
        assert.ok(published[0].persist.checkedAt <= Date.now());
        assert.deepEqual(
            (await config.refreshModels({ allowNetwork: false, signal, publish: noPublish })).map(
                (model: any) => model.id,
            ),
            ["fresh", "cc/claude-fresh"],
        );
    });
});

describe("status line", () => {
    /** A started session, as the host runs it: `session_start`, then the command or the shutdown. */
    const session = async (context: any) => {
        const installed = await install();
        await installed.handlers.get("session_start")!({}, context);
        return installed;
    };

    /** The first poll is background work, so the assertion has to wait for it. */
    const published = (host: Host) =>
        vi.waitFor(() => assert.deepEqual(host.statuses, ["$42.50 · 7d $8.25 · ~36d left · CH 93% · 6.3% fail"]));

    it("publishes the account to the footer when the session starts", async () => {
        serveStatus();
        const host = hostContext();
        await session(host.ctx);
        await published(host);
    });

    it("leaves a mode without a footer alone", async () => {
        const served = serveStatus();
        const host = hostContext("print");
        await session(host.ctx);
        assert.deepEqual(host.statuses, []);
        assert.deepEqual(served.urls, [], "no request is spent on a line nobody can see");
    });

    it("stays off when the user turned it off", async () => {
        settings = { inferhub: { statusline: { enabled: false } } };
        const served = serveStatus();
        const host = hostContext();
        await session(host.ctx);
        assert.deepEqual(host.statuses, []);
        assert.deepEqual(served.urls, []);
    });

    it("waits for a key instead of publishing a zero balance", async () => {
        const served = serveStatus();
        const host = hostContext("tui", null);
        await session(host.ctx);
        assert.deepEqual(host.statuses, []);
        assert.deepEqual(served.urls, []);
    });

    it("asks the range the user configured", async () => {
        settings = { inferhub: { statusline: { range: "30d" } } };
        const served = serveStatus();
        await session(hostContext().ctx);
        await vi.waitFor(() => assert.equal(served.urls.length, 4));
        const asked = served.urls.map((href) => {
            const url = new URL(href);
            return url.searchParams.get("range") ?? url.searchParams.get("window");
        });
        assert.deepEqual(asked, ["30d", "30d", "30d", "30d"]);
    });

    it("clears the fact when the session shuts down", async () => {
        serveStatus();
        const host = hostContext();
        const installed = await session(host.ctx);
        await published(host);
        installed.handlers.get("session_shutdown")!({}, host.ctx);
        assert.equal(host.statuses.at(-1), undefined);
    });

    it("replaces an earlier session's poller instead of stacking a second one", async () => {
        const served = serveStatus();
        const installed = await install();
        const first = hostContext();
        await installed.handlers.get("session_start")!({}, first.ctx);
        await published(first);
        const second = hostContext();
        await installed.handlers.get("session_start")!({}, second.ctx);
        await published(second);
        assert.equal(first.statuses.at(-1), undefined, "the replaced session's fact is cleared");
        const afterReplace = served.urls.length;
        await new Promise((resolve) => setTimeout(resolve, 50));
        assert.equal(served.urls.length, afterReplace, "only one poller is left asking");
        installed.handlers.get("session_shutdown")!({}, second.ctx);
        assert.equal(second.statuses.at(-1), undefined);
    });

    it("answers /inferhub status in one line without the dashboard", async () => {
        serveStatus();
        const host = hostContext();
        const installed = await session(host.ctx);
        await published(host);
        await installed.command.handler("status", host.ctx);
        assert.equal(host.notifications.length, 1);
        assert.match(host.notifications[0]!.message, /^\$42\.50 · 7d \$8\.25 · ~36d left · CH 93% · 6\.3% fail/);
        assert.equal(host.notifications[0]!.type, "info");
    });

    it("answers /inferhub status even with the footer line off", async () => {
        settings = { inferhub: { statusline: { enabled: false } } };
        serveStatus();
        const host = hostContext();
        const installed = await session(host.ctx);
        assert.deepEqual(host.statuses, []);
        await installed.command.handler("status", host.ctx);
        assert.equal(host.notifications.length, 1);
        assert.deepEqual(host.statuses, [], "a one-shot answer leaves the footer alone");
    });

    it("says why /inferhub status has no answer without a key", async () => {
        serveStatus();
        const host = hostContext("tui", null);
        const installed = await session(host.ctx);
        await installed.command.handler("status", host.ctx);
        assert.match(host.notifications[0]!.message, /\/login inferhub/);
        assert.equal(host.notifications[0]!.type, "warning");
    });

    it("answers /inferhub doctor with a health report", async () => {
        serveStatus();
        const host = hostContext();
        const installed = await install();
        await installed.command.handler("doctor", host.ctx);
        assert.equal(host.notifications.length, 1);
        const text = host.notifications[0]!.message;
        assert.match(text, /^InferHub doctor/);
        assert.match(text, /✓ API key\s+present/);
        assert.match(text, /Endpoints\s+7\/7 answered/);
        assert.match(text, /\/v1\/me\/usage/);
    });

    it("offers status and doctor beside the ranges in the completion list", async () => {
        const installed = await install();
        const complete = (prefix: string) => installed.command.getArgumentCompletions(prefix);
        assert.deepEqual(
            complete("")?.map((entry: any) => entry.value),
            ["status", "doctor", "today", "24h", "7d", "30d"],
        );
        assert.deepEqual(
            complete("s")?.map((entry: any) => entry.value),
            ["status"],
        );
        assert.deepEqual(
            complete("d")?.map((entry: any) => entry.value),
            ["doctor"],
        );
        assert.equal(complete("x"), null);
    });
});
