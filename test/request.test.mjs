import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';

process.env.MAPY_LOG_LEVEL ??= 'silent';
const { xfrpc, Detail, Route, InMemoryCache, RefreshCache, MapyError } =
  await import('../dist/index.js');
const { serialize, parse } = await import('../dist/fastrpc.js');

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

  // Why: AbortSignal.timeout's timer is unreferenced; without a referenced handle Node 20 exits the loop early.
  globalThis.fetch = async (_url, init) => {
    const keepAlive = setTimeout(() => {}, 10_000);
    try {
      await new Promise((_resolve, reject) =>
        init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true })
      );
    } finally {
      clearTimeout(keepAlive);
    }
  };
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

test('RefreshCache: a 404 or 410 body or HTTP status deletes the entry; other errors keep it', async () => {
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
      mockFetch({ status: 200, poi: { id: 1 } });
      await Detail.request('osm', 1, {}, cache);
      mockFetch(reply(status));
      await assert.rejects(Detail.request('osm', 1, {}, new RefreshCache(cache)), (e) => {
        assert.ok(e instanceof MapyError);
        assert.equal(e.status, status);
        return true;
      });
      assert.equal(Object.keys(cache.store).length, kept ? 1 : 0, `${path} ${status}`);
    }
  }
});

test('Detail: a poi that is not an object is rejected and not cached', async () => {
  for (const poi of ['bogus', 1, [], null]) {
    const cache = new InMemoryCache();
    mockFetch({ status: 200, poi });
    await assert.rejects(
      Detail.request('osm', 7, {}, cache),
      (e) => e instanceof MapyError && e.status === 0,
      JSON.stringify(poi)
    );
    assert.deepEqual(cache.store, {});
  }
});

test('Route: sends criterion 123 for bike3 and coordinate-only points', async () => {
  const calls = mockFetch({ status: 200, altRoutes: [] });
  await Route.request({ x: 14.4, y: 50.1 }, { x: 14.5, y: 50.2 }, 'bike3', {}, new InMemoryCache());
  const call = parse(new Uint8Array(calls[0].init.body));
  assert.equal(call.method, 'alterRoute');
  const [[start, end], options] = call.params;
  assert.equal(start.routeParams.criterion, 123);
  assert.deepEqual([start.source, start.id], ['coor', '14.4,50.1']);
  assert.deepEqual([end.source, end.id], ['coor', '14.5,50.2']);
  assert.deepEqual(options.tollExcludeCountries, []);
});

test('Route: altRoutes must be an array of objects; altitude is optional', async () => {
  for (const altRoutes of [undefined, [null], [1], [[]]]) {
    const cache = new InMemoryCache();
    mockFetch({ status: 200, altRoutes });
    await assert.rejects(
      Route.request({ x: 14.4, y: 50.1 }, { x: 14.5, y: 50.2 }, 'fast', {}, cache),
      (e) => e instanceof MapyError && e.status === 0,
      JSON.stringify(altRoutes)
    );
    assert.deepEqual(cache.store, {});
  }
  mockFetch({ status: 200, altRoutes: [{}] });
  const response = await Route.request(
    { x: 14.4, y: 50.1 },
    { x: 14.5, y: 50.2 },
    'fast',
    {},
    new InMemoryCache()
  );
  assert.deepEqual(response.altRoutes, [{}]);
});

test('Route: a cached invalid altRoutes is refetched', async () => {
  const cache = new InMemoryCache();
  mockFetch({ status: 200, altRoutes: [] });
  await Route.request({ x: 1, y: 2 }, { x: 3, y: 4 }, 'fast', {}, cache);
  const [key] = Object.keys(cache.store);
  cache.store[key] = { status: 200, altRoutes: [null] };
  const calls = mockFetch({ status: 200, altRoutes: [{ totalLength: 5 }] });
  const response = await Route.request({ x: 1, y: 2 }, { x: 3, y: 4 }, 'fast', {}, cache);
  assert.deepEqual(response.altRoutes, [{ totalLength: 5 }]);
  assert.equal(calls.length, 1);
});

test('Route: both altitude formats are normalised', async () => {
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

test('a rejected cache write rejects the call', async () => {
  const cache = new InMemoryCache();
  const writeError = new Error('disk full');
  cache.set = async () => {
    throw writeError;
  };
  mockFetch({ status: 200 });
  await assert.rejects(xfrpc('m', [], { url: URL_ }, cache), (e) => e === writeError);
});

test('null, NaN, Infinity and -Infinity arguments get distinct cache keys', async () => {
  const cache = new InMemoryCache();
  const calls = mockFetch({ status: 200 });
  for (const arg of [null, NaN, Infinity, -Infinity, null]) {
    await xfrpc('m', [arg], { url: URL_ }, cache);
  }
  assert.equal(calls.length, 4);
  assert.equal(Object.keys(cache.store).length, 4);
});

test('an unencodable argument or a bad timeout rejects with MapyError status 0 before fetching', async () => {
  const calls = mockFetch({ status: 200 });
  for (const args of [[2 ** 53], [undefined], [{ ['k'.repeat(256)]: 1 }]]) {
    await assert.rejects(xfrpc('m', args, { url: URL_ }, new InMemoryCache()), (e) => {
      assert.ok(e instanceof MapyError);
      assert.equal(e.status, 0);
      assert.ok(e.cause instanceof Error);
      return true;
    });
  }
  for (const timeout of [0.1, -1, 2 ** 31, NaN, Infinity]) {
    await assert.rejects(
      xfrpc('m', [], { url: URL_, timeout }, new InMemoryCache()),
      (e) => e instanceof MapyError && e.status === 0 && /timeout/.test(e.statusMessage),
      String(timeout)
    );
  }
  assert.equal(calls.length, 0);
  await xfrpc('m', [], { url: URL_, timeout: 2 ** 31 - 1 }, new InMemoryCache());
  assert.equal(calls.length, 1);
});

test('a Date poi or a non-object altitude is rejected and not cached', async () => {
  const cache = new InMemoryCache();
  mockFetch({ status: 200, poi: new Date(0) });
  await assert.rejects(
    Detail.request('osm', 7, {}, cache),
    (e) => e instanceof MapyError && e.status === 0
  );
  mockFetch({ status: 200, altRoutes: [{ altitude: 'bad' }] });
  await assert.rejects(
    Route.request({ x: 14.4, y: 50.1 }, { x: 14.5, y: 50.2 }, 'fast', {}, cache),
    (e) => e instanceof MapyError && e.status === 0
  );
  assert.deepEqual(cache.store, {});
});

test('headers: undefined is treated as no extra headers', async () => {
  mockFetch({ status: 200, ok: true });
  assert.deepEqual(await xfrpc('m', [], { url: URL_, headers: undefined }, new InMemoryCache()), {
    status: 200,
    ok: true
  });
});
