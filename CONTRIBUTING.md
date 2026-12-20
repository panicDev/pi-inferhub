# Contributing

Bug reports and pull requests are welcome. This extension is small on purpose: it registers one provider and one
dashboard, and it carries no runtime dependency beyond pi itself. Keep it that way.

## Before you start

- **Bug reports** go to [Issues](https://github.com/panicDev/pi-inferhub/issues). Include the extension version, your
  pi version, the Node version, and the failing command or screen.
- **Security problems** do not go in an issue. See [SECURITY.md](SECURITY.md).
- **Behavior questions** start with [README.md](README.md). It owns the documented behavior of the catalog rules, the
  dashboard, and the status line; `AGENTS.md` only covers how to work in this repo.

## Setup

Requires Node `>=22.19.0`. ESM only, no build step: `pi` loads `index.ts` directly.

```sh
git clone https://github.com/panicDev/pi-inferhub.git
cd pi-inferhub
npm install
```

## Checks

Run these before opening a pull request. CI runs the same commands.

| Check     | Command                                                  | Notes                                           |
| :-------- | :------------------------------------------------------- | :---------------------------------------------- |
| Tests     | `npm test`                                               | Vitest, `test/**/*.test.ts` only                |
| Typecheck | `npm run check`                                          | `tsc --noEmit`, also covers `verify/`           |
| Format    | `npx prettier --check .`                                 | 4 spaces, width 120, JSON 2                     |
| Protocol  | `cd verify && npx -y tla refresh.tla.ts -noTE -continue` | Model-checks the catalog refresh decision table |

`npm run format` applies Prettier. Prettier is the style authority, so do not hand-reflow code against it.

To exercise the extension without installing it:

```sh
pi -e ./index.ts --list-models inferhub
pi -e ./index.ts   # then /inferhub
```

## Rules that are easy to break

- **No runtime dependency.** `dependencies` stays empty. `@earendil-works/pi-coding-agent` and
  `@earendil-works/pi-tui` stay peers.
- **No network from a test.** Tests stub `globalThis.fetch`. A real request makes the suite flaky and slow, and CI has
  no API key.
- **Import with an explicit `.ts` extension.** `allowImportingTsExtensions` is on and `moduleResolution` is `bundler`.
- **Add every new runtime file to the `files` array** in `package.json`, or it never reaches npm.
- **`index.ts` stays put and keeps its shape.** It is the single path `pi.extensions` names, and its default export
  stays `(pi: ExtensionAPI) => void`.
- **`src/catalog.ts` is an attributed MIT copy.** Do not reformat it or "clean it up" beyond what a caller needs;
  upstream parity keeps the diff against `deathbeam/pi-packages` explainable.
- **Terminal keys go through `matchesKey`.** A `data === "c"` comparison works in a legacy terminal and silently fails
  under the Kitty keyboard protocol, where `c` arrives as `\x1b[99u`.
- **Assert what a render produced, not that it fit.** `render()` ends in `clip()`, so a width assertion passes on
  output truncated to nothing.
- **Build the status line through `statusSegments` and `renderStatusLine`.** A literal string pins nothing.
- **Keep `verify/refresh.tla.ts` in step** with `catalogRefresh`'s decision table.

Ask before changing a documented rule: the alias/name merge, the `0` price versus `0` limit distinction, the
`claude*` / `^gpt-\d` routing, or anything that touches attribution in `LICENSE` and the README.

## Pull requests

- One concern per pull request. A fix and a refactor in the same diff are two review problems.
- Describe what changed for the user, then what changed internally. Name the check that proves it.
- New behavior needs a test. Catalog semantics, dashboard screen assertions, and status line ordering are the product.
- Commit messages are English and describe the change, not the process.

## Attribution

Code derived from upstream stays credited. `index.ts`, `test/inferhub.test.ts`, and `src/catalog.ts` derive from
[`deathbeam/pi-packages`](https://github.com/deathbeam/pi-packages) at commit
`af2e3b56dab7429d111aed26d5e21d1c6db3accc`, MIT licensed. A change to any of them must keep that attribution intact.
