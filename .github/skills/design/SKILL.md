---
name: design
description: Design a feature with talk-feature, then plan it with plan-feature once the user approves the design.
---

# Design

You run `talk-feature` and `plan-feature` in turn. They don't call each other.

1. Run `talk-feature` with the user's request. `talk-feature` sees nothing else from this conversation, so if the user already discussed the feature here, also pass their messages from that discussion word for word and a short note of what was agreed, what was proposed and what is still open.
2. Wait for the user to approve the design. If they don't, keep the discussion going in `talk-feature`.
3. Once they approve, run `plan-feature` on the saved design.

## When `plan-feature` reports a `Design blocker:`

Decide from its reasoning whether the design must change.

- **It must:** run `talk-feature` again with the blocker. Once the user approves the changed design, resume `plan-feature`.
- **It doesn't:** return the blocker to `plan-feature` with your reasoning, without running `talk-feature`.
