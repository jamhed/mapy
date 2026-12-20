import { type Cache, FileCache } from './cache';
import { baseUrl } from './config';
import logger from './logger';
import { MapyError } from './error';
import { errorMessage, failOnErrorStatus, fetchOrFail } from './http';

export async function request(
  params: Partial<Request> = {},
  cacher: Cache = new FileCache()
): Promise<Result[]> {
  const merged = { count: 5, lang: 'en', ...params };
  const url = new URL(baseUrl + '/suggest');
  for (const [name, value] of Object.entries(merged)) {
    if (value !== undefined && value !== null) url.searchParams.set(name, String(value));
  }
  // Why: the query URL is what is fetched; JSON of the params would map NaN and Infinity to null.
  const key = cacher.key({ request: url.href });
  const cached = await cacher.get(key);
  if (Array.isArray(cached)) return cached;
  logger.debug({ url }, 'fetching');
  const response = await fetchOrFail('suggest', url, {}, cacher, key);
  let body: Response;
  try {
    body = await response.json();
  } catch (e) {
    throw new MapyError('suggest', 0, errorMessage(e), { cause: e });
  }
  await failOnErrorStatus('suggest', body, cacher, key);
  if (!Array.isArray(body?.result)) throw new MapyError('suggest', 0, 'no result array in reply');
  await cacher.set(key, body.result);
  return body.result;
}

export interface Request {
  count: number;
  phrase: string;
  lang: string;
}

export interface Response {
  deletedFromBack: number;
  hasCategory: number;
  hasGeo: number;
  hasService: number;
  id: string;
  queryType: string;
  result: Result[];
  sortToUserOnCategory: boolean;
}

export interface Result {
  category: string;
  highlight: any[];
  sentence: string;
  userData: UserData;
}

export interface UserData {
  badge: number;
  bbox: number[];
  correctedResult: boolean;
  country: string;
  countryId: number;
  district: string;
  enabled: boolean;
  evidenceNumber: string;
  hasAddress: boolean;
  highlight: number[];
  highlightSecond: any[];
  houseNumber: string;
  iconType: string;
  id: number;
  img: string;
  importance: number;
  latitude: number;
  longitude: number;
  mmid: string;
  mmsource: string;
  mmtype: string;
  muniId: string;
  municipality: string;
  nuts: string;
  poiType: string;
  poiTypeId: number;
  popularity: number;
  premiseIds: any[];
  profileQuality: number;
  quarter: string;
  region: string;
  relevance: number;
  resultType: string;
  ruianId: number;
  source: string;
  street: string;
  streetNumber: string;
  suggestFirstRow: string;
  suggestSecondRow: string;
  suggestThirdRow: string;
  ward: string;
  wikiId: string;
  zipCode: string;
}
