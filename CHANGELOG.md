# Changelog

Notable changes are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and
this project follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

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

[Unreleased]: https://github.com/panicDev/pi-inferhub/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/panicDev/pi-inferhub/releases/tag/v0.1.0
