/** Deal-edit receipts render only the verified diff returned by Context Engine. */
import type { WriteOperation } from './write.types.js';

const TOOL = 'update_crm_requirement';

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
function shown(value: unknown, maximum: number): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= maximum;
}
function line(value: unknown): string | undefined {
  const entry = object(value);
  if (!shown(entry.label, 40)) return undefined;
  const side = (part: unknown) =>
    part === null ? '(empty)' : shown(part, 2000) ? part : undefined;
  const before = side(entry.before),
    after = side(entry.after);
  return before && after ? `• ${entry.label}: ${before} → ${after}` : undefined;
}

/** These refusals cannot succeed on retry: the confirmed preview no longer applies. */
const STOPPED: Record<string, string> = {
  CRM_REQUIREMENT_VERSION_CONFLICT:
    'Nothing was saved: the deal changed after I showed you that preview. Ask me again and I’ll prepare the change from its current details.',
  CRM_PREVIEW_MISMATCH:
    'Nothing was saved: this change no longer matches the preview you confirmed. Ask me again for a fresh preview.',
  CRM_REQUIREMENT_NOT_EDITABLE:
    'Nothing was saved: you can no longer edit this deal. You can edit deals you own, created or are assigned to; an admin can edit any deal.',
  CRM_REQUIREMENT_NOT_FOUND: 'Nothing was saved: that deal is no longer available in CRM.',
  CRM_REQUIREMENT_NO_CHANGE: 'Nothing was saved: the deal already has these values.',
};

export function crmRequirementResultText(operation: WriteOperation): string | undefined {
  if (operation.payload.toolName !== TOOL) return undefined;
  const result = operation.result;
  const data = object(result?.data);
  const missingLog =
    'I couldn’t add the change-log note to the deal, so please add a short note in CRM describing this change.';
  if (operation.state === 'SUCCEEDED' && result?.outcome === 'replayed')
    return `Those changes were already saved earlier.${data.change_log === 'pending' ? ` ${missingLog}` : ''}`;
  if (operation.state === 'SUCCEEDED' && result?.outcome === 'updated') {
    const lines = Array.isArray(data.changes) ? data.changes.map(line) : [];
    if (!lines.length || lines.some((item) => !item)) return undefined;
    const name = shown(data.name, 500) ? data.name : 'the deal';
    const log =
      data.change_log === 'saved'
        ? 'A note recording this change was added to the deal.'
        : missingLog;
    return `Saved the changes to ${name}:\n${lines.join('\n')}\n\n${log}`;
  }
  return crmRequirementStoppedText(operation);
}

/** Contains no stored business details, so it is safe wherever record redisclosure is withheld. */
export function crmRequirementStoppedText(operation: WriteOperation): string | undefined {
  const result = operation.result;
  if (operation.payload.toolName !== TOOL || !result || operation.hasUncertainAttempt)
    return undefined;
  return (operation.state === 'APPROVED' && result.outcome === 'not_dispatched') ||
    operation.state === 'REJECTED'
    ? STOPPED[result.code]
    : undefined;
}
