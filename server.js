// Tiny airport server: serves the static client and proxies live data sources
// (ADS-B, TfL, METAR, flight routes) with small caches so every visitor
// shares one upstream request.
//
//   node server.js            → http://localhost:3000

import { createServer } from 'node:http'
import { readFile, stat } from 'node:fs/promises'
import { extname, join, normalize, sep } from 'node:path'
import { gzipSync } from 'node:zlib'
import { AIRPORT } from './public/js/airport.js'
import { fileURLToPath } from 'node:url'

const PORT = Number(process.env.PORT) || 3000
const ROOT = fileURLToPath(new URL('.', import.meta.url))
const PUBLIC = join(ROOT, 'public')
const UA = 'tiny-airport/0.1'

const ARP = AIRPORT.origin

// Ground vehicles and fixed transmitters that are not aircraft.
const NOT_AIRCRAFT_TYPES = new Set(['GND', 'TWR', 'SERV', 'TEST', 'BALL'])

const TFL_STOPS = AIRPORT.stations.flatMap((s) => s.stops.map((id) => ({ id, station: s.key })))

// ---- tiny cache helper -----------------------------------------------------

function cached(ttlMs, load) {
  let value = null
  let at = 0
  let inflight = null
  return async () => {
    if (value && Date.now() - at < ttlMs) return value
    if (!inflight) {
      inflight = load()
        .then((v) => {
          value = v
          at = Date.now()
          return v
        })
        .catch((err) => {
          console.warn(new Date().toISOString(), err.message)
          if (value) return { ...value, stale: true }
          throw err
        })
        .finally(() => (inflight = null))
    }
    return inflight
  }
}

async function getJson(url) {
  const res = await fetch(url, {
    headers: { 'user-agent': UA, accept: 'application/json' },
    signal: AbortSignal.timeout(10_000),
  })
  if (!res.ok) throw new Error(`${url} → HTTP ${res.status}`)
  return res.json()
}

// ---- data sources ------------------------------------------------------------

const aircraft = cached(2000, async () => {
  const data = await getJson(`https://opendata.adsb.fi/api/v2/lat/${ARP.lat}/lon/${ARP.lon}/dist/${AIRPORT.trafficRadiusNm}`)
  const list = []
  for (const a of data.aircraft || []) {
    if (a.lat == null || a.lon == null) continue
    if (NOT_AIRCRAFT_TYPES.has(a.t)) continue
    if (a.category && a.category.startsWith('C')) continue // surface vehicles, obstacles
    if (a.seen_pos > 60) continue
    const ground = a.alt_baro === 'ground'
    list.push({
      hex: a.hex,
      flight: (a.flight || '').trim() || null,
      reg: a.r || null,
      type: a.t || null,
      desc: a.desc || null,
      cat: a.category || null,
      lat: a.lat,
      lon: a.lon,
      ground,
      alt: ground ? 0 : typeof a.alt_baro === 'number' ? a.alt_baro : a.alt_geom ?? null,
      gs: a.gs ?? null,
      track: a.track ?? a.true_heading ?? a.mag_heading ?? null,
      vrate: a.baro_rate ?? a.geom_rate ?? null,
      squawk: a.squawk || null,
      age: a.seen_pos ?? a.seen ?? 0,
    })
  }
  if (process.env.DEMO) list.push(...demoTraffic(data.now))
  return { now: data.now, aircraft: list }
})

// Synthetic traffic for development at quiet hours (DEMO=1): arrivals on
// London City's steep 5.5° approach to runway 27, departures climbing out to
// the west, and one aircraft backtracking along the runway.
function demoTraffic(now) {
  const M_LON = 111_320 * Math.cos((ARP.lat * Math.PI) / 180)
  const ll = (x, y) => ({ lat: ARP.lat + y / 111_320, lon: ARP.lon + x / M_LON })
  // runway 09/27 in local metres, west end → east end
  const W = [-755, 32], E = [741, -43]
  const len = Math.hypot(E[0] - W[0], E[1] - W[1])
  const ux = (E[0] - W[0]) / len, uy = (E[1] - W[1]) / len
  const out = []
  const arrivals = [['CFE8478', 'E190'], ['KLC987', 'E175'], ['SWR46Z', 'BCS1'], ['LGL4593', 'DH8D']]
  arrivals.forEach(([cs, type], i) => {
    const d = 12000 - ((now * 62 + i * 3100) % 12000) // metres to the threshold
    const { lat, lon } = ll(E[0] + ux * d, E[1] + uy * d)
    out.push({ hex: 'd0a00' + i, flight: cs, reg: null, type, cat: 'A3', lat, lon, ground: false, alt: Math.round((d * Math.tan(0.096)) / 0.3048 + 40), gs: 122, track: 273, vrate: -1150, squawk: '4521', age: 0 })
  })
  const deps = [['CFE31V', 'E190'], ['CLH5KA', 'E190']]
  deps.forEach(([cs, type], i) => {
    const d = (now * 75 + i * 6000) % 12000
    const { lat, lon } = ll(W[0] - ux * d, W[1] - uy * d)
    out.push({ hex: 'd0b00' + i, flight: cs, reg: null, type, cat: 'A3', lat, lon, ground: false, alt: Math.round((d * 0.22) / 0.3048 + 50), gs: 150, track: 273, vrate: 2400, squawk: '6012', age: 0 })
  })
  const t = (now * 8) % (len - 200)
  const taxi = ll(W[0] + ux * (100 + t), W[1] + uy * (100 + t))
  out.push({ hex: 'd0c000', flight: 'OAW83K', reg: null, type: 'E290', cat: 'A3', ...taxi, ground: true, alt: 0, gs: 15, track: 93, vrate: 0, squawk: '2000', age: 0 })
  return out
}

const trains = cached(30_000, async () => {
  const results = await Promise.allSettled(
    TFL_STOPS.map(async (stop) => {
      const arrivals = await getJson(`https://api.tfl.gov.uk/StopPoint/${stop.id}/Arrivals`)
      return arrivals.map((a) => ({
        station: stop.station,
        line: a.lineId,
        platform: a.platformName,
        towards: (a.towards || a.destinationName || '').replace(/ (Underground|Rail|DLR) Station$/, ''),
        destination: (a.destinationName || '').replace(/ (Underground|Rail|DLR) Station$/, ''),
        expected: a.expectedArrival,
        vehicle: a.vehicleId,
        location: a.currentLocation,
      }))
    }),
  )
  const all = results.flatMap((r) => (r.status === 'fulfilled' ? r.value : []))
  if (results.every((r) => r.status === 'rejected')) throw new Error('TfL unavailable')
  all.sort((a, b) => a.expected.localeCompare(b.expected))
  return { fetched: new Date().toISOString(), arrivals: all }
})

const weather = cached(10 * 60_000, async () => {
  const [m] = await getJson(`https://aviationweather.gov/api/data/metar?ids=${AIRPORT.icao}&format=json`)
  if (!m) throw new Error('no METAR')
  return {
    raw: m.rawOb,
    time: m.reportTime,
    temp: m.temp,
    dewp: m.dewp,
    wdir: m.wdir,
    wspd: m.wspd,
    wgst: m.wgst ?? null,
    visib: m.visib,
    wx: m.wxString || '',
    cover: m.cover,
    clouds: m.clouds || [],
    qnh: m.altim,
  }
})

const routeCache = new Map()
async function route(callsign) {
  const hit = routeCache.get(callsign)
  if (hit && Date.now() - hit.at < 6 * 3600_000) return hit.value
  let value = null
  try {
    const data = await getJson(`https://api.adsbdb.com/v0/callsign/${encodeURIComponent(callsign)}`)
    const r = data?.response?.flightroute
    if (r) {
      const pick = (p) => p && { iata: p.iata_code, icao: p.icao_code, name: p.name, city: p.municipality, country: p.country_name }
      value = { airline: r.airline?.name || null, origin: pick(r.origin), destination: pick(r.destination) }
    }
  } catch {
    // unknown callsign or upstream failure: answer "no route"
  }
  routeCache.set(callsign, { at: Date.now(), value })
  if (routeCache.size > 5000) routeCache.delete(routeCache.keys().next().value)
  return value
}

// ---- http ---------------------------------------------------------------------

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
}

function send(res, status, body, type = 'application/json', extra = {}) {
  res.writeHead(status, { 'content-type': type, ...extra })
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body))
}

async function api(path, res) {
  try {
    if (path === '/api/aircraft') return send(res, 200, await aircraft(), undefined, { 'cache-control': 'no-store' })
    if (path === '/api/trains') return send(res, 200, await trains(), undefined, { 'cache-control': 'max-age=15' })
    if (path === '/api/weather') return send(res, 200, await weather(), undefined, { 'cache-control': 'max-age=300' })
    const m = path.match(/^\/api\/route\/([A-Z0-9]{2,8})$/i)
    if (m) return send(res, 200, { route: await route(m[1].toUpperCase()) }, undefined, { 'cache-control': 'max-age=3600' })
    send(res, 404, { error: 'not found' })
  } catch (err) {
    send(res, 502, { error: err.message })
  }
}

const DATA = join(ROOT, 'data')
const gzipCache = new Map() // path → { mtimeMs, body }

async function file(path, req, res) {
  // Only two trees are served: public/ at the root and data/ under /data/.
  const inData = path.startsWith('/data/')
  const base = inData ? DATA : PUBLIC
  const rel = inData ? path.slice('/data'.length) : path === '/' ? '/index.html' : path
  const full = normalize(join(base, rel))
  if (!full.startsWith(base + sep)) return send(res, 403, 'forbidden', 'text/plain')
  try {
    const s = await stat(full)
    if (!s.isFile()) throw new Error()
    const type = TYPES[extname(full)] || 'application/octet-stream'
    const headers = { 'cache-control': inData ? 'max-age=3600' : 'no-cache' }
    let body
    const compressible = /^(text|application\/json|image\/svg)/.test(type)
    if (compressible && /\bgzip\b/.test(req.headers['accept-encoding'] || '')) {
      const hit = gzipCache.get(full)
      if (hit && hit.mtimeMs === s.mtimeMs) body = hit.body
      else {
        body = gzipSync(await readFile(full))
        gzipCache.set(full, { mtimeMs: s.mtimeMs, body })
      }
      headers['content-encoding'] = 'gzip'
      headers.vary = 'accept-encoding'
    } else body = await readFile(full)
    send(res, 200, body, type, headers)
  } catch {
    send(res, 404, 'not found', 'text/plain')
  }
}

createServer((req, res) => {
  let path
  try {
    path = decodeURIComponent(new URL(req.url, 'http://x').pathname)
  } catch {
    return send(res, 400, 'bad request', 'text/plain') // malformed escape such as "/%"
  }
  if (path.includes('\0')) return send(res, 400, 'bad request', 'text/plain')
  if (path.startsWith('/api/')) return api(path, res)
  return file(path, req, res)
}).listen(PORT, () => console.log(`${AIRPORT.title} → http://localhost:${PORT}`))
