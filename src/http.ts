import type { Cache } from './cache';
import { MapyError } from './error';

/** `fetch` that rejects with `MapyError`: status 0 on a network error or timeout, else the HTTP status. */
export async function fetchOrFail(
  method: string,
  url: string | URL,
  init: RequestInit,
  cacher: Cache,
  key: string
) {
  let response: Response;
  try {
    response = await fetch(url, init);
  } catch (e) {
    throw new MapyError(method, 0, errorMessage(e), { cause: e });
  }
  if (!response.ok) await fail(method, response.status, response.statusText, cacher, key);
  return response;
}

/** Throws `MapyError` for an error `status` in `result`. */
export async function failOnErrorStatus(method: string, result: any, cacher: Cache, key: string) {
  const status = errorStatus(result);
  if (status !== undefined)
    await fail(method, status, String(result.statusMessage ?? ''), cacher, key);
}

/** On 404 or 410 deletes `key` first, so `RefreshCache` clears the entry of a removed object. */
async function fail(
  method: string,
  status: number,
  message: string,
  cacher: Cache,
  key: string
): Promise<never> {
  if (status === 404 || status === 410) await cacher.delete(key);
  throw new MapyError(method, status, message);
}

export function errorMessage(e: unknown) {
  return e instanceof Error ? e.message : String(e);
}

/** The `status` of a reply when it is a number >= 400. */
export function errorStatus(result: unknown): number | undefined {
  if (!isObject(result) || !('status' in result)) return undefined;
  const { status } = result;
  return typeof status === 'number' && status >= 400 ? status : undefined;
}

/** A plain record: a non-null object whose prototype is `Object.prototype` or null (not an array, Date, ...). */
export function isObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}
