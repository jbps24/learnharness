# 050 — File names in the chat open the file

Status: **approved** 2026-12-07 (part 1 full). **Done** 2026-12-07, green; installed as LearnHarness Local 2026-12-07 19:55.

## Context

The teacher writes file names as `[RS_2526.pdf](file:///…/RS_2526.pdf)` (168 times in the Regelungssysteme chat). Streamdown's sanitizer and link hardening refuse `file:` links, so the chat shows "RS_2526.pdf [blocked]".

Owner decision (2026-12-07): a file that is in the chat's course files becomes clickable and opens. Any other `file://` link shows as plain text, without "[blocked]".

## Part 1 — Course file links in chat text
Form: full

**Goal.** In a session's Markdown, a `file://` link to one of the chat's course files opens that file on click. Every other `file://` link shows only its text. All other links behave exactly as today, including `[blocked]` for `javascript:` links.

**Files**
- New `src/core/file-links.ts`, exported through `src/core/index.ts`:
  - `fileUrlPath(href: string): string | null`: scheme `file:` in any case, host empty or `localhost`; query and fragment dropped; percent-decoded; `/C:/x` becomes `C:/x`. Invalid encoding, another host or an empty path → `null`.
  - `listedFilePath(path: string, listed: readonly string[]): string | null`: the listed path that equals it after Unicode NFC and `\` → `/`; case-sensitive. Returns the entry as listed.
- New `components/md-file-links.ts`, two rehype steps:
  - `rehypeMarkFileLinks`: every `a` whose `href` starts with `file:` (any case) gets `href = "#lh-file=" + encodeURIComponent(fileUrlPath(href) ?? "")`.
  - `rehypeFileLinkElements`: every `a` whose `href` starts with `#lh-file=` becomes an element `lh-file-link` with the single property `path` (decoded; undecodable → empty) and the same children.
- `components/ai-elements/message.tsx` `streamdownRehypePlugins`: order raw → `rehypeMarkFileLinks` → sanitize → harden → `rehypeGluePunctuation` → `rehypeFileLinkElements`. The sanitize and harden options stay as they are; `file:` is never allowed through them.
- New `components/course-file-link.tsx`:
  - `CourseFileLinksContext`, default `null`, and `CourseFileLinksProvider({ chatId, children })`. The provider loads `GET /api/chats/<chatId>/course` **only once the first file link is on the page**, one request for all links, and again on `course-material-changed` for this chat and on a server resync, if it had loaded before. A failed request leaves the links as plain text.
  - `CourseFileLink({ path, children })`: a button that calls `window.lh.openCourseFile(chatId, <listed path>)`, with `title` = the listed path and the look of a chat link (`font-medium text-primary underline`, inline, text wraps). It is plain children when: no provider, no `openCourseFile` bridge, `MarkdownDisplayOnlyContext` is true, or the path is not listed.
- `components/md-blocks.tsx` `mdComponents`: add `"lh-file-link": CourseFileLink`.
- `components/chat.tsx`: wrap the session view (transcript, question dock, side questions) in the provider. Answer options in `components/question-dock.tsx` and `components/answered-card.tsx` are wrapped in `<CourseFileLinksContext.Provider value={null}>`: an option is itself a button.
- Catalog and passive documents keep their own link rules; nothing changes there.
- `docs/architecture.md`, at the end of the paragraph on course files in the sidebar: one sentence on `file://` links in chat text (opened only when listed, through `lh:open-course-file`; plain text otherwise).

**Tests** (new files, new helpers)
- `tests/file-links.test.ts`: plain path; `%20` and umlauts; `localhost`; `FILE://`; `#page=3` dropped; `/C:/a.pdf`; foreign host, bad `%` and empty path → `null`. `listedFilePath`: decomposed and composed `ü` match; `Regelungsysteme_181126.pdf` does not match `Regelungssysteme_181126.pdf`.
- `tests/course-file-link.test.tsx`:
  - A listed file renders a button without "[blocked]"; a click calls the bridge once with the chat id and the listed path.
  - An unlisted file, no bridge, no provider, a failed request, a display-only surface and an answer option each render the plain name, with no button and no "[blocked]".
  - No `href` starting with `file:` is ever in the output, also for raw HTML `<a href="file:///x">`.
  - Model text containing `<lh-file-link path="/x">` or `[x](#lh-file=%2Fx)` opens nothing for an unlisted path.
  - `https:` links render as before; `javascript:` links still show "[blocked]".
  - Two links cause one request; text without a file link causes none; `course-material-changed` for this chat reloads, for another chat does not.

## Last stage — build and install (the ladder's `after_plan`)

`scripts/install-app.sh`.

## Verification

In the installed app, Regelungssysteme chat: `RS_2526.pdf` shows without "[blocked]" in old messages too, and a click opens the PDF. A name that isn't in the file list is plain text.

## Status per part

| Part | Status |
|---|---|
| 1 Course file links in chat text | green 2026-12-07 |
| Build and install | installed 2026-12-07 19:55 |
