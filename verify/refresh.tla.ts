import { providerPersist } from "../src/catalog.ts";

/**
 * The refresh protocol of index.ts:254-264 and 296-307 and src/catalog.ts:32-54, transcribed with one action
 * per await so the checker can sit between them. TLA-ts cannot call this code itself: index.ts's only export
 * is the default factory, whose ExtensionAPI parameter it cannot enumerate, and the function catalogRefresh
 * returns is async, which it runs as a single step or skips. So the decision table lives here, while
 * providerPersist at src/catalog.ts:82 is the real one.
 *
 * Each list carries the upstream that last wrote it, so "a failure never empties the catalog" stays checkable
 * after later steps move on. Verified against the pre-fix code: both invariants below were violated whenever
 * an upstream fetch mapped to zero models, and both hold now that index.ts:262 reports that as undefined.
 */

type Api = "openai-completions" | "anthropic-messages";
type Base = "https://api.inferhub.dev/v1" | "api.inferhub.dev";
type Model = { id: "m1" | "m2"; api?: Api; baseUrl?: Base };
type Persisted = { id: "m1" | "m2"; api: Api; baseUrl: Base; provider: "inferhub" };
/** src/catalog.ts:44-46: whether pi allows the network, and what credential it hands over. */
type Mode = "keyed" | "unkeyed" | "offline" | "aborted";
/**
 * What options.fetch resolves to at src/catalog.ts:47. "unusable" is index.ts:262 returning undefined because
 * entries arrived and none survived mapping; "threw" is a rejected fetchModelList. None is a "none" fetch.
 */
type Upstream = "full" | "models_only" | "empty" | "unusable" | "threw";
type Source = Upstream | "none";

const PROVIDER = "inferhub";
const API = "openai-completions";
const BASE_URL = "https://api.inferhub.dev/v1";

// src/catalog.ts:82, with the arguments index.ts:306 passes.
const persist = providerPersist<Model>(PROVIDER, API, BASE_URL) as unknown as (models: Model[]) => Persisted[];

// index.ts:268 `let registry`, the fallback index.ts:297 hands to catalogRefresh.
let registry: Model[] = [];
let registryFrom: Source = "none";
// The value index.ts:304 returns; pi installs it verbatim as the provider's model list.
let piModels: Model[] = [];
let piModelsFrom: Source = "none";
// pi's model store for this provider, read at src/catalog.ts:42 and replaced at src/catalog.ts:49.
let stored: Persisted[] | null = null;
let storedFrom: Source = "none";
// The fetch this refresh performed, "none" when it never reached the network.
let lastFetch: Source = "none";
// src/catalog.ts:49-51 publishes at most once per refresh.
let publishes = 0;

const fetchedFor = (upstream: Upstream): Model[] => {
    if (upstream === "empty") return [];
    if (upstream === "models_only") return [{ id: "m1" }];
    return [{ id: "m1" }, { id: "m2" }];
};

export const seedStore = () => {
    stored = [
        { id: "m1", api: API, baseUrl: BASE_URL, provider: PROVIDER },
        { id: "m2", api: API, baseUrl: BASE_URL, provider: PROVIDER },
    ];
    storedFrom = "full";
};

export const refresh = (mode: Mode, upstream: Upstream) => {
    lastFetch = "none";
    publishes = 0;

    // src/catalog.ts:42 strips pi's provider field from every stored model.
    const reused: Model[] = (stored === null ? [] : stored).map(({ provider: _provider, ...model }) => model);
    // src/catalog.ts:43: the store wins, index.ts:297's registry is only the fallback.
    const known = reused.length > 0 ? reused : registry;
    const knownFrom = reused.length > 0 ? storedFrom : registryFrom;
    // src/catalog.ts:44.
    if (mode === "offline" || mode === "aborted") {
        piModels = known;
        piModelsFrom = knownFrom;
        return;
    }
    // src/catalog.ts:46-47, then index.ts:300: without a key the fetch resolves undefined.
    if (mode !== "keyed") {
        piModels = known;
        piModelsFrom = knownFrom;
        return;
    }
    lastFetch = upstream;
    // index.ts:301-303 turns an unusable catalog into undefined; index.ts:299-305 leaves registry alone when
    // fetchModelList rejects and hands the rejection to pi.
    if (upstream === "unusable" || upstream === "threw") {
        piModels = known;
        piModelsFrom = knownFrom;
        return;
    }
    registry = fetchedFor(upstream);
    registryFrom = upstream;
    // src/catalog.ts:48: `if (!models)` rejects undefined only, so an empty list publishes as-is.
    stored = persist(registry);
    storedFrom = upstream;
    publishes = 1;
    piModels = registry;
    piModelsFrom = upstream;
};

/** pi-ai models.d.ts on refreshModels: "Implementations retain their previous list on failure". */
export const anUnusableFetchNeverEmptiesTheCatalog = () => piModels.length > 0 || piModelsFrom !== "unusable";

/** src/catalog.ts:49 replaces pi's store, so publishing an unusable catalog would wipe the next session. */
export const anUnusableFetchNeverEmptiesTheStore = () =>
    stored === null || stored.length > 0 || storedFrom !== "unusable";

/** index.ts:303 returns before persisting, so an unusable catalog never rewrites pi's store. */
export const anUnusableFetchNeverPublishes = () => lastFetch !== "unusable" || publishes === 0;

/** Deliberate: an upstream that lists no entry is published as an empty catalog, not masked. */
export const anEmptyUpstreamPublishes = () => lastFetch !== "empty" || publishes === 1;

/** src/catalog.ts:82 fills the fields a later session needs to route a persisted model. */
export const persistedModelsAreRoutable = () =>
    stored === null ||
    stored.every((row) => row.provider === PROVIDER && row.api !== undefined && row.baseUrl !== undefined);

/** Combos are best effort: their failure never costs a model that was fetched beside them. */
export const combosFailureKeepsTheModels = () => lastFetch !== "models_only" || piModels.length > 0;
