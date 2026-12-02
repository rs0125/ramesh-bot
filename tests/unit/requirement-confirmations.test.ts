/** Multi-turn confirmed deal edits through the production write service and synthetic CRM. No paid models. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createTranscriptFixture } from '../../scripts/lib/transcript-fixture.js';
import { validateTranscriptCatalogue } from '../../evals/lib/transcript-trial.js';
import { REQUIREMENT_CASES } from '../../evals/requirement-cases.js';
import { REQUIREMENT_DEAL_ID } from '../../scripts/lib/requirement-fixture.js';
import { contextWriteDescriptor } from '../../src/modules/context-engine/write-contract.js';
import type { ContextToolDefinition } from '../../src/modules/context-engine/context.types.js';
import { crmRequirementResultText } from '../../src/modules/writes/crm-requirement-presentation.js';
import type { WriteOperation } from '../../src/modules/writes/write.types.js';

const signal = () => AbortSignal.timeout(5000);
const catalogue = JSON.parse(
  readFileSync(new URL('../fixtures/requirement-tool-catalogue.json', import.meta.url), 'utf8'),
) as ContextToolDefinition[];
const update = catalogue.find((tool) => tool.name === 'update_crm_requirement')!;

function chat() {
  let clock = Date.parse('2026-10-06T09:00:00Z');
  const fixture = createTranscriptFixture('requirements', () => clock);
  const deal = fixture.requirement!;
  return {
    fixture,
    deal,
    later(minutes: number) {
      clock += minutes * 60_000;
    },
    /** One user request turn: the model resolves the deal and stages the requested change. */
    async ask(text: string, changes: Record<string, unknown>, version = deal.state.deal.updatedAt) {
      const request = fixture.trusted(text);
      const run = (await fixture.writes.open(request, signal()))!;
      const result = (await run.execute(
        'update_crm_requirement',
        JSON.stringify({
          id: REQUIREMENT_DEAL_ID,
          expected_updated_at: version,
          changes,
          _source_message_ids: [request.commandMessages![0]!.id],
        }),
        signal(),
      )) as Record<string, unknown>;
      const reply = await run.finalize(signal());
      const code = /confirm ([A-F0-9]{8})/.exec(reply?.text ?? '')?.[1];
      return { run, result, reply: reply?.text, code };
    },
    /** A standalone reply such as `confirm ABCD1234` or `cancel ABCD1234`. */
    async say(text: string) {
      return (await fixture.writes.recover(fixture.trusted(text), signal()))?.text;
    },
  };
}

test('the model never sees or supplies the preview hash', async () => {
  const { fixture } = chat();
  const run = (await fixture.writes.open(fixture.trusted('Change the budget'), signal()))!;
  const tool = run.tools.find((item) => item.name === 'update_crm_requirement')!;
  const properties = tool.inputSchema.properties as Record<string, unknown>;
  assert.ok(
    !('preview_hash' in properties) &&
      !('operation_id' in properties) &&
      !('raw_text' in properties),
  );
  assert.deepEqual([...(tool.inputSchema.required as string[])].sort(), [
    'changes',
    'expected_updated_at',
    'id',
  ]);
  assert.ok('_source_message_ids' in properties);
  assert.match(tool.description ?? '', /Stages a proposal requiring a later typed confirmation/);
  const request = fixture.trusted('Change the budget to 22');
  const smuggled = (await run.execute(
    'update_crm_requirement',
    JSON.stringify({
      id: REQUIREMENT_DEAL_ID,
      expected_updated_at: '2026-10-06T08:00:00.000Z',
      changes: { budget: '22' },
      preview_hash: 'a'.repeat(64),
      _source_message_ids: [request.commandMessages![0]!.id],
    }),
    signal(),
  )) as Record<string, unknown>;
  assert.equal(smuggled.code, 'WRITE_ARGUMENTS_INVALID');
});

test('request, then confirm on the next turn: the card is the server diff and the save adds one note', async () => {
  const c = chat();
  const asked = await c.ask('Change the budget to 22 rs/sqft per month and move it to site visit', {
    budget: '22 rs/sqft per month',
    stage: 'SITE_VISIT',
  });
  assert.equal(asked.result.status, 'draft_not_executed');
  assert.ok(asked.code);
  assert.equal(
    asked.reply!.split('\n\nNothing has been changed yet.')[0],
    [
      '*Update Fixture Acme Storage*',
      '• Budget: 20 rs/sqft per month → 22 rs/sqft per month',
      '• Stage: RFQ received → Site visit',
      '',
      'A note recording this change will be added to the deal.',
    ].join('\n'),
  );
  assert.doesNotMatch(asked.reply!, /preview_hash|expected_updated_at|[a-f0-9]{64}/);
  assert.equal(c.deal.state.saves, 0);
  // The preview read used only the model's arguments, never application-owned ones.
  const previewed = c.fixture.state.reads.filter(
    (read) => read.tool === 'preview_crm_requirement_update',
  );
  assert.equal(previewed.length, 1);
  assert.deepEqual(Object.keys(previewed[0]!.args).sort(), [
    'changes',
    'expected_updated_at',
    'id',
  ]);

  c.later(5);
  const saved = await c.say(`confirm ${asked.code}`);
  assert.equal(
    saved,
    [
      'Saved the changes to Fixture Acme Storage:',
      '• Budget: 20 rs/sqft per month → 22 rs/sqft per month',
      '• Stage: RFQ received → Site visit',
      '',
      'A note recording this change was added to the deal.',
    ].join('\n'),
  );
  assert.equal(c.deal.state.saves, 1);
  assert.deepEqual(c.deal.state.logs, [
    {
      title: 'Updated via Ramesh: budget, stage',
      body: 'Budget changed from 20 rs/sqft per month to 22 rs/sqft per month.\nStage moved from RFQ received to Site visit.',
    },
  ]);
});

test('cancel on the next turn saves nothing, and the cancelled code cannot be confirmed later', async () => {
  const c = chat();
  const asked = await c.ask('Set priority to 4', { priority: 4 });
  assert.match((await c.say(`cancel ${asked.code}`))!, /cancelled/i);
  await c.say(`confirm ${asked.code}`);
  assert.equal(c.deal.state.saves, 0);
  assert.equal(c.deal.state.deal.priority, null);
});

test('a revised request replaces the plan: only the new proposal saves, and the old code is refused', async () => {
  const c = chat();
  const first = await c.ask('Budget is 22 now', { budget: '22 rs/sqft per month' });
  c.later(2);
  const revised = await c.ask('Sorry, make that 23', { budget: '23 rs/sqft per month' });
  assert.notEqual(first.code, revised.code);
  assert.match(revised.reply!, /• Budget: 20 rs\/sqft per month → 23 rs\/sqft per month/);
  assert.match((await c.say(`confirm ${revised.code}`))!, /^Saved the changes/);
  const late = await c.say(`confirm ${first.code}`);
  assert.equal(
    late,
    'Nothing was saved: the deal changed after I showed you that preview. Ask me again and I’ll prepare the change from its current details.',
  );
  assert.equal(c.deal.state.deal.budget, '23 rs/sqft per month');
  assert.equal(c.deal.state.saves, 1);
});

test('a duplicate confirmation does not save twice', async () => {
  const c = chat();
  const asked = await c.ask('Follow up on 15 October', { next_follow_up: '2026-10-15' });
  const first = await c.say(`confirm ${asked.code}`);
  const again = await c.say(`confirm ${asked.code}`);
  assert.match(first!, /• Next follow-up: \(empty\) → 15 Oct 2026/);
  assert.ok(again);
  assert.equal(c.deal.state.saves, 1);
  assert.equal(c.deal.state.logs.length, 1);
});

test('a CRM edit between proposal and confirmation blocks the save; the next request starts from the new value', async () => {
  const c = chat();
  const asked = await c.ask('Budget 22', { budget: '22 rs/sqft per month' });
  c.later(30);
  c.deal.editInCrm({ budget: '21 rs/sqft per month' });
  assert.match(
    (await c.say(`confirm ${asked.code}`))!,
    /^Nothing was saved: the deal changed after I showed you that preview/,
  );
  assert.equal(c.deal.state.deal.budget, '21 rs/sqft per month');
  const again = await c.ask('Budget 22', { budget: '22 rs/sqft per month' });
  assert.match(again.reply!, /• Budget: 21 rs\/sqft per month → 22 rs\/sqft per month/);
  await c.say(`confirm ${again.code}`);
  assert.equal(c.deal.state.saves, 1);
});

test('losing access while a proposal waits stops the save without suggesting a retry', async () => {
  const c = chat();
  const asked = await c.ask('Move to negotiation', { stage: 'NEGOTIATION' });
  c.deal.state.editable = false;
  const reply = await c.say(`confirm ${asked.code}`);
  assert.match(reply!, /^Nothing was saved: you can no longer edit this deal/);
  assert.doesNotMatch(reply!, /retry/);
  assert.equal(c.deal.state.saves, 0);
});

test('nothing is staged when the deal already matches, and an ambiguous assignee needs a clarifying turn', async () => {
  const c = chat();
  const same = await c.ask('City is Bengaluru', { city: 'Bengaluru' });
  assert.equal(same.result.code, 'WRITE_PREVIEW_NO_CHANGE');
  assert.equal(same.result.message, 'Nothing would change: the deal already has these values.');
  assert.equal(same.reply, undefined);
  const ambiguous = await c.ask('Add Alex as secondary', { secondary_assignee: 'Alex' });
  assert.equal(ambiguous.result.ok, false);
  assert.equal(ambiguous.result.code, 'CRM_ASSIGNEE_AMBIGUOUS');
  assert.equal(ambiguous.reply, undefined);
  const clarified = await c.ask('Alex Test', { secondary_assignee: 'alex.test@example.com' });
  assert.match(clarified.reply!, /• Secondary assignee: \(empty\) → Alex Test/);
  await c.say(`confirm ${clarified.code}`);
  assert.equal(c.deal.state.deal.secondaryAssigneeUserId, 'Alex Test');
});

test('a stale version from an earlier read is refused at preview time', async () => {
  const c = chat();
  const old = c.deal.state.deal.updatedAt;
  await c.say(`confirm ${(await c.ask('Priority 2', { priority: 2 })).code}`);
  const stale = await c.ask('City Pune', { city: 'Pune' }, old);
  assert.equal(stale.result.code, 'CRM_REQUIREMENT_VERSION_CONFLICT');
  assert.equal(stale.reply, undefined);
});

test('the preview contract is admitted only for confirmation tools with a required hidden hash', () => {
  assert.equal(contextWriteDescriptor(update), true);
  const meta = (change: Record<string, unknown>) => ({
    ...update,
    _meta: {
      ...update._meta,
      'wareongo/context-write-v1': {
        ...(update._meta!['wareongo/context-write-v1'] as object),
        ...change,
      },
    },
  });
  assert.equal(contextWriteDescriptor(meta({ executionMode: 'direct_request' })), false);
  assert.equal(
    contextWriteDescriptor(
      meta({
        preview: {
          tool: 'update_crm_requirement',
          hashArgument: 'preview_hash',
          textField: 'confirmation_text',
        },
      }),
    ),
    false,
  );
  assert.equal(
    contextWriteDescriptor(
      meta({
        preview: {
          tool: 'preview_crm_requirement_update',
          hashArgument: 'raw_text',
          textField: 'confirmation_text',
        },
      }),
    ),
    false,
  );
  assert.equal(
    contextWriteDescriptor(
      meta({
        preview: {
          tool: 'preview_crm_requirement_update',
          hashArgument: 'missing',
          textField: 'confirmation_text',
        },
      }),
    ),
    false,
  );
});

test('a saved edit whose note could not be added asks for a manual note', () => {
  const operation = {
    state: 'SUCCEEDED',
    hasUncertainAttempt: false,
    payload: { toolName: 'update_crm_requirement' },
    result: {
      operation_id: 'x',
      outcome: 'updated',
      code: 'CRM_REQUIREMENT_UPDATED',
      message: 'Saved.',
      data: {
        name: 'Fixture Acme Storage',
        change_log: 'pending',
        changes: [{ field: 'budget', label: 'Budget', before: null, after: '22' }],
      },
    },
  } as unknown as WriteOperation;
  assert.equal(
    crmRequirementResultText(operation),
    'Saved the changes to Fixture Acme Storage:\n• Budget: (empty) → 22\n\nI couldn’t add the change-log note to the deal, so please add a short note in CRM describing this change.',
  );
  const malformed = {
    ...operation,
    result: { ...operation.result!, data: { changes: [{ label: 'Budget' }] } },
  } as WriteOperation;
  assert.equal(crmRequirementResultText(malformed), undefined);
});

test('the requirement eval catalogue builds for both tool-loading modes before any paid request', async () => {
  for (const loading of ['eager', 'deferred'] as const)
    assert.ok((await validateTranscriptCatalogue('requirements', loading)).length);
  for (const scenario of REQUIREMENT_CASES) {
    const turns = scenario.turns.length;
    assert.equal(scenario.requirement.saves.length, turns, scenario.id);
    assert.equal(scenario.requirement.proposal.length, turns, scenario.id);
    assert.equal(scenario.expectations.length, turns, scenario.id);
  }
});
