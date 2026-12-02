/** Synthetic deal for confirmed requirement edits. Mirrors Context Engine's contract: version-pinned
 * previews, a preview hash bound to the exact change, assignee resolution that never guesses, and one
 * change-log note per saved edit. Fictional data only; never imports a network client. */
import { createHash } from 'node:crypto';
import {
  ContextEngineError,
  type ContextWriteResult,
} from '../../src/modules/context-engine/context.types.js';

export const REQUIREMENT_DEAL_ID = '00000000-0000-4000-8000-000000000101';
const FIELDS = {
  title: ['name', 'Title'],
  company_name: ['companyName', 'Company'],
  city: ['city', 'City'],
  micro_market: ['microMarket', 'Micromarket'],
  budget: ['budget', 'Budget'],
  priority: ['priority', 'Priority'],
  stage: ['stage', 'Stage'],
  reason_for_deal_lost: ['reasonForDealLost', 'Reason deal lost'],
  next_follow_up: ['nextFollowUp', 'Next follow-up'],
  last_contacted: ['lastContacted', 'Last contacted'],
  primary_assignee: ['primaryAssigneeUserId', 'Primary assignee'],
  secondary_assignee: ['secondaryAssigneeUserId', 'Secondary assignee'],
} as const;
type Input = keyof typeof FIELDS;
const STAGES: Record<string, string> = {
  NEW_LEAD: 'New lead',
  RFQ_RECEIVED: 'RFQ received',
  PROPOSAL_DRAFTED: 'Proposal drafted',
  PROPOSAL_SHARED: 'Proposal shared',
  FOLLOW_UP: 'Follow-up',
  SITE_VISIT: 'Site visit',
  NEGOTIATION: 'Negotiation',
  DEAL_ON_HOLD: 'Deal on hold',
  DEAL_LOST: 'Deal lost',
  AGREEMENT_WORK: 'Agreement work',
  MONEY_COLLECTION: 'Money collection',
  DEAL_CLOSED: 'Deal closed',
  RFQ_NOT_RELEVANT: 'RFQ not relevant',
  RE_ACTIVATION_LEADS: 'Re-activation lead',
  OWNER_LEADS: 'Owner lead',
};
export const REQUIREMENT_MEMBERS = [
  { name: 'Fixture Employee', email: 'fixture@example.com' },
  { name: 'Alex Test', email: 'alex.test@example.com' },
  { name: 'Alex Other', email: 'alex.other@example.com' },
  { name: 'Robin Sample', email: 'robin.sample@example.com' },
];
export type RequirementDeal = Record<string, string | null> & { updatedAt: string };
export type RequirementLog = { title: string; body: string };
const refuse = (code: string, action: 'correct_query' | 'check_engine_access' = 'correct_query') =>
  new ContextEngineError(
    action === 'check_engine_access' ? 'ACCESS_DENIED' : 'INVALID_ARGUMENTS',
    false,
    undefined,
    { sourceCode: code, action },
  );
const dateLabel = (value: string) =>
  new Intl.DateTimeFormat('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${value.slice(0, 10)}T00:00:00Z`));

export function createRequirementDeal() {
  const deal: RequirementDeal = {
    id: REQUIREMENT_DEAL_ID,
    updatedAt: '2026-10-06T08:00:00.000Z',
    name: 'Fixture Acme Storage',
    companyName: 'Fixture Acme',
    city: 'Bengaluru',
    microMarket: null,
    budget: '20 rs/sqft per month',
    priority: null,
    stage: 'RFQ_RECEIVED',
    reasonForDealLost: null,
    nextFollowUp: null,
    lastContacted: null,
    primaryAssigneeUserId: 'Fixture Employee',
    secondaryAssigneeUserId: null,
  };
  const logs: RequirementLog[] = [];
  const state = { deal, logs, editable: true, saves: 0 };

  function person(value: string) {
    const wanted = value.trim().toLowerCase();
    const email = REQUIREMENT_MEMBERS.filter((m) => m.email === wanted);
    const full = REQUIREMENT_MEMBERS.filter((m) => m.name.toLowerCase() === wanted);
    const first = REQUIREMENT_MEMBERS.filter((m) => m.name.toLowerCase().split(' ')[0] === wanted);
    const found =
      email.length === 1
        ? email[0]
        : full.length === 1
          ? full[0]
          : !full.length && first.length === 1
            ? first[0]
            : undefined;
    if (found) return found.name;
    throw refuse(full.length || first.length ? 'CRM_ASSIGNEE_AMBIGUOUS' : 'CRM_ASSIGNEE_UNKNOWN');
  }
  function display(field: string, value: string | null) {
    if (value === null) return null;
    if (field === 'stage') return STAGES[value] ?? value;
    if (field === 'priority') return `${value} of 5`;
    if (field === 'nextFollowUp' || field === 'lastContacted') return dateLabel(value);
    return value;
  }
  /** The changed native fields only; requested values the deal already has are dropped. */
  function patch(args: Record<string, unknown>) {
    // Context Engine answers a record-level refusal with 409, never a session-level 403.
    if (!state.editable || args.id !== deal.id) throw refuse('CRM_REQUIREMENT_NOT_EDITABLE');
    if (args.expected_updated_at !== deal.updatedAt)
      throw refuse('CRM_REQUIREMENT_VERSION_CONFLICT');
    const changes = (args.changes ?? {}) as Record<string, unknown>;
    const next: Record<string, string | null> = {};
    for (const [input, value] of Object.entries(changes)) {
      const field = FIELDS[input as Input]?.[0];
      if (!field) throw refuse('CRM_REQUIREMENT_INVALID');
      const native =
        value === null
          ? null
          : input.endsWith('assignee')
            ? person(String(value))
            : input === 'next_follow_up' || input === 'last_contacted'
              ? String(value).slice(0, 10)
              : String(value);
      if (native !== deal[field]) next[field] = native;
    }
    if (
      next.primaryAssigneeUserId !== undefined &&
      next.primaryAssigneeUserId !== null &&
      next.primaryAssigneeUserId === (next.secondaryAssigneeUserId ?? deal.secondaryAssigneeUserId)
    )
      throw refuse('CRM_ASSIGNEE_DUPLICATE');
    return next;
  }
  const hash = (next: Record<string, string | null>) =>
    createHash('sha256')
      .update(JSON.stringify([deal.updatedAt, Object.entries(next).sort()]))
      .digest('hex');
  const diff = (next: Record<string, string | null>) =>
    Object.entries(FIELDS)
      .filter(([, [field]]) => field in next)
      .map(([, [field, label]]) => ({
        field,
        label,
        before: display(field, deal[field] ?? null),
        after: display(field, next[field] ?? null),
      }));

  return {
    state,
    read() {
      if (!state.editable)
        return {
          id: deal.id,
          editable: false,
          reason:
            'You can edit deals you own, created or are assigned to. An admin can edit any deal.',
        };
      return {
        id: deal.id,
        editable: true,
        updated_at: deal.updatedAt,
        url: `https://crm.wareongo.com/object/opportunity/${deal.id}`,
        your_access: 'primary_assignee',
        fields: Object.fromEntries(
          Object.entries(FIELDS).map(([input, [field]]) => [
            input,
            display(field, deal[field] ?? null),
          ]),
        ),
        stage_value: deal.stage,
        stages: Object.entries(STAGES).map(([value, label]) => ({ value, label })),
        assignable_members: REQUIREMENT_MEMBERS,
        guidance:
          'Prepare a change with preview_crm_requirement_update using this exact updated_at. The employee confirms the previewed diff before update_crm_requirement saves it, and a note recording the change is added to the deal.',
      };
    },
    preview(args: Record<string, unknown>) {
      const next = patch(args);
      const base = {
        id: deal.id,
        url: `https://crm.wareongo.com/object/opportunity/${deal.id}`,
        name: deal.name,
        expected_updated_at: deal.updatedAt,
        your_access: 'primary_assignee',
      };
      if (!Object.keys(next).length)
        return {
          ...base,
          no_change: true,
          changes: [],
          confirmation_text: 'Nothing would change: the deal already has these values.',
        };
      const changes = diff(next);
      return {
        ...base,
        no_change: false,
        changes,
        preview_hash: hash(next),
        confirmation_text: `*Update ${deal.name}*\n${changes.map((c) => `• ${c.label}: ${c.before ?? '(empty)'} → ${c.after ?? '(empty)'}`).join('\n')}\n\nA note recording this change will be added to the deal.`,
      };
    },
    /** Context Engine's save: refuses stale versions and changes that differ from the confirmed preview. */
    save(
      args: Record<string, unknown>,
      base: Omit<ContextWriteResult, 'outcome'>,
    ): ContextWriteResult {
      let next: Record<string, string | null>;
      try {
        next = patch(args);
      } catch (error) {
        const code =
          error instanceof ContextEngineError
            ? (error.recovery?.sourceCode ?? 'CRM_WRITE_UNAVAILABLE')
            : 'CRM_WRITE_UNAVAILABLE';
        return { ...base, outcome: 'not_dispatched', code, message: 'Nothing was changed.' };
      }
      if (!Object.keys(next).length)
        return {
          ...base,
          outcome: 'not_dispatched',
          code: 'CRM_REQUIREMENT_NO_CHANGE',
          message: 'Nothing was changed.',
        };
      if (args.preview_hash !== hash(next))
        return {
          ...base,
          outcome: 'not_dispatched',
          code: 'CRM_PREVIEW_MISMATCH',
          message: 'Nothing was changed.',
        };
      const changes = diff(next);
      Object.assign(deal, next, {
        updatedAt: new Date(Date.parse(deal.updatedAt) + 60_000).toISOString(),
      });
      state.saves++;
      logs.push({
        title: `Updated via Ramesh: ${changes.map((c) => c.label.toLowerCase()).join(', ')}`,
        body: changes
          .map((c) =>
            c.before === null
              ? `${c.label} set to ${c.after}.`
              : c.after === null
                ? `${c.label} cleared (was ${c.before}).`
                : c.field === 'stage'
                  ? `Stage moved from ${c.before} to ${c.after}.`
                  : `${c.label} changed from ${c.before} to ${c.after}.`,
          )
          .join('\n'),
      });
      return {
        ...base,
        outcome: 'updated',
        code: 'CRM_REQUIREMENT_UPDATED',
        message: 'Saved the confirmed changes and added a change-log note to the deal.',
        data: {
          id: deal.id,
          url: `https://crm.wareongo.com/object/opportunity/${deal.id}`,
          name: deal.name,
          updated_at: deal.updatedAt,
          changes,
          change_log: 'saved',
        },
      };
    },
    /** A person editing the deal directly in CRM between chat turns. */
    editInCrm(changes: Record<string, string | null>) {
      Object.assign(deal, changes, {
        updatedAt: new Date(Date.parse(deal.updatedAt) + 60_000).toISOString(),
      });
    },
  };
}
