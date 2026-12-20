# Archon-Lite design

**v1.1 · Sessions home · Round 2 from `bd9fa59`**

## 1. Purpose and scope

Start a task or find earlier work from one home page. The immutable [design](../target/design-v1.0.md) and [UI](../target/ui-v1.0.md) remain incorporated in full, including proposal status. This revision changes Web, not service permissions. Preserve all earlier tests. No new stand-ins, credential handling, OAuth, GitHub or real Git operations. Simulations are regression evidence only. No conformance claim.

## 2. Architecture

### 2.1 Component diagram

Retain the [five-module diagram](../target/design-v1.0.md#21-component-diagram) and single application server. Its external arrows describe the destination, not live access.

### 2.2 Component responsibilities

Keep the [component table](../target/design-v1.0.md#22-component-responsibilities). Web renders home from Sessions data; Identity owns admission. Memory and Agent tools have no new role.

### 2.3 Component interactions

Keep [all contracts](../target/design-v1.0.md#23-component-interactions). Web never queries PostgreSQL directly. The only permitted live SDK path is isolated single-user text without tools.

## 3. Functional design

Retain [shared sessions and memory, run lifecycle and recovery, and PR lifecycle](../target/design-v1.0.md#3-functional-design) unchanged.

### Browser interface

Apply [UI §§3–5](../target/ui-v1.0.md#3-layout-and-navigation) within §1:

- Put **New session** above the actual main list of all sessions, not just sidebar recents. Submit through Sessions; only committed work counts as accepted.
- Show title, creator, participant avatars, run state, last activity and state-coloured PR marks where present. Display stored instants once in UTC, without relabelling local time or duplicating offsets.
- Sort by last activity (newest first by default), creation or title in either direction. Combine single-member Creator and Participant filters, each with **Me**. Participants submitted a task, including the creator. Preserve selections in the URL.
- Keep a collapsible left sidebar across pages. On narrow screens use a compact header and toggle with one content column. Keep home and member controls reachable. Use native links for sessions, PRs and openable files, preserving bookmarks, context menus and middle-click.
- The bottom avatar menu shows login, Theme and Sign out. Keep theme choice at sign-in. Default to System; follow OS changes, remember Light/Dark overrides per browser and sync tabs without flashing. Meet WCAG AA text contrast in both palettes. Pair status text with green for passing/merged, red for failing and amber for running.

## 4. System invariants

Retain [INV-1–INV-8](../target/design-v1.0.md#4-system-invariants). Filters change visibility, never authority.

## 5. Non-functional requirements

Retain [security, isolation, capacity and recovery](../target/design-v1.0.md#5-non-functional-requirements), including fail-closed redaction and measured concurrency.

## 6. User scenarios

Retain [design §6](../target/design-v1.0.md#6-user-scenarios) and [UI §9](../target/ui-v1.0.md#9-user-scenarios). After sending a message, return home, filter by Me and reopen the bookmarked list on a narrow screen. The saved session opens in another tab with its committed history.

## 7. Design decisions

Retain [decisions, proposals and Archon comparison](../target/design-v1.0.md#7-design-decisions). The [Edge probe](edge-ssh-probe.md) demonstrated local browser control and separate SSH access, not this home or live integration. Both remain unverified here.

## 8. Deferred decisions

Keep [member removal and repository disclosure](../target/design-v1.0.md#8-deferred-decisions) open.
