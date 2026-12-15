# Contributing

## Before changing code

1. Reproduce the current behaviour with a focused test. A bug fix should start with a failing assertion; a refactor should start by pinning the behaviour it must preserve.
2. Register assertion-based scripts in `tools/run-tests.mjs`. Use `needs: ['models']` for checks that require local model files so `pnpm test:offline` remains deterministic.
3. Keep pure logic in small modules that can be imported directly. Loading the built `client.js` is reserved for wiring and full-render checks.

## Local checks

```powershell
pnpm install --frozen-lockfile
pnpm build:client
pnpm check
```

- `pnpm check` runs ESLint, Prettier and the model-free test suite.
- `pnpm test` may load local models when `models/` exists. Use `pnpm test:offline` when you want no model or native fixture dependency.
- Change files under `src/client/`, then run `pnpm build:client`. The root `client.js` is generated and must not be edited by hand. `tools/test-client-bundle.mjs` rejects a stale bundle.

## Code style

- Prettier is authoritative: two spaces, single quotes, no semicolons, 120 columns, LF.
- Use `UPPER_SNAKE_CASE` for module-level constants, `camelCase` for functions, and verb phrases for functions with side effects.
- Code, identifiers and source comments are English. User-facing documentation is maintained in Chinese, English and Japanese.
- Add a new UI key to every dictionary in `src/client/i18n.js`; tests check both key sets and `{placeholder}` sets.
- Keep protocol and on-disk names stable unless a migration is part of the change. Prefer adding an adapter over renaming an existing wire or file field.

## Module boundaries

- `lib/contracts.js` is pure shared data. It must not import Node built-ins or read browser globals.
- `engine/` owns HTTP routes, meeting files and audio/job services. Routes may depend on engine services; services must not depend on `host/`. Pure state projection belongs in a separate module (`runtime-state.js`, `state-view.js`) so it is testable without starting the engine.
- `host/` integrates with DSH capabilities (`tools`, `llm`) and supervises the engine over HTTP. It must not import engine runtime internals.
- `src/client/` is browser code. It may import pure modules from `lib/`, but not `host/`, `engine/` or Node built-ins.
- `sidecar/` implements the native capture/overlay protocol for each OS. Treat its JSON and WebSocket messages as cross-process contracts.

## Comments

- A file starts with one short paragraph stating its responsibility and any essential ownership rule.
- Comments explain why: invariants, ordering requirements, security boundaries, concurrency and compatibility constraints. A comment that only restates the next line should be removed.
- Put a short `@param`/`@returns` JSDoc on public helpers and boundary functions with non-obvious inputs.
- Describe the currently supported legacy cases. Do not narrate earlier implementations, past bugs or planned cleanups; that belongs in the change description or history.
- If a constraint can be encoded in a test, keep the test and limit the comment to the reason for the invariant.

## Documentation

- The three README files introduce dsh-meeting as it works today. Avoid change-log phrasing such as "now", "new", "previously" or references to the current patch.
- Keep release mechanics, secret names and signing flags in `docs/RELEASING.md`; README links to it.
- Update Chinese, English and Japanese README files together. `tools/test-docs.mjs` checks the guarded tone phrases, release link and local Markdown targets.

## Adding a client module

- Start with a pure module when possible (`format.js`, `speakers.js`, `notice-policy.js`, `resampler.js`).
- Import it from `src/client.js`; never reach into another module's private state.
- Add a browser-free test under `tools/test-client-modules.mjs` when the module has no React dependency. Use `tools/test-client-render.js` for component wiring.
