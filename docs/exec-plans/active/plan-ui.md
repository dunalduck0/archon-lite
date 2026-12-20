# Sessions browser plan

Status: draft

**Goal:** deliver the [UI design](../../design-docs/ui.md) within the [shared workspace](../../design-docs/design.md). Web owns presentation and admission at the request boundary; Identity verifies membership; Sessions supplies shared projections and enforces run rights.

## Execution policy

Use the [entry policy](plan.md#execution-policy), [ownership key](plan.md#ownership-key) and [PR workflow](../../pr-workflow.md). **Main:** means the prerequisite and its evidence live in [plan.md](plan.md#milestones); all other prerequisites are local. Record UI work here. Approval is pending.

## Test approach

Use the [common approach](plan.md#test-approach). Exercise handler admission and persistence through real HTTPS and peer PostgreSQL; use Chromium for navigation, rendering, theme and live behavior. Only GitHub, Copilot SDK client/CLI, clock and external link destinations need stand-ins here. The deployment owner separately proves real Edge access.

## Verification gate

Every row inherits the [gate and scenario key](plan.md#verification-gate) and [command expansions](../../verification.md#repository-gate) at the isolated Ubuntu root. B includes the browser fixture from T-60. Extend the same authenticated fixture and cleanup with each view, including narrow and both colour modes once available. Never import reference code or ship screenshots.

## Roadmap

The [integrated graph](plan.md#roadmap) owns all edges. Prove login before investing in browser automation, then use the same fixture for every page. Deliver browsing before execution. Join participant filters to durable submissions, files to real SDK-session associations and PR marks to observations, not fabricated Web responses.

## Milestones

### 2 · Shared browsing

| ID | Depends on | Owns | Work | Done when |
|---|---|---|---|---|
| T-36 | Main: T-49, T-19 | W, I, P, B, L | **First** prove isolated HTTPS relay and OAuth callback trust. Connect GitHub-only sign-in, membership checks, protected recovery status and audited exit, browser-only CSRF-protected sign-out (UI §§4,8). | App D1/U5 INV-1/7/8: current member enters without model; outsider sees only “not admitted”; forged logout, stale cookie, wrong origin and unreconciled exit fail. |
| T-60 | T-36 | B, N, `.github/workflows/ci.yml`, `tests/integration/global-setup.ts` | **First** prove matching Chromium and OS provisioning on Ubuntu and CI. Lock Playwright for development and run ordinary sign-in/recovery in two isolated fixtures via the gate. | Browser D1/U5 INV-2/7/8: reject stale readiness and foreign cookies; failure after login leaves no canary or residue, sibling survives, rerun passes. |
| T-72 | T-60 | W, B | Deliver reusable rail, compact layout, avatar/login menu and System, Light, Dark controls including sign-in. Apply UI §§2–4 typography, palettes and status colours. | Browser D1/U5 INV-2/7: correct first paint, AA contrast, two tabs follow OS without reload; explicit preference persists, separate profiles do not inherit it. |
| T-29 | T-72, Main: T-05 | W, S, B | Connect New session, shared home and session page to persisted creation, listing and replay. Use real links and common layout (UI §§3,5). | Browser D1/U1 INV-1/7/8: second member reopens empty session and shared history in another tab; outsider cannot read direct URL, markup inert. |
| T-50 | T-29 | W, S, B | Stream committed changes by sequence; check admission on each update and replay after last visible event or reload history on gaps. | Browser D1/D6/U5 INV-1/4/7: reconnect during append yields ordered content once; stale browser receives no later events, sibling login still works. |

### 3 · Durable execution

| ID | Depends on | Owns | Work | Done when |
|---|---|---|---|---|
| T-53 | T-50, Main: T-51 | W, S, B | Wire claim, repository-targeted submission, queue, progress, Stop and Resume to Sessions. Surface run states, authorization remedies and last confirmed step. | Browser D1–D4/D6/U5 INV-1/3/4/8: Bob queues but cannot control Alice's run. Duplicate submit returns original; disconnect or logout after two-tab OS switch leaves active and queued tasks progressing. |
| T-75 | T-53 | W, S, P, B | Implement UI §5 rows and URL-backed sort and combined Creator/Participant filters with Me. Use creator plus distinct accepted submitters, even before the first task. | Browser D1/D2/U1 INV-1/7: default last activity, both directions for all three sorts, empty creator and queued author included; viewer alone excluded. Bookmark and native new-tab preserve selection. |

### 4 · Tools and artifacts

| ID | Depends on | Owns | Work | Done when |
|---|---|---|---|---|
| T-76 | T-50 | W, B, N, L | Build the shared UI §§7–8 Markdown renderer on redacted conversation history and live updates. Escape raw HTML, sanitize output and restrict links to `http`, `https`, `mailto`. | Browser, Arch D1/U2 INV-2/8: replay and live rendering agree; raw HTML stays escaped, disallowed links inert and split secrets absent. |
| T-77 | T-53 | S, P, B, `tests/spikes/spike-1-sdk-oauth-resume.ts` | **First** verify actual SDK `~/.copilot/session-state/<sdk-session-id>/files/` discovery on create/resume. Sessions merges all associated roots, retaining assigned collision names and author/mtime. Bind lookup to this inventory, not arbitrary server paths. | Run, DB, SDK D1/D6/U2/U3 INV-1/4/8: concurrent `report.md` arrivals remain distinct after restart and rescan; no root escape, raw content or secret path in PostgreSQL or logs. |
| T-78 | T-77, T-76 | W, S, B, N | Deliver the live collapsible Files panel, hover metadata and protected `/sessions/<id>/files/<path>` views. Show unchanged artifacts: Markdown Preview/Code, highlighted text and inert images. List other types without links or serving bytes. Keep HTML source inert until T-79. | Browser, App D1/U2/U3 INV-1/7/8: Bob opens Alice's report in a new tab by retained name; canary visible only in artifact. Deny signed-out reads; traversal, link escapes and unsupported direct reads return not found. |
| T-79 | T-78 | W, B, L | **First** prove user-activated new tabs alongside sandbox isolation in Chromium. Add static HTML Preview/Code in a sandboxed iframe with CSP and UI §8 navigation; recheck admission at each destination artifact. | Browser D1/U2/U3 INV-1/7/8: no scripts, forms, same-origin privileges, automatic remote loads or actions. Deliberate clicks open another session's artifact or controlled public site in a new tab, never navigate the preview. |

### 6 · Tested head through merge

| ID | Depends on | Owns | Work | Done when |
|---|---|---|---|---|
| T-81 | T-75, Main: T-32 | W, S, P, B | Project Sessions' created PR records into home marks and live **PRs (n)** menu with worst-status dot, all UI §6 fields and real GitHub Open links. | Browser D2/D8/U4 INV-1/3/7: hidden at zero; three with one failing show red. State/head updates refresh both views; each link opens correct PR in new tab, no stale-login events. |

## Progress log

- 2026-12-19 — Initial UI assignments for the saved browser design. Draft; no implementation or live proof claimed.
