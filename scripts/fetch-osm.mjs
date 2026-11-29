// Downloads the airport's geometry from OpenStreetMap (Overpass API) and
// writes a compact map file the client can draw (data/<icao>.json). Which
// airport and area is set in public/js/airport.js.
//
//   node scripts/fetch-osm.mjs
//
// Coordinates are converted to local metres: x east, y north, origin at the
// airport reference point. Map data © OpenStreetMap contributors (ODbL).

import { writeFile, mkdir } from 'node:fs/promises'
import { AIRPORT } from '../public/js/airport.js'

const ORIGIN = AIRPORT.origin
const BBOX = AIRPORT.bbox.join(',')

const QUERY = `[out:json][timeout:180];
(
  way["aeroway"](${BBOX});
  relation["aeroway"](${BBOX});
  node["aeroway"~"^(gate|holding_position|parking_position)$"](${BBOX});
  way["building"](${BBOX});
  relation["building"](${BBOX});
  way["building:part"](${BBOX});
  way["highway"~"^(motorway|trunk|primary|secondary|tertiary|motorway_link|trunk_link|primary_link|unclassified|residential|service)$"](${BBOX});
  way["railway"~"^(rail|subway|light_rail)$"](${BBOX});
  way["amenity"="parking"](${BBOX});
  way["natural"="water"](${BBOX});
  way["natural"="coastline"](${BBOX});
  way["waterway"="dock"](${BBOX});
  relation["waterway"="dock"](${BBOX});
  relation["natural"="water"](${BBOX});
  way["landuse"~"^(reservoir|basin|forest|grass|meadow|farmland|recreation_ground)$"](${BBOX});
  way["natural"~"^(wood|scrub|grassland)$"](${BBOX});
  way["leisure"~"^(park|golf_course|pitch)$"](${BBOX});
  way["waterway"~"^(river|canal)$"](${BBOX});
  node["railway"="station"](${BBOX});
  node["man_made"~"^(tower|mast)$"](${BBOX});
  node["natural"="tree"](${BBOX});
);
out geom;`

const ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
]

const M_PER_DEG_LAT = 111_320
const M_PER_DEG_LON = 111_320 * Math.cos((ORIGIN.lat * Math.PI) / 180)
const toLocal = ({ lat, lon }) => [
  Math.round((lon - ORIGIN.lon) * M_PER_DEG_LON * 10) / 10,
  Math.round((lat - ORIGIN.lat) * M_PER_DEG_LAT * 10) / 10,
]

async function download() {
  for (const url of ENDPOINTS) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          'user-agent': 'tiny-airport/0.1 (OSM map builder)',
          accept: 'application/json',
        },
        body: 'data=' + encodeURIComponent(QUERY),
      })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      return await res.json()
    } catch (err) {
      console.warn(`${url}: ${err.message}`)
    }
  }
  throw new Error('All Overpass endpoints failed')
}

// Joins relation outer members into closed rings.
function outerRings(rel) {
  const parts = rel.members.filter((m) => m.type === 'way' && m.role !== 'inner' && m.geometry).map((m) => m.geometry.slice())
  const rings = []
  while (parts.length) {
    let ring = parts.shift()
    let grew = true
    while (grew && !samePoint(ring[0], ring.at(-1))) {
      grew = false
      for (let i = 0; i < parts.length; i++) {
        const p = parts[i]
        if (samePoint(ring.at(-1), p[0])) ring = ring.concat(p.slice(1))
        else if (samePoint(ring.at(-1), p.at(-1))) ring = ring.concat(p.slice(0, -1).reverse())
        else continue
        parts.splice(i, 1)
        grew = true
        break
      }
    }
    rings.push(ring)
  }
  return rings
}
const samePoint = (a, b) => a && b && a.lat === b.lat && a.lon === b.lon

// Anything below ground must not be painted over runways and aprons.
const underground = (t) => (t.tunnel && t.tunnel !== 'no') || t.covered === 'yes' || Number(t.layer) < 0 || t.location === 'underground'

function classify(t, type) {
  if (type === 'node') {
    if (t.aeroway === 'gate') return 'gate'
    if (t.aeroway === 'holding_position') return 'hold'
    if (t.aeroway === 'parking_position') return 'standpoint'
    if (t.railway === 'station') return 'station'
    if (t.man_made === 'tower') return 'tower'
    if (t.man_made === 'mast') return 'mast'
    if (t.natural === 'tree') return 'tree'
    return null
  }
  if (t.aeroway === 'runway') return 'runway'
  if (t.aeroway === 'taxiway' || t.aeroway === 'taxilane') return 'taxiway'
  if (t.aeroway === 'apron') return 'apron'
  if (t.aeroway === 'stopway' || t.aeroway === 'blast_pad') return 'apron'
  if (t.aeroway === 'parking_position' || t.aeroway === 'stand') return 'stand'
  if (t.aeroway === 'jet_bridge') return 'jetbridge'
  if (t.building || t['building:part'] || t.aeroway === 'terminal' || t.aeroway === 'hangar' || t.aeroway === 'tower') return 'building'
  if (t.aeroway === 'aerodrome') return 'aerodrome'
  if (t.highway) return underground(t) ? null : 'road'
  if (t.railway) return underground(t) ? null : 'rail'
  if (t.amenity === 'parking') return t.parking === 'underground' || t.parking === 'multi-storey' ? null : 'parking'
  if (t.natural === 'coastline') return 'coast'
  if (t.natural === 'water' || t.waterway === 'dock' || t.landuse === 'reservoir' || t.landuse === 'basin') return 'water'
  if (t.waterway) return underground(t) ? null : 'river'
  if (t.landuse === 'forest' || t.natural === 'wood' || t.natural === 'scrub') return 'wood'
  if (t.landuse === 'farmland') return 'farmland'
  if (t.landuse || t.leisure || t.natural) return 'green'
  return null
}

function buildingHeight(t) {
  const h = parseFloat(t.height)
  if (Number.isFinite(h)) return Math.min(h, 90)
  const levels = parseFloat(t['building:levels'])
  if (Number.isFinite(levels)) return levels * 3.5
  if (t.aeroway === 'terminal' || t.building === 'terminal' || /terminal/i.test(t.name || '')) return 22
  if (t.aeroway === 'hangar' || t.building === 'hangar') return 20
  if (t.aeroway === 'tower' || t.man_made === 'tower') return 30
  if (t.man_made === 'storage_tank' || t.building === 'storage_tank') return 12
  if (t.building === 'hotel') return 24
  if (['office', 'commercial', 'industrial', 'warehouse', 'retail'].includes(t.building)) return 12
  if (['house', 'detached', 'semidetached_house', 'terrace', 'residential'].includes(t.building)) return 7
  if (['garage', 'garages', 'shed', 'roof', 'carport'].includes(t.building)) return 3
  if (t.building === 'parking' || t.parking === 'multi-storey') return 14
  return 8
}

const HOUSES = new Set(['house', 'residential', 'detached', 'semidetached_house', 'terrace', 'bungalow'])

const raw = await download()
const [south, west, north, east] = AIRPORT.bbox
const [x0, y0] = toLocal({ lat: south, lon: west })
const [x1, y1] = toLocal({ lat: north, lon: east })
const out = { airport: AIRPORT.icao, origin: ORIGIN, bounds: [x0, y0, x1, y1], generated: new Date().toISOString(), features: [] }
const seen = new Set()

for (const el of raw.elements) {
  const t = el.tags || {}
  const kind = classify(t, el.type)
  if (!kind || seen.has(el.type + el.id)) continue
  seen.add(el.type + el.id)

  if (el.type === 'node') {
    const f = { kind, at: toLocal(el) }
    if (t.name) f.name = t.name
    if (t.ref) f.ref = t.ref
    if (kind === 'tower') {
      f.type = t['tower:type'] || null
      const h = parseFloat(t.height)
      if (Number.isFinite(h)) f.h = h
    }
    out.features.push(f)
    continue
  }

  const lines = el.type === 'relation' ? outerRings(el) : [el.geometry]
  for (const geom of lines) {
    if (!geom || geom.length < 2) continue
    const pts = geom.map(toLocal)
    const closed = samePoint(geom[0], geom.at(-1))
    const f = { kind, pts, closed }
    if (t.name) f.name = t.name
    if (t.ref) f.ref = t.ref
    if (kind === 'building') {
      f.h = Math.round(buildingHeight(t))
      const z0 = parseFloat(t.min_height)
      if (Number.isFinite(z0) && z0 > 0 && z0 < f.h) f.z0 = z0
      if (t['building:part']) f.part = true
      if (t.aeroway === 'terminal' || t.building === 'terminal') f.terminal = true
      if (t.aeroway === 'hangar' || t.building === 'hangar') f.hangar = true
      if (t.man_made === 'storage_tank' || t.building === 'storage_tank') f.tank = true
      if (t.building === 'parking') f.carpark = true
      if (HOUSES.has(t.building)) f.house = true
    }
    if (kind === 'runway' || kind === 'taxiway') {
      const w = parseFloat(t.width)
      f.w = Number.isFinite(w) ? w : kind === 'runway' ? 50 : 23
      if (t.aeroway === 'taxilane') f.lane = true
    }
    if (kind === 'rail' && t.railway === 'light_rail') f.light = true
    if (kind === 'road') {
      f.cls = t.highway.replace('_link', '')
      if (t.highway.endsWith('_link')) f.link = true
      if (t.bridge && t.bridge !== 'no') f.bridge = true
      if (t.oneway === 'yes') f.oneway = true
    }
    out.features.push(f)
  }
}

// A tidal river is mapped as coastline: two banks with the water on their
// right. Join the pieces into chains and close them into water polygons.
const coast = out.features.filter((f) => f.kind === 'coast')
out.features = out.features.filter((f) => f.kind !== 'coast')
if (coast.length) {
  const same = (a, b) => a[0] === b[0] && a[1] === b[1]
  const pieces = coast.map((f) => f.pts)
  const chains = []
  while (pieces.length) {
    let chain = pieces.shift()
    let grew = true
    while (grew) {
      grew = false
      for (let i = 0; i < pieces.length; i++) {
        if (same(chain.at(-1), pieces[i][0])) chain = chain.concat(pieces[i].slice(1))
        else if (same(pieces[i].at(-1), chain[0])) chain = pieces[i].concat(chain.slice(1))
        else continue
        pieces.splice(i, 1)
        grew = true
        break
      }
    }
    chains.push(chain)
  }
  const span = (c) => Math.hypot(c.at(-1)[0] - c[0][0], c.at(-1)[1] - c[0][1])
  const closed = chains.filter((c) => same(c[0], c.at(-1)))
  const open = chains.filter((c) => !same(c[0], c.at(-1))).sort((a, b) => span(b) - span(a))
  console.log('coastline chains:', chains.length, 'open spans (m):', open.map((c) => Math.round(span(c))).join(', '))
  for (const ring of closed) out.features.push({ kind: 'island', pts: ring, closed: true })
  if (open.length >= 2) {
    // the two long banks, each running with the water on its right, already
    // form a ring when placed end to end
    const ring = open[0].concat(open[1])
    ring.push(ring[0])
    out.features.push({ kind: 'water', pts: ring, closed: true, name: 'River Thames', tidal: true })
  }
}

await mkdir(new URL('../data/', import.meta.url), { recursive: true })
await writeFile(new URL(`../data/${AIRPORT.mapFile}`, import.meta.url), JSON.stringify(out))
const counts = {}
for (const f of out.features) counts[f.kind] = (counts[f.kind] || 0) + 1
console.log(`Wrote data/${AIRPORT.mapFile}`, counts)
