import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, test } from 'node:test';

process.env.MAPY_LOG_LEVEL ??= 'silent';
const { xfrpc, FileCache, Suggest } = await import('../dist/index.js');
const { serialize } = await import('../dist/fastrpc.js');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mapycz-cache-'));
after(() => fs.rmSync(root, { recursive: true, force: true }));
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

let dirs = 0;
const freshDir = () => path.join(root, String(++dirs), 'nested');

test('FileCache creates its directory', () => {
  const dir = freshDir();
  new FileCache(dir);
  assert.ok(fs.statSync(dir).isDirectory());
});

test('FileCache get: miss is undefined, set round-trips, writes leave no temp files', async () => {
  const dir = freshDir();
  const cache = new FileCache(dir);
  const key = cache.key({ a: 1 });
  assert.equal(await cache.get(key), undefined);
  await Promise.all(Array.from({ length: 20 }, (_, i) => cache.set(key, { i })));
  assert.equal(typeof (await cache.get(key)).i, 'number');
  assert.deepEqual(fs.readdirSync(dir), [key]);
});

test('FileCache get: a corrupt entry is a miss and is left for set to overwrite', async () => {
  const dir = freshDir();
  const cache = new FileCache(dir);
  const key = cache.key({ a: 2 });
  fs.writeFileSync(path.join(dir, key), '{"truncated');
  assert.equal(await cache.get(key), undefined);
  assert.equal(fs.readFileSync(path.join(dir, key), 'utf8'), '{"truncated');
  await cache.set(key, { ok: true });
  assert.deepEqual(await cache.get(key), { ok: true });
});

test('FileCache set: a failed rename rejects with its own error and removes the temp file', async () => {
  const dir = freshDir();
  const cache = new FileCache(dir);
  const key = cache.key({ a: 3 });
  fs.mkdirSync(path.join(dir, key, 'blocker'), { recursive: true });
  await assert.rejects(cache.set(key, 1), (e) => e.syscall === 'rename');
  assert.deepEqual(fs.readdirSync(dir), [key]);
});

test('FileCache set: a failed cleanup does not mask the rename error', async () => {
  const dir = freshDir();
  const cache = new FileCache(dir);
  const key = cache.key({ a: 4 });
  fs.mkdirSync(path.join(dir, key, 'blocker'), { recursive: true });
  const realRm = fsp.rm;
  fsp.rm = async () => {
    throw new Error('cleanup failed');
  };
  syncBuiltinESMExports();
  try {
    await assert.rejects(cache.set(key, 1), (e) => e.syscall === 'rename');
  } finally {
    fsp.rm = realRm;
    syncBuiltinESMExports();
  }
});

test('FileCache rejects keys that are not 32 hex digits', async () => {
  const cache = new FileCache(freshDir());
  for (const key of ['../escape', 'abc', 'ABCDEF0123456789ABCDEF0123456789', '']) {
    await assert.rejects(cache.get(key), /invalid cache key/);
    await assert.rejects(cache.set(key, 1), /invalid cache key/);
    await assert.rejects(cache.delete(key), /invalid cache key/);
    assert.throws(() => cache.is(key), /invalid cache key/);
  }
});

test('xfrpc and Suggest refetch after a corrupt FileCache entry', async () => {
  const dir = freshDir();
  const cache = new FileCache(dir);
  let n = 0;
  globalThis.fetch = async () =>
    new Response(
      new Uint8Array([0xca, 0x11, 2, 1, 14 << 3, ...serialize({ status: 200, n: ++n })])
    );
  const call = () => xfrpc('m', [], { url: 'http://mapy.test/RPC2' }, cache);
  assert.equal((await call()).n, 1);
  const [file] = fs.readdirSync(dir);
  fs.writeFileSync(path.join(dir, file), 'garbage');
  assert.equal((await call()).n, 2);
  assert.equal((await call()).n, 2);

  globalThis.fetch = async () => Response.json({ result: [{ n: ++n }] });
  const suggest = () => Suggest.request({ phrase: 'p' }, cache);
  const first = await suggest();
  const sfile = fs.readdirSync(dir).find((f) => f !== file);
  fs.writeFileSync(path.join(dir, sfile), '[{');
  const second = await suggest();
  assert.notDeepEqual(second, first);
  assert.deepEqual(await suggest(), second);
});
