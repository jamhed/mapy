# mapy.cz interface library

To build this interface requires decoding `fastrpc` protocol (see `fastrpc.ts`), adopted by `mapy.cz` for RPC,
and encoding/decoding geo coordinates to/from strings (see `coords.ts`). Requires Node.js 20 or later.

## Routes on the map

Build route of given type (see `Route.RouteType`) from start point to end point on the map:

```ts
import { Route } from "mapycz-api";

const response = await Route.request(
  {x: 12.933840,y: 47.571277},
  {x:12.8870615, y:47.5015969},
  "turist2"
);
```

The reply must have an `altRoutes` array; the per-leg statuses inside it (`altRoutes[].routes[].routes[].status`) are
not checked. Each route's `altitude` carries `gain` and `loss`, filled from `elevationGain`/`elevationLoss` when the API
sends only those; when the API sends neither, both are 0.

## Point of interest

Look up POI by name (`count` defaults to 5 and `lang` to `"en"`):

```ts
import { Suggest } from "mapycz-api";

const results = await Suggest.request({
  phrase: "Watzmannhaus",
  lang: "en"
});
const obj = results[0].userData;
console.log(obj.longitude, obj.latitude, obj.id, obj.source);
```

Get details (Wikidata, mostly) for POI:

```ts
import { Detail } from "mapycz-api";

const source = "osm"; // see Suggest.request output
const id = 129440502; // see Suggest.request output

const details = await Detail.request(source, id, {
  "fetchPhoto": true, "ratios": ["default", "1x1", "16x9"],
  "wikimedia": true,
  "lang": ["en"]
});
```

## Errors

Every failed call rejects with `MapyError`, which has `method`, `status`, `statusMessage` and, when another error
caused it, `cause`:

- an HTTP error: its HTTP status;
- an error `status` (400 or above) in the reply, such as 404 for a removed POI: that status;
- an FRPC fault: its fault code and message;
- a network error, a timeout (`timeout` option of `xfrpc`, in milliseconds), a reply that cannot be decoded, or a reply
  without the expected data (a Detail reply without `poi`, a Route reply without `altRoutes`, a Suggest reply without
  a `result` array): status 0.

Error and invalid replies are never cached. A cache I/O error other than a miss rejects as it is.

## Cache

Requests take an optional cache (default `new FileCache('cache')`, which creates its directory if missing). Request
functions look an entry up with `get`, which resolves to `undefined` on a miss; a cached entry with an error status or
without the expected data counts as a miss and is overwritten. `FileCache` deletes a corrupt entry and treats it as a
miss, writes each entry atomically, and accepts only the 32-digit hex keys that `key()` makes.

To fetch one query again and overwrite its entry, wrap the cache in `RefreshCache`. A reply with status 404 or 410
deletes the entry, so refreshing a removed POI clears it:

```ts
import { Detail, FileCache, RefreshCache } from "mapycz-api";

const poi = await Detail.request("osm", 129440502, { lang: ["en"] }, new RefreshCache(new FileCache()));
```

## 0.4.0 breaking changes and migration

- Failures reject with `MapyError` instead of resolving with an error reply or rejecting with a plain `Error`:

  ```ts
  import { Detail, MapyError } from "mapycz-api";

  try {
    await Detail.request("osm", 1, { lang: ["en"] });
  } catch (e) {
    if (e instanceof MapyError && e.status === 404) console.log("POI removed");
    else throw e;
  }
  ```

- `Detail.request` rejects for a removed POI (status 404) instead of resolving with `undefined`.
- Route `altitude`: `gain` and `loss` are the canonical fields; `elevationGain` and `elevationLoss` are deprecated
  aliases. The legacy `altitude`, `geometryCode` and `lengths` fields are now optional.
- A custom `Cache` subclass gains `delete(key)`, and its `get(key)` must resolve to `undefined` on a miss: request
  functions no longer call `is(key)`.
- Cache writes are awaited, so a failed write rejects the request.
- `FileCache` creates its directory instead of throwing when it is missing.
- Node.js 20 or later is required.
- New exports: `Cache`, `InMemoryCache`, `FileCache`, `RefreshCache`, `MapyError` and the `Detail.Kind` type.
