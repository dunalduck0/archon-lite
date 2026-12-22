---
name: design
description: Design a feature with talk-feature, then plan it with plan-feature once the user approves the design.
---

# Design

You run `talk-feature` and `plan-feature` in turn. They don't call each other.

1. Run `talk-feature` with the user's request. `talk-feature` sees nothing else from this conversation, so if the user already discussed the feature here, also pass a summary of that discussion: what the user asked for, what was agreed, what was proposed and what is still open. Quote the user's exact words only for key decisions and constraints.
2. Show the user everything `talk-feature` presented for approval, without condensing it, and wait for them to approve all of it. If they don't, keep the discussion going in `talk-feature`.
3. Once they approve, bind the approved `AGENTS.md` design manifest to a `design-approved:sha256:<digest>` marker and run `plan-feature` on the saved design.
4. Once the design and the plan have settled, follow `LIFECYCLE` in `docs/review-pr-lifecycle.md` for draft PR delivery, independent review rounds and outcomes.

## When `plan-feature` reports a `Design blocker:`

Decide from its reasoning whether the design must change.

- **It must:** run `talk-feature` again with the blocker and actual design-write authority. Once it saves and checks the delta, resume `plan-feature` under the approval and handoff rules in `AGENTS.md`.
- **It doesn't:** return the blocker to `plan-feature` with your reasoning, without running `talk-feature`.
