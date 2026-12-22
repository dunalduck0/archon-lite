# <Product> plan

<!-- Written by plan-feature from its conversation with the user. Keep it short enough for the user to read and edit in one sitting. Link the design instead of copying it. Delete these comments. -->

**Goal:** <one line on what the user can do when the roadmap is done>. **Design:** [design](../../design-docs/design.md).

## Roadmap

<!-- One row per release, in order, covering every design scenario. Release 1 is the minimum useful system. Each later release adds a component or function to the previous one and makes at least one more design scenario pass live, against real services, while the earlier ones keep passing. State is done, current or planned. A planned release is only this row until it becomes current. -->

| Release | User can (design scenarios) | Adds over the previous release | Outside services | User provides | Risks | State |
|---|---|---|---|---|---|---|
| 1 | <scenario> | <components or functions> | <services> | <accounts, hosts, decisions> | <risk> | done |
| 2 | <scenario> | <components or functions> | <services> | <accounts, hosts, decisions> | <risk> | current |
| 3 | <scenario> | <components or functions> | <services> | <accounts, hosts, decisions> | <risk> | planned |

## Releases

<!-- One section per started release, oldest first. Each release section has its own milestones and its own release test. A done release loses its "### Release N (current)" heading and the rest stays unchanged but folded between <details><summary>Release N (done)</summary> and </details>, each on its own line followed by a blank line. Only the current release is open and gets built. Planned releases have no section. Milestone numbers keep counting across releases. -->

<details><summary>Release 1 (done)</summary>

#### M-01 — <outcome>

<!-- Owns, Work and Done when, exactly as they were when the release was current. -->

#### Release test

<!-- Release 1's own release test, exactly as it was when the release was current. -->

</details>

### Release 2 (current)

<!-- Milestones in the order they are built. Each milestone is one PR. -->

#### M-04 — <outcome>

- **Owns:** <exact files or bounded folders, including tests>
- **Work:** <outcome, the design contracts and invariants it follows, what it uses from earlier milestones, what it reuses>
- **Done when:** <scenarios it proves or advances>; `<command>` passes in CI job `<job>`.

#### Release test

<!-- For each scenario this release delivers, a predefined interaction the agent performs through the system's real interface (browser, command line or API), not through test code: starting state, steps, what it must see after each step, and at least one failure case. Name where it runs, the real services and accounts it uses, and who provides them. Optionally, an exploratory session with its limits. The release is done only when every predefined interaction passes. -->

## Test approach

<!-- Which outside services the automated tests replace with fakes. Fakes are never used in the release test. -->

**Fakes:** <outside services replaced in automated tests, or none>.

## Progress log

<!-- Append-only. Start each entry with "- " and a date. -->
