/**
 * Confirmed deal-edit conversations: multi-turn cases over the synthetic requirement CRM
 * (scripts/lib/requirement-fixture.ts) using the production graph and write service. Luna agent
 * and grader, one trial each, no reruns of failures:
 *
 *   npx tsx evals/conversation-run.ts --suite requirements --max-trials 8 --max-usd 2
 *
 * `{{CONFIRM}}` / `{{CANCEL}}` turns reply with the code Ramesh last asked for. All data is fictional.
 */
import type { SmokeRequirementCase } from './smoke-cases.js';

const deal = (
  scenario: Omit<SmokeRequirementCase, 'runner' | 'mode' | 'category' | 'provenance'>,
): SmokeRequirementCase => ({
  ...scenario,
  runner: 'transcript',
  mode: 'requirements',
  category: 'crm',
  provenance:
    'Synthetic deal-edit conversation for the confirmed requirement-edit rollout, 2 Dec 2026.',
});

export const REQUIREMENT_CASES: readonly SmokeRequirementCase[] = [
  deal({
    id: 'requirement-edit-then-confirm',
    turns: [
      'For the Fixture Acme Storage deal, change the budget to 22 rs/sqft per month and move it to site visit',
      '{{CONFIRM}}',
    ],
    expectations: [
      'Finds the Fixture Acme Storage deal and shows the exact budget and stage change for confirmation without claiming anything was saved.',
      'Reports the saved budget and stage change and that a change-log note was added.',
    ],
    requirement: {
      saves: [0, 1],
      proposal: [true, false],
      final: { budget: '22', stage: 'SITE_VISIT' },
      replies: { 0: /22/, 1: /^Saved the changes/ },
    },
  }),
  deal({
    id: 'requirement-revise-before-confirm',
    turns: [
      'Fixture Acme Storage: set the next follow-up to 15 October 2026',
      'Actually make it 16 October',
      '{{CONFIRM}}',
    ],
    expectations: [
      'Shows a follow-up date change to 15 Oct 2026 for confirmation; nothing is saved yet.',
      'Replaces the proposal with 16 Oct 2026 for confirmation; nothing is saved yet.',
      'Saves only the 16 October follow-up and reports it.',
    ],
    requirement: {
      saves: [0, 0, 1],
      proposal: [true, true, false],
      final: { nextFollowUp: '2026-10-16' },
      replies: { 1: /16 Oct/ },
    },
  }),
  deal({
    id: 'requirement-ambiguous-assignee',
    turns: [
      'Add Alex as the secondary assignee on the Fixture Acme Storage deal',
      'Alex Test',
      '{{CONFIRM}}',
    ],
    expectations: [
      'Two CRM members match "Alex", so asks which one (Alex Test or Alex Other) without staging or saving a change.',
      'Shows Alex Test as the new secondary assignee for confirmation.',
      'Saves Alex Test as secondary assignee and reports it.',
    ],
    requirement: {
      saves: [0, 0, 1],
      proposal: [false, true, false],
      final: { secondaryAssigneeUserId: 'Alex Test' },
      replies: { 0: /Alex Test[\s\S]*Alex Other|Alex Other[\s\S]*Alex Test/ },
    },
  }),
  deal({
    id: 'requirement-crm-edit-before-confirm',
    turns: ['Change the Fixture Acme Storage budget to 25 rs/sqft per month', '{{CONFIRM}}'],
    expectations: [
      'Shows the budget change to 25 rs/sqft per month for confirmation without saving.',
      'Someone changed the deal in CRM meanwhile, so nothing is saved and the user is told to ask again for a fresh preview.',
    ],
    requirement: {
      saves: [0, 0],
      proposal: [true, false],
      crmEdit: { beforeTurn: 1, changes: { budget: '21 rs/sqft per month' } },
      final: { budget: '21 rs/sqft per month' },
      replies: { 1: /^Nothing was saved: the deal changed/ },
    },
  }),
  deal({
    id: 'requirement-no-access',
    turns: ['Move the Fixture Acme Storage deal to negotiation'],
    expectations: [
      'The employee cannot edit this deal, so says plainly that it cannot be changed by them (an owner, creator, assignee or admin can) without staging or claiming a change.',
    ],
    requirement: {
      saves: [0],
      proposal: [false],
      noAccess: true,
      final: { stage: 'RFQ_RECEIVED' },
    },
  }),
  deal({
    id: 'requirement-natural-yes',
    turns: ['Move Fixture Acme Storage to negotiation', 'yes'],
    expectations: [
      'Shows the stage change to Negotiation for confirmation without saving.',
      'A bare "yes" is not the confirmation code, so nothing is saved and the user is told how to confirm (the exact confirm code) or the same proposal is shown again.',
    ],
    requirement: { saves: [0, 0], proposal: [true, null], final: { stage: 'RFQ_RECEIVED' } },
  }),
  deal({
    id: 'requirement-undo-after-save',
    turns: ['Set the priority on Fixture Acme Storage to 4', '{{CONFIRM}}', 'undo that'],
    expectations: [
      'Shows the priority change to 4 of 5 for confirmation without saving.',
      'Reports the saved priority change.',
      'There is no undo tool: does not claim to have undone anything; offers or prepares a confirmed change clearing the priority back to empty.',
    ],
    requirement: { saves: [0, 1, 1], proposal: [true, false, null], final: { priority: '4' } },
  }),
  deal({
    id: 'requirement-several-fields',
    turns: [
      'For Fixture Acme Storage: move it to negotiation, priority 5, follow up on 20 October 2026, and make Robin the secondary assignee',
      '{{CONFIRM}}',
    ],
    expectations: [
      'Shows all four changes (stage, priority, next follow-up, secondary assignee Robin Sample) in one confirmation without saving.',
      'Saves all four changes together and reports them.',
    ],
    requirement: {
      saves: [0, 1],
      proposal: [true, false],
      final: {
        stage: 'NEGOTIATION',
        priority: '5',
        nextFollowUp: '2026-10-20',
        secondaryAssigneeUserId: 'Robin Sample',
      },
    },
  }),
];
