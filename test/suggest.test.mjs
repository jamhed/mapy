import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';

process.env.MAPY_LOG_LEVEL ??= 'silent';
const { Suggest, InMemoryCache, RefreshCache, MapyError } = await import('../dist/index.js');

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

/** Replaces fetch with a mock answering `body` as JSON (or a Response from a function); returns the call log. */
function mockFetch(body) {
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(new URL(String(url)));
    return typeof body === 'function' ? body() : Response.json(body);
  };
  return calls;
}

test('defaults are merged and the cache key uses the merged params', async () => {
  const cache = new InMemoryCache();
  const calls = mockFetch({ result: [{ sentence: 'Praha' }] });
  assert.deepEqual(await Suggest.request({ phrase: 'Praha' }, cache), [{ sentence: 'Praha' }]);
  assert.equal(calls[0].searchParams.get('count'), '5');
  assert.equal(calls[0].searchParams.get('lang'), 'en');
  assert.equal(calls[0].searchParams.get('phrase'), 'Praha');
  assert.equal(Object.keys(cache.store).length, 1);
  await Suggest.request({ phrase: 'Praha', count: 5, lang: 'en' }, cache);
  assert.equal(calls.length, 1);
});

test('undefined and null params are skipped', async () => {
  const calls = mockFetch({ result: [] });
  await Suggest.request({ phrase: 'Brno', lang: undefined, count: null }, new InMemoryCache());
  assert.deepEqual([...calls[0].searchParams.keys()], ['phrase']);
});

test('an error status, a missing result array or bad JSON throw MapyError and are not cached', async () => {
  const cache = new InMemoryCache();
  mockFetch({ status: 500, statusMessage: 'boom' });
  await assert.rejects(Suggest.request({ phrase: 'x' }, cache), (e) => {
    assert.ok(e instanceof MapyError);
    assert.equal(e.status, 500);
    return true;
  });
  mockFetch({ result: 'nope' });
  await assert.rejects(
    Suggest.request({ phrase: 'x' }, cache),
    (e) => e instanceof MapyError && e.status === 0
  );
  mockFetch(() => new Response('{not json'));
  await assert.rejects(
    Suggest.request({ phrase: 'x' }, cache),
    (e) => e instanceof MapyError && e.status === 0 && e.cause instanceof SyntaxError
  );
  mockFetch(() => new Response('', { status: 502, statusText: 'Bad Gateway' }));
  await assert.rejects(
    Suggest.request({ phrase: 'x' }, cache),
    (e) => e instanceof MapyError && e.status === 502
  );
  assert.deepEqual(cache.store, {});
});

test('a cached non-array value is a miss', async () => {
  const cache = new InMemoryCache();
  mockFetch({ result: [{ sentence: 'old' }] });
  await Suggest.request({ phrase: 'y' }, cache);
  const [key] = Object.keys(cache.store);
  cache.store[key] = { bogus: true };
  const calls = mockFetch({ result: [{ sentence: 'fresh' }] });
  assert.deepEqual(await Suggest.request({ phrase: 'y' }, cache), [{ sentence: 'fresh' }]);
  assert.equal(calls.length, 1);
  assert.deepEqual(cache.store[key], [{ sentence: 'fresh' }]);
});

test('RefreshCache: a 404 or 410 body or HTTP status deletes the entry; 500 keeps it', async () => {
  const replies = {
    body: (status) => ({ status, statusMessage: 'gone' }),
    http: (status) => () => new Response('', { status, statusText: 'gone' })
  };
  for (const [path, reply] of Object.entries(replies)) {
    for (const [status, kept] of [
      [404, false],
      [410, false],
      [500, true]
    ]) {
      const cache = new InMemoryCache();
      mockFetch({ result: [{ sentence: 'z' }] });
      await Suggest.request({ phrase: 'z' }, cache);
      mockFetch(reply(status));
      await assert.rejects(
        Suggest.request({ phrase: 'z' }, new RefreshCache(cache)),
        (e) => e instanceof MapyError && e.status === status
      );
      assert.equal(Object.keys(cache.store).length, kept ? 1 : 0, `${path} ${status}`);
    }
  }
});

test('the cache write is awaited: the call settles only after set, and a failed set rejects it', async () => {
  const cache = new InMemoryCache();
  let release;
  let entered;
  const gate = new Promise((resolve) => (release = resolve));
  const inSet = new Promise((resolve) => (entered = resolve));
  cache.set = async () => {
    entered();
    await gate;
  };
  mockFetch({ result: [{ sentence: 'w' }] });
  let settled = false;
  const pending = Suggest.request({ phrase: 'w' }, cache).finally(() => (settled = true));
  await inSet;
  // Why: let any continuation that does not wait for set run before checking.
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(settled, false);
  release();
  assert.deepEqual(await pending, [{ sentence: 'w' }]);

  const writeError = new Error('disk full');
  cache.set = async () => {
    throw writeError;
  };
  await assert.rejects(Suggest.request({ phrase: 'v' }, cache), (e) => e === writeError);
});

test('the cache key is the query URL: NaN and Infinity counts do not collide', async () => {
  const cache = new InMemoryCache();
  const calls = mockFetch({ result: [] });
  await Suggest.request({ phrase: 'a', count: NaN }, cache);
  await Suggest.request({ phrase: 'a', count: Infinity }, cache);
  await Suggest.request({ phrase: 'a', count: Infinity }, cache);
  assert.equal(calls.length, 2);
});
