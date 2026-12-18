/** Replay the pinned SDK's close events without opening a network connection. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import makeWASocket, { initAuthCreds } from '@whiskeysockets/baileys';
import { WebSocketClient } from '@whiskeysockets/baileys/lib/Socket/Client/websocket.js';
import pino from 'pino';
import { BaileysClient } from '../../src/infrastructure/whatsapp/baileys-client.js';
import { privateTransportLogger } from '../../src/infrastructure/whatsapp/sdk-logger.js';
import { classifyDisconnect } from '../../src/infrastructure/whatsapp/reconnect.policy.js';

const secret = 'PRIVATE_PROVIDER_VALUE';
const stream = (code: string | undefined, type?: string) => ({
  tag: 'stream:error',
  attrs: { code, id: secret },
  content: type ? [{ tag: 'conflict', attrs: { type, jid: secret }, content: secret }] : [],
});

test('untrusted fields cannot introduce logout details or arbitrary values into logs', () => {
  const error = {
    output: { statusCode: 401 },
    message: 'Stream Errored (device_removed)',
    stack: secret,
  };
  for (const data of [
    undefined,
    null,
    secret,
    { tag: secret, attrs: { type: 'device_removed' } },
    { reason: secret },
    { code: secret },
  ]) {
    assert.deepEqual(classifyDisconnect({ ...error, data }), { code: 401, source: 'unknown' });
  }
  const metadata = classifyDisconnect({
    output: { statusCode: 919876543210 },
    data: { tag: 'conflict', attrs: { type: { toString: () => secret } } },
  });
  assert.deepEqual(metadata, { code: undefined, source: 'stream_error', conflictType: 'other' });
  assert.deepEqual(
    classifyDisconnect({
      output: { statusCode: 408 },
      data: { code: 'ECONNRESET', message: secret },
    }),
    { code: 408, source: 'network', networkCode: 'ECONNRESET' },
  );
});

test('device removal, generic logout, replacement and connection failure leave distinct safe logs', async (t) => {
  t.mock.method(WebSocketClient.prototype, 'connect', () => {});
  const cases = [
    ['CB:stream:error', stream('401', 'device_removed'), 401, 'stream_error', 'device_removed'],
    ['CB:stream:error', stream('401'), 401, 'stream_error', undefined],
    ['CB:stream:error', stream('401', secret), 401, 'stream_error', 'other'],
    ['CB:stream:error', stream(undefined, 'replaced'), 440, 'stream_error', 'replaced'],
    [
      'CB:failure',
      { tag: 'failure', attrs: { reason: '401', location: secret, id: secret } },
      401,
      'connection_failure',
      undefined,
    ],
  ] as const;
  for (const [event, node, code, source, conflictType] of cases) {
    const logs: Record<string, unknown>[] = [];
    const logger = pino(
      { level: 'info' },
      {
        write(line: string) {
          logs.push(JSON.parse(line));
        },
      },
    );
    const socket = makeWASocket({
      waWebSocketUrl: 'wss://127.0.0.1:1',
      logger: privateTransportLogger(logger),
      auth: {
        creds: initAuthCreds(),
        keys: {
          async get() {
            return {};
          },
          async set() {},
        },
      },
    });
    const worker = new BaileysClient({
      logger,
      onQr() {},
      handleMessage: async () => 'ignored',
      createSession: async () => ({
        botJids: [],
        on(name, handler) {
          socket.ev.on(name, handler);
          return () => socket.ev.off(name, handler);
        },
        async saveCredentials() {},
        async reply() {},
        close: () => socket.end(undefined),
      }),
    });
    try {
      await worker.start();
      await setImmediate();
      socket.ws.emit(event, node);
      await setImmediate();
      const closed = logs.filter((row) => row.event === 'whatsapp_disconnected');
      assert.equal(closed.length, 1);
      const row = closed[0]!;
      assert.equal(row.code, code);
      assert.equal(row.source, source);
      assert.equal(row.conflictType, conflictType);
      assert.equal(row.phase, 'connecting');
      assert.equal(row.connectedMs, undefined);
      assert.equal(row.retryDelayMs, null);
      assert.equal(worker.getStatus().state, 'error');
      assert.doesNotMatch(JSON.stringify([logs, worker.getStatus()]), /PRIVATE_PROVIDER_VALUE/);
    } finally {
      await worker.stop();
    }
  }
});
