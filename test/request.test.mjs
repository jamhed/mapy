import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';

process.env.MAPY_LOG_LEVEL ??= 'silent';
const { xfrpc, Detail, Route, InMemoryCache, RefreshCache, MapyError } =
  await import('../dist/index.js');
const { serialize } = await import('../dist/fastrpc.js');

const URL_ = 'http://mapy.test/RPC2';
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const frpcBody = (value) => new Uint8Array([0xca, 0x11, 2, 1, 14 << 3, ...serialize(value)]);
const faultBody = (code, message) =>
  new Uint8Array([0xca, 0x11, 2, 1, 15 << 3, ...serialize(code), ...serialize(message)]);

/** Replaces fetch with a mock answering from `replies` in turn; returns the call log. */
function mockFetch(...replies) {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    const reply = replies[Math.min(calls.length, replies.length) - 1];
    if (reply instanceof Error) throw reply;
    if (typeof reply === 'function') return reply();
    return new Response(frpcBody(reply));
  };
  return calls;
}

test('HTTP error rejects with MapyError carrying the HTTP status', async () => {
  mockFetch(() => new Response('', { status: 503, statusText: 'Service Unavailable' }));
  const cache = new InMemoryCache();
  await assert.rejects(xfrpc('m', [], { url: URL_ }, cache), (e) => {
    assert.ok(e instanceof MapyError);
    assert.equal(e.status, 503);
    assert.equal(e.statusMessage, 'Service Unavailable');
    return true;
  });
  assert.deepEqual(cache.store, {});
});

test('network error and timeout reject with MapyError status 0 and a cause', async () => {
  const network = new TypeError('fetch failed');
  mockFetch(network);
  await assert.rejects(xfrpc('m', [], { url: URL_ }, new InMemoryCache()), (e) => {
    assert.ok(e instanceof MapyError);
    assert.equal(e.status, 0);
    assert.equal(e.cause, network);
    return true;
  });

  globalThis.fetch = (_url, init) =>
    new Promise((_resolve, reject) =>
      init.signal.addEventListener('abort', () => reject(init.signal.reason))
    );
  await assert.rejects(xfrpc('m', [], { url: URL_, timeout: 20 }, new InMemoryCache()), (e) => {
    assert.ok(e instanceof MapyError);
    assert.equal(e.status, 0);
    assert.equal(e.cause.name, 'TimeoutError');
    return true;
  });
});

test('undecodable body rejects with MapyError status 0', async () => {
  mockFetch(() => new Response(new Uint8Array([1, 2, 3])));
  await assert.rejects(xfrpc('m', [], { url: URL_ }, new InMemoryCache()), (e) => {
    assert.ok(e instanceof MapyError);
    assert.equal(e.status, 0);
    assert.match(e.statusMessage, /magic/);
    return true;
  });
});

test('error status in the body rejects and is not cached; status < 400 is not an error', async () => {
  const cache = new InMemoryCache();
  mockFetch({ status: 500, statusMessage: 'boom' });
  await assert.rejects(xfrpc('m', [], { url: URL_ }, cache), (e) => {
    assert.ok(e instanceof MapyError);
    assert.equal(e.status, 500);
    assert.equal(e.statusMessage, 'boom');
    return true;
  });
  assert.deepEqual(cache.store, {});

  mockFetch({ status: 304, statusMessage: 'x' });
  assert.deepEqual(await xfrpc('m', [], { url: URL_ }, new InMemoryCache()), {
    status: 304,
    statusMessage: 'x'
  });
});

test('a cached error status is refetched and overwritten without a delete', async () => {
  const cache = new InMemoryCache();
  mockFetch({ status: 200, value: 1 });
  await xfrpc('m', [], { url: URL_ }, cache);
  const [key] = Object.keys(cache.store);
  cache.store[key] = { status: 500, statusMessage: 'old' };
  let deletes = 0;
  cache.delete = async () => void deletes++;

  const calls = mockFetch({ status: 200, value: 2 });
  assert.deepEqual(await xfrpc('m', [], { url: URL_ }, cache), { status: 200, value: 2 });
  assert.equal(calls.length, 1);
  assert.equal(deletes, 0);
  assert.deepEqual(cache.store[key], { status: 200, value: 2 });
});

test('Detail: a reply without poi is not cached, throws, and is refetched', async () => {
  const cache = new InMemoryCache();
  mockFetch({ status: 200 });
  await assert.rejects(Detail.request('osm', 7, {}, cache), (e) => {
    assert.ok(e instanceof MapyError);
    assert.equal(e.status, 0);
    assert.equal(e.statusMessage, 'no poi in reply for osm/7');
    return true;
  });
  assert.deepEqual(cache.store, {});

  const calls = mockFetch({ status: 200, poi: { id: 7 } });
  assert.deepEqual(await Detail.request('osm', 7, {}, cache), { id: 7 });
  assert.deepEqual(await Detail.request('osm', 7, {}, cache), { id: 7 });
  assert.equal(calls.length, 1);

  const [key] = Object.keys(cache.store);
  cache.store[key] = { status: 200 };
  const again = mockFetch({ status: 200, poi: { id: 8 } });
  assert.deepEqual(await Detail.request('osm', 7, {}, cache), { id: 8 });
  assert.equal(again.length, 1);
});

test('RefreshCache: a 404 or 410 reply deletes the entry; other errors keep it', async () => {
  for (const [status, kept] of [
    [404, false],
    [410, false],
    [500, true]
  ]) {
    const cache = new InMemoryCache();
    mockFetch({ status: 200, poi: { id: 1 } });
    await Detail.request('osm', 1, {}, cache);
    mockFetch({ status, statusMessage: 'gone' });
    await assert.rejects(Detail.request('osm', 1, {}, new RefreshCache(cache)), (e) => {
      assert.ok(e instanceof MapyError);
      assert.equal(e.status, status);
      return true;
    });
    assert.equal(Object.keys(cache.store).length, kept ? 1 : 0, `status ${status}`);
  }
});

test('Route: both altitude formats are normalised; missing altRoutes throws', async () => {
  mockFetch({
    status: 200,
    altRoutes: [
      { altitude: { elevationGain: 5, elevationLoss: 3 } },
      { altitude: { gain: 7, loss: 1 } }
    ]
  });
  const response = await Route.request(
    { x: 14.4, y: 50.1 },
    { x: 14.5, y: 50.2 },
    'bike3',
    {},
    new InMemoryCache()
  );
  const [legacy, current] = response.altRoutes.map((r) => r.altitude);
  assert.deepEqual(
    [legacy.gain, legacy.loss, legacy.elevationGain, legacy.elevationLoss],
    [5, 3, 5, 3]
  );
  assert.deepEqual(
    [current.gain, current.loss, current.elevationGain, current.elevationLoss],
    [7, 1, 7, 1]
  );

  mockFetch({ status: 200 });
  await assert.rejects(
    Route.request({ x: 14.4, y: 50.1 }, { x: 14.5, y: 50.2 }, 'fast', {}, new InMemoryCache()),
    (e) => e instanceof MapyError && e.status === 0
  );
});

test('FRPC fault rejects with MapyError carrying the fault code and message', async () => {
  mockFetch(() => new Response(faultBody(402, 'bad argument')));
  await assert.rejects(xfrpc('m', [], { url: URL_ }, new InMemoryCache()), (e) => {
    assert.ok(e instanceof MapyError);
    assert.equal(e.status, 402);
    assert.equal(e.statusMessage, 'bad argument');
    assert.equal(e.cause.name, 'FrpcFault');
    return true;
  });
});

test('a cache I/O error propagates as it is', async () => {
  const cache = new InMemoryCache();
  const ioError = new Error('EACCES');
  cache.get = async () => {
    throw ioError;
  };
  mockFetch({ status: 200 });
  await assert.rejects(xfrpc('m', [], { url: URL_ }, cache), (e) => e === ioError);
});
