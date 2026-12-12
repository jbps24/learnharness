# Plan 058: The app finds the agy models itself

## Context

Google's agy CLI changed its catalog (CLI 1.5.30, checked 2026-12-12): Gemini 4 Argon, Gemini 3.8 Flash and GPT-OSS 120B are gone, Gemini 4 Neon (low–xhigh) and Gemini 4 Carbon (low–high) are new. The app's agy model list is a fixed table in [src/agent/antigravity/provider.ts](src/agent/antigravity/provider.ts), so a removed model fails in the CLI with `invalid model selection (--model "gemini-4-argon" --effort "low"): --effort is not supported for model "gemini-4-argon"`. Offline, the CLI cannot load its catalog and gives the same error for every model.

The bundled table was updated by hand before this plan (Hydrogen, Neon, Carbon, Opus 5.5, Sonnet 5.5; tests/antigravity.test.ts checks it). It stays as the fallback list.

The Settings button "Refresh model catalog" ([components/settings/agent-section.tsx](components/settings/agent-section.tsx), `ModelCatalogRefreshRow`) only fetches pi.dev shards for API-key providers ([src/server/remote-model-catalog.ts](src/server/remote-model-catalog.ts)). It never touches agy, so it cannot fix this.

`agy models` (about 3 s, needs internet) prints one tab-separated row per model and effort, for example:

```
gemini-4-neon-high	Gemini 4 Neon (High)
gemini-4-hydrogen-xhigh	Gemini 4 Hydrogen (XHigh)
gemini-pro-orchestrator-neon	Orchestrator (Neon)
claude-sonnet-5-5-low	Claude Sonnet 5.5 (Low)
```

The CLI accepts the family id plus `--effort` (`--model gemini-4-neon --effort xhigh` works; an effort the family lacks fails with `gemini-4-carbon has no "xhigh" effort (available: low, medium, high)`).

Outcome: new agy models show up in the picker without an app update, and removed ones disappear.

**Owner decisions (2026-12-12):**
- When: once in the background at app start, and when the existing Refresh button is pressed. No periodic re-check.
- Offline or failed check: keep the last good list, saved in the app's data folder. Before the first success, use the bundled list.
- Orchestrator rows are left out. Only rows whose id ends in an effort level are listed, grouped into one entry per family with its efforts.
- A model that a refresh drops is removed from the picker. A role or chat still set to it fails with the existing "The selected model is unavailable." message. No automatic switching.
- Button: hint "Check Pi and Antigravity for new models"; one combined result line (see Part 2).

## Part 1: agy model discovery, saved list, and the start-up check

Form: full

Why full: parses external CLI output, writes persisted data, changes the model list every agy role reads.

Result: GREEN 2026-12-12 (full ladder, run build-review/20261212-163311-058-part-1, 22m). Tests in tests/antigravity-models-discovery.test.ts. Implementer choices: a saved entry with empty, unknown, duplicated or out-of-order efforts invalidates the whole file (bundled list); a failed file write still switches the list for that run (silent); `discoverAntigravityModels` / `refreshAntigravityModels` take an optional runner (defaults to execFile) for tests.

Rules:
1. **Parser.** New module [src/agent/antigravity/models-discovery.ts](src/agent/antigravity/models-discovery.ts) exports `parseAgyModels(stdout: string): AgyFamily[]` where `type AgyFamily = readonly [id: string, name: string, efforts: readonly ThinkingLevel[]]` (the same tuple shape as `MODELS` in provider.ts).
   - Split lines; each row is `id<TAB>name`. Ignore lines without a tab (for example `Fetching available models...`) and blank lines.
   - A row counts only when its id matches `^([a-z0-9][a-z0-9.-]*)-(low|medium|high|xhigh|max)$` and its name ends in ` (Low)`, ` (Medium)`, ` (High)`, ` (XHigh)` or ` (Max)` with the same level (case-insensitive). Every other row is skipped (this drops the Orchestrator rows and anything with an unknown effort).
   - Family id = the id without the `-<effort>` suffix; family name = the name without the ` (<Effort>)` suffix, trimmed, at most 128 characters, no control characters (skip the row otherwise).
   - Families keep the order of their first row in the output. Efforts are listed in the order low, medium, high, xhigh, max, with no duplicates.
   - At most 100 families; more is a parse failure (throw).
2. **Current list.** provider.ts keeps the bundled table and its export `ANTIGRAVITY_MODELS` unchanged (it is the fallback). It adds `currentAntigravityModels(): Model<Api>[]`, built from the discovered families when there are any, else `ANTIGRAVITY_MODELS`. The `["default", "Antigravity · CLI default", ["low", "medium", "high"]]` entry is always first, discovered or not. Discovered entries use the same `Model` fields as today's table (api `antigravity-cli`, input text + image, `contextWindow: 128_000`, `maxTokens: 16_384`, zero cost, `thinkingLevelMap` from the efforts).
3. **Provider reads the current list.** `createAntigravityProvider` returns a provider whose `getModels()` returns `currentAntigravityModels()`, so pi's catalog and the picker see changes without rebuilding the provider. [src/agent/antigravity/stream.ts](src/agent/antigravity/stream.ts) looks up the fallback model's `thinkingLevelMap` in `currentAntigravityModels()` instead of `ANTIGRAVITY_MODELS`; if the fallback model is not in the list, it sends no `--effort` (today's behavior for a missing map).
4. **Running the CLI.** `discoverAntigravityModels(): Promise<AgyFamily[]>` in a server module ([src/server/antigravity-models.ts](src/server/antigravity-models.ts)) runs `<binary> models` via `execFile` with `getAntigravityBinary()`, a 15 s timeout, 256 KB max output, and the same environment as a chat request: `externalCliEnv()` with `GEMINI_API_KEY`, `GOOGLE_API_KEY`, `AGY_ADC_AUTH`, `GOOGLE_GENAI_USE_VERTEXAI` and `GOOGLE_APPLICATION_CREDENTIALS` removed. Pull that list into one shared constant used by both stream.ts and this module. A missing binary, non-zero exit, timeout, oversized output, parse failure or **zero families** is a failure (throws); the current list stays.
5. **Saved list.** File `PATHS.data/antigravity-models.json`: `{ "version": 1, "families": [[id, name, efforts], ...] }`, written with `writeFileAtomicSync` only when a check succeeds and the families differ from the current ones. On load, validate every entry with the same rules as the parser (id pattern, name rules, known efforts, at most 100); an invalid, missing or oversized (> 256 KB) file means "no saved list" (bundled list in use), never a crash.
6. **State + refresh function.** `refreshAntigravityModels(): Promise<"updated" | "unchanged" | "failed" | "disabled">` in [src/server/antigravity-models.ts](src/server/antigravity-models.ts):
   - `"disabled"` when `antigravityAvailable()` is false (Antigravity off in Settings or no binary); it does not run the CLI.
   - Otherwise runs rule 4. Failure → `"failed"` (log one line with `console.warn`, keep the list). Success with the same families as now → `"unchanged"`. Different → save (rule 5), switch the current list, `"updated"`.
   - Concurrent calls share one run (like `refreshModelCatalog`'s `state.refreshing`). State lives on `globalThis` under `Symbol.for("lh.antigravity-models")` like the pi catalog state.
   - `initializeAntigravityModels()` loads the saved file once (idempotent).
7. **Start-up check.** [instrumentation.ts](instrumentation.ts) calls `initializeAntigravityModels()` next to `initializeModelCatalog()`, then starts `refreshAntigravityModels()` **without awaiting it** (catch and ignore its rejection). Start-up never waits for the CLI.

Files: src/agent/antigravity/models-discovery.ts (new), src/agent/antigravity/provider.ts, src/agent/antigravity/stream.ts, src/server/antigravity-models.ts (new), src/server/index.ts (export), instrumentation.ts, plus tests.

Tests (new tests/antigravity-models-discovery.test.ts; existing tests/antigravity.test.ts stays green unchanged):
- Parser on the sample above plus every 1.5.30 row: Neon, Carbon, Hydrogen, Opus, Sonnet families with the right efforts, in first-seen order; Orchestrator rows and the `Fetching…` line skipped; mismatched name/id effort skipped; >100 families throws.
- `currentAntigravityModels()`: bundled list before any discovery; `default` first after discovery.
- Refresh with an injected runner: success → `"updated"` and file written; same again → `"unchanged"` and no write; failure (non-zero exit, empty output, zero families) → `"failed"` and list kept; Antigravity disabled → `"disabled"` and the runner never called; two concurrent calls run the CLI once.
- Saved file: valid file restores the list at init; corrupt / wrong version / oversized file → bundled list.

## Part 2: The Refresh button checks agy too

Form: light

Why light: small change to one route outcome and one hint string, no new persisted data; the logic is a fixed combination table.

Result: GREEN 2026-12-12 (light ladder, run build-review/20261212-165551-058-part-2, 16m). An agy rejection counts as "failed", like a pi rejection. after_plan install ok.

Rules:
1. **Route.** `POST /api/models` ([app/api/models/route.ts](app/api/models/route.ts)) runs `refreshModelCatalog()` and `refreshAntigravityModels()` in parallel (`Promise.allSettled`; a pi rejection counts as `"failed"`).
2. **Combined outcome**, same response shape (`ModelCatalogRefreshResponse`) and same `ModelCatalogRefreshOutcome` values:
   - Both sources unused (pi `"no-providers"`, agy `"disabled"`) → `"no-providers"`, status 200.
   - Every used source failed → status 502 with today's error body (the button then shows "Could not refresh. Your current catalog is still available.").
   - Any used source `"updated"` → `"updated"`.
   - Otherwise → `"unchanged"`.
   (A used source is pi when it did not return `"no-providers"`, agy when it did not return `"disabled"`.)
3. **Hint.** In `ModelCatalogRefreshRow`, the idle hint `"Check Pi for new models"` becomes `"Check Pi and Antigravity for new models"`. All result messages stay as they are.

Files: app/api/models/route.ts, components/settings/agent-section.tsx, docs/antigravity.md, plus tests.

Tests: the combination table above (each row), with injected refresh functions or module mocks as the existing route tests do; the settings row shows the new hint.

Docs: [docs/antigravity.md](docs/antigravity.md), the paragraph that says "The bundled families were checked against `agy models` with CLI 1.5.30; use CLI default if Google's catalog changes." becomes: "The app asks `agy models` for the current families when it starts and when you press **Refresh model catalog** in Settings, and keeps the last list it got when the CLI can't be reached. Before the first successful check it uses a built-in list (checked with CLI 1.5.30). Orchestrator entries are not offered."

## After the plan

Commit each part, then the ladder's `after_plan` builds and installs LearnHarness Local.

## Verification

- Ladder gates (typecheck, lint, tests, mutants for Part 1) per part.
- Manual, in the installed app with Antigravity enabled: after start, the agy picker shows Neon, Carbon, Hydrogen, Opus 5.5, Sonnet 5.5 (no Argon, Flash, GPT-OSS, Orchestrator); `antigravity-models.json` exists in the data folder. Press Refresh: "No catalog changes found." Offline, press Refresh: the list stays; with no API-key providers the button reports "Could not refresh…".
