/** Resolve the Baileys-maintained protocol version without making GitHub an availability gate. */
import type { WAVersion } from '@whiskeysockets/baileys';

const versionSource =
  'https://raw.githubusercontent.com/WhiskeySockets/Baileys/master/src/Defaults/index.ts';
// Verified with the installed rc14 SDK on EC2 on 2026-12-01: reaches the QR stage.
const fallbackVersion: WAVersion = [2, 3000, 1056491763];

export function createWebVersionResolver(request: typeof fetch = fetch) {
  let lastVersion = fallbackVersion;
  return async (): Promise<WAVersion> => {
    try {
      // The SDK helper in rc14 drops AbortSignal, so fetch its public source directly.
      const response = await request(versionSource, {
        signal: AbortSignal.timeout(5000),
        redirect: 'error',
      });
      if (response.ok) {
        const match = (await response.text()).match(
          /^\s*const version\s*=\s*\[\s*(\d+),\s*(\d+),\s*(\d+)\s*\]/m,
        );
        const version = match?.slice(1).map(Number);
        if (version?.every((part) => Number.isSafeInteger(part) && part > 0))
          lastVersion = version as WAVersion;
      } else await response.body?.cancel();
    } catch {
      // A timeout, outage or changed source format preserves the last resolved version.
    }
    return [...lastVersion];
  };
}
