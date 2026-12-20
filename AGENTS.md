# AGENTS.md

Pi extension that registers the `inferhub` provider with a live model catalog. `README.md` owns the behavior; this file owns how to work in this repo.

## Communication

- **Language**: communication uses clear, concise, professional Indonesian (Bahasa Indonesia).
- **Scope**: the Indonesian rule covers user-facing responses, explanations, and conversational output. Technical artifacts MUST stay English: code comments, commit messages, identifiers, and documentation files. `README.md` is English because it ships on npm. Switch only when explicitly instructed.
- **Tone**: formal yet friendly, authoritative, pragmatic, mentorship-oriented. Write as a veteran senior principal engineer mentoring the next owner.
- **Format**: clean structure with bullet points, comparison tables, ASCII diagrams, and code blocks as needed.

## Commands

| Intent                     | Command                                                  | Notes                                             |
| :------------------------- | :------------------------------------------------------- | :------------------------------------------------ |
| Test                       | `npm test`                                               | Vitest, `test/**/*.test.ts` only                  |
| Typecheck                  | `npm run check`                                          | `tsc --noEmit`                                    |
| Format                     | `npm run format`                                         | Prettier: 4 spaces, width 120, JSON 2             |
| Inspect catalog            | `pi -e ./index.ts --list-models inferhub`                | Needs `INFERHUB_API_KEY` for a fresh fetch        |
| Check the refresh protocol | `cd verify && npx -y tla refresh.tla.ts -noTE -continue` | `-continue` prints every violation, not the first |

Run `npm run check` and `npm test` after a change. Prettier is the style authority; never reflow code by hand against it.

## Boundaries

**NEVER**

- Add a runtime dependency. The extension must run with pi alone; the only `dependencies` entry stays empty and `@earendil-works/pi-coding-agent` stays a peer.
- Edit or "clean up" `src/catalog.ts` beyond what a caller needs. It is an attributed MIT copy of `@deathbeam/pi-shared@0.2.0`; upstream parity keeps the diff explainable.
- Rename or relocate `index.ts`. It is the single path `pi.extensions` names, and its default export must stay `(pi: ExtensionAPI) => void`.
- Reach the network from a test. Tests stub `globalThis.fetch`; a real request makes them flaky and slow.
- Move behavior out of `README.md` into this file. Duplicated prose costs tokens and drifts.

**ALWAYS**

- Import with an explicit `.ts` extension (`allowImportingTsExtensions` is on, `moduleResolution: bundler`).
- Add every new runtime file to the `files` array in `package.json`, or it never ships.
- Keep catalog semantics under test. Alias merging, combo routing, cheapest-price and fallback-limit rules are the product; `test/inferhub.test.ts` pins them.
- Drive the dashboard through `usageView` in tests, never through a hand-built line. `test/usage-view.test.ts` renders the real view against `test/fixtures`, so a screen assertion pins how the view reads the API's own aggregates.
- Keep every figure in the fixtures consistent with the API's own aggregates. The failure rate divides the API's failure total by the unfiltered range total, the code breakdown counts only the newest 100 failed rows, and `Avg/hit` follows `eligibleCachedTokens`, not all cached tokens.
- Send printable keys down the `matchesKey` path in any code that reads terminal input. `data === "c"` works in a legacy terminal and silently fails under the Kitty keyboard protocol, where `c` arrives as `\x1b[99u`.
- Assert what a render produced, not that it fit the terminal. `render()` ends in `clip()`, so a width assertion passes on output that was truncated to nothing.
- Build the footer line through `statusSegments` and `renderStatusLine`, never as a literal. `test/status-line.test.ts` pins the order, the precision, the tone thresholds and the drop ladder; a hardcoded string pins none of them and breaks on the first wording change.
- Publish through `ctx.ui.setStatus` only. A footer component would fight the host's own footer and any footer plugin for the same rows, and the status map is the surface both of them already read.
- Keep the poll off the render path. `setStatus` renders synchronously and often, so every fetch stays in background work guarded by `stop()` before it writes.
- Keep `verify/refresh.tla.ts` in step with `catalogRefresh`'s decision table. It is a transcription, not the code, and it is the only check that covers every mode/upstream combination.

**ASK**

- Before changing a documented rule such as the alias/name merge, the `0` price versus `0` limit distinction, or the `claude*` / `^gpt-\d` routing.
- Before touching attribution: `LICENSE` and the README section name the upstream commit the code derives from.

## Constraints that are not obvious from reading the code

- Node `>=22.19.0`, ESM only. `AbortSignal.any` and `AbortSignal.timeout` are used without polyfills.
- The catalog refreshes through `refreshModels` inside an interactive `pi` session, then persists to `~/.pi/agent/models-store.json`. Never hand-edit that file to test a change; stub the fetch instead.
- `pi update --models` never sees this provider, because that command builds its runtime without loading packages. This is expected, not a bug to fix.
- Combos come from the management API and are best-effort. A failure there must not cost the model catalog.
- `fetchCatalog` returns `undefined`, not `[]`, when entries arrived and none survived mapping. `catalogRefresh` publishes whatever it is handed, so an empty publish replaces a working catalog with nothing. Returning `[]` is reserved for an upstream that lists no entry at all.
- TLA-ts cannot model this repo's entry point directly: `index.ts` exports one factory whose `ExtensionAPI` parameter it cannot enumerate, and the function `catalogRefresh` returns is `async`, which it runs as a single step or skips. `verify/refresh.tla.ts` therefore transcribes the decision table and imports the real `providerPersist`.
