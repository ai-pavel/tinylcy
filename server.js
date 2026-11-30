// Tiny airport server: serves the static client and proxies live data sources
// (ADS-B, TfL, METAR, flight routes) with small caches so every visitor
// shares one upstream request.
//
//   node server.js            → http://localhost:3000

import { createServer } from 'node:http'
import { mkdir, readdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { writeFileSync, mkdirSync } from 'node:fs'
import { extname, join, normalize, sep } from 'node:path'
import { brotliCompress, gzip, constants as zlib } from 'node:zlib'
import { promisify } from 'node:util'
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { AIRPORT } from './public/js/airport.js'
import { fileURLToPath } from 'node:url'

const PORT = Number(process.env.PORT) || 3000
const ROOT = fileURLToPath(new URL('.', import.meta.url))
const PUBLIC = join(ROOT, 'public')
const UA = 'tiny-airport/0.1'

const ARP = AIRPORT.origin
const M_LON = 111_320 * Math.cos((ARP.lat * Math.PI) / 180) // metres per degree of longitude here

// Ground vehicles and fixed transmitters that are not aircraft.
const NOT_AIRCRAFT_TYPES = new Set(['GND', 'TWR', 'SERV', 'TEST', 'BALL'])

const TFL_STOPS = AIRPORT.stations.flatMap((s) => s.stops.map((id) => ({ id, station: s.key })))

// ---- cached sources ---------------------------------------------------------

// A value fetched from somewhere slow, shared by every visitor.
//
//  - Once it has a value, a request never waits: it gets what is on hand.
//  - While anybody is asking, the value is refreshed every `ttlMs` behind the
//    scenes; when nobody has asked for a while the refreshing stops.
//  - After a failure the next attempt waits longer each time (up to a minute),
//    so a source that is down is not hammered.
function cached(name, ttlMs, load) {
  let value = null
  let at = 0
  let inflight = null
  let failures = 0
  let retryAt = 0
  let lastAsked = 0
  let timer = null
  const keepWarm = Math.max(3 * ttlMs, 20_000)

  const refresh = () => {
    if (!inflight) {
      inflight = load()
        .then((v) => {
          value = v
          at = Date.now()
          failures = 0
          retryAt = 0
          return v
        })
        .catch((err) => {
          failures++
          retryAt = Date.now() + Math.min(60_000, 2000 * 2 ** (failures - 1))
          console.warn(new Date().toISOString(), `${name}: ${err.message} (attempt ${failures})`)
          throw err
        })
        .finally(() => (inflight = null))
    }
    return inflight
  }
  const schedule = () => {
    if (timer) return
    timer = setTimeout(() => {
      timer = null
      if (Date.now() - lastAsked > keepWarm) return // nobody is watching
      refresh().catch(() => {})
      schedule()
    }, Math.max(ttlMs, retryAt - Date.now()))
    timer.unref()
  }

  const get = async () => {
    lastAsked = Date.now()
    schedule()
    if (value) {
      if (Date.now() - at >= ttlMs && Date.now() >= retryAt) refresh().catch(() => {})
      return value
    }
    if (Date.now() < retryAt) throw new Error(`${name} is unavailable, retrying shortly`)
    return refresh()
  }
  get.age = () => (at ? (Date.now() - at) / 1000 : 0) // seconds since the value on hand was fetched
  get.stale = () => at > 0 && Date.now() - at > Math.max(4 * ttlMs, 30_000)
  return get
}

// A simple allowance: `perMinute` on average, `burst` at once. Used per
// visitor for the API and overall for lookups sent on to other services.
const buckets = new Map()
function allow(key, perMinute, burst) {
  const now = Date.now()
  const b = buckets.get(key) || { tokens: burst, at: now }
  b.tokens = Math.min(burst, b.tokens + ((now - b.at) / 60_000) * perMinute)
  b.at = now
  buckets.set(key, b)
  if (b.tokens < 1) return false
  b.tokens--
  return true
}
setInterval(() => {
  const old = Date.now() - 10 * 60_000
  for (const [k, b] of buckets) if (b.at < old) buckets.delete(k)
}, 60_000).unref()

async function getJson(url) {
  const host = new URL(url).host
  try {
    const res = await fetch(url, {
      headers: { 'user-agent': UA, accept: 'application/json' },
      signal: AbortSignal.timeout(10_000),
    })
    if (!res.ok) throw new Error(`${url} → HTTP ${res.status}`)
    const json = await res.json()
    count(stats.upstreamOk, host)
    return json
  } catch (err) {
    count(stats.upstreamFail, host)
    throw err
  }
}

// adsb.fi allows one request a second: requests are spaced out, never bunched.
// Its v3 endpoint names the list `ac` and gives `now` in milliseconds.
let adsbfiNext = 0
async function adsbfi(path) {
  const wait = Math.max(0, adsbfiNext - Date.now())
  adsbfiNext = Math.max(Date.now(), adsbfiNext) + 1200
  if (wait) await new Promise((r) => setTimeout(r, wait))
  const data = await getJson(`https://opendata.adsb.fi/api/v3/${path}`)
  return { now: data.now / 1000, aircraft: data.ac || [] }
}

// ---- what the server is doing, one log line a minute ------------------------

const newStats = () => ({ api: 0, files: 0, limited: 0, errors: 0, bytes: 0, visitors: new Set(), upstreamOk: {}, upstreamFail: {}, lag: 0 })
let stats = newStats()
const count = (bag, key) => (bag[key] = (bag[key] || 0) + 1)
let lagTick = performance.now()
setInterval(() => {
  // how late this timer fires is how long something held the event loop
  const now = performance.now()
  stats.lag = Math.max(stats.lag, now - lagTick - 500)
  lagTick = now
}, 500).unref()
setInterval(() => {
  const s = stats
  stats = newStats()
  if (s.visitors.size) today().peak = Math.max(today().peak, s.visitors.size)
  if (!s.api && !s.files) return // nobody came by: nothing to say
  const bag = (b) => Object.entries(b).map(([k, v]) => `${k.replace('opendata.', '').replace('api.', '')}:${v}`).join(' ') || '-'
  console.log(
    `${new Date().toISOString()} 1m: requests ${s.api + s.files} (api ${s.api}, files ${s.files}), visitors ${s.visitors.size}, ` +
      `429s ${s.limited}, 5xx ${s.errors}, sent ${(s.bytes / 1e6).toFixed(1)} MB, upstream ok ${bag(s.upstreamOk)} failed ${bag(s.upstreamFail)}, ` +
      `loop lag ${Math.round(s.lag)} ms, memory ${Math.round(process.memoryUsage.rss() / 1e6)} MB`,
  )
}, 60_000).unref()

// ---- data sources ------------------------------------------------------------

// Is this aircraft anything to do with this airport? London's sky is full of
// traffic for Heathrow and elsewhere passing overhead: only these are shown.
//  - on the ground here;
//  - a flight the arrivals or departures board has matched to this airport;
//  - low and close: on the approach or the climb-out, whatever its route.
// Once shown, an aircraft stays for a couple of minutes, so that one hovering
// about a limit does not blink in and out.
const boardFlights = new Set() // hex codes on the arrivals and departures boards
const shownUntil = new Map() // hex → time until which it is kept
const NEAR_NM = 6, LOW_FT = 3500
function ours(a, ground) {
  const nm = Math.hypot((ARP.lon - a.lon) * M_LON, (ARP.lat - a.lat) * 111_320) / 1852
  const alt = ground ? 0 : typeof a.alt_baro === 'number' ? a.alt_baro : a.alt_geom ?? 99999
  const now = Date.now()
  if (process.env.ALL_TRAFFIC || (ground ? nm < 2 : boardFlights.has(a.hex) || (nm < NEAR_NM && alt < LOW_FT))) {
    shownUntil.set(a.hex, now + 120_000)
    return true
  }
  if (shownUntil.get(a.hex) > now && nm < NEAR_NM * 2) return true
  shownUntil.delete(a.hex)
  return false
}

const aircraft = cached('aircraft', 4000, async () => {
  const data = await adsbfi(`lat/${ARP.lat}/lon/${ARP.lon}/dist/${AIRPORT.trafficRadiusNm}`)
  const list = []
  for (const a of data.aircraft || []) {
    if (a.lat == null || a.lon == null) continue
    if (NOT_AIRCRAFT_TYPES.has(a.t)) continue
    if (a.category && a.category.startsWith('C')) continue // surface vehicles, obstacles
    if (a.seen_pos > 60) continue
    const ground = a.alt_baro === 'ground'
    if (!ours(a, ground)) continue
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
      track: a.track ?? null, // direction of travel over the ground
      heading: a.true_heading ?? a.mag_heading ?? null, // where the nose points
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
  // three aircraft parked on stands 3, 6 and 22
  for (const [i, [cs, type, x, y]] of [['CFE21P', 'E190', -435.8, -100.3], ['SWR45K', 'BCS1', -565.5, -92.5], ['KLC70M', 'E175', -256.4, -124.4]].entries()) {
    out.push({ hex: 'd0d00' + i, flight: cs, reg: null, type, cat: 'A3', ...ll(x, y), ground: true, alt: 0, gs: 0, track: null, vrate: 0, squawk: '2000', age: 0 })
  }
  const t = (now * 8) % (len - 200)
  const taxi = ll(W[0] + ux * (100 + t), W[1] + uy * (100 + t))
  out.push({ hex: 'd0c000', flight: 'OAW83K', reg: null, type: 'E290', cat: 'A3', ...taxi, ground: true, alt: 0, gs: 15, track: 93, vrate: 0, squawk: '2000', age: 0 })
  return out
}

const trains = cached('trains', 30_000, async () => {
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

const weather = cached('weather', 10 * 60_000, async () => {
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

// ---- flight routes ---------------------------------------------------------

// callsign → { at, ttl, value }. Answers are kept for six hours and saved to
// disk, so a restart does not have to ask for them all again.
const routeCache = new Map()
const routeLookups = new Map() // callsign → lookup in progress
const ROUTE_FILE = join(ROOT, '.cache', 'routes.json')
const ROUTE_TTL = 6 * 3600_000
let routesDirty = false

const knownRoute = (callsign) => {
  const hit = routeCache.get(callsign)
  return hit && Date.now() - hit.at < hit.ttl ? hit : null
}

// The usual route of a callsign: { airline, origin, destination }, null when
// there is none on record, or undefined when it could not be looked up now.
function route(callsign) {
  const hit = knownRoute(callsign)
  if (hit) return Promise.resolve(hit.value)
  if (routeLookups.has(callsign)) return routeLookups.get(callsign)
  // every visitor together may send only so many lookups on to adsbdb
  if (!allow('adsbdb', 60, 30)) return Promise.resolve(undefined)
  const lookup = (async () => {
    let value = null
    let ttl = ROUTE_TTL
    try {
      const res = await fetch(`https://api.adsbdb.com/v0/callsign/${encodeURIComponent(callsign)}`, {
        headers: { 'user-agent': UA, accept: 'application/json' },
        signal: AbortSignal.timeout(10_000),
      })
      count(res.ok || res.status === 404 ? stats.upstreamOk : stats.upstreamFail, 'adsbdb.com')
      if (res.ok) {
        const r = (await res.json())?.response?.flightroute
        if (r) {
          const pick = (p) => p && { iata: p.iata_code, icao: p.icao_code, name: p.name, city: p.municipality, country: p.country_name }
          value = { airline: r.airline?.name || null, origin: pick(r.origin), destination: pick(r.destination) }
        }
      } else if (res.status !== 404) throw new Error(`HTTP ${res.status}`) // 404: no such callsign on record
    } catch {
      ttl = 10 * 60_000 // could not ask: say "unknown" for now and try again later
    }
    routeCache.set(callsign, { at: Date.now(), ttl, value })
    if (routeCache.size > 5000) routeCache.delete(routeCache.keys().next().value)
    if (ttl === ROUTE_TTL) routesDirty = true
    return value
  })().finally(() => routeLookups.delete(callsign))
  routeLookups.set(callsign, lookup)
  return lookup
}

// Looks up several callsigns, a few at a time.
async function routes(callsigns, atOnce = 4) {
  const todo = [...new Set(callsigns)]
  await Promise.all(Array.from({ length: Math.min(atOnce, todo.length) }, async () => {
    while (todo.length) await route(todo.shift())
  }))
}

const routesToSave = () => JSON.stringify([...routeCache].filter(([, e]) => e.ttl === ROUTE_TTL && Date.now() - e.at < e.ttl))
async function loadRoutes() {
  try {
    for (const [cs, e] of JSON.parse(await readFile(ROUTE_FILE, 'utf8'))) if (Date.now() - e.at < e.ttl) routeCache.set(cs, e)
    console.log(`routes: ${routeCache.size} loaded from disk`)
  } catch {
    // no saved routes yet
  }
}
async function saveRoutes() {
  if (!routesDirty) return
  routesDirty = false
  try {
    await mkdir(join(ROOT, '.cache'), { recursive: true })
    await writeFile(ROUTE_FILE + '.tmp', routesToSave())
    await rename(ROUTE_FILE + '.tmp', ROUTE_FILE)
  } catch (err) {
    console.warn('routes: could not save:', err.message)
  }
}
setInterval(saveRoutes, 30_000).unref()

// ---- visits -----------------------------------------------------------------

// A count of visits per day, kept without cookies or any third party.
//  - A view is a request for the page itself by something that looks like a browser.
//  - A visitor is counted once a day: the address is hashed with a random salt
//    that lives only in memory and changes daily, so neither the address nor a
//    lasting identifier is ever stored.
//  - Referrers are kept as host names only; countries come from Cloudflare.
// Read it at /api/stats?key=…, with the key set in STATS_KEY.
const VISITS_FILE = join(ROOT, '.cache', 'visits.json')
const BOT = /bot|crawl|spider|slurp|preview|monitor|uptime|curl|wget|python|headless|lighthouse|facebookexternalhit|whatsapp|telegram|slack|discord/i
const visits = new Map() // 'YYYY-MM-DD' (airport time) → { views, visitors, peak, referrers, countries }
let visitsDirty = false
let salt = { day: '', value: '', seen: new Set() }
const dayNow = () => new Date().toLocaleDateString('en-CA', { timeZone: AIRPORT.timezone })
function today() {
  const day = dayNow()
  if (!visits.has(day)) {
    visits.set(day, { views: 0, visitors: 0, peak: 0, referrers: {}, countries: {} })
    for (const old of [...visits.keys()].sort().slice(0, -90)) visits.delete(old) // keep three months
  }
  if (salt.day !== day) salt = { day, value: randomBytes(16).toString('hex'), seen: new Set() }
  return visits.get(day)
}
function pageView(req, who) {
  if (BOT.test(req.headers['user-agent'] || '') || !/text\/html/.test(req.headers.accept || '')) return
  const d = today()
  d.views++
  const id = createHash('sha256').update(salt.value + who).digest('base64').slice(0, 16)
  if (!salt.seen.has(id)) {
    salt.seen.add(id)
    d.visitors++
    // where a visitor came from and from which country: once per visitor
    let from = '(direct)'
    try {
      const host = new URL(req.headers.referer).host
      if (host && host !== req.headers.host) from = host.slice(0, 80)
      else if (host) from = null // moving round the site itself
    } catch {
      // no referrer
    }
    if (from) count(d.referrers, from)
    const country = String(req.headers['cf-ipcountry'] || '').slice(0, 2).toUpperCase()
    if (/^[A-Z]{2}$/.test(country)) count(d.countries, country)
  }
  visitsDirty = true
}
const top = (bag, n) => Object.entries(bag).sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => `${k} ${v}`).join(', ') || '-'
const visitsLine = () => {
  const d = today()
  return `visits ${dayNow()}: ${d.views} views, ${d.visitors} visitors, peak ${d.peak} at once; from ${top(d.referrers, 6)}; countries ${top(d.countries, 8)}`
}
async function loadVisits() {
  try {
    for (const [day, d] of JSON.parse(await readFile(VISITS_FILE, 'utf8'))) visits.set(day, d)
  } catch {
    // none saved yet
  }
}
async function saveVisits() {
  if (!visitsDirty) return
  visitsDirty = false
  try {
    await mkdir(join(ROOT, '.cache'), { recursive: true })
    await writeFile(VISITS_FILE + '.tmp', JSON.stringify([...visits]))
    await rename(VISITS_FILE + '.tmp', VISITS_FILE)
  } catch (err) {
    console.warn('visits: could not save:', err.message)
  }
}
setInterval(saveVisits, 60_000).unref()
// the day's running total goes to the log every hour: the log outlives a redeploy, the file does not
let visitsLogged = ''
setInterval(() => {
  const line = visitsLine()
  if (today().views && line !== visitsLogged) console.log(new Date().toISOString(), (visitsLogged = line))
}, 3600_000).unref()
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    try {
      mkdirSync(join(ROOT, '.cache'), { recursive: true })
      writeFileSync(ROUTE_FILE, routesToSave())
      writeFileSync(VISITS_FILE, JSON.stringify([...visits]))
      if (today().views) console.log(new Date().toISOString(), visitsLine())
    } catch {
      // nothing more to be done on the way out
    }
    process.exit(0)
  })
}

// Inbound flights: aircraft within 120 nm that are heading our way and whose
// callsign's usual route (adsbdb) ends at this airport. Route lookups are
// cached and rationed, so the list fills in over the first minute or two.
const HOME_CARRIERS = new Set(['CFE', 'BAW', 'KLC', 'KLM', 'SWR', 'CLH', 'DLH', 'LGL', 'ITY', 'EIN', 'LOG', 'OAW', 'LOT', 'AUR', 'SUS', 'TAP', 'AEE'])
const airborneSince = new Map() // hex → when it was first seen in the air after being on the ground here
const DEMO_DESTINATIONS = { CFE31V: ['EDI', 'Edinburgh'], CLH5KA: ['FRA', 'Frankfurt'], OAW83K: ['ZRH', 'Zurich'], CFE21P: ['AMS', 'Amsterdam'], SWR45K: ['GVA', 'Geneva'], KLC70M: ['AMS', 'Amsterdam'] }
const DEMO_ORIGINS = { CFE8478: ['EDI', 'Edinburgh'], KLC987: ['AMS', 'Amsterdam'], SWR46Z: ['ZRH', 'Zurich'], LGL4593: ['LUX', 'Luxembourg'] }

const arrivals = cached('arrivals', 15_000, async () => {
  const data = await adsbfi(`lat/${ARP.lat}/lon/${ARP.lon}/dist/120`)
  const candidates = []
  for (const a of data.aircraft || []) {
    const cs = (a.flight || '').trim()
    if (!/^[A-Z]{3}\d/.test(cs) || a.lat == null || a.alt_baro === 'ground') continue
    const alt = typeof a.alt_baro === 'number' ? a.alt_baro : a.alt_geom
    if (alt == null || alt > 34000) continue
    const dx = (ARP.lon - a.lon) * M_LON
    const dy = (ARP.lat - a.lat) * 111_320
    const nm = Math.hypot(dx, dy) / 1852
    const bearing = ((Math.atan2(dx, dy) * 180) / Math.PI + 360) % 360
    const off = Math.abs(((a.track ?? bearing) - bearing + 540) % 360 - 180)
    if (nm > 12 && off > 75) continue // flying away or past
    if (nm > 40 && alt < 3000) continue
    candidates.push({ cs, a, alt, nm, home: HOME_CARRIERS.has(cs.slice(0, 3)) })
  }
  candidates.sort((p, q) => q.home - p.home || p.nm - q.nm)
  // Departure candidates: aircraft on the ground here, or just airborne.
  const out = []
  for (const a of [...(data.aircraft || []), ...(process.env.DEMO ? demoTraffic(data.now).map((d) => ({ ...d, alt_baro: d.ground ? 'ground' : d.alt, t: d.type, baro_rate: d.vrate })) : [])]) {
    const cs = (a.flight || '').trim()
    if (!/^[A-Z]{3}\d/.test(cs) || a.lat == null) continue
    const nm = Math.hypot((ARP.lon - a.lon) * M_LON, (ARP.lat - a.lat) * 111_320) / 1852
    const ground = a.alt_baro === 'ground'
    const alt = ground ? 0 : typeof a.alt_baro === 'number' ? a.alt_baro : a.alt_geom ?? 99999
    if (ground ? nm > 1.5 : nm > 30 || alt > 16000) continue
    out.push({ cs, a, nm, ground, alt })
  }
  out.sort((p, q) => q.ground - p.ground || p.nm - q.nm)

  // Ask for the routes not yet known, a ration per pass and several at once.
  const isDemo = (cs) => process.env.DEMO && DEMO_DESTINATIONS[cs]
  const unknown = (list) => list.map((c) => c.cs).filter((cs) => !knownRoute(cs) && !isDemo(cs))
  await routes([...unknown(candidates).slice(0, 8), ...unknown(out).slice(0, 6)])

  const list = []
  for (const c of candidates) {
    const hit = knownRoute(c.cs)
    if (!hit) continue
    const r = hit.value
    if (r?.destination?.icao !== AIRPORT.icao || r.origin?.icao === AIRPORT.icao) continue
    if (c.nm < 30 && (c.a.baro_rate ?? 0) > 500) continue // climbing out: a departure
    const gs = Math.max(c.a.gs || 0, 140)
    list.push({
      hex: c.a.hex,
      flight: c.cs,
      airline: r.airline,
      origin: r.origin ? { code: r.origin.iata || r.origin.icao, city: r.origin.city || r.origin.name } : null,
      type: c.a.t || null,
      alt: Math.round(c.alt),
      nm: Math.round(c.nm),
      // straight-line time plus an allowance for the approach pattern
      eta: Math.round((c.nm / gs) * 60 * 1.2 + 2),
    })
  }
  if (process.env.DEMO) {
    for (const d of demoTraffic(data.now)) {
      const o = DEMO_ORIGINS[d.flight]
      if (!o) continue
      const nm = Math.hypot((ARP.lon - d.lon) * M_LON, (ARP.lat - d.lat) * 111_320) / 1852
      list.push({ hex: d.hex, flight: d.flight, airline: null, origin: { code: o[0], city: o[1] }, type: d.type, alt: d.alt, nm: Math.round(nm), eta: Math.max(1, Math.round((nm / d.gs) * 60)) })
    }
  }
  list.sort((p, q) => p.eta - q.eta)
  boardFlights.clear()
  for (const f of list) boardFlights.add(f.hex)

  // Departures: those of the candidates whose usual route starts here.
  const departures = []
  const nowS = Date.now() / 1000
  for (const c of out) {
    const demo = isDemo(c.cs)
    const hit = knownRoute(c.cs)
    if (!demo && !hit) continue
    const r = demo ? { airline: null, origin: { icao: AIRPORT.icao }, destination: { iata: demo[0], city: demo[1] } } : hit.value
    if (r?.origin?.icao !== AIRPORT.icao || r.destination?.icao === AIRPORT.icao) continue // a route on record as LCY to LCY is a data error
    let status, rank, since = null
    if (c.ground) {
      airborneSince.delete(c.a.hex)
      const gs = c.a.gs ?? 0
      ;[status, rank] = gs < 1 ? ['At stand', 3] : gs < 35 ? ['Taxiing', 2] : ['Taking off', 1]
    } else {
      // only an aircraft seen leaving the ground here counts: one first seen
      // already high up may be on some other leg
      if (!airborneSince.has(c.a.hex)) {
        if (c.alt > 4000) continue
        airborneSince.set(c.a.hex, nowS)
      }
      since = Math.round((nowS - airborneSince.get(c.a.hex)) / 60)
      if (since > 12) continue
      status = since < 1 ? 'Airborne' : `Departed ${since} min ago`
      rank = 4
    }
    departures.push({ hex: c.a.hex, flight: c.cs, airline: r.airline, destination: r.destination ? { code: r.destination.iata || r.destination.icao, city: r.destination.city || r.destination.name } : null, type: c.a.t || null, status, rank, since })
  }
  for (const [hex, t] of airborneSince) if (nowS - t > 1800) airborneSince.delete(hex)
  for (const f of departures) boardFlights.add(f.hex)
  departures.sort((p, q) => p.rank - q.rank || (p.since ?? 0) - (q.since ?? 0))

  return { fetched: new Date().toISOString(), pending: unknown(candidates).length > 0, arrivals: list.slice(0, 10), departures: departures.slice(0, 8) }
})

// ---- http ---------------------------------------------------------------------

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
}

function send(res, status, body, type = 'application/json', extra = {}) {
  const out = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body)
  if (status === 429) stats.limited++
  else if (status >= 500) stats.errors++
  stats.bytes += Buffer.byteLength(out)
  res.writeHead(status, { 'content-type': type, ...extra })
  res.end(out)
}

// ---- compression -------------------------------------------------------------

const gzipAsync = promisify(gzip)
const brotliAsync = promisify(brotliCompress)
const accepted = (req) => {
  const h = req.headers['accept-encoding'] || ''
  return /\bbr\b/.test(h) ? 'br' : /\bgzip\b/.test(h) ? 'gzip' : null
}
// Runs on zlib's own threads, so the server keeps answering meanwhile.
const compress = (buf, encoding, quality) =>
  encoding === 'br'
    ? brotliAsync(buf, { params: { [zlib.BROTLI_PARAM_QUALITY]: quality, [zlib.BROTLI_PARAM_SIZE_HINT]: buf.length } })
    : gzipAsync(buf, { level: 6 })

// A JSON answer is serialised and compressed once per value, however many visitors ask for it.
const bodies = new WeakMap()
async function sendJson(req, res, value, headers = {}) {
  let b = bodies.get(value)
  if (!b) bodies.set(value, (b = { raw: Buffer.from(JSON.stringify(value)) }))
  const encoding = b.raw.length >= 1024 ? accepted(req) : null
  let body = b.raw
  if (encoding) {
    body = await (b[encoding] ||= compress(b.raw, encoding, 4))
    headers['content-encoding'] = encoding
  }
  send(res, 200, body, 'application/json', { vary: 'accept-encoding', ...headers })
}

// ---- api ---------------------------------------------------------------------

// Who is asking. Behind a proxy the socket's address is the proxy's, so the
// visitor's comes from a header:
//   CLIENT_IP_HEADER=cf-connecting-ip   a header holding just the visitor's address
//   TRUST_PROXY=<n>                     n proxies stand in front: each appends
//                                       the address it was called from to
//                                       X-Forwarded-For, so the visitor's is the
//                                       n-th from the end. Whatever a visitor
//                                       puts in the header himself ends up
//                                       further left and is ignored.
//   TRUST_PROXY=first                   the first address (a visitor can forge it)
// GET /api/whoami shows what the server makes of the request it is given.
function clientOf(req) {
  const named = process.env.CLIENT_IP_HEADER && req.headers[process.env.CLIENT_IP_HEADER.toLowerCase()]
  if (named) return String(named).split(',')[0].trim()
  if (process.env.TRUST_PROXY) {
    const hops = String(req.headers['x-forwarded-for'] || '').split(',').map((h) => h.trim()).filter(Boolean)
    const n = Number(process.env.TRUST_PROXY)
    if (hops.length) return (Number.isInteger(n) && n > 0 ? hops.at(-n) : hops[0]) || hops[0]
  }
  return req.socket.remoteAddress || '?'
}

// An address that cannot be a visitor's own (loopback, private ranges): a proxy
// in front of the server, or a local run. Everyone behind it shares it, so its
// allowance is far larger: a misread header must not shut the site for all.
const SHARED_ADDRESS = /^(::1$|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|f[cd][0-9a-f]{2}:|::ffff:(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.))/i
let warnedShared = false
function allowVisitor(kind, who, perMinute, burst) {
  if (SHARED_ADDRESS.test(who)) {
    if (process.env.TRUST_PROXY && !warnedShared) {
      warnedShared = true
      console.warn(`visitors appear as ${who}: their own addresses are not reaching the server (see /api/whoami); per-visitor limits are relaxed`)
    }
    return allow(`${kind} shared ${who}`, perMinute * 50, burst * 50)
  }
  stats.visitors.add(who)
  return allow(`${kind} ${who}`, perMinute, burst)
}

async function api(path, req, res) {
  const who = clientOf(req)
  // a page polls about 35 times a minute; this leaves room for several tabs
  stats.api++
  if (path === '/api/stats') {
    // only for whoever holds the key; without one configured the address does not exist
    const key = process.env.STATS_KEY || ''
    const given = new URL(req.url, 'http://x').searchParams.get('key') || ''
    const a = createHash('sha256').update(key).digest(), b = createHash('sha256').update(given).digest()
    if (!key || !timingSafeEqual(a, b)) return send(res, 404, { error: 'not found' })
    today()
    return send(res, 200, { timezone: AIRPORT.timezone, days: Object.fromEntries([...visits].sort().reverse()) }, undefined, { 'cache-control': 'no-store' })
  }
  if (path === '/api/whoami') {
    const seen = Object.fromEntries(['cf-connecting-ip', 'true-client-ip', 'x-real-ip', 'x-forwarded-proto'].map((h) => [h, req.headers[h] || null]))
    return send(res, 200, { client: who, forwardedFor: req.headers['x-forwarded-for'] || null, ...seen, socket: req.socket.remoteAddress || null, header: process.env.CLIENT_IP_HEADER || null, trustProxy: process.env.TRUST_PROXY || null }, undefined, { 'cache-control': 'no-store' })
  }
  if (!allowVisitor('api', who, 240, 80)) return send(res, 429, { error: 'too many requests' }, undefined, { 'retry-after': '10' })
  try {
    const sources = { '/api/aircraft': [aircraft, 'no-store'], '/api/arrivals': [arrivals, 'max-age=10'], '/api/trains': [trains, 'max-age=15'], '/api/weather': [weather, 'max-age=300'] }
    const source = sources[path]
    if (source) {
      const [get, cache] = source
      const value = await get()
      // how old the data is, so the page can place moving things correctly
      const headers = { 'cache-control': cache, 'x-data-age': get.age().toFixed(2) }
      if (get.stale()) headers['x-data-stale'] = '1'
      return sendJson(req, res, value, headers)
    }
    const m = path.match(/^\/api\/route\/([A-Z0-9]{2,8})$/i)
    if (m) {
      if (!allowVisitor('route', who, 30, 15)) return send(res, 429, { error: 'too many requests' }, undefined, { 'retry-after': '20' })
      const value = await route(m[1].toUpperCase())
      // undefined: not looked up this time, so the page may ask again later
      return send(res, 200, { route: value ?? null }, undefined, { 'cache-control': value === undefined ? 'no-store' : 'max-age=3600' })
    }
    send(res, 404, { error: 'not found' })
  } catch (err) {
    send(res, 502, { error: err.message })
  }
}

// ---- static files ------------------------------------------------------------

const DATA = join(ROOT, 'data')
const packed = new Map() // "path|encoding" → { mtimeMs, body: Promise, done }
const COMPRESSIBLE = /^(text|application\/json|image\/svg)/

// The compressed form of a file, made once per version of the file.
function pack(full, mtimeMs, encoding) {
  const key = `${full}|${encoding}`
  let hit = packed.get(key)
  if (!hit || hit.mtimeMs !== mtimeMs) {
    hit = { mtimeMs, done: false, body: readFile(full).then((buf) => compress(buf, encoding, 11)) }
    hit.body.then(() => (hit.done = true), () => packed.delete(key))
    packed.set(key, hit)
  }
  return hit
}

// Compress everything up front, so the first visitor does not wait for it.
async function warmUp() {
  const walk = async (dir) => {
    for (const e of await readdir(dir, { withFileTypes: true })) {
      const full = join(dir, e.name)
      if (e.isDirectory()) await walk(full)
      else if (COMPRESSIBLE.test(TYPES[extname(full)] || '')) {
        const s = await stat(full)
        if (s.size < 1024) continue
        await pack(full, s.mtimeMs, 'gzip').body
        pack(full, s.mtimeMs, 'br') // the slow one: left to finish in the background
      }
    }
  }
  try {
    await walk(PUBLIC)
    await walk(DATA)
  } catch (err) {
    console.warn('warm-up:', err.message)
  }
}

async function file(path, req, res) {
  // Only two trees are served: public/ at the root and data/ under /data/.
  const inData = path.startsWith('/data/')
  const base = inData ? DATA : PUBLIC
  const rel = inData ? path.slice('/data'.length) : path === '/' ? '/index.html' : path
  const full = normalize(join(base, rel))
  if (!full.startsWith(base + sep)) return send(res, 403, 'forbidden', 'text/plain')
  // A page load is some forty small files and the map twice (page and worker).
  // The map is the one big download, so it has a tighter allowance of its own.
  const who = clientOf(req)
  stats.files++
  if (!allowVisitor('file', who, 600, 300) || (inData && !allowVisitor('data', who, 30, 20))) {
    return send(res, 429, 'too many requests', 'text/plain', { 'retry-after': '30' })
  }
  try {
    const s = await stat(full)
    if (!s.isFile()) throw new Error()
    const type = TYPES[extname(full)] || 'application/octet-stream'
    // Always revalidate, so a rebuilt map or edited script is picked up at once;
    // an unchanged file costs only a 304.
    const stamp = new Date(Math.floor(s.mtimeMs / 1000) * 1000).toUTCString()
    if (req.headers['if-modified-since'] === stamp) {
      res.writeHead(304, { 'cache-control': 'no-cache', 'last-modified': stamp })
      return res.end()
    }
    const headers = { 'cache-control': 'no-cache', 'last-modified': stamp }
    if (rel === '/index.html') {
      pageView(req, who)
      // link previews need absolute addresses: the page is told where it is served from
      const host = /^[\w.:-]+$/.test(req.headers.host || '') ? req.headers.host : ''
      const proto = (process.env.TRUST_PROXY && String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim()) || 'http'
      const page = (await readFile(full, 'utf8')).replaceAll('__ORIGIN__', host ? `${proto === 'https' ? 'https' : 'http'}://${host}` : '')
      return send(res, 200, page, type, { ...headers, vary: 'host' })
    }
    let body
    let encoding = COMPRESSIBLE.test(type) && s.size >= 1024 ? accepted(req) : null
    if (encoding) {
      // brotli of a big file takes a while: until it is ready, gzip will do
      if (encoding === 'br' && !pack(full, s.mtimeMs, 'br').done) encoding = 'gzip'
      body = await pack(full, s.mtimeMs, encoding).body
      headers['content-encoding'] = encoding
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
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'method not allowed', 'text/plain', { allow: 'GET, HEAD' })
  // for the host's health check: answers without touching any data source
  if (path === '/healthz') return send(res, 200, 'ok', 'text/plain', { 'cache-control': 'no-store' })
  if (path.startsWith('/api/')) return api(path, req, res)
  return file(path, req, res)
}).listen(PORT, () => console.log(`${AIRPORT.title} → http://localhost:${PORT}`))

loadRoutes()
loadVisits()
warmUp()
