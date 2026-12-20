import * as fs from 'fs';
import * as fsp from 'fs/promises';
import { md5 } from 'js-md5';
import path from 'path';
import logger from './logger';

export class Cache {
  key(obj: any) {
    return md5(JSON.stringify(obj));
  }
  is(_key: string): boolean {
    return false;
  }
  async get(_key: string): Promise<any> {}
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

export class FileCache extends Cache {
  constructor(private cachePath: string = 'cache') {
    super();
    if (!fs.existsSync(cachePath)) throw Error(`cache path:${cachePath} doesn't exist`);
  }
  is(key: string): boolean {
    return fs.existsSync(this.path(key));
  }
  path(key: string): string {
    return path.join(this.cachePath, key);
  }
  async get(key: string) {
    logger.debug({ key }, 'cache read');
    const buffer = await fsp.readFile(this.path(key), 'utf8');
    return JSON.parse(buffer);
  }
  async set(key: string, value: any) {
    logger.debug({ key }, 'cache write');
    return fsp.writeFile(this.path(key), JSON.stringify(value));
  }
  async delete(key: string) {
    logger.debug({ key }, 'cache delete');
    await fsp.rm(this.path(key), { force: true });
  }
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
