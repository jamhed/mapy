import { randomBytes } from 'crypto';
import * as fs from 'fs';
import * as fsp from 'fs/promises';
import { md5 } from 'js-md5';
import path from 'path';
import logger from './logger';

export class Cache {
  key(obj: any) {
    return md5(JSON.stringify(obj));
  }
  /** Kept for backward compatibility; request functions call only `get`. */
  is(_key: string): boolean {
    return false;
  }
  /** Resolves to `undefined` on a miss. */
  async get(_key: string): Promise<any> {
    return undefined;
  }
  async set(_key: string, _value: any) {}
  async delete(_key: string) {}
}

export class InMemoryCache extends Cache {
  store: Record<string, any>;
  constructor() {
    super();
    this.store = {};
  }
  is(key: string): boolean {
    return key in this.store;
  }
  async get(key: string) {
    return this.store[key];
  }
  async set(key: string, value: any) {
    this.store[key] = value;
  }
  async delete(key: string) {
    delete this.store[key];
  }
}

const KEY_RE = /^[0-9a-f]{32}$/;

/** Stores each entry as a JSON file named by its key; creates the directory if missing. */
export class FileCache extends Cache {
  constructor(private cachePath: string = 'cache') {
    super();
    fs.mkdirSync(cachePath, { recursive: true });
  }
  is(key: string): boolean {
    return fs.existsSync(this.path(key));
  }
  path(key: string): string {
    // Why: keys become file names; anything but an md5 hex digest could escape the cache directory.
    if (!KEY_RE.test(key)) throw new Error(`invalid cache key: ${JSON.stringify(key)}`);
    return path.join(this.cachePath, key);
  }
  /** Resolves to `undefined` on a miss; a corrupt entry counts as a miss and is left for the refetch to overwrite. */
  async get(key: string) {
    logger.debug({ key }, 'cache read');
    let text: string;
    try {
      text = await fsp.readFile(this.path(key), 'utf8');
    } catch (e) {
      if (isNotFound(e)) return undefined;
      throw e;
    }
    try {
      return JSON.parse(text);
    } catch (e) {
      // Why: deleting here could remove a valid entry that a concurrent set renamed into place meanwhile.
      logger.warn({ key, error: String(e) }, 'corrupt cache entry ignored');
      return undefined;
    }
  }
  async set(key: string, value: any) {
    logger.debug({ key }, 'cache write');
    const target = this.path(key);
    const tmp = `${target}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
    try {
      await fsp.writeFile(tmp, JSON.stringify(value));
      await fsp.rename(tmp, target);
    } catch (e) {
      try {
        await fsp.rm(tmp, { force: true });
      } catch (cleanup) {
        logger.warn({ tmp, error: String(cleanup) }, 'cache temp file not removed');
      }
      throw e;
    }
  }
  async delete(key: string) {
    logger.debug({ key }, 'cache delete');
    await fsp.rm(this.path(key), { force: true });
  }
}

function isNotFound(e: unknown) {
  return typeof e === 'object' && e !== null && 'code' in e && e.code === 'ENOENT';
}

/** Wraps a cache so lookups always miss: the query is fetched again and its entry overwritten. */
export class RefreshCache extends Cache {
  constructor(private inner: Cache) {
    super();
  }
  key(obj: any) {
    return this.inner.key(obj);
  }
  async set(key: string, value: any) {
    return this.inner.set(key, value);
  }
  async delete(key: string) {
    return this.inner.delete(key);
  }
}
