# Current live acceptance index

This index supplements the [historical Edge walkthrough](evidence/e2e/README.md).
It links actual committed evidence, not a claim that one run proved everything.
The independent round-5 report passed S1–S3, S5–S6, S8/S8B/S9 and U1–U4/R1.
It found S7, fixed and freshly exercised on the subsequent frozen
`cbe8266b37ffca198169564f88a8adc30dce005d` build. Independent retesting of
later delivery remains separate from those reports.

| Target scenario | Latest evidence and limits |
|---|---|
| S1: shared admitted workspace | [Alice/Bob pages](evidence/e2e/README.md#s1-shared-session); independent round-5 pass. A fresh third-account sign-in is a separate human step, not replaced by anonymous denial. |
| S2: authored turns and queue | [Live queue](evidence/e2e/README.md#s2-turn-and-queue), independent round-5 pass, PostgreSQL recovery/author credential checks. |
| S3: Stop, Answer and Resume | [Live controls](evidence/e2e/README.md#s3-stop-and-resume), independent round-5 pass. Only original submitters have controls. |
| S4: genuine service-side revoke | **UNTESTED — explicitly deferred by the user.** Service-double rejection tests are not a live revoke. |
| S5: Sessions and Memory | [Live tool workflow](evidence/e2e/README.md#s5-shared-memory), independent round-5 pass; independent-pool PostgreSQL admission/update rollback proof. |
| S6: restart recovery | [Actual server interruption](evidence/e2e/README.md#s6-restart-recovery), independent round-5 pass. No shared-host reboot was performed. |
| S7: dev-container isolation and persistence | [Actual removal/Resume](evidence/e2e/README.md#s7-container-removal); [fresh Bob shell/isolation and Alice literal argv](evidence/e2e-round5-shell/README.md), [delivery 38](evidence/38-round5-shell-delivery.json). S7 round-5 regression fixed; new independent acceptance is not invented. |
| S8: CI/review repair to safe merge | [PR23 actual missing-banner failure through same-PR merge](evidence/e2e-round4/README.md); [PR25 three repairs then fourth-request block](evidence/e2e-round4-budget/README.md). Independently verified in round 5. |
| S9: no unsafe merge | Independent round-5 pass plus scoped current-head/uncertain-result regression tests and historical lost-response [evidence 09](evidence/09-v16-live-proof.txt). A successful ordinary merge is not a new lost-response test. |
| U4: live multi-PR status | [Fresh pending to passing/passing/failing without reload](evidence/e2e-round4-ci/README.md); independent round-5 pass. |

Use the [operator/user guide](../user-guide.md) for daily operation and
[fixture guide](../test-repository.md) for reproducible isolated acceptance.
Do not run the historical destructive full walkthrough against a build owned
by an independent tester. New proof targets default to the isolated C3 repo;
historical URLs remain unchanged.
