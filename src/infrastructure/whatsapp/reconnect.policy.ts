/** Classifies session failures and calculates bounded backoff without opening sockets. */
import { DisconnectReason } from '@whiskeysockets/baileys';

export const VERSION_REJECTED = 405;
export type ReconnectReason = number | 'missingAck' | undefined;

const terminalCodes: ReadonlySet<number> = new Set([
  VERSION_REJECTED,
  DisconnectReason.loggedOut,
  DisconnectReason.badSession,
  DisconnectReason.connectionReplaced,
  DisconnectReason.forbidden,
]);

function disconnectCode(error: unknown): number | undefined {
  if (!error || typeof error !== 'object' || !('output' in error)) return undefined;
  const output = error.output;
  if (!output || typeof output !== 'object' || !('statusCode' in output)) return undefined;
  return typeof output.statusCode === 'number' ? output.statusCode : undefined;
}

/** Baileys also uses badSession for stream errors without a numeric code.
 * Preserve only the known acknowledgement class, never the node or its identifiers. */
export function classifyDisconnect(error: unknown): {
  code: number | undefined;
  missingAck?: 'status' | 'message' | 'receipt';
} {
  const code = disconnectCode(error);
  if (
    code === DisconnectReason.badSession &&
    error &&
    typeof error === 'object' &&
    'data' in error
  ) {
    const node = error.data as { tag?: unknown; attrs?: { class?: unknown } } | null;
    const kind = node?.attrs?.class;
    if (node?.tag === 'ack' && (kind === 'status' || kind === 'message' || kind === 'receipt'))
      return { code, missingAck: kind };
  }
  return { code };
}

/** null means operator action is needed; retrying a revoked session cannot repair it. */
export function reconnectDelay(
  reason: ReconnectReason,
  attempt: number,
  random: () => number = Math.random,
): number | null {
  if (typeof reason === 'number' && terminalCodes.has(reason)) return null;
  if (reason === DisconnectReason.restartRequired) return 500;
  const ceiling = Math.min(30_000, 1000 * 2 ** Math.min(attempt, 5));
  // Equal jitter avoids synchronized retry bursts, including when backoff reaches its cap.
  return Math.floor(ceiling / 2 + random() * (ceiling / 2 + 1));
}
