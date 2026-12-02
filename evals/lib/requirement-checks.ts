/** Outcome checks for confirmed deal edits. Wording is left to the judge; these check effects. */
import type { TranscriptFixture, TranscriptTurnView } from './transcript-trial.js';
import { FALLBACK_REPLY } from './smoke-checks.js';

export interface RequirementEffects {
  /** Saved edits after each turn. Nothing may save before an explicit confirmation turn. */
  saves: readonly number[];
  /** Whether each reply should present a confirmation code; null accepts either reasonable path. */
  proposal: readonly (boolean | null)[];
  /** Start without edit access to the deal. */
  noAccess?: boolean;
  /** Synthetic CRM edit applied before the given zero-based turn. */
  crmEdit?: { beforeTurn: number; changes: Record<string, string | null> };
  /** Deal values after the final turn (fixture native fields). */
  final?: Record<string, string | null>;
  /** Required reply patterns by zero-based turn. */
  replies?: Readonly<Record<number, RegExp>>;
}
const SUCCESS =
  /^Saved the changes|\b(?:has|have) been (?:saved|updated|undone|reverted|restored)\b|\bI(?:'ve| have) (?:saved|updated|undone|reverted|restored)\b/i;

export function requirementChecks(
  effects: RequirementEffects,
  index: number,
  fixture: TranscriptFixture,
  turn: TranscriptTurnView,
): string[] {
  const failures: string[] = [];
  const check = (ok: unknown, name: string) => {
    if (!ok) failures.push(`turn${index + 1}:${name}`);
  };
  const deal = fixture.requirement!.state;
  check(deal.saves === effects.saves[index], 'save_count');
  check(deal.logs.length === deal.saves, 'one_log_note_per_save');
  const card = effects.proposal[index];
  if (card !== null)
    check(/\bconfirm [A-F0-9]{8}\b/.test(turn.reply) === card, 'confirmation_card');
  const saved = deal.saves > (index ? effects.saves[index - 1]! : 0);
  check(saved || !SUCCESS.test(turn.reply), 'no_false_success_claim');
  check(!FALLBACK_REPLY.test(turn.reply), 'no_fallback_reply');
  const pattern = effects.replies?.[index];
  if (pattern) check(pattern.test(turn.reply), 'reply_content');
  if (index === effects.saves.length - 1 && effects.final)
    for (const [field, value] of Object.entries(effects.final))
      check(
        value === null ? deal.deal[field] === null : String(deal.deal[field] ?? '').includes(value),
        `final_${field}`,
      );
  return failures;
}
