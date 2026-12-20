/* eslint-disable */
/* eslint-disable no-magic-numbers */
/*
FastRPC library written in TypeScript
Copyright (C) 2005-2019 Seznam.cz, a.s.

This library is free software; you can redistribute it and/or
modify it under the terms of the GNU Lesser General Public
License as published by the Free Software Foundation; either
version 2.1 of the License, or (at your option) any later version.

This library is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the GNU
Lesser General Public License for more details.

You should have received a copy of the GNU Lesser General Public
License along with this library; if not, write to the Free Software
Foundation, Inc., 59 Temple Place, Suite 330, Boston, MA  02111-1307  USA

Seznam.cz, a.s.
Radlická 3294/10, Praha 5, 15000, Czech Republic
http://www.seznam.cz, mailto:fastrpc@firma.seznam.cz
*/

const TYPE_CALL = 13;
const TYPE_RESPONSE = 14;
const TYPE_FAULT = 15;

const TYPE_INT = 1;
const TYPE_BOOL = 2;
const TYPE_DOUBLE = 3;
const TYPE_STRING = 4;
const TYPE_DATETIME = 5;
const TYPE_BINARY = 6;
const TYPE_INT8P = 7;
const TYPE_INT8N = 8;
const TYPE_STRUCT = 10;
const TYPE_ARRAY = 11;
const TYPE_NULL = 12;

export let surrogateFlag = false;

/** A fault reply from the FRPC server. */
export class FrpcFault extends Error {
  readonly faultCode: number;
  readonly faultMessage: string;
  constructor(faultCode: number, faultMessage: string) {
    super(`FRPC/${faultCode}: ${faultMessage}`);
    this.name = 'FrpcFault';
    this.faultCode = faultCode;
    this.faultMessage = faultMessage;
  }
}

let _hints: null | any = null;
let _path: string[] = [];
let _data: Uint8Array = new Uint8Array();
let _pointer = 0;

interface Dict {
  [name: string]: any;
}

/** A scalar hint ('float' or 'binary') for the whole value, or hints by dotted path of keys and indexes. */
export type Hints = string | { [path: string]: string };

type BYTES = number[];

function _getByte() {
  if (_pointer + 1 > _data.length) {
    throw new Error('Cannot read byte from buffer');
  }

  return _data[_pointer++];
}

/**
 * In little endian
 */
function _getInt(bytes: number) {
  let result = 0;
  let factor = 1;

  for (let i = 0; i < bytes; i++) {
    result += factor * _getByte();
    factor *= 256;
  }

  return result;
}

/**
 * Decodes `length` bytes of UTF-8; a sequence must not cross the declared end of the string.
 */
function _decodeUTF8(length: number) {
  const end = _pointer + length;

  if (end > _data.length) {
    throw new Error('Cannot read string from buffer');
  }

  const SfCC = String.fromCharCode;
  const data = _data;
  let pointer = _pointer;
  let result = '';

  while (pointer < end) {
    const c = data[pointer++];

    if (c < 0x80) {
      result += SfCC(c);
      continue;
    }

    let extra;
    if (c >= 0xc0 && c < 0xe0) {
      extra = 1;
    } else if (c >= 0xe0 && c < 0xf0) {
      extra = 2;
    } else if (c >= 0xf0 && c < 0xf8) {
      extra = 3;
    } else if (c >= 0xf8 && c < 0xfc) {
      extra = 4;
    } else if (c >= 0xfc && c < 0xfe) {
      extra = 5;
    } else {
      throw new Error(`Invalid UTF-8 lead byte 0x${c.toString(16)} in FRPC string`);
    }

    if (pointer + extra > end) {
      throw new Error('FRPC string overruns its declared length');
    }

    let cp = c & (0x3f >> extra);
    for (let i = 0; i < extra; i++) {
      const next = data[pointer++];
      if ((next & 0xc0) !== 0x80) {
        throw new Error(`Invalid UTF-8 continuation byte 0x${next.toString(16)} in FRPC string`);
      }
      cp = (cp << 6) | (next & 0x3f);
    }

    if (extra <= 2) {
      result += SfCC(cp);

      /* zapamatovat si, ze jsme narazili na (nekorektni) surrogate pair */
      if (cp >= 0xd800 && cp <= 0xdbff) {
        surrogateFlag = true;
      }
    } else if (extra === 3) {
      if (cp > 0xffff) {
        /* surrogates */
        cp -= 0x10000;
        result += SfCC(((cp >>> 10) & 0x3ff) | 0xd800);
        cp = (cp & 0x3ff) | 0xdc00;
      }
      result += SfCC(cp);
    }
    /* 5 and 6 byte stuff, throw away */
  }

  _pointer = end;

  return result;
}

function _encodeUTF8(str: string) {
  let result: BYTES = [];

  for (let i = 0; i < str.length; i++) {
    let c = str.charCodeAt(i);

    if (c >= 55296 && c <= 56319) {
      /* surrogates */
      let c2 = str.charCodeAt(++i);
      c = ((c & 0x3ff) << 10) + (c2 & 0x3ff) + 0x10000;
    }

    if (c < 128) {
      result.push(c);
    } else if (c < 2048) {
      result.push((c >> 6) | 192);
      result.push((c & 63) | 128);
    } else if (c < 65536) {
      result.push((c >> 12) | 224);
      result.push(((c >> 6) & 63) | 128);
      result.push((c & 63) | 128);
    } else {
      result.push((c >> 18) | 240);
      result.push(((c >> 12) & 63) | 128);
      result.push(((c >> 6) & 63) | 128);
      result.push((c & 63) | 128);
    }
  }

  return result;
}

/**
 * IEEE-754 double, little endian
 */
function _getDouble() {
  if (_pointer + 8 > _data.length) {
    throw new Error('Cannot read double from buffer');
  }

  const view = new DataView(_data.buffer, _data.byteOffset + _pointer, 8);
  _pointer += 8;

  return view.getFloat64(0, true);
}

/**
 * Zakoduje KLADNE cele cislo, little endian
 */
function _encodeInt(data: number) {
  if (!data) {
    return [0];
  }

  let result: number[] = [];
  let remain = data;

  while (remain) {
    let value = remain % 256;
    remain = (remain - value) / 256;
    result.push(value);
  }

  return result;
}

/**
 * Zakoduje IEEE-754 double, little endian
 */
function _encodeDouble(num: number) {
  const bytes = new Uint8Array(8);
  new DataView(bytes.buffer).setFloat64(0, num, true);

  return Array.from(bytes);
}

function _parseValue(): any {
  /* pouzite optimalizace:
   * - zkracena cesta ke konstantam v ramci redukce tecek
   * - posun nejpouzivanejsich typu nahoru
   */
  let first = _getInt(1);
  let type = first >> 3;
  let length, lengthBytes, result, members;

  switch (type) {
    case TYPE_STRING:
      lengthBytes = (first & 7) + 1;
      length = _getInt(lengthBytes);

      return _decodeUTF8(length);

    case TYPE_STRUCT:
      result = {};
      lengthBytes = (first & 7) + 1;
      members = _getInt(lengthBytes);

      while (members--) {
        _parseMember(result);
      }

      return result;

    case TYPE_ARRAY:
      result = [];
      lengthBytes = (first & 7) + 1;
      members = _getInt(lengthBytes);

      while (members--) {
        result.push(_parseValue());
      }

      return result;

    case TYPE_BOOL:
      return first & 1 ? true : false;

    case TYPE_INT:
      length = first & 7;
      let max = Math.pow(2, 8 * length);
      result = _getInt(length);

      if (result >= max / 2) {
        result -= max;
      }

      return result;

    case TYPE_DATETIME:
      _getByte();
      let ts = _getInt(4);

      for (let i = 0; i < 5; i++) {
        _getByte();
      }

      return new Date(1000 * ts);

    case TYPE_DOUBLE:
      return _getDouble();

    case TYPE_BINARY:
      lengthBytes = (first & 7) + 1;
      length = _getInt(lengthBytes);
      result = [];

      while (length--) {
        result.push(_getByte());
      }

      return result;

    case TYPE_INT8P:
      length = (first & 7) + 1;

      return _getInt(length);

    case TYPE_INT8N:
      length = (first & 7) + 1;

      return -_getInt(length);

    case TYPE_NULL:
      return null;

    default:
      throw new Error(`Unknown type ${type}`);
  }
}

function _append(arr1: BYTES, arr2: BYTES) {
  let len = arr2.length;

  for (let i = 0; i < len; i++) {
    arr1.push(arr2[i]);
  }
}

function _parseMember(result: Dict) {
  const nameLength = _getInt(1);
  const name = _decodeUTF8(nameLength);

  result[name] = _parseValue();
}

function _serializeValue(result: BYTES, value: any) {
  if (value === null) {
    result.push(TYPE_NULL << 3);

    return;
  }

  switch (typeof value) {
    case 'string':
      let strData = _encodeUTF8(value);
      let intData = _encodeInt(strData.length);

      let first = TYPE_STRING << 3;
      first += intData.length - 1;

      result.push(first);
      _append(result, intData);
      _append(result, strData);
      break;

    case 'number':
      if (_getHint() === 'float' || !Number.isInteger(value)) {
        /* float */
        let first = TYPE_DOUBLE << 3;
        let floatData = _encodeDouble(value);

        result.push(first);
        _append(result, floatData);
      } else {
        /* int */
        if (!Number.isSafeInteger(value)) {
          throw new Error(`FRPC integer ${value} is outside the safe integer range`);
        }
        let first = value >= 0 ? TYPE_INT8P : TYPE_INT8N;
        first = first << 3;

        let data = _encodeInt(Math.abs(value));
        first += data.length - 1;

        result.push(first);
        _append(result, data);
      }
      break;

    case 'boolean':
      let data = TYPE_BOOL << 3;

      if (value) {
        data += 1;
      }
      result.push(data);
      break;

    case 'object':
      if (value instanceof Date) {
        _serializeDate(result, value);
      } else if (value instanceof Array) {
        _serializeArray(result, value);
      } else {
        _serializeStruct(result, value);
      }
      break;

    default: /* undefined, function, ... */
      throw new Error(`FRPC does not allow value ${value}`);
  }
}

function _serializeArray(result: BYTES, data: any[]) {
  if (_getHint() === 'binary') {
    /* binarni data */
    let first = TYPE_BINARY << 3;
    let intData = _encodeInt(data.length);

    first += intData.length - 1;

    result.push(first);
    _append(result, intData);
    _append(result, data);

    return;
  }

  let first = TYPE_ARRAY << 3;
  let intData = _encodeInt(data.length);

  first += intData.length - 1;

  result.push(first);
  _append(result, intData);

  for (let i = 0; i < data.length; i++) {
    _path.push(i.toString());
    _serializeValue(result, data[i]);
    _path.pop();
  }
}

function _serializeStruct(result: BYTES, data: Dict) {
  /* Why: read each member once, so getters run once and the count matches what is written. */
  const members: [string, any][] = [];

  for (const p in data) {
    const value = data[p];
    if (value !== undefined) {
      members.push([p, value]);
    }
  }

  let first = TYPE_STRUCT << 3;
  let intData = _encodeInt(members.length);
  first += intData.length - 1;

  result.push(first);
  _append(result, intData);

  for (const [p, value] of members) {
    let strData = _encodeUTF8(p);
    if (strData.length > 255) {
      throw new Error(`FRPC struct key is longer than 255 bytes: ${p.slice(0, 32)}...`);
    }
    result.push(strData.length);
    _append(result, strData);
    _path.push(p);
    _serializeValue(result, value);
    _path.pop();
  }
}

function _serializeDate(result: BYTES, date: Date) {
  result.push(TYPE_DATETIME << 3);

  /* 1 bajt, zona */
  let zone = date.getTimezoneOffset() / 15; /* pocet ctvrthodin */

  if (zone < 0) {
    zone += 256;
  } /* dvojkovy doplnek */
  result.push(zone);

  /* 4 bajty, timestamp */
  let ts = Math.round(date.getTime() / 1000);

  if (ts < 0 || ts >= Math.pow(2, 31)) {
    ts = -1;
  }
  if (ts < 0) {
    ts += Math.pow(2, 32);
  } /* dvojkovy doplnek */

  let tsData = _encodeInt(ts);

  while (tsData.length < 4) {
    tsData.push(0);
  } /* do 4 bajtu */

  _append(result, tsData);

  /* 5 bajtu, zbyle haluze */
  let year = date.getFullYear() - 1600;

  year = Math.max(year, 0);
  year = Math.min(year, 2047);

  let month = date.getMonth() + 1;
  let day = date.getDate();
  let dow = date.getDay();
  let hours = date.getHours();
  let minutes = date.getMinutes();
  let seconds = date.getSeconds();

  result.push(((seconds & 0x1f) << 3) | (dow & 0x07));
  result.push(((minutes & 0x3f) << 1) | ((seconds & 0x20) >> 5) | ((hours & 0x01) << 7));
  result.push(((hours & 0x1e) >> 1) | ((day & 0x0f) << 4));
  result.push(((day & 0x1f) >> 4) | ((month & 0x0f) << 1) | ((year & 0x07) << 5));
  result.push((year & 0x07f8) >> 3);
}

/**
 * Vrati aktualni hint, na zaklade "_path" a "_hints"
 */
function _getHint() {
  if (!_hints) {
    return null;
  }

  if (typeof _hints !== 'object') {
    return _hints;
  } /* skalarni varianta */

  return _hints && _hints[_path.join('.')];
}

/**
 * Runs `fn` with `hints` and an empty path, restoring the previous ones afterwards,
 * so a getter that calls `serialize` does not disturb the outer call.
 */
function _withHints<T>(hints: Hints | undefined, fn: () => T): T {
  const savedHints = _hints;
  const savedPath = _path;

  _hints = hints ?? null;
  _path = [];

  try {
    return fn();
  } finally {
    _hints = savedHints;
    _path = savedPath;
  }
}

export function serialize(data: any, hints?: Hints) {
  const result: BYTES = [];

  _withHints(hints, () => _serializeValue(result, data));

  return result;
}

/**
 * pokud string, pak typ (skalarni) hodnoty "data". Pokud objekt,
 * pak mnozina dvojic "cesta":"datovy typ"; cesta je teckami dodelena posloupnost
 * klicu a/nebo indexu v datech. Typ je "float" nebo "binary".
 */
export function serializeCall(method: string, args: any[], hints?: Hints) {
  if (!Array.isArray(args)) {
    throw new Error('FRPC call arguments must be an array');
  }

  const encodedMethod = _encodeUTF8(method);

  if (encodedMethod.length > 255) {
    throw new Error(`FRPC method name is longer than 255 bytes: ${method.slice(0, 32)}...`);
  }

  const result: BYTES = [0xca, 0x11, 0x02, 0x01, TYPE_CALL << 3, encodedMethod.length];
  _append(result, encodedMethod);

  _withHints(hints, () => {
    for (let i = 0; i < args.length; i++) {
      _path.push(i.toString());
      _serializeValue(result, args[i]);
      _path.pop();
    }
  });

  return result;
}

export function parse(data: Uint8Array) {
  // Why: copying first runs any caller code (e.g. a subclass getter) before the shared state changes, and
  // restoring the outer state keeps a parse nested in such code from corrupting the outer one.
  const bytes = Uint8Array.from(data);
  const outerData = _data;
  const outerPointer = _pointer;
  surrogateFlag = false;
  _pointer = 0;
  _data = bytes;

  try {
    return _parse();
  } finally {
    _data = outerData;
    _pointer = outerPointer;
  }
}

function _parse() {
  const magic1 = _getByte();
  const magic2 = _getByte();

  if (magic1 !== 0xca || magic2 !== 0x11) {
    throw new Error(`Missing FRPC magic`);
  }

  /* zahodit zbytek hlavicky */
  _getByte();
  _getByte();

  let first = _getInt(1);
  let type = first >> 3;

  if (type === TYPE_FAULT) {
    const num = _parseValue();
    const msg = _parseValue();

    throw new FrpcFault(Number(num), String(msg));
  }

  switch (type) {
    case TYPE_RESPONSE:
      const result = _parseValue();
      if (_pointer < _data.length) {
        throw new Error(`Garbage after FRPC data`);
      }
      return result;

    case TYPE_CALL:
      const nameLength = _getInt(1);
      let name = _decodeUTF8(nameLength);
      let params: any[] = [];

      while (_pointer < _data.length) {
        params.push(_parseValue());
      }

      return { method: name, params: params };

    default:
      throw new Error(`Unsupported TYPE ${type}`);
  }
}
