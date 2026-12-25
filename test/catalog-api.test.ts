import { describe, expect, it, vi } from "vitest";
import {
    buildCatalogRows,
    filterAndSortCatalog,
    formatCatalogPrice,
    formatThinkLevels,
    loadCatalog,
    type CatalogEntry,
    type ComboEntry,
} from "../src/catalog-api.ts";

const SAMPLE_ENTRIES: CatalogEntry[] = [
    {
        id: "openai/gpt-5-mini",
        owned_by: "openai",
        input_token_limit: 400_000,
        reasoning_levels: ["low", "medium", "high"],
        pricing: { min_ask_in: 0.25, min_ask_out: 2.0, official_in: 0.5, official_out: 2.5 },
    },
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
    {
        id: "vendor/unpriced",
        owned_by: "vendor",
        input_token_limit: 128_000,
    },
    {
        id: "vendor/image-gen",
        owned_by: "vendor",
        output_modality: "image",
        pricing: { min_ask_in: 0.01, min_ask_out: 0.01 },
    },
];

const SAMPLE_COMBOS: ComboEntry[] = [
    {
        slug: "fast-cheap",
        name: "Fast Cheap",
        members: [
            { kind: "model", model: "deepseek/deepseek-chat" },
            { kind: "model", model: "google/gemini-2.5-flash" },
        ],
    },
    {
        slug: "orphan",
        members: [{ kind: "model", model: "does/not-exist" }],
    },
];

describe("buildCatalogRows", () => {
    it("skips image-only models and orphan combos, keeping valid models and combos", () => {
        const data = buildCatalogRows(SAMPLE_ENTRIES, SAMPLE_COMBOS);
        expect(data.modelsCount).toBe(4);
        expect(data.combosCount).toBe(1);
        expect(data.rows.map((row) => row.id)).toEqual([
            "openai/gpt-5-mini",
            "deepseek/deepseek-chat",
            "google/gemini-2.5-flash",
            "vendor/unpriced",
            "combo/fast-cheap",
        ]);
        const combo = data.rows.find((row) => row.id === "combo/fast-cheap");
        expect(combo?.isCombo).toBe(true);
        expect(combo?.by).toBe("combo (2)");
        expect(combo?.askIn).toBe(0.14);
        expect(combo?.askOut).toBe(0.28);
        expect(combo?.reasoningLevels).toEqual([]);
    });

    it("computes discount percentage from ask vs official prices", () => {
        const data = buildCatalogRows(SAMPLE_ENTRIES, []);
        const flash = data.rows.find((row) => row.id === "google/gemini-2.5-flash");
        expect(flash?.discountPct).toBeCloseTo(50, 5);
        const unpriced = data.rows.find((row) => row.id === "vendor/unpriced");
        expect(unpriced?.discountPct).toBeUndefined();
    });
});

describe("filterAndSortCatalog", () => {
    const data = buildCatalogRows(SAMPLE_ENTRIES, SAMPLE_COMBOS);

    it("sorts cheapest by 1:1 sum of askIn + askOut with unpriced rows always last", () => {
        const sorted = filterAndSortCatalog(data.rows, "all", "cheapest");
        expect(sorted.map((row) => row.id)).toEqual([
            "combo/fast-cheap",
            "deepseek/deepseek-chat",
            "google/gemini-2.5-flash",
            "openai/gpt-5-mini",
            "vendor/unpriced",
        ]);
    });

    it("sorts by discount descending with unpriced rows last", () => {
        const sorted = filterAndSortCatalog(data.rows, "all", "discount");
        expect(sorted.at(-1)?.id).toBe("vendor/unpriced");
        expect(sorted[0]?.discountPct).toBeGreaterThanOrEqual(sorted[1]?.discountPct ?? 0);
    });

    it("sorts by context descending and name ascending", () => {
        const byContext = filterAndSortCatalog(data.rows, "all", "context");
        expect(byContext[0]?.id).toBe("google/gemini-2.5-flash");
        const byName = filterAndSortCatalog(data.rows, "all", "name");
        expect(byName[0]?.id).toBe("combo/fast-cheap");
        expect(byName.at(-1)?.id).toBe("vendor/unpriced");
    });

    it("filters discounted, reasoning, and combos correctly", () => {
        expect(filterAndSortCatalog(data.rows, "discounted", "name").every((row) => (row.discountPct ?? 0) > 0)).toBe(
            true,
        );
        expect(filterAndSortCatalog(data.rows, "reasoning", "name").map((row) => row.id)).toEqual([
            "google/gemini-2.5-flash",
            "openai/gpt-5-mini",
        ]);
        expect(filterAndSortCatalog(data.rows, "combos", "name").map((row) => row.id)).toEqual(["combo/fast-cheap"]);
    });
});

describe("formatting helpers", () => {
    it("formats thinking levels compactly", () => {
        expect(formatThinkLevels([])).toBe("-");
        expect(formatThinkLevels(["minimal", "low", "medium", "high", "xhigh", "max"])).toBe("Min/L/M/H/XH/Max");
    });

    it("formats prices in USD and IDR", () => {
        expect(formatCatalogPrice(undefined, 16800, false)).toBe("-");
        expect(formatCatalogPrice(0.15, 16800, false)).toBe("$0.15");
        expect(formatCatalogPrice(0.0042, 16800, false)).toBe("$0.0042");
        expect(formatCatalogPrice(0.15, 16800, true)).toBe("Rp2.520");
    });
});

describe("loadCatalog", () => {
    it("keeps catalog rows when the combos endpoint fails", async () => {
        const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
            const url = String(input);
            if (url.endsWith("/models")) {
                return new Response(JSON.stringify({ data: SAMPLE_ENTRIES }), { status: 200 });
            }
            return new Response("unavailable", { status: 503 });
        });
        try {
            const data = await loadCatalog({ apiKey: "test-key", signal: new AbortController().signal });
            expect(data.modelsCount).toBe(4);
            expect(data.combosCount).toBe(0);
        } finally {
            fetchSpy.mockRestore();
        }
    });
});
