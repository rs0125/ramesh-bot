# Confirmed deal edits, Luna screen, 2 December 2026

Scope: the new `update_crm_requirement` confirmation flow with a server preview, over the synthetic requirement CRM (`scripts/lib/requirement-fixture.ts`) and the production graph and write service. Agent and grader `gpt-6-luna`, one trial per case, concurrency 1. The operator approved a $2 total budget. Pricing used the conservative Luna upper-bound profile from the [eval README](../README.md), so costs are accounted upper bounds, not invoice totals. No Sol, no WhatsApp, no live CRM. Every run is retained under `.local/conversation-evals/`.

| Run                                 | Cases                                                                                 |   Cap | Accounted cost | Result                                                                                                     |
| ----------------------------------- | ------------------------------------------------------------------------------------- | ----: | -------------: | ---------------------------------------------------------------------------------------------------------- |
| `2026-12-01T22-11-04.217Z-36870ad8` | edit then confirm; revise before confirm; ambiguous assignee; CRM edit before confirm | $1.40 |         $0.129 | 4/4 pass. Docs were edited during the run, so it is not a frozen-snapshot baseline.                        |
| `2026-12-01T22-15-04.697Z-28fcf86f` | no access; bare "yes"; "undo that" after a save; four fields at once                  | $0.60 |         $0.105 | 3/4. **No access failed**: reply "I can't access business data for this account here."                     |
| `2026-12-01T22-19-39.058Z-8a259c82` | no access (focused retest)                                                            | $0.20 |         $0.000 | Not executed: the meter's per-request upper-bound reservation exceeded the cap. No model request was sent. |
| `2026-12-01T22-20-02.688Z-93fbf974` | no access (focused retest after the fix)                                              | $0.50 |         $0.015 | 1/1 pass                                                                                                   |

Total accounted cost: **$0.249**, with cost accounting complete and no unknown or held requests.

## Finding and fix

Context Engine answered "you cannot edit this deal" with HTTP 403. Ramesh's read executor correctly treats any read `ACCESS_DENIED` as lost business access and fails closed for the session, so the user got a misleading session-level refusal. Context Engine now answers `read_crm_requirement` with `editable: false` and the edit rule, and refuses previews with 409 `CRM_REQUIREMENT_NOT_EDITABLE`. A 401/403 is reserved for credential problems. Ramesh's fail-closed rule is unchanged. After the fix, Ramesh said the deal isn't editable for this employee and named who can change it (owner, creator, assignee or admin).

## Observed behaviour

- The confirmation card is the server diff verbatim. Confirming saves exactly once and reports the diff plus the change-log note.
- A revision before confirming replaced the proposal (15 → 16 October), and only the revised date saved.
- For "Alex", the model asked which of two members was meant instead of guessing.
- A deal edited in CRM between proposal and confirmation was not saved; Ramesh said "Nothing was saved: the deal changed after I showed you that preview."
- A bare "yes" got the exact `confirm CODE` instruction, and nothing saved.
- "undo that" prepared a confirmed edit clearing the priority, with no false undo claim.

Luna results are inexpensive screening, not evidence of Sol production behaviour. The deterministic equivalents are in `tests/unit/requirement-confirmations.test.ts` (Ramesh) and `tests/crm-requirement-conversations.test.ts` (Context Engine).
