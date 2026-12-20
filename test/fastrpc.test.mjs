import assert from 'node:assert/strict';
import { test } from 'node:test';

const fastrpc = await import('../dist/fastrpc.js');
const { serialize, serializeCall, parse, FrpcFault } = fastrpc;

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

test('hand-written wire fixtures: signed ints and a fault frame', () => {
  const header = [0xca, 0x11, 0x02, 0x01, 0x70];
  // INT8P (7 << 3), two bytes: 300 = 0x012c
  assert.equal(parse(new Uint8Array([...header, 0x39, 0x2c, 0x01])), 300);
  // INT8N (8 << 3), one byte: -5
  assert.equal(parse(new Uint8Array([...header, 0x40, 0x05])), -5);
  // INT8N, two bytes: -256
  assert.equal(parse(new Uint8Array([...header, 0x41, 0x00, 0x01])), -256);
  // legacy INT (1 << 3), one byte, two's complement: -1
  assert.equal(parse(new Uint8Array([...header, 0x09, 0xff])), -1);
  assert.deepEqual(serialize(300), [0x39, 0x2c, 0x01]);
  assert.deepEqual(serialize(-5), [0x40, 0x05]);
  // fault (15 << 3): INT8P 500, STRING "bad"
  const fault = [0xca, 0x11, 0x02, 0x01, 0x78, 0x39, 0xf4, 0x01, 0x20, 0x03, 0x62, 0x61, 0x64];
  assert.throws(
    () => parse(new Uint8Array(fault)),
    (e) => e instanceof FrpcFault && e.faultCode === 500 && e.faultMessage === 'bad'
  );
});

test('UTF-8 strings stay within their declared length', () => {
  const header = [0xca, 0x11, 0x02, 0x01, 0x70];
  const array2 = (...items) => new Uint8Array([...header, 0x58, 0x02, ...items]);
  // 0xc2 declared as a 1-byte string would swallow the next field's header
  assert.throws(() => parse(array2(0x20, 0x01, 0xc2, 0x20, 0x01, 0x41)), /overruns/);
  assert.throws(() => parse(array2(0x20, 0x02, 0xc2, 0x41, 0x20, 0x01, 0x41)), /continuation/);
  assert.throws(() => parse(array2(0x20, 0x01, 0x80, 0x20, 0x01, 0x41)), /lead byte/);
  assert.throws(() => parse(array2(0x20, 0x01, 0xff, 0x20, 0x01, 0x41)), /lead byte/);
  assert.deepEqual(parse(array2(0x20, 0x02, 0xc5, 0xbe, 0x20, 0x01, 0x41)), ['ž', 'A']);
  const text = 'Žluťoučký kůň 🐴';
  assert.equal(roundTrip(text), text);
});

test('legacy 3-byte surrogates still decode and set surrogateFlag', () => {
  // U+1F434 as CESU-8: ED A0 BD ED B0 B4
  const bytes = [0xed, 0xa0, 0xbd, 0xed, 0xb0, 0xb4];
  assert.equal(parse(reply([0x20, bytes.length, ...bytes])), '🐴');
  assert.equal(fastrpc.surrogateFlag, true);
  parse(reply(serialize('a')));
  assert.equal(fastrpc.surrogateFlag, false);
});

test('serializeCall encodes 256 and more params and bounds the method name', () => {
  const args = Array.from({ length: 300 }, (_, i) => i);
  assert.deepEqual(parse(new Uint8Array(serializeCall('m', args))), { method: 'm', params: args });

  for (const name of [
    'a'.repeat(255),
    'ž'.repeat(127),
    'é'.repeat(127) + 'a',
    '🐴'.repeat(63) + 'abc'
  ]) {
    assert.equal(new TextEncoder().encode(name).length <= 255, true);
    assert.equal(parse(new Uint8Array(serializeCall(name, [1]))).method, name);
  }
  for (const name of ['a'.repeat(256), 'ž'.repeat(128), '🐴'.repeat(64)]) {
    assert.throws(() => serializeCall(name, []), /method name is longer than 255 bytes/);
  }
});

test('serializeCall applies hints by argument index', () => {
  const bytes = serializeCall('m', [1, { x: 2 }], { 0: 'float', '1.x': 'float' });
  const expected = [...serialize(1, 'float'), ...serialize({ x: 2 }, { x: 'float' })];
  assert.deepEqual(bytes.slice(-expected.length), expected);
  assert.ok(expected.includes(3 << 3));
});

test('serialize is reentrant and reads each struct member once', () => {
  let reads = 0;
  const inner = {
    get a() {
      reads++;
      serialize(1.5);
      serialize({ z: 1 }, 'float');
      return 2;
    },
    b: 3
  };
  const hints = { y: 'float', 'x.b': 'float' };
  const actual = serialize({ x: inner, y: 1 }, hints);
  assert.equal(reads, 1);
  assert.deepEqual(actual, serialize({ x: { a: 2, b: 3 }, y: 1 }, hints));
});

test('a parse nested in caller code (a subclass length getter) does not corrupt the outer parse', () => {
  class Nested extends Uint8Array {
    get length() {
      assert.equal(parse(reply(serialize('inner'))), 'inner');
      return super.length;
    }
  }
  const outer = Nested.from(reply(serialize({ a: [1, 'two', 3.5] })));
  assert.deepEqual(parse(outer), { a: [1, 'two', 3.5] });
});
