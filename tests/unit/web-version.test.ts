/** Protocol metadata tests never connect to WhatsApp or load production credentials. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createWebVersionResolver } from '../../src/infrastructure/whatsapp/web-version.js';

test('each connection refreshes the maintainer version, without executing the source', async () => {
  let calls = 0;
  const resolve = createWebVersionResolver(async (url, options) => {
    assert.equal(
      url,
      'https://raw.githubusercontent.com/WhiskeySockets/Baileys/master/src/Defaults/index.ts',
    );
    assert.ok(options?.signal instanceof AbortSignal);
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers, undefined, 'no worker credentials go to the metadata source');
    return new Response(
      `throw new Error('must not execute');\nconst version = [2, 3000, ${1056491763 + calls++}]`,
    );
  });
  const first = await resolve();
  assert.deepEqual(first, [2, 3000, 1056491763]);
  first[2] = 1;
  assert.deepEqual(await resolve(), [2, 3000, 1056491764]);
});

test('network errors, HTTP failures and invalid metadata retain the last resolved version', async () => {
  const replies = [
    () => {
      throw new TypeError('offline');
    },
    () => new Response('const version = [2, 3000, 1056491770]'),
    () => new Response('unavailable', { status: 503 }),
    () => new Response('const version = [2, 3000, 9999999999999999999999999]'),
    () => new Response('const version = [2, 3000, 0]'),
    () => new Response('version source changed'),
    () => {
      throw new TypeError('offline');
    },
  ];
  const resolve = createWebVersionResolver(async () => replies.shift()!());
  assert.deepEqual(await resolve(), [2, 3000, 1056491763]);
  for (let index = 0; index < 6; index++) assert.deepEqual(await resolve(), [2, 3000, 1056491770]);
});

test('a stalled metadata response aborts and falls back instead of blocking connect or logout', async () => {
  const keepAlive = setTimeout(() => {}, 7000);
  let aborted = false;
  const resolve = createWebVersionResolver(
    async (_url, options) =>
      new Response(
        new ReadableStream({
          start(controller) {
            options!.signal!.addEventListener(
              'abort',
              () => {
                aborted = true;
                controller.error(options!.signal!.reason);
              },
              { once: true },
            );
          },
        }),
      ),
  );
  try {
    assert.deepEqual(await resolve(), [2, 3000, 1056491763]);
    assert.equal(aborted, true);
  } finally {
    clearTimeout(keepAlive);
  }
});
