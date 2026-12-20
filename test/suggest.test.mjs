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

test('defaults are merged, the cache key uses the merged params, and the write is awaited', async () => {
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

test('RefreshCache: a 404 reply deletes the entry', async () => {
  const cache = new InMemoryCache();
  mockFetch({ result: [{ sentence: 'z' }] });
  await Suggest.request({ phrase: 'z' }, cache);
  mockFetch({ status: 404, statusMessage: 'gone' });
  await assert.rejects(
    Suggest.request({ phrase: 'z' }, new RefreshCache(cache)),
    (e) => e instanceof MapyError && e.status === 404
  );
  assert.deepEqual(cache.store, {});
});
