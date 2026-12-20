# <Product> design

<!-- Keep this file timeless and proportional. Delete comments and sections with nothing meaningful to say. -->

## 1. Purpose and scope

<!-- Intent, success, non-goals, constraints, trust boundaries and assumptions. Distinguish confirmed decisions, proposals and deferred choices. -->

## 2. Architecture

### 2.1 Component diagram

<!-- Show only allowed dependencies. Use the exact names from 2.2; external actors belong in interactions. -->

```mermaid
flowchart TD
  ComponentA --> ComponentB
```

### 2.2 Component responsibilities

| Component | What it owns |
|---|---|
| ComponentA | <Responsibility> |

### 2.3 Component interactions

| Interaction | Guarantee |
|---|---|
| Actor → ComponentA → ComponentB | <Input, output, errors and recovery> |

## 3. Functional design

<!-- Derive project-specific subsections. Describe observable inputs, outputs, errors and recovery. -->

## 4. System invariants

| ID | What must always hold |
|---|---|
| INV-1 · <Rule name> | <Stable rule and concrete harm if violated> |

## 5. Non-functional requirements

<!-- Performance, reliability, security, privacy and operability constraints that measurably apply. -->

## 6. User scenarios (acceptance criteria)

| Scenario | Actor or event | Preconditions | Action | Expected observable result |
|---|---|---|---|---|
| S-1 · <Name> | <Actor or event> | <Preconditions> | <Action> | <Observable result> |

## 7. Design decisions

<!-- Confirmed choices and their rationale, with evidence links where applicable. -->

## 8. Deferred decisions

<!-- Consequential questions left for later, with an owner and blocking condition. -->
