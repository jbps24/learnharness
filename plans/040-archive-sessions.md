# 040 — Archive finished lectures in the sidebar

Status: **built** 2026-12-04, both parts green; not installed yet (app was running).

## Starting a session on this plan

1. Until this line says **approved**, do not run any part.
2. Run each part in the form written under its heading (`execute-plan` skill). Build and install follow as the ladder's `after_plan` stage (`scripts/install-app.sh`).
3. Gates: `npm run typecheck`, `npm run lint`, `npm test`.

## Context

The owner finished the SpeechSignalProcessing exam. The left sidebar should show only current subjects, so a finished lecture moves into an **Archive** section. The main screen (graph, learned nodes, its folder filter) must not change.

Findings that shape the design:
- The graph builds nodes from the graph ledger and reads chats only for titles (`src/core/graph.ts` `graphSnapshot`); its folder filter uses folder placements (`graph/source-organization.json`). An archive *state* that leaves placements alone therefore cannot change the main screen. A plain "Archive" folder would (the "Uni" filter would lose the lecture's nodes) — rejected.
- No archive/hidden concept exists. `ChatRecord` (`src/core/contracts/chat.ts`) gains optional fields without migration (like `kind`). `listChats()` (`src/store/chats.ts`) spreads record fields into the summary.

## Owner decisions (2026-12-04)

1. Archive is its **own state**, separate from folders; the chat keeps its folder placement ("Uni").
2. Archive/unarchive via the chat's **right-click menu** ("Archive" / "Unarchive"). This replaces the old "exactly two management actions" ruling.
3. The sidebar's Archive section is **one flat list**.

## Spec-level choices (approved with this plan)

- **Field:** `ChatRecord.archivedAt?: string` (ISO time); absent = not archived. `ChatSummary.archivedAt?: string`.
- **No activity change:** archiving/unarchiving does not touch `updatedAt`; a new message in an archived chat does not unarchive it. An archived chat opens and works as before.
- **Menu:** **confirmed** labels `Archive` / `Unarchive`, placed directly after `Rename`, same button classes as Rename, `data-testid="ctx-archive"`. Order: Rename, Archive|Unarchive, Export as Markdown…, Delete….
- **Section:** at the bottom of the session list area, below the "move outside folders" drop zone and above Background agents. Header row: chevron, lucide `ArchiveIcon`, **confirmed** text `Archive`, then the count of chats listed in it. Collapsed by default; open state remembered in `localStorage` key `lh:archive-open` (`"1"` open, anything else closed; try/catch). Hidden when it would list no chat.
- **Contents:** archived chats passing the Teaching/Practice filter, flat (depth 0, no folders), newest `archivedAt` first; rows are the normal `SessionRow` (active highlight, meta line, course-files sub-rows when active), not draggable, the section is no drop target.
- **Main list:** archived chats are left out through `buildSessionTree`'s `include` (same as the type filter), so a folder whose chats are all archived is hidden like a folder the type filter empties.
- **Search:** archived chats that match the query appear in the Archive section, which shows open while a query is typed (stored state untouched), ranked by match score; no match → no section. "No sessions match." shows only when neither list has a match.
- **Keyboard walk:** visible archive rows follow the main rows.
- **Unchanged:** graph and its folder filter, minimal home counts, chain table / practice picker, teacher `list_sessions`, plugin `listSessions` (the summary simply carries `archivedAt`), all server internals reading `listChats`.

## Part 1 — Archive state in the store and API
Form: full

**Goal.** A chat can be marked archived and unarchived; the list payload carries the mark.

**Changes**
- `src/core/contracts/chat.ts`: `archivedAt?: string` on `ChatRecord` (doc comment: set by the sidebar's Archive action; absent = not archived; not conversation activity) and on `ChatSummary`.
- `src/core/ports.ts` `ChatStore`: `setArchived(id: string, archived: boolean, at: string): ChatRecord`.
- `src/store/chats.ts`: implement like `renameChat` — `getChat` (throw `Chat not found: <id>` when missing) → `archived ? record.archivedAt = at : delete record.archivedAt` → `writeChat` → `emit("chats-changed", {})`; `updatedAt` unchanged. Add to the exported `chatStore`. `listChats` needs no change beyond the type (spread carries the field).
- New `app/api/chats/[id]/archive/route.ts` `PUT` (pattern: `app/api/chats/[id]/settings/route.ts`): unknown chat 404 `{ error: "Not found" }`; body not `{ archived: boolean }` → 400 `{ error: "Expected { archived: boolean }" }`; else `setArchived(id, archived, new Date().toISOString())` → `{ archivedAt: record.archivedAt ?? null }`.
- Any test doubles implementing `ChatStore` get the method (typecheck shows them).

**Tests** (new files)
- `tests/chat-archive.test.ts`: setArchived true sets `archivedAt` to the given time and keeps `updatedAt`; false removes the field; the record round-trips through `listChats` with `archivedAt`; a missing chat throws; one `chats-changed` per call (pattern: `tests/chat-store-events.test.ts`).
- `tests/chat-archive-route.test.ts`: 404, 400 for `{}`, `{ archived: "yes" }`, non-JSON; 200 bodies for archive and unarchive.

## Part 2 — Sidebar Archive section and menu item
Form: full

**Goal.** The sidebar shows archived chats only in a collapsible Archive section at the bottom; the right-click menu archives and unarchives.

**Changes**
- New pure helper in `src/core/session-folders.ts` (exported via `src/core`): `archivedSessions<T extends SidebarSession & { archivedAt?: string }>(sessions, { query, include }) : T[]` — sessions with `archivedAt` that pass `include` and (with a query) have a non-null `fuzzyScore`; order by score (query) else `archivedAt` desc, ties by id. `SidebarSession` itself does not change.
- `components/sidebar.tsx` `SessionsSidebar`:
  - main tree `include` = kind filter AND `!c.archivedAt`;
  - archive list from `archivedSessions`; `archiveOpen` state from `lh:archive-open`; shown open while `query.trim()` is non-empty;
  - render the section (new small component, e.g. `components/sidebar-archive.tsx`: header button with `aria-expanded`, `data-testid="sidebar-archive"`, rows rendered through the same `SessionRow` / `SessionCourseFiles` path without `SourceDragRow` drag);
  - `shown` (keyboard walk) appends the open section's rows; empty-state text considers both lists;
  - menu item after Rename: label by `archivedAt`; click closes the menu, patches local `chats` optimistically (`archivedAt` set to now / removed), sends the PUT, refreshes on failure;
  - update the "exactly two management actions (owner ruling)" comments to the new ruling (2026-12-04: Rename, Archive, Export, Delete).
- `docs/architecture.md`, after the source-organization paragraph (~line 194), one paragraph: archived sessions (`archivedAt`, `PUT app/api/chats/[id]/archive`) are a sidebar-only projection: they leave the main list for the collapsible Archive section, keep their folder placement, and everything else (graph, folder filter, practice, plugins) still lists them.

**Tests** (new files)
- `tests/session-archive.test.ts` (pure): ordering by `archivedAt`, include filter, query filter/ranking, non-archived excluded; `buildSessionTree` with the archive-excluding include hides a folder whose chats are all archived.
- `tests/render-sidebar-archive.test.tsx` (pattern: `tests/render-sidebar.test.tsx`, Map-backed `localStorage`): no archived chat → no section; one archived → header `Archive` with count 1, collapsed, row not in main list; stored `"1"` → rows shown; toggle writes the key; a query matching an archived title shows it with the section open, stored key unchanged; the menu shows `Archive` for a normal chat and `Unarchive` for an archived one, and clicking sends `PUT /api/chats/<id>/archive` with the right body.

## Last stage — build and install (the ladder's `after_plan`)

`scripts/install-app.sh`; ask before quitting a running LearnHarness. Then archive SpeechSignalProcessing in the app (owner).

## Verification

- Gates: `npm run typecheck`, `npm run lint`, `npm test`.
- In the installed app: right-click SpeechSignalProcessing → Archive. It leaves "Uni" and appears under a collapsed `Archive (1)` at the bottom; the graph and its "Uni" folder filter still show its nodes; opening it from the archive works; Unarchive puts it back into "Uni". Restart keeps both the archive and the section's open state.

## Status per part

| Part | Status |
|---|---|
| 1 Archive state in the store and API | green (full), build-review/20261204-162118-040-part-1; plugin-API reference docs updated for the new fields |
| 2 Sidebar Archive section and menu item | green (full), build-review/20261204-164005-040-part-2; empty-state text hidden when only archived chats exist (implementer's call); ruling also de-flaked `tests/antigravity-resume.test.ts` |
| Build and install | built dist/mac-arm64/LearnHarness.app; install waits for the app to quit |
