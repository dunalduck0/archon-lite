# Workspace map

- Design (input): [design](docs/design-docs/design.md)
- Planning draft (output): [plan](docs/exec-plans/active/plan.md)
- Verification guidance (output): [verification](docs/verification.md)

## Design and planning handoff

The owning session dispatches the authors in sequence, not through nested calls or Stop hooks. For "design and plan", run `talk-feature`, then, if unblocked, `plan-feature` on the checked saved design (including an already current one) without asking again. For planning alone start with `plan-feature`. Never advance discussion or design alone into planning.

1. If the planner reports `Design blocker:`, send the issue, original scope, settled decisions, evidence and actual design-write authority to `talk-feature`. Relay only questions that block planning and return the user's answers to the designer.
2. An explicit request to design and plan carries design-write authority through this loop for user-confirmed, in-scope design changes, unless the user holds design edits. The designer first decides whether each answer changes durable design intent, records only that delta without a second prompt, and returns planning, verification, delivery or implementation details to their owner. Planning alone, proposals and generic agreement grant no design-write authority; request permission for any needed change.
3. Resume `plan-feature` once the saved design settles the blocker or the designer justifies that no design change is needed, passing the clarification, disposition, design references and prior work. A proposed default or a design decision held only in conversation is not a resolution. Reuse the same author contexts when available; otherwise pass a concise handoff. Retry once per underlying issue. If unresolved or repeated, surface the blocker and what is still needed instead of cycling.
4. Preserve required checks, reviews and delivery holds. Stop on tool, environment or review failures; never infer plan approval, implementation or merge authority from a handoff.

