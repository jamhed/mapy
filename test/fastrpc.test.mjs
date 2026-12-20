import assert from 'node:assert/strict';
import { test } from 'node:test';

const { serialize, parse, FrpcFault } = await import('../dist/fastrpc.js');

const reply = (bytes) => new Uint8Array([0xca, 0x11, 2, 1, 14 << 3, ...bytes]);
const roundTrip = (value, hints) => parse(reply(serialize(value, hints)));

test('numbers without a hint: non-integers, NaN and ±Infinity are doubles', () => {
  for (const value of [1.5, -2.25, 0.1, NaN, Infinity, -Infinity]) {
    assert.ok(Object.is(roundTrip(value), value), String(value));
  }
  for (const value of [0, 42, -42, 255, 256, Number.MAX_SAFE_INTEGER, Number.MIN_SAFE_INTEGER]) {
    assert.equal(roundTrip(value), value);
  }
});

test('integers outside the safe range throw', () => {
  assert.throws(() => serialize(2 ** 53), /safe integer/);
  assert.throws(() => serialize({ a: [-(2 ** 60)] }), /safe integer/);
});

test('undefined struct members are skipped and not counted', () => {
  assert.deepEqual(roundTrip({ a: 1, b: undefined, c: 'x' }), { a: 1, c: 'x' });
  assert.deepEqual(roundTrip([{ a: undefined }, { b: { c: undefined, d: 2 } }]), [
    {},
    { b: { d: 2 } }
  ]);
});

test('struct keys longer than 255 UTF-8 bytes throw', () => {
  assert.deepEqual(Object.keys(roundTrip({ ['k'.repeat(255)]: 1 })), ['k'.repeat(255)]);
  assert.throws(() => serialize({ ['k'.repeat(256)]: 1 }), /255 bytes/);
  assert.throws(() => serialize({ ['é'.repeat(128)]: 1 }), /255 bytes/);
});

test('a truncated buffer throws, and parse recovers afterwards', () => {
  const hello = reply(serialize('hello'));
  assert.equal(parse(hello), 'hello');
  assert.throws(() => parse(hello.slice(0, hello.length - 3)), /Cannot read/);
  const double = reply(serialize(0.1));
  assert.throws(() => parse(double.slice(0, double.length - 1)), /Cannot read/);
  assert.deepEqual(parse(reply(serialize({ ok: 'yes' }))), { ok: 'yes' });
});

test('doubles round-trip exactly with the float hint, little endian on the wire', () => {
  for (const value of [0.1, 1 / 3, -123.456, 1e300, 5e-324, -0, Infinity, NaN]) {
    assert.ok(Object.is(roundTrip(value, 'float'), value), String(value));
  }
  assert.deepEqual(serialize(1, 'float'), [3 << 3, 0, 0, 0, 0, 0, 0, 0xf0, 0x3f]);
});

test('a fault reply throws FrpcFault with its code and message', () => {
  const fault = new Uint8Array([0xca, 0x11, 2, 1, 15 << 3, ...serialize(500), ...serialize('x')]);
  assert.throws(
    () => parse(fault),
    (e) => e instanceof FrpcFault && e.faultCode === 500 && e.faultMessage === 'x'
  );
});
