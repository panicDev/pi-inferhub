# @ubeds/pi-inferhub

[![npm version](https://img.shields.io/npm/v/@ubeds/pi-inferhub.svg)](https://www.npmjs.com/package/@ubeds/pi-inferhub)
[![CI](https://github.com/panicDev/pi-inferhub/actions/workflows/ci.yml/badge.svg)](https://github.com/panicDev/pi-inferhub/actions/workflows/ci.yml)
[![license](https://img.shields.io/npm/l/@ubeds/pi-inferhub.svg)](LICENSE)

InferHub provider with a live model catalog for [pi](https://github.com/earendil-works/pi).

Adopted from [`@deathbeam/pi-inferhub`](https://github.com/deathbeam/pi-packages/tree/main/packages/pi-inferhub) (MIT),
with the catalog-refresh helpers vendored so the extension has no runtime dependency besides pi itself.

Set `INFERHUB_API_KEY`, or store an `api_key` credential for the `inferhub` provider.

## Requirements

- pi, with package installation enabled.
- Node `>=22.19.0`. ESM only, no build step: pi loads `index.ts` directly.
- An InferHub API key.

## Installation

From npm:

```sh
pi install npm:@ubeds/pi-inferhub@0.2.0  # pinned
pi install npm:@ubeds/pi-inferhub        # tracks the newest release
```

From GitHub, without going through npm:

```sh
pi install git:github.com/panicDev/pi-inferhub@v0.2.0  # pinned to a tag
pi install git:github.com/panicDev/pi-inferhub@main    # follows the branch
pi install https://github.com/panicDev/pi-inferhub     # the URL form works too
```

A git tag or commit is pinned, so `pi update --extensions` reconciles the checkout without moving the ref. Use
`--local` / `-l` to write the package declaration to the project's `.pi/settings.json` instead of the global settings.

From a checkout:

```sh
pi install ./  # from this directory
```

## What it registers

One provider, `inferhub`, at `https://api.inferhub.dev/v1` speaking `openai-completions`. Models are not hardcoded;
the catalog comes from `GET /v1/models` plus `GET https://inferhub.dev/api/combos` on each refresh, and pi persists it
for the next session.

Per model:

- `claude*` ids route through `anthropic-messages` at `https://api.inferhub.dev`, `^gpt-\d` ids through
  `openai-responses`, everything else through the provider default.
- `alias/…` entries carry no data of their own, so limits, prices and thinking levels are merged from the same-named
  models; a `combo/<slug>` merges its members the same way.
- `cost.input`/`cost.output` take the cheapest ask across sources. A `0` price is real; a `0` token limit is missing
  data and falls back to 128000 context / 16384 output.
- Thinking levels map from the union the sources advertise, minus `xhigh` and `max` unless advertised.
- Image-output models are filtered out; pi needs a `generateImages` implementation to run them.

The catalog refreshes from the network inside an interactive `pi` session and is written to
`~/.pi/agent/models-store.json`; the next session starts from it. When `/v1/models` answers but nothing in it is
usable (image-output only, or no `id`), the refresh keeps the models it already had and writes nothing, so a bad
catalog cannot empty the provider. An upstream that lists no model at all is published as an empty catalog instead.
`pi update --models` never sees this provider, because that command builds its runtime without loading packages,
so the provider is not registered there.

## The `/inferhub` dashboard

`/inferhub [today|24h|7d|30d]` opens a full-screen view of the account: balance, spend per window, the top models and
providers by cost, cache hit rates, the newest requests, and the failure count with the codes behind it.

```
InferHub › 7d                                                     [Summary]  Models   Providers   Cache   Logs  (tab/←→)
Balance   $42.50 USDC · updated 09:30 UTC
Window    $8.25 · 4,000 reqs · 482M tokens · 7d 2025-03-07 → 09:30Z
Runway    $1.18/day · balance lasts ~36d at this rate
All time  $250.75 · 50,000 reqs · 3.2B in · 15M out
Session   $0.13 · 120 reqs · 08:00 → 09:29Z
Top model ac/demo-model-large · $95.50 · 18,000 reqs · all time
Cache     93.2% of cacheable prompt tokens · 98.0% of cacheable requests
Saved     $15.50 · 70.8% off without cache ($21.90)
Failures  6.25% of 4,000 requests in this range (250 failed)
          by code, newest 100: providers_at_capacity 60 · rate_limited 25 · client_closed 10
          the same range from /usage/breakdown adds up to $6.40
```

| Key                                   | Effect                                         |
| :------------------------------------ | :--------------------------------------------- |
| `tab` / `→`, `shift+tab` / `←`        | Next or previous view                          |
| `[` / `]`                             | Shorter or longer range; the view reloads      |
| `c`                                   | Toggle dollars and rupiah; needs a paid top-up |
| `↑` `↓` `j` `k` `pgup` `pgdn` `g` `G` | Scroll; the mouse wheel does the same          |
| `r`                                   | Reload                                         |
| `q` / `Esc`                           | Close                                          |

Five endpoints feed it: `/v1/me/usage` for the balance and the spend windows, `/api/usage/breakdown` for spend per model
and provider, `/api/usage/cache-stats` for the cache, `/api/usage/logs` for requests (called a second time with
`status=error` to count failures), and `/api/topups` for the rupiah rate alone. A failing endpoint prints its own error
line and leaves the rest of the screen intact.

Two numbers need care. Cache hit rate is computed over cacheable prompt tokens (`eligibleCachedTokens /
eligiblePromptTokens`), not over all prompt tokens, which would understate it; the cache tab's `Avg/hit` follows the
same rule and matches the API's `avgCachedTokensPerHit`. Rupiah has no exchange-rate endpoint, so `c` uses the rate of
the newest complete paid QRIS top-up from `/api/topups`. An account that never paid in rupiah gets a note instead of an
invented rate, and a failing `/api/topups` prints its error rather than being mistaken for an account with no top-up.
When the account endpoint and the breakdown disagree on the same range, the dashboard prints both totals rather than
quietly picking one. The `Saved` line sums `savedUsdc` over the breakdown's model rows: that is what the same tokens
would have cost without cache, so the percentage is `saved / (spend + saved)` and the line is absent when nothing was
saved.

Every printable key goes through `matchesKey`. Under the Kitty keyboard protocol a terminal sends `c` as `\x1b[99u`,
so a `data === "c"` comparison silently stops working in Kitty, Ghostty, WezTerm and foot.

## The footer line

An interactive session publishes one account line through `ctx.ui.setStatus("inferhub", …)` as soon as it starts, and
clears it on shutdown. It is a status fact, not a footer: pi's built-in footer and a `pi-statusline` setup both read
the extension status map, so the same string shows up whether or not you run a footer plugin, and neither one is
displaced.

```
$42.50 · 7d $8.25 · ~36d left · CH 93% · 6.3% fail
```

| Fact      | Source                     | Dropped |
| :-------- | :------------------------- | :------ |
| Balance   | `/v1/me/usage`             | never   |
| Spend     | `/v1/me/usage` for `range` | fifth   |
| Runway    | `/v1/me/usage`             | second  |
| Cache hit | `/api/usage/cache-stats`   | fourth  |
| Failures  | `/api/usage/logs`          | third   |
| Session   | `/v1/me/usage`             | first   |

`Runway` is the balance divided by the selected range's burn rate, using the window's own `since`/`until` so `today`
at 09:00 counts nine hours and not a full day; a range with no spend has no runway and drops the fact. It is absent
from the dashboard too when there is nothing to project from. A runway under seven days turns warning, under three
turns error.

`maxWidth` is the width the line allows itself, because the host's own width is unknown at publish time. The lowest
priority fact is dropped until the line fits, and the balance is the one fact that always survives.

Settings live under `inferhub.statusline` in pi's settings file:

| Key             | Default | Range             |
| :-------------- | :------ | :---------------- |
| `enabled`       | `true`  | boolean           |
| `range`         | `"7d"`  | `today` … `30d`   |
| `intervalMs`    | `60000` | 15000 … 600000    |
| `maxWidth`      | `56`    | 16 … 200          |
| `lowBalanceUsd` | `0`     | 0 … any (0 = off) |
| `highSpendUsd`  | `0`     | 0 … any (0 = off) |

Two optional thresholds guard the budget. When the balance falls to `lowBalanceUsd` or the selected range's spend
reaches `highSpendUsd`, that number turns red in the footer and pi shows one notification; the alert re-arms once the
number is back inside the threshold, so a low balance does not repeat every tick. The balance turns amber at twice
`lowBalanceUsd` before it turns red at the threshold itself, so there is a warning before the alarm; only the red
crossing notifies. A threshold of `0` is off.

Unknown keys and wrong types fall back to the defaults. A poll that is still in flight wins over a newer one, and a
poll younger than five seconds is skipped, so the line cannot spend a request per keystroke. Four requests go out per
tick. A failing cache or failure endpoint drops only its own fact; a failing `/v1/me/usage` keeps the previous line on
screen and retries on the next tick.

`/inferhub status` prints the same facts as one notification, without opening the dashboard. It forces a poll, so it
answers even when the line is off or was published seconds ago, and it explains itself when there is no API key.

## The `/inferhub doctor` check

`/inferhub doctor` answers whether the wiring is healthy, as one notification:

```
InferHub doctor
✓ API key    present
✓ Catalog    42 models · checked 2h ago
✓ Settings   statusline on · range 7d · every 60000ms · maxWidth 56 · lowBalanceUsd 0 · highSpendUsd 0
Endpoints  6/7 answered
  ✓ /v1/models                 200   118ms
  ✓ /v1/me/usage               200    96ms
  ✗ /api/topups                502   320ms  HTTP 502
```

It checks the key, the stored catalog in `~/.pi/agent/models-store.json` (a missing file or entry means the next
interactive session will refresh it, so that is not a failure), and the statusline settings, naming any key it ignored
or value it clamped beside the values actually in use. It then probes each endpoint the dashboard reads plus
`/v1/models` and `/api/combos` once, using the configured range; without a key the probes are skipped. The
notification is informational when every check passes and a warning otherwise. Doctor is explicit, so it is allowed
to spend those requests.

## Development

```sh
npm install
npm test     # vitest
npm run check # tsc --noEmit
pi -e ./index.ts --list-models inferhub
pi -e ./index.ts   # then /inferhub
```

## Layout

`index.ts` is the extension entry and the file `pi.extensions` names. `src/catalog.ts` holds the vendored
catalog-refresh helpers. `src/usage-api.ts` fetches and normalizes the usage endpoints, `src/usage-format.ts` turns
numbers into terminal text, `src/usage-view.ts` is the dashboard, `src/status-line.ts` builds and polls the footer
fact, and `src/doctor.ts` runs the `/inferhub doctor` checks. `test/fixtures/` holds one synthetic response per
endpoint, shaped like the real one down to every field, so the
view tests render a fixed screen without depending on an account; `test/` and `verify/` are unpublished.

## Contributing

Bug reports and pull requests go to [Issues](https://github.com/panicDev/pi-inferhub/issues) and
[Pull requests](https://github.com/panicDev/pi-inferhub/pulls). [CONTRIBUTING.md](CONTRIBUTING.md) covers setup, the
checks CI runs, and the rules that are easy to break. Security problems go through
[SECURITY.md](SECURITY.md), never a public issue.

The extension stays small on purpose: one provider, one dashboard, no runtime dependency beyond pi.

## License

MIT. See [LICENSE](LICENSE).

`index.ts`, `test/inferhub.test.ts` and `src/catalog.ts` derive from
[`deathbeam/pi-packages`](https://github.com/deathbeam/pi-packages) at commit
`af2e3b56dab7429d111aed26d5e21d1c6db3accc`, MIT licensed, copyright Tomas Slusny. The rest is copyright Musthofa Ali
Ubaed.
