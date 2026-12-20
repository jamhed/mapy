import { Cache, FileCache } from './cache';
import { MapyError } from './error';
import { FrpcFault, type Hints, parse, serializeCall } from './fastrpc';
import { errorMessage, errorStatus, failOnErrorStatus, fetchOrFail } from './http';

export { MapyError };

export interface FetchOptions {
  cache: Cache;
}

export interface Header {
  name: string;
  value: string;
}

export interface Options {
  /** Request timeout in whole milliseconds, at most 2147483647; 0 means none. */
  timeout: number;
  hints: Hints;
  url: string;
  /** Unused in Node. */
  hashId: string;
  headers: Array<Header>;
  type: 'frpc';
  /** Unused in Node. */
  withCredentials: boolean;
}

const OPTIONS: Options = {
  timeout: 0,
  hints: {},
  url: '/RPC2',
  hashId: '',
  headers: [],
  type: 'frpc',
  withCredentials: true
};

const MAX_TIMEOUT = 2147483647;

/**
 * Calls `method`; a cached reply is returned unless it has an error status or fails `validate`.
 * A fetched reply that fails `validate` is not cached and throws `MapyError` with status 0 and `invalidMessage`.
 * The cache key is derived from the encoded call, `url` and `headers`.
 */
export async function xfrpc(
  method: string,
  args: any[] = [],
  options: Partial<Options> = {},
  cacher: Cache = new FileCache(),
  validate: (result: any) => boolean = () => true,
  invalidMessage = 'invalid reply'
) {
  const _options = { ...OPTIONS, ...options };
  const timeout = _options.timeout ?? 0;
  if (!Number.isInteger(timeout) || timeout < 0 || timeout > MAX_TIMEOUT) {
    throw new MapyError(
      method,
      0,
      `timeout must be an integer from 0 to ${MAX_TIMEOUT}: ${timeout}`
    );
  }

  let body: Uint8Array<ArrayBuffer>;
  try {
    body = new Uint8Array(serializeCall(method, args, _options.hints));
  } catch (e) {
    throw new MapyError(method, 0, errorMessage(e), { cause: e });
  }

  const headers: Record<string, string> = {
    Accept: 'application/x-frpc',
    'Content-Type': 'application/x-frpc'
  };
  const extraHeaders = _options.headers ?? [];
  for (const { name, value } of extraHeaders) {
    headers[name] = value;
  }

  // Why: JSON would map null, NaN and Infinity arguments to one key; the encoded call keeps them apart.
  const key = cacher.key({ url: _options.url, headers: extraHeaders, call: toHex(body) });
  const cached = await cacher.get(key);
  // Why: older versions cached error and invalid replies; such an entry is a miss and gets overwritten.
  if (cached !== undefined && errorStatus(cached) === undefined && validate(cached)) return cached;

  let signal: AbortSignal | undefined;
  try {
    signal = timeout > 0 ? AbortSignal.timeout(timeout) : undefined;
  } catch (e) {
    throw new MapyError(method, 0, errorMessage(e), { cause: e });
  }
  const response = await fetchOrFail(
    method,
    _options.url,
    { body, method: 'POST', headers, signal },
    cacher,
    key
  );

  let result;
  try {
    result = parse(new Uint8Array(await response.arrayBuffer()));
  } catch (e) {
    if (e instanceof FrpcFault) {
      throw new MapyError(method, e.faultCode, e.faultMessage, { cause: e });
    }
    throw new MapyError(method, 0, errorMessage(e), { cause: e });
  }
  await failOnErrorStatus(method, result, cacher, key);
  if (!validate(result)) throw new MapyError(method, 0, invalidMessage);
  await cacher.set(key, result);
  return result;
}

function toHex(bytes: Uint8Array) {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}
