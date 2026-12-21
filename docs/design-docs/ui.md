# Archon-Lite UI design

This document defines the Sessions browser interface. It extends the [design](design.md): components, invariants and security rules there still apply. **Decision** marks what the user asked for. **Proposal** marks details proposed during the discussion and accepted by the user.

## 1. Scope

Sessions is the only browser interface. It covers sign-in, the home page, the session page, artifact viewing and theme. Web renders the pages; Sessions supplies session, PR and artifact data; Identity handles GitHub sign-in.

## 2. Visual reference

LibreChat's interface is the visual reference: coder-friendly, quiet and consistent in light and dark. The screenshots below come from the [LibreChat documentation](https://www.librechat.ai) ([LibreChat-AI/docs](https://github.com/LibreChat-AI/docs), MIT, see [LICENSE](ui-references/librechat/LICENSE)). They show the intended look, not exact behavior.

| Screenshot | What to take from it | Where Lite differs |
|---|---|---|
| [Home, light](ui-references/librechat/home_demo_light.png) · [dark](ui-references/librechat/home_demo_dark.png) | Collapsible left sidebar, neutral palette, avatar at the bottom of the rail. | Lite's home page lists every shared session, not one user's chats. |
| [Home, phone](ui-references/librechat/home_demo_mobile_light.png) | Compact header with a sidebar toggle on narrow screens. | — |
| [Chat list menu](ui-references/librechat/navigation_chat-filter-menu-light.png) | Sort by updated, created or title. | Lite adds Creator and Participant filters. |
| [PR chip and card](ui-references/librechat/pull-requests_hdr-ready-light.png) | PR state and CI status in the session header. | Lite shows a drop-down of every PR, not one chip. |
| [PR marks in rows](ui-references/librechat/pull-requests_side-rows-dark.png) | PR marks coloured by state at the end of each row. | — |
| [Artifact panel](ui-references/librechat/artifacts_panel-preview-dark.png) · [Preview/Code](ui-references/librechat/home_artifacts_light.png) | Preview and Code toggle for rendered files. | Lite browses artifacts as a file tree and opens each in a new tab. HTML scripts never run. |
| [Sign-in, light](ui-references/librechat/authentication_login-light.png) · [dark](ui-references/librechat/authentication_login-dark.png) | Theme toggle on the sign-in page. | Lite offers only GitHub sign-in. |

## 3. Layout and navigation

- **Decision:** each session can be clicked to open, or right-clicked to open in a new tab or window.
- **Proposal:** every session, PR and openable file is a real link, so the browser's own menu, middle-click and bookmarks work. A collapsible left sidebar appears on every page. Narrow screens show one column.

## 4. Sign-in, sign-out and theme

**Decisions:** GitHub sign-in with sign-in and sign-out buttons. System, light and dark themes, friendly to coders.

**Proposals:**

- The sign-in page has one **Sign in with GitHub** button and no other providers. An unadmitted account sees only a "not admitted" message.
- The member's GitHub avatar at the bottom of the sidebar opens a menu with their login, Theme and **Sign out**.
- Sign out ends this browser's session only. Running and queued tasks continue.
- Every state-changing request, including sign-out, **New session**, tasks, answers, turn claims, Stop and Resume, checks its origin and an anti-forgery token, so another site cannot act for a member. GitHub sign-in uses a single-use state value bound to the browser. The session cookie is Secure, HttpOnly and SameSite.
- Theme is System (default), Light or Dark, remembered per browser and shared across its tabs. System follows OS changes without a reload. Pages never flash the wrong theme while loading. The sign-in page offers the same choice.
- Code, paths, commit SHAs and PR references use a monospace font. Syntax highlighting has light and dark palettes. Text meets WCAG AA contrast in both themes.
- Colour marks status: green for passing or merged, red for failing, amber for running.

## 5. Home page

**Decisions:** the home page lists all sessions, sortable and filterable by author. "Author" means two filters: **Creator**, the member who started the session, and **Participant**, any member who joined it.

**Proposals:**

- A **New session** box sits above the list.
- Each row shows the title, creator, participants' avatars, run state, last activity and PR marks coloured by state.
- Sort by last activity (default), creation date or title, ascending or descending.
- A participant is any member who submitted at least one task in the session, the creator included.
- Each filter picks one member, with a **Me** shortcut. Filters combine.
- Sort and filters live in the URL, so a filtered view can be bookmarked, shared or reopened.

## 6. Session page

**Decisions:** a session tracks the PRs its runs created and the artifacts they produced. PRs appear in a drop-down list. Artifacts are browsed as a file tree. Artifacts are the files in each SDK session's `session-state/<sdk-session-id>/files/` folder, inside its author's own Copilot home on the server. Every member sees one merged tree with every participant's files. Viewing a file opens it in a new browser tab.

### PR drop-down

**Proposals:**

- A **PRs (n)** button in the session header opens the list. A dot on it shows the worst current status.
- Each entry shows `owner/repo#number`, title, state (draft, open, merged or closed), CI status and run author.
- **Open** goes to the PR on GitHub in a new tab.
- The list comes from Sessions' records, updates live and is hidden when the session has no PRs.

### Files

**Proposals:**

- A **Files** button opens a side panel that holds only a collapsible tree.
- The tree merges every SDK session the session's runs used. If a new file's path is already taken in the session's tree, Sessions gives it a new name, such as `report-2.md`, and keeps that name. Relative links and images in a rendered file resolve inside its own SDK session's folder, then map to those files' names in the tree; Code view shows the file unchanged.
- Hovering a file shows its author and last-modified time. The tree updates as files appear.
- Each text or image file links to `/sessions/<id>/files/<path>`, which opens in a new tab.

## 7. File view and rendering

**Decisions:** Markdown and HTML are rendered. HTML is static only: scripts never run. Artifacts are shown as written, without redaction. Files that are neither text nor images stay listed in the tree but cannot be opened.

**Proposals:**

| File type | Shown as |
|---|---|
| Markdown | Rendered, with a Preview/Code toggle. |
| HTML | A static preview, with a Preview/Code toggle. |
| Other text | Syntax-highlighted code. |
| Images | Pictures. |
| Anything else | Listed in the tree without a link. The file route does not serve it. |

Markdown in the conversation follows the same rules.

## 8. Rendering safety

These rules apply design invariant INV-1 to the browser.

- Only admitted members can list or open artifacts. Web checks admission on every page, file request and live update.
- Serve only regular files of bounded size whose real location, after following links, is inside a session's artifact folders. Sessions are shared, so a file can link to another session's artifacts. Anything else, including hard links and special files, returns "not found".
- Artifacts are shown as written, without redaction. INV-8 covers storage, logs and conversations.
- Sanitize Markdown. Escape raw HTML inside it and allow only `http`, `https` and `mailto` links. Markdown images load only from the session's artifact folders; remote images and other embeds are not fetched.
- Show HTML in a sandboxed iframe, so scripts, forms and same-origin access are disabled. A content security policy stops the preview loading remote images, styles or other resources on its own.
- Every raw file response, whatever its type, carries the same `sandbox` and policy headers and `X-Content-Type-Options: nosniff`, with a content type Sessions chooses rather than the file. Opening any file URL directly, an SVG included, runs nothing.
- Links in an HTML preview open in a new tab, whether they point to another artifact or a public website. The browser's own security handles the site.
- Repository-derived files are untrusted. Rendering a file cannot trigger an action.

## 9. User scenarios

| Scenario | Expected behavior |
|---|---|
| Alice filters the home page by Participant: Me, then right-clicks a session to open it in a new tab. | Only sessions she created or submitted a task in appear, sorted by last activity. The filter stays in the URL. |
| Bob opens Alice's Markdown report and an HTML page from the Files panel. | Each opens in a new tab. The HTML runs no scripts and loads nothing remote on its own. |
| Someone requests `/sessions/<id>/files/../../secrets`. | The server returns "not found". |
| A session's runs created three PRs, one with failing CI. | **PRs (3)** shows a red dot. Each entry opens its PR on GitHub in a new tab. |
| Alice's OS switches to dark mode with two tabs open, then she signs out. | Both tabs switch without reloading. Signing out ends her browser session; her running task continues. |

## 10. Comparison with Archon

[Archon at `4da741b`](https://github.com/health-futures/archon/tree/4da741b1fad039eeea63e39aab1b85155bafcbfa) uses server-rendered pages with live updates. Lite reuses its patterns, not its code (INV-2).

| Concern | How Archon works | What Archon-Lite retains or changes |
|---|---|---|
| Session list | [Rows are real links](https://github.com/health-futures/archon/blob/4da741b1fad039eeea63e39aab1b85155bafcbfa/server/src/views/pages/sessions.ejs#L2861). The ["Created by" filter](https://github.com/health-futures/archon/blob/4da741b1fad039eeea63e39aab1b85155bafcbfa/server/src/views/pages/sessions.ejs#L596-L600) chooses Human or Agent. | Keep real links. Filter by member: Creator and Participant. |
| Theme | [Auto, light and dark](https://github.com/health-futures/archon/blob/4da741b1fad039eeea63e39aab1b85155bafcbfa/server/src/views/layouts/main.ejs#L661-L719), stored per browser and synced across tabs. | Keep. |
| PRs | A [PR menu](https://github.com/health-futures/archon/blob/4da741b1fad039eeea63e39aab1b85155bafcbfa/server/public/js/session-v2-5/session-pr-menu.js#L1-L44) shows state and CI status and opens GitHub safely. | Keep as the PR drop-down. |
| Files | A [files route](https://github.com/health-futures/archon/blob/4da741b1fad039eeea63e39aab1b85155bafcbfa/server/src/routes/sessions/index.ts#L4022-L4088) serves only session files and returns 404 otherwise, viewed in a side tray. | Keep the path check. Show a tree and open each file in a new tab. |
| Markdown | [marked with DOMPurify](https://github.com/health-futures/archon/blob/4da741b1fad039eeea63e39aab1b85155bafcbfa/server/src/views/layouts/main.ejs#L3154-L3200), restricted links and raw HTML off. | Keep the sanitizer, with Lite's link rules from §8. |
| HTML | [Previews allow scripts](https://github.com/health-futures/archon/blob/4da741b1fad039eeea63e39aab1b85155bafcbfa/server/public/js/session-canvas-renderer.js#L874-L880) in a sandbox without same-origin access. | Never run scripts or load remote resources. Links open in a new tab. |

## 11. Noted, not requested

Home-page text search, Mermaid diagrams, file download and keyboard shortcuts.
