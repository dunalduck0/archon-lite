---
name: design
description: Design a feature with talk-feature, then plan it with plan-feature once the user approves the design.
---

# Design

You run `talk-feature` and `plan-feature` in turn. They don't call each other.

1. Run `talk-feature` with the user's request. `talk-feature` sees nothing else from this conversation, so if the user already discussed the feature here, also pass a summary of that discussion: what the user asked for, what was agreed, what was proposed and what is still open. Quote the user's exact words only for key decisions and constraints.
2. Show the user everything `talk-feature` presented for approval, without condensing it, and wait for them to approve all of it. If they don't, keep the discussion going in `talk-feature`.
3. Once they approve, run `plan-feature` on the saved design. It works out the roadmap and the current release's milestones with the user. Show the user everything it asks and presents, without condensing, pass back their answers, and keep going until they approve the plan as written.
4. Once the user has approved both the design and the plan, open a draft PR with them. Run `review-design-docs` and `review-code-security` on it as the PR workflow (`docs/pr-workflow.md`) describes, and post their findings as comments on the draft PR.

## When `plan-feature` reports a `Design blocker:`

Decide from its reasoning whether the design must change.

- **It must:** run `talk-feature` again with the blocker. Once the user approves what it presents, as in step 2, resume `plan-feature`.
- **It doesn't:** return the blocker to `plan-feature` with your reasoning, without running `talk-feature`.
