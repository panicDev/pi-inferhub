# Changelog

Notable changes are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and
this project follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.2.0] - 2026-12-25

### Added

- Budget guard in the footer line: `inferhub.statusline.lowBalanceUsd` and `highSpendUsd` turn the balance or the
  range spend red when the threshold is crossed and show one notification, re-arming after recovery. The balance
  turns amber at twice `lowBalanceUsd` as an early warning; only the red crossing notifies.
- Runway projection: the dashboard Summary shows the burn per day and how many days the balance lasts at the selected
  range's rate, and the footer line carries the same `~Nd left` fact (warning under seven days, error under three).
- Cache savings in the Summary: a `Saved` line totals `savedUsdc` and shows how much of the no-cache bill cache
  avoided, in the currency on screen.
- `/inferhub doctor`: checks the API key, the stored catalog in `models-store.json`, the statusline settings (naming
  ignored keys and clamped values), and probes each endpoint once with status and latency, as one notification.
- A Catalog tab in `/inferhub`: fetches `/v1/models` and `/api/combos` lazily when opened, lists models with their
  input/output prices in USD or rupiah, discount against the official price, context window and reasoning levels, and
  cycles sort (`s`: cheapest, discount, context, name) and filter (`f`: all, discounted, reasoning, combos).

## [0.1.0] - 2026-12-20

First public release.

### Added

- The `inferhub` provider for pi, with a live model catalog fetched from `GET /v1/models` and
  `GET https://inferhub.dev/api/combos` on each refresh.
- Per-model transport routing: `claude*` through `anthropic-messages`, `^gpt-\d` through `openai-responses`, the rest
  through the provider default.
- Merged data for `alias/…` and `combo/<slug>` models, cheapest price across sources, and thinking levels from the
  union the upstreams advertise.
- `/inferhub [today|24h|7d|30d]`, a full-screen account dashboard: balance, spend per window, top models and
  providers, cache hit rate, recent requests, and failures by code.
- `/inferhub status`, the same facts as one notification.
- An opt-in footer status line published through `ctx.ui.setStatus`, with a priority drop ladder and settings under
  `inferhub.statusline`.
- A refresh that fails to fetch never empties the catalog: it keeps the persisted models and writes nothing.

[Unreleased]: https://github.com/panicDev/pi-inferhub/compare/v0.2.0...HEAD
[0.2.0]: https://github.com/panicDev/pi-inferhub/releases/tag/v0.2.0
[0.1.0]: https://github.com/panicDev/pi-inferhub/releases/tag/v0.1.0
