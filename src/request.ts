import { Cache, FileCache } from './cache';
import { FrpcFault, type Hints, parse, serializeCall } from './fastrpc';

export interface FetchOptions {
  cache: Cache;
}

export interface Header {
  name: string;
  value: string;
}

export interface Options {
  /** Request timeout in milliseconds; 0 means none. */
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

/**
 * Calls `method`; a cached reply is returned unless it has an error status or fails `validate`.
 * A fetched reply that fails `validate` is not cached and throws `MapyError` with status 0 and `invalidMessage`.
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

  const headers: any = {
    Accept: 'application/x-frpc',
    'Content-Type': 'application/x-frpc'
  };
  for (let index = 0; index < _options.headers.length; index++) {
    const { name, value } = _options.headers[index];
    headers[name] = value;
  }

  const key = cacher.key({ ..._options, ...{ method, args } });
  const cached = await cacher.get(key);
  // Why: older versions cached error and invalid replies; such an entry is a miss and gets overwritten.
  if (cached !== undefined && errorStatus(cached) === undefined && validate(cached)) return cached;

  const response = await fetchOrFail(method, _options.url, {
    body: new Uint8Array(serializeCall(method, args, _options.hints)),
    method: 'POST',
    headers,
    signal: _options.timeout > 0 ? AbortSignal.timeout(_options.timeout) : undefined
  });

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

/** `fetch` that rejects with `MapyError`: status 0 on a network error or timeout, else the HTTP status. */
export async function fetchOrFail(method: string, url: string | URL, init?: RequestInit) {
  let response: Response;
  try {
    response = await fetch(url, init);
  } catch (e) {
    throw new MapyError(method, 0, errorMessage(e), { cause: e });
  }
  if (!response.ok) throw new MapyError(method, response.status, response.statusText);
  return response;
}

/** Throws `MapyError` for an error `status` in `result`; on 404 or 410 deletes `key` first, so `RefreshCache` clears it. */
export async function failOnErrorStatus(method: string, result: any, cacher: Cache, key: string) {
  const status = errorStatus(result);
  if (status === undefined) return;
  if (status === 404 || status === 410) await cacher.delete(key);
  throw new MapyError(method, status, String(result.statusMessage ?? ''));
}

// Why: the es2020 lib types Error without ErrorOptions; Node >= 16.9 accepts { cause }.
const ErrorWithOptions: new (message: string, options?: { cause?: unknown }) => Error = Error;

/**
 * A mapy.cz call that failed: HTTP error, an error `status` in the reply (e.g. 404 for a removed POI),
 * or an FRPC fault (`status` is its fault code, `statusMessage` its fault message).
 */
export class MapyError extends ErrorWithOptions {
  declare readonly cause?: unknown;
  readonly method: string;
  readonly status: number;
  readonly statusMessage: string;
  constructor(
    method: string,
    status: number,
    statusMessage: string,
    options?: { cause?: unknown }
  ) {
    super(`mapy.cz ${method}: ${status} ${statusMessage}`.trim(), options);
    this.name = 'MapyError';
    this.method = method;
    this.status = status;
    this.statusMessage = statusMessage;
  }
}

export function errorMessage(e: unknown) {
  return e instanceof Error ? e.message : String(e);
}

/** The `status` of a reply when it is a number >= 400. */
export function errorStatus(result: unknown): number | undefined {
  if (typeof result !== 'object' || result === null || !('status' in result)) return undefined;
  const { status } = result;
  return typeof status === 'number' && status >= 400 ? status : undefined;
}
