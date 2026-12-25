import { join } from "node:path";
import { catalogRefresh, fetchModelList, OPENAI_COMPAT, providerPersist } from "./src/catalog.ts";
import { runDoctor } from "./src/doctor.ts";
import { ANTHROPIC_URL, INFERENCE_URL, MANAGEMENT_URL } from "./src/endpoints.ts";
import { readStatusConfig, startStatusLine, type StatusRunner } from "./src/status-line.ts";
import { RANGES, type Range } from "./src/usage-api.ts";
import { usageView } from "./src/usage-view.ts";
import type { ThinkingLevel, ThinkingLevelMap } from "@earendil-works/pi-ai";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import type {
    ExtensionAPI,
    ExtensionCommandContext,
    ExtensionContext,
    ProviderModelConfig,
} from "@earendil-works/pi-coding-agent";

type CatalogEntry = {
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

type ComboEntry = {
    slug?: unknown;
    name?: unknown;
    members?: { kind?: unknown; model?: unknown; alias?: unknown }[];
};

const API = "openai-completions";
const PI_THINKING_LEVELS = [
    "minimal",
    "low",
    "medium",
    "high",
    "xhigh",
    "max",
] as const satisfies readonly ThinkingLevel[];

const COMPAT = {
    ...OPENAI_COMPAT,
    supportsReasoningEffort: true,
} as const;

function parseRange(argument: string): Range | undefined {
    const wanted = argument.trim().toLowerCase();
    return RANGES.find((range) => range === wanted);
}

async function openUsage(argument: string, context: ExtensionCommandContext): Promise<void> {
    if (context.mode !== "tui") return context.ui.notify("The usage dashboard needs the interactive TUI.", "warning");
    const apiKey = await context.modelRegistry.getApiKeyForProvider("inferhub");
    if (!apiKey) return context.ui.notify("No InferHub API key: run /login inferhub first.", "warning");
    await context.ui.custom(
        (tui, theme, keys, done) => usageView({ tui, theme, keys, done, apiKey, initialRange: parseRange(argument) }),
        { overlay: true, overlayOptions: { width: "100%", maxHeight: "100%", row: 0, col: 0 } },
    );
}

/**
 * Runs the footer pump for this session, replacing one left over from a previous session in the same process.
 *
 * TUI only: `pi -p` and the rpc modes have no footer to fill, and four requests per invocation is not a fact
 * anyone asked to pay for.
 */
async function watchAccount(
    pi: ExtensionAPI,
    context: ExtensionContext,
    previous: StatusRunner | undefined,
): Promise<StatusRunner | undefined> {
    previous?.stop();
    const config = readStatusConfig(pi.getSettings());
    if (!config.enabled || context.mode !== "tui") return undefined;
    const apiKey = await context.modelRegistry.getApiKeyForProvider("inferhub");
    // No key yet: a later login starts the watch, and until then the footer simply has no InferHub fact.
    if (!apiKey) return undefined;
    const runner = startStatusLine({
        apiKey,
        config,
        theme: context.ui.theme,
        setStatus: (text) => context.ui.setStatus("inferhub", text),
        notify: (text, level) => context.ui.notify(text, level),
    });
    void runner.refresh(true);
    return runner;
}

/**
 * `/inferhub doctor` answers whether the key, the stored catalog, the settings and every endpoint are healthy.
 * It is explicit, so it is allowed to spend one request per endpoint.
 */
async function runDoctorCommand(pi: ExtensionAPI, context: ExtensionCommandContext): Promise<void> {
    const apiKey = await context.modelRegistry.getApiKeyForProvider("inferhub");
    const report = await runDoctor({
        apiKey: apiKey ?? undefined,
        settings: pi.getSettings(),
        storePath: join(getAgentDir(), "models-store.json"),
    });
    context.ui.notify(report.lines.join("\n"), report.ok ? "info" : "warning");
}

/**
 * `/inferhub` opens the dashboard, `/inferhub status` answers the same question in one line without the screen,
 * `/inferhub doctor` checks the wiring, and `/inferhub today|24h|7d|30d` opens the dashboard already on that range.
 *
 * `status` works with the footer line switched off: it builds a one-shot runner for the answer and drops it, so
 * turning the line off hides the footer fact and nothing else.
 */
async function runCommand(
    pi: ExtensionAPI,
    argument: string,
    context: ExtensionCommandContext,
    status: () => StatusRunner | undefined,
): Promise<void> {
    const choice = argument.trim().toLowerCase();
    if (choice === "doctor") return runDoctorCommand(pi, context);
    if (choice !== "status") return openUsage(argument, context);
    const existing = status();
    if (existing) {
        await existing.refresh(true);
        return context.ui.notify(existing.report(), "info");
    }
    const apiKey = await context.modelRegistry.getApiKeyForProvider("inferhub");
    if (!apiKey) return context.ui.notify("No InferHub API key: run /login inferhub first.", "warning");
    const oneShot = startStatusLine({
        apiKey,
        config: readStatusConfig(pi.getSettings()),
        theme: context.ui.theme,
        // The answer is the notification, so the footer is left exactly as it was.
        setStatus: () => {},
    });
    await oneShot.refresh(true);
    context.ui.notify(oneShot.report(), "info");
    oneShot.stop();
}

function thinkingLevelMap(advertised: string[]): ThinkingLevelMap {
    const map: ThinkingLevelMap = { off: "none" };
    for (const level of PI_THINKING_LEVELS) {
        const supported = advertised.length > 0 ? advertised.includes(level) : level !== "xhigh" && level !== "max";
        map[level] = supported ? level : null;
    }
    return map;
}

function normalizeName(id: string): string {
    return (id.split("/").pop() ?? id).toLowerCase().replace(/[^a-z0-9]/g, "");
}

function smallest(sources: CatalogEntry[], value: (entry: CatalogEntry) => unknown, fallback: number): number {
    const numbers = sources
        .map(value)
        .filter((entry): entry is number => typeof entry === "number" && Number.isFinite(entry) && entry >= 0);
    return numbers.length > 0 ? Math.min(...numbers) : fallback;
}

function commonLevels(sources: CatalogEntry[]): string[] {
    const [first = [], ...rest] = sources.map((entry): string[] =>
        Array.isArray(entry.reasoning_levels)
            ? entry.reasoning_levels.filter((level): level is string => typeof level === "string")
            : [],
    );
    return first.filter((level) => rest.every((levels) => levels.includes(level)));
}

function toPiModel(
    entry: CatalogEntry,
    members: CatalogEntry[],
    displayName?: string,
): ProviderModelConfig | undefined {
    if (typeof entry.id !== "string" || !entry.id || entry.output_modality === "image") return undefined;

    const sources = members.length > 0 ? members : [entry];
    const label = sources.find(
        (source) => typeof source.upstream_label === "string" && source.upstream_label,
    )?.upstream_label;
    // A combo is routed by the provider, not by whatever its slug looks like.
    const bare = entry.id.startsWith("combo/") ? "" : entry.id.split("/").at(-1)!.toLowerCase();

    return {
        ...(bare.startsWith("claude") ? { api: "anthropic-messages", baseUrl: ANTHROPIC_URL } : {}),
        ...(/^gpt-\d/.test(bare) ? { api: "openai-responses" } : {}),
        id: entry.id,
        name: displayName ?? (typeof label === "string" ? label : entry.id),
        reasoning: true,
        thinkingLevelMap: thinkingLevelMap(commonLevels(sources)),
        input: sources.every((source) => typeof source.modality === "string" && source.modality.includes("image"))
            ? ["text", "image"]
            : ["text"],
        cost: {
            input: smallest(sources, (source) => source.pricing?.min_ask_in ?? source.pricing?.official_in, 0),
            output: smallest(sources, (source) => source.pricing?.min_ask_out ?? source.pricing?.official_out, 0),
            cacheRead: 0,
            cacheWrite: 0,
        },
        // A 0 limit is missing data, unlike a 0 price, so it falls back to the default.
        contextWindow: smallest(sources, (source) => source.input_token_limit || undefined, 128000),
        maxTokens: smallest(sources, (source) => source.max_output_tokens || undefined, 16384),
        compat: { ...COMPAT },
    };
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

// An alias borrows the entries sharing its name; anything else stands for itself.
function sourcesFor(entry: CatalogEntry, byName: Map<string, CatalogEntry[]>): CatalogEntry[] {
    const group =
        entry.owned_by === "alias" && typeof entry.id === "string" ? byName.get(normalizeName(entry.id)) : undefined;
    return group?.length ? group : [entry];
}

function buildModels(entries: CatalogEntry[]): ProviderModelConfig[] {
    const byName = groupByName(entries);
    return entries.flatMap((entry) => {
        const model = toPiModel(entry, sourcesFor(entry, byName));
        return model ? [model] : [];
    });
}

// Combos are only listed by the management API and are routed as "combo/<slug>".
function buildComboModels(entries: CatalogEntry[], combos: ComboEntry[]): ProviderModelConfig[] {
    const byName = groupByName(entries);
    const byId = new Map(
        entries.flatMap((entry) => (typeof entry.id === "string" ? [[entry.id, entry] as const] : [])),
    );
    return combos.flatMap((combo) => {
        if (typeof combo.slug !== "string" || !combo.slug) return [];
        const members = (Array.isArray(combo.members) ? combo.members : []).flatMap((member) => {
            const id = member.kind === "alias" ? member.alias : member.model;
            const entry = typeof id === "string" ? byId.get(id) : undefined;
            return entry ? sourcesFor(entry, byName) : [];
        });
        // Without a single known member the combo has no limits, prices or api to offer.
        if (members.length === 0) return [];
        const model = toPiModel(
            { id: `combo/${combo.slug}` },
            members,
            typeof combo.name === "string" ? combo.name : undefined,
        );
        return model ? [model] : [];
    });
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

// undefined means the catalog answered and nothing in it was usable, which is not an empty catalog.
async function fetchCatalog(apiKey: string, signal: AbortSignal): Promise<ProviderModelConfig[] | undefined> {
    const [entries, combos] = await Promise.all([
        fetchModelList<CatalogEntry>(`${INFERENCE_URL}/models`, "InferHub model catalog", { apiKey, signal }),
        // Combos are a bonus: the management API can rate-limit or fail without costing us the catalog.
        fetchCombos(apiKey, signal).catch(() => []),
    ]);
    const models = [...buildModels(entries), ...buildComboModels(entries, combos)];
    if (entries.length > 0 && models.length === 0) return undefined;
    return models;
}

// pi refreshes the catalog itself right after startup, through refreshModels below.
export default function (pi: ExtensionAPI) {
    let registry: ProviderModelConfig[] = [];
    let status: StatusRunner | undefined;

    pi.on("session_start", async (_event, context) => {
        status = await watchAccount(pi, context, status);
    });

    pi.on("session_shutdown", () => {
        status?.stop();
        status = undefined;
    });

    pi.registerCommand("inferhub", {
        description:
            "InferHub balance, spend and cache rates: /inferhub [status|doctor|today|24h|7d|30d]. `status` prints one line without the dashboard; `doctor` checks the key, catalog, settings and endpoints.",
        getArgumentCompletions: (prefix) => {
            const typed = prefix.trim().toLowerCase();
            const matches = ["status", "doctor", ...RANGES].filter((choice) => choice.startsWith(typed));
            return matches.length === 0 ? null : matches.map((choice) => ({ value: choice, label: choice }));
        },
        handler: (argument, context) => runCommand(pi, argument, context, () => status),
    });

    pi.registerProvider("inferhub", {
        name: "InferHub",
        baseUrl: INFERENCE_URL,
        apiKey: "$INFERHUB_API_KEY",
        api: API,
        refreshModels: catalogRefresh<ProviderModelConfig>({
            fallback: () => registry,
            // No api key yet: skip the refresh instead of publishing an empty catalog.
            fetch: async (apiKey, signal) => {
                if (!apiKey) return undefined;
                const models = await fetchCatalog(apiKey, signal);
                // An unusable catalog must not replace one that worked: pi persists whatever this returns.
                if (!models) return undefined;
                return (registry = models);
            },
            persist: providerPersist("inferhub", API, INFERENCE_URL),
        }),
    });
}
