/** Classifies session failures and calculates bounded backoff without opening sockets. */
import { DisconnectReason } from '@whiskeysockets/baileys';
import { networkErrorCode } from './sdk-logger.js';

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
  const code = output.statusCode;
  return typeof code === 'number' && Number.isInteger(code) && code >= 100 && code <= 599
    ? code
    : undefined;
}

export interface DisconnectInfo {
  code: number | undefined;
  source: 'stream_error' | 'connection_failure' | 'network' | 'unknown';
  conflictType?: 'device_removed' | 'replaced' | 'other';
  networkCode?: string;
  missingAck?: 'status' | 'message' | 'receipt';
}

/** Baileys passes a stream's first child or a failure's attributes as Boom.data.
 * Only return fixed labels. A 401 on its own cannot identify a device removal. */
export function classifyDisconnect(error: unknown): DisconnectInfo {
  const code = disconnectCode(error);
  const data = error && typeof error === 'object' && 'data' in error ? error.data : undefined;
  if (data && typeof data === 'object') {
    const node = data as {
      tag?: unknown;
      attrs?: { class?: unknown; type?: unknown };
      reason?: unknown;
    };
    if (node.tag === 'conflict') {
      const type = node.attrs?.type;
      return {
        code,
        source: 'stream_error',
        conflictType: type === 'device_removed' || type === 'replaced' ? type : 'other',
      };
    }
    if (node.tag === 'ack' || node.tag === 'stream:error') {
      // A missing ack is reported with the same numeric code as a bad session.
      const kind = node.attrs?.class;
      if (
        code === DisconnectReason.badSession &&
        node.tag === 'ack' &&
        (kind === 'status' || kind === 'message' || kind === 'receipt')
      )
        return { code, source: 'stream_error', missingAck: kind };
      return { code, source: 'stream_error' };
    }
    if (code !== undefined && node.tag === undefined && node.reason === String(code))
      return { code, source: 'connection_failure' };
  }
  const networkCode = networkErrorCode(data) ?? networkErrorCode(error);
  return networkCode ? { code, source: 'network', networkCode } : { code, source: 'unknown' };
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
