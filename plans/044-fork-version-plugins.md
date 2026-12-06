# 044 — Fork versions pass the plugin checks

Status: **done** 2026-12-06, Part 1 green (light); installed 2026-12-06.

## Starting a session on this plan

1. Until this line says **approved**, do not run any part.
2. Run the part in the form written under its heading (`execute-plan` skill). Build and install follow as the ladder's `after_plan` stage (`scripts/install-app.sh`).
3. Gates: `npm run typecheck`, `npm run lint`, `npm test`.

## Context

The first fork release run (47586110624) failed in both packaging jobs at `npm run build`. Plan 041's release workflow sets the app version to `<base>-fork.N` (e.g. `0.8.0-fork.1`) before building. Two checks accept only a plain `x.y.z` app version:

- `parsePluginManifest` in `src/core/plugins.ts` throws `Versions must have three numeric components (x.y.z)` for the app version. That breaks `scripts/build-core-plugins.mjs` at build time, and at runtime it would refuse every plugin: `src/server/plugins.ts` passes `packageJson.version`.
- `scripts/build-plugin-authoring.mjs` throws `Authoring requires a numeric app version`, and writes the app version into the authoring bundle's `bundle.json`.

## Owner decisions (2026-12-06)

1. A fork build counts as its base version for plugin compatibility: `0.8.0-fork.3` is checked as `0.8.0`.
2. Plugin manifest versions (`version`, `minAppVersion`) stay strict `x.y.z`.
3. The authoring bundle records the base version, since plugin authors copy it into `minAppVersion`, which must be `x.y.z`.

## Part 1 — Fork app versions in the plugin manifest check and the authoring bundle
Form: light

**Goal.** With a `-fork.N` app version, core plugins build, plugins load, and the authoring bundle builds. Every other non-`x.y.z` app version is refused as today.

**Rules.** Tests first and locked. New test files only, with new helpers (do not reuse existing test fixtures); existing tests keep passing unchanged. Decisions copied from above: a fork build counts as its base version; manifest `version` and `minAppVersion` stay strict `x.y.z`; the authoring bundle records the base version.

**Values.** Accepted app versions: `^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$` (plain) or the same followed by `-fork.<digits>` (`^…-fork\.\d+$`). Error texts stay exactly as today: `Versions must have three numeric components (x.y.z)` and `Authoring requires a numeric app version`.

**Changes**
- `src/core/plugins.ts`:
  - New `export function pluginAppVersion(appVersion: string): string`. It returns the `x.y.z` part of a plain or `-fork.N` app version and throws `Error("Versions must have three numeric components (x.y.z)")` for anything else, e.g. `0.8.0-beta.1`, `0.8.0.3`, `0.8.0-fork`, `0.8.0-fork.x`, `""`.
  - `parsePluginManifest` compares `minAppVersion` against `version(pluginAppVersion(appVersion))`. The checks on the manifest's own `version` and `minAppVersion` are unchanged.
- `scripts/build-plugin-authoring.mjs`:
  - New `export function authoringAppVersion(version)`. It returns the `x.y.z` part of a plain (`^\d+\.\d+\.\d+$`) or `-fork.<digits>` version and throws `Error("Authoring requires a numeric app version")` otherwise.
  - `buildPluginAuthoring` calls it in place of the inline check and writes its result as `bundle.json`'s `appVersion`.
- `docs/desktop-release.md`, section "Fork releases (jbps24/learnharness)": add one bullet, "**Plugins:** a fork build counts as its base version for plugin compatibility (`0.8.0-fork.3` is checked as `0.8.0`), and the authoring bundle records the base version."

**Tests.**
- `tests/plugin-fork-version.test.ts`. Build a new minimal valid manifest helper in the file: `{ id: "fork-check", apiVersion: 1, name: "Fork check", version: "1.0.0", minAppVersion, main: "index.js" }`, folder `"fork-check"`.
  - `pluginAppVersion`: `"0.8.0"` → `"0.8.0"`; `"0.8.0-fork.3"` → `"0.8.0"`; `"10.2.13-fork.12"` → `"10.2.13"`. `"0.8.0-beta.1"`, `"0.8.0.3"`, `"0.8.0-fork"`, `"0.8.0-fork.x"`, `"01.8.0-fork.1"` and `""` each throw `Versions must have three numeric components (x.y.z)`.
  - `parsePluginManifest(manifest("0.8.0"), "fork-check", "0.8.0-fork.3")` succeeds, and so does `minAppVersion "0.7.9"`.
  - `minAppVersion "0.8.1"` with app `"0.8.0-fork.3"` throws `Requires LearnHarness 0.8.1 or newer`.
  - App `"0.8.0-beta.1"` throws `Versions must have three numeric components (x.y.z)`.
  - A manifest `version "1.0.0-fork.1"` and a `minAppVersion "0.8.0-fork.1"` each still throw `Versions must have three numeric components (x.y.z)`, with app `"0.8.0-fork.3"`.
- `tests/plugin-authoring-fork-version.test.ts`: `authoringAppVersion("0.8.0")` → `"0.8.0"`; `authoringAppVersion("0.8.0-fork.2")` → `"0.8.0"`; `"0.8.0-beta.1"`, `"0.8"` and `"0.8.0-fork"` each throw `Authoring requires a numeric app version`.

## Last stage — build and install (the ladder's `after_plan`)

`scripts/install-app.sh`. This is a local build (plain `0.8.0`), so its updater stays off by design.

## Status per part

| Part | Status |
|---|---|
| 1 Fork versions in plugin checks | green (light), build-review/20261206-013117-044-part-1; example manifests' `minAppVersion` also uses the base version (implementer's call) |
| Build and install | installed 2026-12-06 (local build, plain 0.8.0) |
