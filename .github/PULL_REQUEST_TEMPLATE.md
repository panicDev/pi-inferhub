## What changes for the user

<!-- One paragraph. What does someone notice after this lands? Before/after is enough. -->

## What changes internally

<!-- The shape of the change: which file, which function, which decision table. Skip if obvious. -->

## Related issue

Closes #

## Type

- [ ] Bug fix
- [ ] New feature
- [ ] Breaking change to a documented rule
- [ ] Refactor with no behavior change
- [ ] Docs only

## Checks

- [ ] `npm run check`
- [ ] `npm test`
- [ ] `npx prettier --check .`
- [ ] `cd verify && npx -y tla refresh.tla.ts -noTE -continue` (needed only if the refresh path changed)

## Rules this touches

- [ ] No new runtime dependency
- [ ] No network in a test
- [ ] Every new runtime file added to `files` in `package.json`
- [ ] `index.ts` path and default export unchanged
- [ ] `src/catalog.ts` untouched beyond what a caller needs
- [ ] Attribution in `LICENSE` and the README still correct
- [ ] New behavior has a test that fails without the change

## Screen evidence

<!-- For a dashboard or status line change, paste the rendered block. Escape codes stripped is fine. -->

```text

```
