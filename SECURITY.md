# Security Policy

## Supported versions

| Version | Supported          |
| :------ | :----------------- |
| 0.1.x   | :white_check_mark: |
| < 0.1   | :x:                |

The extension is published from this repository, so the newest npm release and `master` are the two things under
maintenance.

## Reporting a vulnerability

Do not open a public issue. Report privately through GitHub:

**https://github.com/panicDev/pi-inferhub/security/advisories/new**

If you cannot use that form, email **musthofaaliu@gmail.com** with `pi-inferhub security` in the subject.

Include:

- The kind of problem, in one sentence.
- The affected file and the commit, tag, or release you tested.
- Steps to reproduce, and a proof of concept if you have one.
- What an attacker gains, and what access they need to start.

Expect an acknowledgment within 48 hours and a status update within a week. You will be credited in the advisory
unless you ask not to be.

## Scope

In scope:

- The extension reading or exposing an API key beyond the request it makes to InferHub.
- A crafted catalog response (`/v1/models`, `/api/combos`) that crashes pi, escapes the terminal, or corrupts
  `~/.pi/agent/models-store.json`.
- A crafted usage response that makes the dashboard or status line render attacker-controlled terminal control
  sequences.
- Anything that writes outside `~/.pi/agent/`.

Out of scope:

- The InferHub service itself. Report that to InferHub.
- pi, `@earendil-works/pi-tui`, or any other dependency. Report those upstream.
- A leaked `INFERHUB_API_KEY` on your own machine. Rotate the key and check your shell history.
- Terminal escape sequences you typed yourself.

## How secrets are handled

The extension never reads `INFERHUB_API_KEY` from a file it owns and never writes it anywhere. pi resolves the
credential through its own credential store (`api_key` for the `inferhub` provider) or from the environment, and hands
the value to this extension in memory. Nothing in this repository logs, persists, or transmits the key except as the
`Authorization` header of a request to `api.inferhub.dev` or `inferhub.dev`.

## Best practices for contributors

- Never commit a key, a token, or a real account response. `test/fixtures/` holds synthetic responses only.
- A test must not reach the network. Tests stub `globalThis.fetch`.
- Treat every field of an upstream response as attacker-controlled text before it reaches the terminal.
