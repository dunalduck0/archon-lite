# <Product> design

<!-- Keep this file under 3,000 words. Delete these comments and any section that has nothing meaningful to say. -->

## Scope and assumptions

<!-- One short paragraph: what a person can do when this works and why it matters now, told as a concrete scenario, including what happens when it goes wrong. -->

### Decisions

<!-- What the user decided, each with its reason. Include non-goals and hard constraints. Only user decisions go here; label your own suggestions as proposals. Link each evidence document from the decision it supports and say whether it was demonstrated or assumed. -->

### Assumptions and boundaries

<!-- Who is trusted and who is not, what the design assumes without proof, and what is deliberately deferred. -->

### Environments

<!-- Each environment where the product is developed, run or tested, what differs between them, and what each one must show. -->

## Target directory tree

<!-- The intended layout, one line per component with its responsibility and any existing code it reuses. -->

```text
src/
  <component>/    # what it owns
```

## Component dependency diagram

<!-- Arrows point from an allowed importer to its dependency. Node names match the Component column below exactly. External actors appear in flows, not here. -->

```mermaid
flowchart TD
  component-a --> component-b
```

## Components and contracts

<!-- One row per component: who may call it, what goes in and out, and how it fails. Define boundaries and contracts, not internals, so callers can use and test each component without reading its internals. -->

| Contract ID | Component | Owning file / path | Callers (allowed importers) | Public interface, inputs/outputs, and error behavior |
|---|---|---|---|---|
| C-01 | component-b | `src/component-b/` | component-a | Input → output; what it rejects and how it reports errors. |

### Why these boundaries

<!-- For each component: what it alone knows and hides from callers. Merge any component that only forwards calls. -->

## End-to-end flows

<!-- Flow 1 is the simplest useful end-to-end experience. Later flows add phases in the order the user needs them. Follow the user's path across components, including failures and recovery. -->

### 1. <Simplest useful scenario>

1. <Step>

## Architecture invariants

<!-- Stable, checkable rules. Note which suit lint or structural checks and which need behavior tests. -->

- **A-01 — <Rule name>.** <Rule>.

## Open questions and risks

<!-- Unresolved decisions and unproven assumptions, each with what it affects. -->

- **<Topic>:** <Question or risk>.
