import { Cache, FileCache } from './cache';
import { baseUrl } from './config';
import { Coord } from './coords';
import { isObject } from './http';
import { xfrpc } from './request';

export interface Point {
  source?: string;
  id?: number;
  x: number;
  y: number;
}

function makeSource(p: Point) {
  if (!p.id || !p.source) {
    return { source: 'coor', id: [p.x, p.y].join(',') };
  }
  return { source: p.source, id: p.id };
}

export interface Options {
  tollExcludeCountries: string[];
  isPlanable: boolean;
  publicPlanable: boolean;
  useTraffic: boolean;
  alter: boolean;
}

const routeTypeMap = {
  fast_toll: 111,
  fast: 112,
  short: 113,
  short_toll: 114,
  bike1: 121,
  bike2: 122,
  bike3: 123,
  turist1: 131,
  turist2: 132,
  bus: 191
};

type ValueAsKey<T> = keyof T;
export type RouteType = ValueAsKey<typeof routeTypeMap>;

export function routeType(criterion: RouteType) {
  return routeTypeMap[criterion];
}

export async function request(
  startPoint: Point,
  endPoint: Point,
  criterion: RouteType,
  options: Partial<Options> = {},
  cacher: Cache = new FileCache()
): Promise<Response> {
  const start = Coord.toString([new Coord(startPoint.x, startPoint.y)]);
  const end = Coord.toString([new Coord(endPoint.x, endPoint.y)]);

  const response: Response = await xfrpc(
    'alterRoute',
    [
      [
        {
          ...makeSource(startPoint),
          ...{ geometry: start, routeParams: { criterion: routeType(criterion) } }
        },
        { ...makeSource(endPoint), ...{ geometry: end } }
      ],
      {
        ...{
          tollExcludeCountries: [],
          isPlanable: true,
          publicPlanable: true,
          useTraffic: false,
          alter: true
        },
        ...options
      }
    ],
    { url: baseUrl + '/tplanner' },
    cacher,
    (r) =>
      Array.isArray(r?.altRoutes) &&
      r.altRoutes.every(
        (route: unknown) =>
          isObject(route) && (route.altitude === undefined || isObject(route.altitude))
      ),
    'altRoutes is not an array of objects with an optional altitude object'
  );
  for (const route of response.altRoutes) {
    if (isObject(route.altitude)) route.altitude = normalizeAltitude(route.altitude);
  }
  return response;
}

/** Fills `gain`/`loss` and the deprecated `elevationGain`/`elevationLoss` from whichever the API sent. */
export function normalizeAltitude(altitude: Partial<Altitude>): Altitude {
  const gain = altitude.gain ?? altitude.elevationGain ?? 0;
  const loss = altitude.loss ?? altitude.elevationLoss ?? 0;
  return { ...altitude, gain, loss, elevationGain: gain, elevationLoss: loss };
}

export interface Response {
  status: number;
  statusMessage: string;
  altRoutes: AltRoute[];
  planableCriterions: number[];
}

export interface AltRoute {
  totalTime: number;
  totalLength: number;
  countryData: CountryDaum[];
  routes: Route[];
  popupIndex: number;
  popupMark: number[];
  popupAzimuth: number;
  routeWaypoints: string;
  /** Absent when the API sends no elevation profile. */
  altitude?: Altitude;
}

export interface CountryDaum {
  iso3: string;
  payedLength: number;
  totalLength: number;
  name: string;
}

export interface Route {
  source: string;
  id: number;
  geometry: string;
  routeParams?: RouteParams;
  name: string;
  commerce: Commerce;
  routes: Route2[];
}

export interface RouteParams {
  criterion: number;
}

export interface Commerce {
  country: string;
  areaTypes?: string[];
}

export interface Route2 {
  data: Data;
  status: number;
  statusMessage: string;
}

export interface Data {
  id: any;
  length: number;
  time: number;
  status: number;
  geometry: string;
  closures: any[];
  warnings: any[];
  pois: any[];
  poisTitle: string;
}

export interface Altitude {
  /** Total ascent in metres. */
  gain: number;
  /** Total descent in metres. */
  loss: number;
  /** @deprecated Use `gain`. */
  elevationGain: number;
  /** @deprecated Use `loss`. */
  elevationLoss: number;
  min?: number;
  max?: number;
  length?: number;
  data?: AltitudePoint[];
  /** Legacy API only. */
  altitude?: number[];
  /** Legacy API only. */
  geometryCode?: string;
  /** Legacy API only. */
  lengths?: number[];
}

export interface AltitudePoint {
  lon: number;
  lat: number;
  alt: number;
  niceAlt: number;
  dist: number;
}
