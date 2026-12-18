/** Exercise Baileys' real event handlers with an in-memory WebSocket and synthetic data. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import pino from 'pino';
import makeWASocket, {
  decodeBinaryNode,
  initAuthCreds,
  NOISE_WA_HEADER,
  proto,
  type WAMessage,
} from '@whiskeysockets/baileys';
import { WebSocketClient } from '@whiskeysockets/baileys/lib/Socket/Client/websocket.js';
import { toInboxCandidate } from '../../src/infrastructure/whatsapp/message.mapper.js';
import { classifyDisconnect } from '../../src/infrastructure/whatsapp/reconnect.policy.js';

test('live and offline WhatsApp Status updates get receipts without entering the inbox', async (t) => {
  const frames: Buffer[] = [];
  t.mock.method(WebSocketClient.prototype, 'connect', () => {});
  t.mock.getter(WebSocketClient.prototype, 'isOpen', () => true);
  t.mock.method(WebSocketClient.prototype, 'send', (frame: Uint8Array, done: () => void) => {
    // With no handshake the SDK writes a header once, then a 3-byte length per frame.
    frames.push(Buffer.from(frame).subarray((frames.length ? 0 : NOISE_WA_HEADER.length) + 3));
    done();
    return true;
  });
  const me = '10000000000@s.whatsapp.net';
  const socket = makeWASocket({
    waWebSocketUrl: 'wss://127.0.0.1:1',
    logger: pino({ level: 'silent' }),
    auth: {
      creds: { ...initAuthCreds(), me: { id: me, name: 'fixture' } },
      keys: {
        async get() {
          return {};
        },
        async set() {},
      },
    },
    markOnlineOnConnect: false,
    syncFullHistory: false,
  });
  t.after(() => socket.end(undefined));
  const messages: WAMessage[] = [];
  socket.ev.on('messages.upsert', (event) => messages.push(...event.messages));
  const participant = '20000000000@lid';
  for (const id of ['live', 'offline']) {
    const handled = socket.ws.emit('CB:status', {
      tag: 'status',
      attrs: {
        id,
        from: 'status@broadcast',
        type: 'text',
        participant,
        t: '1700000000',
        ...(id === 'offline' ? { offline: '1' } : {}),
      },
      content: [
        {
          tag: 'plaintext',
          attrs: {},
          content: proto.Message.encode({ conversation: 'fixture' }).finish(),
        },
      ],
    });
    assert.equal(handled, true);
    await setImmediate();
  }
  const sent = await Promise.all(frames.map((frame) => decodeBinaryNode(frame)));
  assert.deepEqual(
    sent.map((node) => node.attrs.id),
    ['live', 'offline'],
  );
  for (const node of sent) {
    assert.equal(node.tag, 'receipt');
    assert.equal(node.attrs.to, 'status@broadcast');
    assert.equal(node.attrs.participant, participant);
    assert.notEqual(node.attrs.type, 'read');
  }
  socket.ev.flush(); // Release the initial sync buffer after the synthetic offline batch.
  assert.equal(messages.length, 2);
  for (const message of messages) assert.equal(toInboxCandidate(message, [me]), null);

  // Match the shape the pinned SDK actually passes to the worker on a missing ack.
  const closed = new Promise<unknown>((resolve) => {
    socket.ev.on('connection.update', (event) => {
      if (event.connection === 'close') resolve(event.lastDisconnect?.error);
    });
  });
  socket.ws.emit('CB:stream:error', {
    tag: 'stream:error',
    attrs: {},
    content: [{ tag: 'ack', attrs: { class: 'status', id: 'fixture' } }],
  });
  assert.deepEqual(classifyDisconnect(await closed), {
    code: 500,
    source: 'stream_error',
    missingAck: 'status',
  });
});
