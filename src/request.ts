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

export async function xfrpc(
  method: string,
  args: any[] = [],
  options: Partial<Options> = {},
  cacher: Cache = new FileCache()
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
  // Why: older versions cached error replies; such an entry is a miss and gets overwritten.
  if (cached !== undefined && errorStatus(cached) === undefined) return cached;

  const response = await fetch(_options.url, {
    body: new Uint8Array(serializeCall(method, args, _options.hints)),
    method: 'POST',
    headers,
    signal: _options.timeout > 0 ? AbortSignal.timeout(_options.timeout) : undefined
  });
  if (!response.ok) {
    throw new MapyError(method, response.status, response.statusText);
  }

  const result = parseReply(method, new Uint8Array(await response.arrayBuffer()));
  const status = errorStatus(result);
  if (status !== undefined) {
    throw new MapyError(method, status, String(result.statusMessage ?? ''));
  }
  await cacher.set(key, result);
  return result;
}

/**
 * A mapy.cz call that failed: HTTP error, an error `status` in the reply (e.g. 404 for a removed POI),
 * or an FRPC fault (`status` is its fault code, `statusMessage` its fault message).
 */
export class MapyError extends Error {
  readonly method: string;
  readonly status: number;
  readonly statusMessage: string;
  constructor(method: string, status: number, statusMessage: string) {
    super(`mapy.cz ${method}: ${status} ${statusMessage}`.trim());
    this.name = 'MapyError';
    this.method = method;
    this.status = status;
    this.statusMessage = statusMessage;
  }
}

function parseReply(method: string, data: Uint8Array) {
  try {
    return parse(data);
  } catch (e) {
    if (e instanceof FrpcFault) throw new MapyError(method, e.faultCode, e.faultMessage);
    throw e;
  }
}

function errorStatus(result: unknown): number | undefined {
  if (typeof result !== 'object' || result === null || !('status' in result)) return undefined;
  const { status } = result;
  return typeof status === 'number' && (status < 200 || status >= 300) ? status : undefined;
}
