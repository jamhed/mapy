import assert from 'node:assert/strict';
import { test } from 'node:test';

process.env.MAPY_LOG_LEVEL ??= 'silent';
const { Coord } = await import('../dist/index.js');

test('a negative degree with minutes keeps its sign on the whole value', () => {
  assert.equal(Coord._fromWGS84str('-12 30'), -12.5);
  assert.ok(Math.abs(Coord._fromWGS84str('-12 30 36') + 12.51) < 1e-12);
  assert.equal(Coord._fromWGS84str('-0 30'), -0.5);
  assert.equal(Coord._fromWGS84str('12 30'), 12.5);
  assert.equal(Coord._fromWGS84str('12 30 W'), -12.5);
});

test('formatWGS84 labels exactly 0 as E and N', () => {
  assert.deepEqual(new Coord(0, 0).formatWGS84(0), ['0.0000000°E', '0.0000000°N']);
  assert.deepEqual(new Coord(-1, -1).formatWGS84(0), ['1.0000000°W', '1.0000000°S']);
});

test('a hemisphere letter before or after the number sets the sign', () => {
  assert.deepEqual(Coord.fromWGS84('S50 W14').toWGS84(), [-14, -50]);
  assert.deepEqual(Coord.fromWGS84('50S 14W').toWGS84(), [-14, -50]);
  assert.deepEqual(Coord.fromWGS84('N50 E14').toWGS84(), [14, 50]);
  assert.deepEqual(Coord.fromWGS84('50N 14E').toWGS84(), [14, 50]);
});

test('toCoords round-trips and throws on a string cut short after an x value', () => {
  const coords = [new Coord(14.4, 50.1), new Coord(14.5, 50.2)];
  const decoded = Coord.toCoords(Coord.toString(coords));
  assert.equal(decoded.length, 2);
  decoded.forEach((c, i) => {
    assert.ok(Math.abs(c.x - coords[i].x) < 1e-5 && Math.abs(c.y - coords[i].y) < 1e-5);
  });
  const x = Math.round(((14.4 + 180) * (1 << 28)) / 360);
  assert.throws(() => Coord.toCoords(Coord._serializeNumber(x, x)), /after an x value/);
});

test('a minus sign and S/W together give one negative sign; a minus with N/E throws', () => {
  assert.deepEqual(Coord.fromWGS84('-50S -14W').toWGS84(), [-14, -50]);
  assert.deepEqual(Coord.fromWGS84('S-50 W-14').toWGS84(), [-14, -50]);
  assert.equal(Coord._fromWGS84str('-12 30 W'), -12.5);
  assert.throws(() => Coord.fromWGS84('-50N 14E'), /minus sign/);
  assert.throws(() => Coord.fromWGS84('50N -14E'), /minus sign/);
  assert.throws(() => Coord._fromWGS84str('-12 30 E'), /minus sign/);
});
