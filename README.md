# ✈️ Tiny LCY

**A tiny live model of London City Airport, in the browser → [tinylcy.uk](https://tinylcy.uk)**

[![Tiny LCY: an isometric map of London City Airport with aircraft on the apron](assets/social-preview.jpg)](https://tinylcy.uk)

<sub>The aircraft in this picture are demo traffic: it was taken at night, when the airport is closed.</sub>

Real aircraft, DLR trains, weather and time of day, drawn as a small
isometric map you can pan, zoom and rotate.

- **Aircraft** from ADS-B receivers, with airline liveries. Only traffic
  using this airport is shown, not what passes overhead on its way to Heathrow.
- **DLR trains** through London City Airport, King George V and Pontoon
  Dock, placed from TfL's live arrival predictions.
- **Arrivals and departures** panels; click a flight to follow it.
- **Weather and light**: rain when it rains, windows lit after dark,
  shadows from where the sun really is.
- **Everything is drawn in code** from OpenStreetMap geometry: buildings,
  terraced houses, trees, parked cars, runway markings. There are no sprites
  and no painted tiles.

## Why

I saw [Tiny SFO](https://tinysfo.com) by Eliot Hertenstein on Hacker News and
could not stop playing with it. I live near London City Airport and my
daughter loves watching the planes from our window, so I wanted the same thing
for "our" airport. The idea is entirely his; thank you, Eliot.

## How it was made

This project was built with AI, and I would rather say so plainly.

- **Almost all of the code was written by Claude** (Anthropic's Claude Code),
  in one long conversation over a few days at the end of November 2026. I
  described what I wanted, looked at the result in the browser, and said what
  was wrong; Claude wrote the code, ran it, took screenshots in headless
  Chrome and fixed what it found.
- **I made the decisions**: which airport, what to show and what to cut, how
  it should look, when something was good enough. Much of the work was me
  saying things like "the trees look awful" or "trains drive over buildings".
- **The map is procedural.** We tried having an image model repaint map tiles,
  and tried generated ground textures. The repaints looked good one at a time
  but invented objects and did not match from tile to tile, so both were
  dropped. What you see is geometry from OpenStreetMap drawn with Canvas 2D.
- **No frameworks, no dependencies.** A small Node server and plain
  JavaScript modules in the browser. The map is cut into tiles painted by a
  Web Worker.

The commit history is the real record of how it went; every commit is
co-authored by Claude.

## What is real and what is not

| Live | Estimated | Set dressing |
|---|---|---|
| Aircraft positions, types and callsigns (adsb.fi) | Where a train is between stations: TfL gives arrival times, not positions | Service vehicles, baggage carts, steps |
| DLR arrival times (TfL) | Arrival times on the board: distance and speed, not a timetable | Parked cars, street lamps, lit windows |
| Weather (METAR), sun position | A flight's origin and destination: the usual route for its callsign (adsbdb) | Airline liveries: colours and simple tail art, drawn from memory |

The airport is closed overnight and from Saturday lunchtime to Sunday
lunchtime, so at those times there is little to see but trains.

## Run

```sh
npm start              # http://localhost:3000  (Node 22+, no dependencies)
DEMO=1 npm start       # adds synthetic arrivals/departures — handy at night
PORT=4000 npm start
```

Deep links: `/?flight=CFE8478` selects and follows a flight (callsign,
registration or hex); `/?time=day|night|live&zoom=1.5&x=-700&y=300&rot=25`
sets the view (x/y are metres east/north of the aerodrome reference point).
Press **H** on the page to hide the panels.

## Deploy (Render)

`render.yaml` describes one always-on web service: smallest paid instance,
Frankfurt, health check on `/healthz`, `CLIENT_IP_HEADER=cf-connecting-ip` (the
visitor's address as Cloudflare reports it; `/api/whoami` shows what the server sees). In Render choose
**New → Blueprint**, pick this repository, and apply. Node is pinned by
`.node-version`. Run exactly one instance: caches and departure states live in
the server's memory. The route cache in `.cache/` is lost on each deploy and
refills within a couple of minutes.

## Visit counts

The server counts page views and visitors per day itself: no cookies, no
third-party analytics. A visitor is an address hashed with a salt that lives
only in memory and changes daily. Set `STATS_KEY` and read
`/api/stats?key=<key>`; the day's running total is also written to the log
every hour, because `.cache/` does not survive a redeploy.

## Layout

| Path | What |
|---|---|
| `server.js` | Static server + cached proxies: `/api/aircraft` (adsb.fi), `/api/trains` (TfL), `/api/arrivals` (inbound flights: ADS-B within 120 nm matched to usual routes, estimated times), `/api/weather` (aviationweather.gov), `/api/route/:callsign` (adsbdb) |
| `scripts/fetch-osm.mjs` | Rebuilds `data/eglc.json` from OpenStreetMap (`npm run map`) |
| `public/js/airport.js` | Everything airport-specific: reference point, map area, stations. Shared by client, server and map builder |
| `public/js/camera.js` | Isometric projection, pan/zoom/rotate |
| `public/js/map-layer.js` | Static map and night lights, rendered to offscreen canvases. All procedural from OSM: sun-cast shadows, glazing, rooftop plant, pitched house roofs, parked cars, street lamps, stand and holding-point markings |
| `public/js/tree.js` | Trees: lobed crowns and conifers, also used to hide what stands behind them |
| `public/js/aircraft.js` | Aircraft tracking (dead reckoning + smoothing) and drawing |
| `public/js/tiles.js`, `tile-worker.js`, `tile-core.js` | The painted map is cut into 512 px tiles drawn by a Web Worker (on the page itself where worker canvases are missing, or with `?worker=0`). While the view is zoomed or turned the tiles on hand are shown transformed until the new ones arrive |
| `public/js/occlusion.js` | Puts aircraft and vehicles on the ground behind the buildings in front of them |
| `public/js/trains.js` | DLR trains on the map: finds the two running tracks in the OSM rails and places trains from TfL arrival predictions |
| `public/js/vehicles.js` | Ground traffic (set dressing, not live): service vehicles on airside roads, turnaround equipment round parked aircraft |
| `public/js/airlines.js` | Livery colours, aircraft dimensions |
| `public/js/sky.js` | Sun position, night tint, rain/snow/mist, cloud shadows |
| `public/js/main.js` | App loop, UI panels, input, collection |

## Data & attribution

- Map data © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors (ODbL)
- Aircraft: [adsb.fi](https://adsb.fi) open data
- Flight routes: [adsbdb](https://www.adsbdb.com)
- Trains: Powered by TfL Open Data
- Weather: METAR from aviationweather.gov

Not affiliated with London City Airport, TfL or Tiny SFO. Not for navigation.

## License

The code is under the MIT License (see `LICENSE`).

`data/eglc.json` is not covered by it: it is derived from OpenStreetMap and is
made available under the Open Database License (ODbL),
https://opendatacommons.org/licenses/odbl/ — © OpenStreetMap contributors.
The live data the site shows belongs to its sources and is subject to their
terms.
