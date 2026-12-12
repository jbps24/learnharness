# Google Antigravity CLI

Enable **Google Antigravity CLI** under Settings → Providers → External CLI.
It runs the official `agy` binary using your existing Google account sign-in. Your
Antigravity App login is shared with the CLI on the same machine. No Google API
key or proxy server is needed.

## Start locally

```sh
npm ci
agy --version
agy models
npm run dev
```

Open http://localhost:3000, enable Google Antigravity CLI under Providers, and
choose an `antigravity` model for Strong, Cheap, and Vision. **Antigravity · CLI
default** follows the CLI's selected model. Each other entry is one model family
(for example **Gemini 4 Hydrogen**); its thinking setting is sent as `--effort`
and offers only the levels the CLI accepts for that family. Explicit model slugs
fail if the account cannot access them. The app asks `agy models` for the current
families when it starts and when you press **Refresh model catalog** in Settings,
and keeps the last list it got when the CLI can't be reached. Before the first
successful check it uses a built-in list (checked with CLI 1.5.30). Orchestrator
entries are not offered.

At every start the app also runs `agy models` in the background (15 s timeout; it
never delays start-up). When the output lists families, they replace the bundled
list and are saved to `antigravity-models.json` in the data folder, so the next
start begins with them. If the check fails or lists no usable family (CLI missing,
non-zero exit, timeout), the current list stays. Only rows named `<Family>
(Low|Medium|High|XHigh|Max)` count; Orchestrator rows are ignored. **Antigravity ·
CLI default** is always listed first.

If `agy` is missing, install it using Google's
[official instructions](https://antigravity.google/docs/getting-started?tab=cli).
If sign-in is required, run `agy` interactively once. The app searches PATH,
`~/.local/bin`, common macOS directories, and the Windows installer directory.
Set `LH_AGY_BINARY` to an absolute executable path for another installation.
Use a recent version supporting `--settings`, `--json-schema`, and JSON input/output.

## Subscription usage

Requests use the account signed in to Antigravity. Google controls model access,
subscription quota, and rate limits. LearnHarness sets **`useG1Credits: false` for
each request**, so it does not enable spending additional AI credits after your
included quota is exhausted. It excludes Gemini API-key and ADC environment
variables from child processes. Keep the CLI signed in to your personal Google
account; do not configure it for Google Cloud/enterprise billing.

An answer's token count is that of its last internal model call (each call reads
the whole context again), so the statistics show less than the quota used when an
answer takes several calls.

Check remaining allowance with `agy -p /usage --output-format json`. Google's
[CLI credits guide](https://antigravity.google/docs/cli/credits) describes the quota
and credit settings. Every model operation uses quota, including research,
practice, graph extraction, and compaction. LearnHarness reports CLI pricing and
effective context limits as unknown rather than displaying a $0 estimate.

## How the integration works

The provider sends the current system prompt, available tool schemas, and full
conversation to a fresh CLI request. Antigravity returns a structured envelope
containing learner-facing text and requested harness tool calls. LearnHarness's
existing Pi agent loop executes those tools and supplies their results on the
next request. This preserves quizzes, plans, graph operations, and background
work without granting the CLI direct shell, web, file-write, or MCP execution.
An unusable run is retried once on Claude Sonnet 5.5. A run is unusable when it
has no structured result, or when its prose or its envelope text writes
transcript lines such as `[tool call …]`. A retry whose full replay is over
192 KB leaves out the oldest messages (after the leading context, an assistant
message's tool calls together with their results) until it fits, and writes no
link; if it cannot fit even then, the turn ends with the too-large error.
A side question over the 192 KB cap leaves out the oldest lesson text instead
of being refused; the attached segment and open questions stay.

Responses appear when the structured result completes; token-by-token prose
streaming is not supported in this adapter. Supplied images are written to private
temporary files for the CLI to read. Temporary request/image files are removed
after completion or cancellation. The CLI still manages its own local conversation
history and logs. The app does not modify your global Antigravity settings.

## Verification

```sh
npx tsx --test tests/antigravity.test.ts   # deterministic, no model calls
npx tsx scripts/smoke-antigravity.ts      # live tool round trip; consumes quota
npm run typecheck
npm run lint
npm run build
```
