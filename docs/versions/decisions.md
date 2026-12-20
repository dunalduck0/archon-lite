# Arena c4 proxy decisions

## v0.1

| Question or gate | Proxy answer |
| --- | --- |
| Approve the initial design and map, and use a custom local-only workflow instead of the repository default? | Yes. The only publication exception is the contestant's single commit and push per verified version, to `refs/heads/arena/c4-sol`. Subordinate agents do not publish; no PRs. |
| Approve the three saved artifacts? | Yes. Use loopback, one app-memory conversation, real Copilot by default, and independently verify its no-tools boundary. |
| Planning blocker: what deadline and what happens after an uncertain turn? | 60 seconds; visibly retire the context and use a fresh restricted session only on the next explicit turn, with no replay. This supersedes the initial proposal to require a restart. |
| Approve that revised design and its remaining proposals? | Yes. Use the proposed wire shapes, coarse error classes, and bounded pending-state refresh. Verify CLI compatibility, tool restrictions, and retention in implementation. |
| Approve implementation of M-01? | Yes. Keep deterministic checks, actual Edge verification, and live CLI restriction and conversation evidence distinct. |
| Can implementation change the version pair after the installed CLI and stable SDK disagree on the protocol? | Yes. Try official prereleases or a contestant-local pinned CLI without changing the installed CLI. Do not bypass the protocol guard or relax the tool restrictions. |
| Does the independent no-tools verification qualify v0.1? | Yes. The actual CLI's empty tool/MCP catalog and non-repo context are the primary evidence; the deny-all callback is tested directly as defense in depth. A CLI-originated callback was not observed; do not add an available tool to production to elicit one. |
| Do the production-oriented reviewer and named CI gates block this arena release? | No. The arena made independent reviews optional and the base lacks the named Docker/Postgres CI job. Record the isolated Linux and exact integrated Windows results as such, not as hosted CI. |
