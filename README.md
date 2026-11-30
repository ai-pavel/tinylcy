# Tiny LCY

A small live isometric model of London City Airport (LCY / EGLC), inspired by [Tiny SFO](https://tinysfo.com).
Aircraft (ADS-B), DLR trains (TfL), weather (METAR) and
time of day are live.

## Run

```sh
npm start              # http://localhost:3000  (Node 20+, no dependencies)
DEMO=1 npm start       # adds synthetic arrivals/departures — handy at night
PORT=4000 npm start
```

Deep links: `/?flight=CFE8478` selects and follows a flight (callsign,
registration or hex); `/?time=day|night|live&zoom=1.5&x=-700&y=300&rot=25`
sets the view (x/y are metres east/north of the aerodrome reference point);
`/?clean=1` shows the bare map without panels or aircraft.

## Deploy (Render)

`render.yaml` describes one always-on web service: smallest paid instance,
Frankfurt, health check on `/healthz`, `CLIENT_IP_HEADER=cf-connecting-ip` (the
visitor's address as Cloudflare reports it; `/api/whoami` shows what the server sees). In Render choose
**New → Blueprint**, pick this repository, and apply. Node is pinned by
`.node-version`. Run exactly one instance: caches and departure states live in
the server's memory. The route cache in `.cache/` is lost on each deploy and
refills within a couple of minutes.

## Layout

| Path | What |
|---|---|
| `server.js` | Static server + cached proxies: `/api/aircraft` (adsb.fi), `/api/trains` (TfL), `/api/arrivals` (inbound flights: ADS-B within 120 nm matched to usual routes, estimated times), `/api/weather` (aviationweather.gov), `/api/route/:callsign` (adsbdb) |
| `scripts/fetch-osm.mjs` | Rebuilds `data/eglc.json` from OpenStreetMap (`npm run map`) |
| `public/js/airport.js` | Everything airport-specific: reference point, map area, stations. Shared by client, server and map builder |
| `public/js/camera.js` | Isometric projection, pan/zoom/rotate |
| `public/js/map-layer.js` | Static map and night lights, rendered to offscreen canvases. All procedural from OSM: sun-cast shadows, glazing, rooftop plant, pitched house roofs, jet bridges, control tower, parked cars, stand and holding-point markings |
| `public/js/aircraft.js` | Aircraft tracking (dead reckoning + smoothing) and drawing |
| `public/js/tiles.js`, `tile-worker.js`, `tile-core.js` | The painted map is cut into 512 px tiles drawn by a Web Worker (on the page itself where worker canvases are missing, or with `?worker=0`). While the view is zoomed or turned the tiles on hand are shown transformed until the new ones arrive |
| `public/js/occlusion.js` | Puts aircraft and vehicles on the ground behind the buildings in front of them |
| `public/js/trains.js` | DLR trains on the map: finds the two running tracks in the OSM rails and places trains from TfL arrival predictions |
| `public/js/vehicles.js` | Ground traffic (set dressing, not live): service vehicles on airside roads, turnaround equipment round parked aircraft |
| `public/js/airlines.js` | Livery colours, aircraft dimensions |
| `public/js/sky.js` | Sun position, night tint, rain/snow/mist, cloud shadows |
| `public/js/main.js` | App loop, UI panels, input, collection |

## Data & attribution

Map data © OpenStreetMap contributors (ODbL). Aircraft: adsb.fi open data.
Routes: adsbdb. Trains: Powered by TfL Open Data. Weather: aviationweather.gov.
Not affiliated with London City Airport. Not for navigation.

## License

The code is under the MIT License (see `LICENSE`).

`data/eglc.json` is not covered by it: it is derived from OpenStreetMap and is
made available under the Open Database License (ODbL),
https://opendatacommons.org/licenses/odbl/ — © OpenStreetMap contributors.
The live data the site shows belongs to its sources and is subject to their
terms.
