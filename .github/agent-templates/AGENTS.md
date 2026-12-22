# Repository map

<!-- One line on what the product is. -->

## Documents

<!-- Link every document in the repository here, with one line on what it holds. Agents find documents through these links. Keep the three paths below as they are. -->

- [Design](docs/design-docs/design.md): what the product must do and why, its components, contracts and flows. Written by `talk-feature`.
- [Plan](docs/exec-plans/active/plan.md): the roadmap of releases, the current release's milestones and progress. Written by `plan-feature`.
- [Review and PR lifecycle](docs/review-pr-lifecycle.md): how reviews and PRs work.
- [Operations](docs/operations.md): setup, secrets, sign-in, deployment, live checks, backup, restore and rollback; future operator steps belong here.

The `DESIGN` and `LIFECYCLE` paths are fixed and must not be renamed, moved, split or redirected. For `PLAN`, only the `plan.md` entry point and the `docs/exec-plans/active/` folder are fixed.

The design approval revision hashes the sorted `docs/design-docs/*.md` inputs. For each relative path, hash its UTF-8 bytes, a NUL byte, the file bytes and a final NUL byte.

## Layout

<!-- The repository's folders and what each one holds. Only `code-feature` maintains this section: it updates it to match the folders before publishing each milestone. No other agent edits it. -->

## Environments

<!-- Each environment where the product is developed, run or tested, what differs between them, and what each one must show. -->
