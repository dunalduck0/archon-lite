# Local development

## Desktop testing channel

Run `npx vitest run --project unit tests/unit/development/channel.test.ts` for the offline regression. The test harness supplies a synthetic task identity, roster and cancellation signal. Only the driver owns the fixture. `observe({})` returns the current step, lit side and ticket; `press({ticket, side})` must match that observation. The first press reveals the next choice with a fresh ticket. The second ends the exercise. Closing, losing the binding, interruption or a 60-second deadline revokes the driver.

**Live(channel) is blocked.** `npx tsx tests/development/channel.ts` exits nonzero without starting a task. The task definition in that file is not registered. Desktop must support a selectable tester, independently verifiable effective access to only these two private tools, and a stable per-task handle with interruption notification. Declared tool names and the offline sequence do not prove confinement or agent decisions. Do not substitute a general-purpose agent, shell or CLI. T-67 must wait for actual Desktop proof.
