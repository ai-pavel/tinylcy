// Static map: ground, runways, taxiways, buildings, jet bridges and trees,
// drawn once per view change into an offscreen canvas. A second offscreen
// canvas holds the night lights.
//
// Everything is procedural from OpenStreetMap geometry: there are no sprites.
// Ground features are drawn through an affine "ground" transform in metres;
// 3D objects are extruded prisms drawn far-to-near (painter's algorithm).

// The palette: warm and narrow, like a printed illustration. Peach concrete,
// neutral asphalt, olive grass, cream buildings, and ink outlines.
const C = {
  land: '#9aa659',
  aerodrome: '#95a352',
  green: '#8f9f52',
  farmland: ['#b0ab63', '#a3a65a', '#b6a96a', '#a8ad62', '#aea05e'],
  wood: '#73904a',
  water: '#3f93a3',
  waterLight: 'rgba(255,255,255,0.5)',
  waterDark: 'rgba(14,70,86,0.4)',
  quayWall: '#8a7f70',
  quayFoot: 'rgba(10,50,60,0.45)',
  coping: '#e6dccb',
  copingEdge: 'rgba(40,34,30,0.6)',
  asphalt: '#6c6e73',
  roadCase: '#4f5156',
  service: '#96938d',
  roadLine: 'rgba(250,248,240,0.85)',
  parking: '#75777c',
  apron: '#e2b891',
  apronEdge: '#b98e69',
  apronJoint: 'rgba(110,70,40,0.22)',
  taxiShoulder: '#7d7f83',
  taxiway: '#64666b',
  taxiLine: '#f0bd1c',
  runwayShoulder: '#74767a',
  runway: '#484a50',
  runwayMark: '#f4f2ea',
  rail: '#4b4743',
  outline: 'rgba(34,28,36,0.8)',
  inkSoft: 'rgba(34,28,36,0.4)',
  shadow: 'rgba(18,24,44,',
}
// Photographic detail textures are not used in this style.
export const USES_TEXTURES = false

const ROAD_WIDTH = { motorway: 13, trunk: 10.5, primary: 9, secondary: 8, tertiary: 7, unclassified: 6.5, residential: 6, service: 4.6 }
const ROAD_ORDER = ['service', 'residential', 'unclassified', 'tertiary', 'secondary', 'primary', 'trunk', 'motorway']
const CAR_COLORS = ['#e9eaeb', '#b6b9be', '#2c2f36', '#7b7f87', '#963a33', '#34507c', '#d8d3c4']

import { texturePattern } from './textures.js'
import { AIRPORT } from './airport.js'
import { makeCanvas } from './canvas-util.js'
import { HEIGHT } from './camera.js'
import { silhouette } from './occlusion.js'
import { box, quad, wheels } from './vehicles.js'
import { shapeTree, drawTree, treeSilhouette, treeTones } from './tree.js'

// ---- small helpers ---------------------------------------------------------

// Deterministic PRNG so details do not jump between renders.
function rng(seed) {
  let s = seed >>> 0 || 1
  return () => {
    s ^= s << 13
    s ^= s >>> 17
    s ^= s << 5
    return (s >>> 0) / 4294967296
  }
}

function bboxOf(pts) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
  for (const [x, y] of pts) {
    if (x < x0) x0 = x
    if (y < y0) y0 = y
    if (x > x1) x1 = x
    if (y > y1) y1 = y
  }
  return [x0, y0, x1, y1]
}

function signedArea(pts) {
  let a = 0
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) a += pts[j][0] * pts[i][1] - pts[i][0] * pts[j][1]
  return a / 2
}

function inside(pts, x, y) {
  let c = false
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const xi = pts[i][0], yi = pts[i][1], xj = pts[j][0], yj = pts[j][1]
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c
  }
  return c
}

// Nearest point on a closed ring: position, distance and segment index.
function nearestOnRing(pts, x, y) {
  let best = { d: Infinity, x: 0, y: 0, i: 0 }
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i]
    const b = pts[(i + 1) % pts.length]
    const dx = b[0] - a[0], dy = b[1] - a[1]
    const len2 = dx * dx + dy * dy || 1
    const t = Math.min(1, Math.max(0, ((x - a[0]) * dx + (y - a[1]) * dy) / len2))
    const px = a[0] + dx * t, py = a[1] + dy * t
    const d = Math.hypot(px - x, py - y)
    if (d < best.d) best = { d, x: px, y: py, i }
  }
  return best
}

function longestEdgeAngle(pts) {
  let best = 0, angle = 0
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length]
    const l = Math.hypot(b[0] - a[0], b[1] - a[1])
    if (l > best) {
      best = l
      angle = Math.atan2(b[1] - a[1], b[0] - a[0])
    }
  }
  return angle
}

const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))
const shade = (c, k) => `rgb(${Math.min(255, c[0] * k) | 0},${Math.min(255, c[1] * k) | 0},${Math.min(255, c[2] * k) | 0})`
const pick = (list, r) => list[Math.min(list.length - 1, (r * list.length) | 0)]

// The ring moved inwards by `d` metres: the inner edge of a roof's parapet.
// Null where the outline is too narrow or too crooked for that to work.
function insetRing(b, d) {
  const e = b.edges, n = e.length
  const out = []
  for (let i = 0; i < n; i++) {
    const a = e[(i + n - 1) % n], c = e[i]
    const k = 1 + a.nx * c.nx + a.ny * c.ny
    if (k < 0.35) return null // a spike: mitring it would shoot far inside
    out.push([c.p[0] - ((a.nx + c.nx) / k) * d, c.p[1] - ((a.ny + c.ny) / k) * d])
  }
  const before = signedArea(b.pts), after = signedArea(out)
  if (Math.sign(before) !== Math.sign(after) || Math.abs(after) < Math.abs(before) * 0.35) return null
  for (const [x, y] of out) if (!inside(b.pts, x, y)) return null
  return out
}

// An extruded footprint. `pts` is an open ring; edges carry outward normals.
function prism(pts, z0, z1, wall, roof, extra) {
  const sign = signedArea(pts) >= 0 ? 1 : -1
  const edges = []
  let cx = 0, cy = 0
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i], q = pts[(i + 1) % pts.length]
    const dx = q[0] - p[0], dy = q[1] - p[1]
    const len = Math.hypot(dx, dy) || 1
    edges.push({ p, q, nx: (sign * dy) / len, ny: (-sign * dx) / len, len })
    cx += p[0]
    cy += p[1]
  }
  // convex footprints cannot hide their own walls: the cheap case
  let convex = true
  for (let i = 0; i < edges.length && convex; i++) {
    const a = edges[i], b = edges[(i + 1) % edges.length]
    if (((a.q[0] - a.p[0]) * (b.q[1] - b.p[1]) - (a.q[1] - a.p[1]) * (b.q[0] - b.p[0])) * sign < -1e-6) convex = false
  }
  return { pts, edges, z0, z1, wall, roof, convex, cx: cx / pts.length, cy: cy / pts.length, ccw: sign > 0 ? pts : pts.slice().reverse(), ...extra }
}

function rectPts(cx, cy, ax, ay, len, wid) {
  const hx = (ax * len) / 2, hy = (ay * len) / 2
  const wx = (-ay * wid) / 2, wy = (ax * wid) / 2
  return [
    [cx - hx - wx, cy - hy - wy],
    [cx + hx - wx, cy + hy - wy],
    [cx + hx + wx, cy + hy + wy],
    [cx - hx + wx, cy - hy + wy],
  ]
}

function ngon(cx, cy, r, n = 8) {
  const out = []
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2 + Math.PI / n
    out.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r])
  }
  return out
}

// ---- building styles ---------------------------------------------------------

const ROOFS = ['#f0eadf', '#ebe3d5', '#f4efe6', '#e4ddd0', '#ede6da', '#dfd8cc'].map(rgb)
const WALLS = ['#d8cfc0', '#cdc4b6', '#e2d9ca', '#c9b79a', '#b9c4c6', '#c0876d'].map(rgb)
const HOUSE_ROOFS = ['#5c6068', '#666a71', '#555962', '#8f5644', '#7d4f41', '#6b6e74'].map(rgb) // slate, clay tile
const HOUSE_WALLS = ['#b89b6c', '#a9895e', '#a65a44', '#96513e', '#c4a876', '#d9d0bd'].map(rgb) // London stock, red brick, render
const DOORS = ['#8c1d1d', '#1f3a5f', '#1f4d3a', '#1c1c1f', '#c9a227', '#5a2d4a']
const CHIMNEY = '#8a5340'
const GLASS = rgb('#3a9bc1')
const UNIT_WALL = rgb('#b9b2a6')
const UNIT_ROOF = rgb('#faf7f1')
const SKYLIGHT = rgb('#74b6cf')
const SOLAR = rgb('#2b4468')
const GLAZING = 'rgba(48,128,170,0.88)'
const HOUSE_GLASS = 'rgba(40,48,66,0.8)'
const BRIDGE_WALL = rgb('#c9cdd3')
const BRIDGE_ROOF = rgb('#e1e4e8')

// Window layouts: floor height, sill height, window height and width, spacing
// along the wall, and the share of windows lit at night.
const WIN_HOUSE = { floor: 2.5, sill: 0.85, h: 1.15, w: 0.95, step: 2.6, p: 0.45, frame: true }
const WIN_LOW = { floor: 3.2, sill: 1.0, h: 1.4, w: 1.5, step: 3.2, p: 0.22 }
const WIN_OFFICE = { floor: 3.5, sill: 1.2, h: 1.6, w: 1.8, step: 2.8, p: 0.3 }
const WIN_CURTAIN = { floor: 4.5, sill: 1.5, h: 2.8, w: 3.9, step: 4.5, p: 0.25, curtain: true }

function styleFor(f, rand) {
  if (f.terminal) return { wall: GLASS, roof: rgb(pick(['#f2ede4', '#eee8dd', '#f5f1e9'], rand())), glass: 'curtain', win: WIN_CURTAIN }
  if (f.tank) return { wall: rgb('#d9d9d4'), roof: rgb('#c4c5c2') }
  if (f.hangar) return { wall: rgb('#d6d2c8'), roof: rgb('#e9e4da'), glass: f.h > 14 ? 'stripe' : null }
  if (f.carpark) return { wall: rgb('#c9c2b4'), roof: rgb('#8d8f93'), glass: 'bands' }
  if (f.house) return { wall: pick(HOUSE_WALLS, rand()), roof: pick(HOUSE_ROOFS, rand()), win: WIN_HOUSE }
  return { wall: pick(WALLS, rand()), roof: pick(ROOFS, rand()), glass: f.h >= 10 ? 'bands' : null, win: f.h >= 10 ? WIN_OFFICE : f.h >= 4 ? WIN_LOW : null }
}

export class MapLayer {
  constructor(data) {
    this.layers = { aerodrome: [], green: [], farmland: [], wood: [], water: [], river: [], rail: [], road: [], service: [], parking: [], apron: [], taxiway: [], runway: [], stand: [], jetbridge: [] }
    this.buildings = []
    this.objects = [] // towers, masts, jet bridges: compound prisms
    this.trees = []
    this.stations = []
    this.masts = []
    this.terminalLabels = []
    this.stands = []
    this.holds = []
    this.textures = null // set by the app once the images have loaded

    // extent of the modelled area in local metres: [west, south, east, north]
    this.bounds = data.bounds || [-3000, -2000, 3000, 2000]
    // The cloud bank is solid beyond `cut` times this ellipse, so nothing out
    // there is ever seen: it is dropped here and never stored or drawn.
    const [bx0, by0, bx1, by1] = this.bounds
    const rim = (this.rim = { cx: (bx0 + bx1) / 2, cy: (by0 + by1) / 2, rx: ((bx1 - bx0) / 2) * 0.92, ry: ((by1 - by0) / 2) * 0.92, cut: 1.22 })
    const gone = (this.gone = (x, y) => ((x - rim.cx) / rim.rx) ** 2 + ((y - rim.cy) / rim.ry) ** 2 > rim.cut * rim.cut)
    this.culled = 0
    // night lights thin out and stop well before the cloud
    this.lightLimit = { cx: rim.cx, cy: rim.cy, rx: rim.rx * 0.7, ry: rim.ry * 0.7 }

    const rand = rng(1234)
    const terminalBest = new Map()
    const nodes = { hold: [], gate: [], tower: [], mast: [], tree: [] }

    for (const f of data.features) {
      if (f.at) {
        if (gone(f.at[0], f.at[1])) {
          this.culled++
          continue
        }
        if (f.kind === 'station') this.stations.push(f)
        else if (nodes[f.kind]) nodes[f.kind].push(f)
        continue
      }
      if (!f.pts) continue
      f.bbox = bboxOf(f.pts)
      // the point of its bounding box nearest the centre is the last to go under the cloud
      if (gone(Math.min(f.bbox[2], Math.max(f.bbox[0], rim.cx)), Math.min(f.bbox[3], Math.max(f.bbox[1], rim.cy)))) {
        this.culled++
        continue
      }
      if (f.kind === 'building') {
        if (!f.closed || f.pts.length < 4) continue
        let pts = f.pts.slice(0, -1)
        if (f.house && pts.length !== 4) pts = squaredUp(pts) || pts
        const area = Math.abs(signedArea(pts))
        if (area < 4) continue
        const b = prism(pts, f.z0 || 0, f.h, null, null, { bbox: f.bbox, area, house: !!f.house, terminal: !!f.terminal, tank: !!f.tank, name: f.name })
        Object.assign(b, styleFor(f, rand))
        b.lit = rand() < 0.45
        if (!b.house && !b.tank && area > 120 && f.h >= 4) {
          b.inset = insetRing(b, area > 1500 ? 1.4 : 0.9)
          if (b.inset && area > 900) b.seams = longestEdgeAngle(pts)
        }
        b.seed = (rand() * 1e9) | 0
        if (b.house && pts.length === 4 && area < 900) b.gable = gableFor(b)
        else if (!b.house && !b.tank && area > 450 && f.h >= 5) b.items = roofItems(b, rng(b.seed))
        this.buildings.push(b)
        if (f.terminal && area > 600) {
          // one label per distinct terminal name, on its largest building
          const key = f.name || 'Terminal'
          const prev = terminalBest.get(key)
          if (!prev || area > prev.area) terminalBest.set(key, { area, x: b.cx, y: b.cy, h: f.h, label: key })
        }
        continue
      }
      if (['green', 'farmland', 'aerodrome', 'water', 'wood', 'apron', 'parking'].includes(f.kind) && !f.closed) continue
      if (f.kind === 'road') {
        const minor = f.cls === 'service'
        ;(minor ? this.layers.service : this.layers.road).push(f)
        continue
      }
      if (f.kind === 'farmland') f.tone = pick(C.farmland, rand())
      if (this.layers[f.kind]) this.layers[f.kind].push(f)
    }
    this.terminalLabels = [...terminalBest.values()]
    this.layers.road.sort((a, b) => ROAD_ORDER.indexOf(a.cls) - ROAD_ORDER.indexOf(b.cls))

    this.runways = this.#mergeRunways()
    this.#plantTrees(nodes.tree)
    this.#mottle()
    this.#placeLamps()
    this.#cutPortals()
    this.#parkCars()
    this.#buildStands()
    this.#buildHolds(nodes.hold)
    this.#buildTowers(nodes.tower, nodes.mast)
  }

  // ---- derived geometry ------------------------------------------------------

  #plantTrees(mapped) {
    this.#growTrees(mapped)
    const shape = rng(4711)
    this.treeGrid = new Map() // 40 m cells, to find the trees near a point quickly
    for (const t of this.trees) {
      t.bucket = Math.min(TREE_TONES.length - 1, (t.tone * TREE_TONES.length) | 0)
      shapeTree(t, shape)
      const cell = `${Math.floor(t.x / 40)},${Math.floor(t.y / 40)}`
      if (!this.treeGrid.has(cell)) this.treeGrid.set(cell, [])
      this.treeGrid.get(cell).push(t)
    }
    this.trees.sort((a, b) => a.bucket - b.bucket)
  }

  #growTrees(mapped) {
    const rand = rng(99)
    for (const t of mapped) this.trees.push({ x: t.at[0], y: t.at[1], r: 4.5 + rand() * 3, h: 9 + rand() * 7, tone: rand() })
    for (const f of this.layers.wood) {
      const [x0, y0, x1, y1] = f.bbox
      const step = 12
      for (let x = x0; x < x1; x += step) {
        for (let y = y0; y < y1; y += step) {
          const tx = x + (rand() - 0.5) * step
          const ty = y + (rand() - 0.5) * step
          if (this.gone(tx, ty) || !inside(f.pts, tx, ty)) continue
          this.trees.push({ x: tx, y: ty, r: 4 + rand() * 3.5, h: 8 + rand() * 8, tone: rand() })
          if (this.trees.length > 45000) return
        }
      }
    }
  }

  // Where a light-rail track runs through a building (a station, a bridge) the
  // wall gets a tunnel mouth, and trains are hidden while inside.
  #cutPortals() {
    const HALF = 2.4 // half-width of the opening for one track
    for (const way of this.layers.rail) {
      if (!way.light) continue
      for (let i = 1; i < way.pts.length; i++) {
        const a = way.pts[i - 1], b = way.pts[i]
        const x0 = Math.min(a[0], b[0]), x1 = Math.max(a[0], b[0]), y0 = Math.min(a[1], b[1]), y1 = Math.max(a[1], b[1])
        for (const bld of this.buildings) {
          const bb = bld.bbox
          if (bb[2] < x0 || bb[0] > x1 || bb[3] < y0 || bb[1] > y1 || bld.z1 - bld.z0 < 3) continue
          for (const e of bld.edges) {
            // where does the track segment a→b cross wall e?
            const rx = b[0] - a[0], ry = b[1] - a[1], ex = e.q[0] - e.p[0], ey = e.q[1] - e.p[1]
            const den = rx * ey - ry * ex
            if (Math.abs(den) < 1e-9) continue
            const t = ((e.p[0] - a[0]) * ey - (e.p[1] - a[1]) * ex) / den
            const u = ((e.p[0] - a[0]) * ry - (e.p[1] - a[1]) * rx) / den
            if (t < 0 || t > 1 || u < 0 || u > 1) continue
            const d = u * e.len
            const list = e.portals || (e.portals = [])
            // two tracks side by side share one wider mouth
            const near = list.find((p) => d > p.d0 - 2 * HALF - 2 && d < p.d1 + 2 * HALF + 2)
            if (near) {
              near.d0 = Math.min(near.d0, d - HALF)
              near.d1 = Math.max(near.d1, d + HALF)
            } else list.push({ d0: d - HALF, d1: d + HALF, h: Math.min(4.6, bld.z1 - bld.z0 - 0.4) })
            bld.tunnel = true
          }
        }
      }
    }
    for (const b of this.buildings) for (const e of b.edges) if (e.portals) for (const p of e.portals) {
      p.d0 = Math.max(0.2, p.d0)
      p.d1 = Math.min(e.len - 0.2, p.d1)
    }
    this.tunnels = this.buildings.filter((b) => b.tunnel)
  }

  // Is the ground point inside a building that a track tunnels through?
  inTunnel(x, y) {
    for (const b of this.tunnels) {
      const bb = b.bbox
      if (x < bb[0] || x > bb[2] || y < bb[1] || y > bb[3]) continue
      if (inside(b.pts, x, y)) return true
    }
    return false
  }

  // Street lamps along the public roads: a post at the kerb with an arm
  // reaching over the carriageway.
  #placeLamps() {
    this.lamps = []
    const taken = new Set()
    for (const f of this.layers.road) {
      const major = f.cls === 'motorway' || f.cls === 'trunk' || f.cls === 'primary'
      const off = (ROAD_WIDTH[f.cls] || 6) / 2 + 1.2
      sample(f.pts, major ? 42 : 50, (x, y, ux, uy) => {
        const lx = x - uy * off, ly = y + ux * off
        // roads mapped as two carriageways, and junctions, would double them up
        const cell = `${Math.round(lx / 14)},${Math.round(ly / 14)}`
        if (taken.has(cell) || this.gone(lx, ly)) return
        taken.add(cell)
        this.lamps.push({ lamp: true, x: lx, y: ly, ax: uy, ay: -ux, h: major ? 10 : 7.5, arm: major ? 2.4 : 1.6 })
      })
    }
  }

  // Patches of drier and darker grass so the land is not one flat colour.
  #mottle() {
    const rand = rng(7)
    this.blobs = [[], [], []]
    const [x0, y0, x1, y1] = this.bounds
    const pad = 400
    const count = Math.round(((x1 - x0 + 2 * pad) * (y1 - y0 + 2 * pad)) / 17000)
    for (let i = 0; i < count; i++) {
      const x = x0 - pad + rand() * (x1 - x0 + 2 * pad)
      const y = y0 - pad + rand() * (y1 - y0 + 2 * pad)
      if (!this.gone(x, y)) this.blobs[(rand() * 3) | 0].push([x, y, 18 + rand() * rand() * 110, (rand() * 1e6) | 0])
    }
  }

  #parkCars() {
    const rand = rng(31)
    for (const lot of this.layers.parking) {
      const pts = lot.pts
      const a = longestEdgeAngle(pts)
      const ax = Math.cos(a), ay = Math.sin(a)
      const [x0, y0, x1, y1] = lot.bbox
      const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2
      const R = Math.hypot(x1 - x0, y1 - y0) / 2
      // the roads running through the car park are its aisles: no bays on them
      const aisles = []
      for (const f of [...this.layers.service, ...this.layers.road]) {
        const bb = f.bbox
        if (bb[2] < x0 || bb[0] > x1 || bb[3] < y0 || bb[1] > y1) continue
        for (let i = 1; i < f.pts.length; i++) aisles.push([f.pts[i - 1], f.pts[i]])
      }
      const onAisle = (x, y) => {
        for (const [a, b] of aisles) {
          const dx = b[0] - a[0], dy = b[1] - a[1]
          const t = Math.min(1, Math.max(0, ((x - a[0]) * dx + (y - a[1]) * dy) / (dx * dx + dy * dy || 1)))
          if (Math.hypot(a[0] + dx * t - x, a[1] + dy * t - y) < 4.6) return true
        }
        return false
      }
      const cars = []
      // rows of bays: two rows back to back, then an aisle
      let v = -R
      let row = 0
      while (v < R && cars.length < 700) {
        for (let u = -R; u < R; u += 2.7) {
          if (rand() > 0.6) continue
          const x = cx + ax * u - ay * v
          const y = cy + ay * u + ax * v
          if (this.gone(x, y) || !inside(pts, x, y)) continue
          if (nearestOnRing(pts, x, y).d < 3 || onAisle(x, y)) continue
          cars.push([x, y, (rand() * CAR_COLORS.length) | 0])
        }
        v += row % 2 === 0 ? 5.2 : 11.5
        row++
      }
      lot.cars = cars
      lot.axis = [ax, ay]
    }
  }

  #mergeRunways() {
    const byRef = new Map()
    for (const f of this.layers.runway) {
      if (!f.ref) continue
      if (!byRef.has(f.ref)) byRef.set(f.ref, { ref: f.ref, w: f.w, pts: [] })
      byRef.get(f.ref).pts.push(...f.pts)
    }
    // unnamed end pieces (starter strips) belong to the runway they touch
    const near = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]) < 3
    for (const f of this.layers.runway) {
      if (f.ref) continue
      for (const r of byRef.values()) {
        if (r.pts.some((p) => near(p, f.pts[0]) || near(p, f.pts.at(-1)))) {
          r.pts.push(...f.pts)
          break
        }
      }
    }
    const out = []
    for (const r of byRef.values()) {
      let a = r.pts[0], b = r.pts[0]
      for (const p of r.pts) {
        if (p[0] < a[0]) a = p
        if (p[0] > b[0]) b = p
      }
      const len = Math.hypot(b[0] - a[0], b[1] - a[1])
      const [west, east] = r.ref.split('/')
      out.push({ ref: r.ref, w: r.w, a, b, len, ux: (b[0] - a[0]) / len, uy: (b[1] - a[1]) / len, west, east, y: (a[1] + b[1]) / 2 })
    }
    return out
  }

  // Stand centrelines give the parking heading; stands that face a terminal
  // also get a jet bridge reaching for the forward left door.
  #buildStands() {
    const terminals = this.buildings.filter((b) => b.terminal && b.area > 300)
    const nearTerminal = (x, y) => {
      let best = null
      for (const t of terminals) {
        const bb = t.bbox
        if (x < bb[0] - 90 || x > bb[2] + 90 || y < bb[1] - 90 || y > bb[3] + 90) continue
        const n = nearestOnRing(t.pts, x, y)
        if (!best || n.d < best.d) best = { ...n, t }
      }
      return best
    }
    for (const f of this.layers.stand) {
      const pts = f.pts
      if (pts.length < 2) continue
      const first = nearTerminal(pts[0][0], pts[0][1])
      const last = nearTerminal(pts.at(-1)[0], pts.at(-1)[1])
      const reversed = first && (!last || first.d < last.d)
      const line = reversed ? pts.slice().reverse() : pts
      const nose = line.at(-1)
      // heading from a point a little way back along the lead-in line
      let back = line.at(-2)
      for (let i = line.length - 2; i >= 0; i--) {
        back = line[i]
        if (Math.hypot(nose[0] - back[0], nose[1] - back[1]) > 10) break
      }
      const len = Math.hypot(nose[0] - back[0], nose[1] - back[1]) || 1
      const ux = (nose[0] - back[0]) / len, uy = (nose[1] - back[1]) / len
      const stand = { x: nose[0], y: nose[1], ux, uy, heading: ((Math.atan2(ux, uy) * 180) / Math.PI + 360) % 360, ref: f.ref || null }
      // each straight piece of the lead-in line: aircraft may stop on any of them
      stand.segs = []
      for (let i = 1; i < line.length; i++) {
        const a = line[i - 1], b = line[i]
        const l = Math.hypot(b[0] - a[0], b[1] - a[1])
        if (l < 8) continue
        const sx = (b[0] - a[0]) / l, sy = (b[1] - a[1]) / l
        stand.segs.push({ ax: a[0], ay: a[1], ux: sx, uy: sy, len: l, heading: ((Math.atan2(sx, sy) * 180) / Math.PI + 360) % 360 })
      }
      this.stands.push(stand)

      if (!AIRPORT.jetBridges) continue
      // jet bridge: terminal wall → rotunda → cab beside the forward left door
      const lx = -uy, ly = ux
      const door = [nose[0] - ux * 5 + lx * 4.2, nose[1] - uy * 5 + ly * 4.2]
      const hit = nearTerminal(door[0] + lx * 10, door[1] + ly * 10)
      if (!hit || hit.d > 60 || hit.d < 5) continue
      const e = hit.t.edges[hit.i]
      const wall = [hit.x, hit.y]
      const out = Math.min(12, hit.d * 0.45)
      const rot = [wall[0] + e.nx * out, wall[1] + e.ny * out]
      if (Math.hypot(door[0] - rot[0], door[1] - rot[1]) > 55) continue
      this.objects.push(bridgeObject([wall, rot, door]))
      stand.bridge = true
    }
    for (const f of this.layers.jetbridge) {
      if (f.pts.length >= 2) this.objects.push(bridgeObject(f.pts))
    }
  }

  #buildHolds(nodes) {
    for (const n of nodes) {
      const [x, y] = n.at
      let best = null
      for (const t of this.layers.taxiway) {
        const bb = t.bbox
        if (x < bb[0] - 20 || x > bb[2] + 20 || y < bb[1] - 20 || y > bb[3] + 20) continue
        for (let i = 1; i < t.pts.length; i++) {
          const a = t.pts[i - 1], b = t.pts[i]
          const dx = b[0] - a[0], dy = b[1] - a[1]
          const len2 = dx * dx + dy * dy || 1
          const k = Math.min(1, Math.max(0, ((x - a[0]) * dx + (y - a[1]) * dy) / len2))
          const d = Math.hypot(a[0] + dx * k - x, a[1] + dy * k - y)
          if (!best || d < best.d) best = { d, ux: dx / Math.sqrt(len2), uy: dy / Math.sqrt(len2), w: t.w }
        }
      }
      if (best && best.d < 12) this.holds.push({ x, y, ux: best.ux, uy: best.uy, w: best.w })
    }
  }

  #buildTowers(towers, masts) {
    for (const t of towers) {
      const [x, y] = t.at
      if (t.type === 'aircraft_control') {
        const h = t.h || 87
        this.objects.push({
          cx: x, cy: y, tall: h,
          prisms: [
            prism(ngon(x, y, 4.2, 10), 0, h - 24, rgb('#cfd2d6'), rgb('#b9bcc1')),
            prism(ngon(x, y, 7.5, 12), h - 24, h - 20, rgb('#b3b7bd'), rgb('#c9ccd1')),
            prism(ngon(x, y, 10.5, 12), h - 20, h - 12, rgb('#2f5d76'), rgb('#d7dade'), { glass: 'cab' }),
            prism(ngon(x, y, 8, 12), h - 12, h - 9.5, rgb('#c4c7cc'), rgb('#e2e4e7')),
            prism(ngon(x, y, 0.7, 4), h - 9.5, h, rgb('#8d9096'), rgb('#8d9096')),
          ],
        })
        this.controlTower = { x, y, h }
      } else if (t.type === 'radar') {
        this.objects.push({ cx: x, cy: y, tall: 30, prisms: [prism(ngon(x, y, 3, 6), 0, 24, rgb('#b9bcc2'), rgb('#a5a8ae'))], ball: { z: 29, r: 6.5 } })
      } else if (t.type === 'communication') {
        this.objects.push({ cx: x, cy: y, tall: 40, prisms: [prism(ngon(x, y, 1.1, 4), 0, 40, rgb('#9a5148'), rgb('#9a5148'))] })
      }
    }
    for (const m of masts) {
      const [x, y] = m.at
      this.masts.push([x, y, 32])
      this.objects.push({
        cx: x, cy: y, tall: 33,
        prisms: [prism(ngon(x, y, 0.55, 4), 0, 31, rgb('#8b8f96'), rgb('#8b8f96')), prism(ngon(x, y, 2.4, 6), 31, 32.4, rgb('#6f737a'), rgb('#dfe1e4'))],
      })
    }
  }

  // ---- static render ---------------------------------------------------------

  // `sun`: { sx, sy } unit vector pointing toward the sun on the ground plane,
  // `el` its elevation in radians, `strength` 0..1 for how much it casts shadows.
  render(ctx, cam, dpr, sun) {
    const t0 = performance.now()
    const W = cam.width
    const H = cam.height
    const s = cam.scale
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.fillStyle = C.land
    ctx.fillRect(0, 0, W * dpr, H * dpr)

    // Visible world rectangle (padded for tall buildings and wide lines).
    const corners = [cam.unproject(0, 0), cam.unproject(W, 0), cam.unproject(0, H + 120 * s + 60), cam.unproject(W, H + 120 * s + 60)]
    const view = [
      Math.min(...corners.map((c) => c[0])) - 120,
      Math.min(...corners.map((c) => c[1])) - 120,
      Math.max(...corners.map((c) => c[0])) + 120,
      Math.max(...corners.map((c) => c[1])) + 120,
    ]
    const visible = (bb) => bb[2] >= view[0] && bb[0] <= view[2] && bb[3] >= view[1] && bb[1] <= view[3]
    const pointVisible = (x, y, pad = 0) => x >= view[0] - pad && x <= view[2] + pad && y >= view[1] - pad && y <= view[3] + pad

    const m = cam.groundMatrix()
    const ground = () => ctx.setTransform(m[0] * dpr, m[1] * dpr, m[2] * dpr, m[3] * dpr, m[4] * dpr, m[5] * dpr)
    ground()
    const px = 1 / s // one screen pixel in metres
    ctx.lineJoin = 'round'

    const fillAll = (list, color, stroke, strokeWidth = px) => {
      for (const f of list) {
        if (!visible(f.bbox)) continue
        ctx.beginPath()
        poly(ctx, f.pts)
        ctx.fillStyle = typeof color === 'function' ? color(f) : color
        ctx.fill()
        if (stroke) {
          ctx.strokeStyle = stroke
          ctx.lineWidth = strokeWidth
          ctx.stroke()
        }
      }
    }
    const strokeAll = (list, color, width) => {
      ctx.strokeStyle = color
      ctx.beginPath()
      let any = false
      for (const f of list) {
        if (!visible(f.bbox)) continue
        const w = typeof width === 'function' ? width(f) : width
        if (w == null) continue
        if (typeof width === 'function') {
          ctx.lineWidth = w
          strokeLine(ctx, f.pts)
        } else {
          line(ctx, f.pts)
          any = true
        }
      }
      if (any) {
        ctx.lineWidth = width
        ctx.stroke()
      }
    }

    // Detail textures are blended over the flat colours ("overlay"), so they
    // add grain and patchiness without moving the palette.
    const textured = (name, strength, draw) => {
      if (!USES_TEXTURES) return
      const t = texturePattern(ctx, this.textures?.[name], s * dpr)
      if (!t) return
      ctx.save()
      ctx.globalCompositeOperation = 'overlay'
      ctx.globalAlpha = strength * t.alpha
      draw(t.pattern)
      ctx.restore()
    }
    const wholeView = (pattern) => {
      ctx.fillStyle = pattern
      ctx.fillRect(view[0], view[1], view[2] - view[0], view[3] - view[1])
    }

    // --- land ---
    fillAll(this.layers.aerodrome, C.aerodrome)
    fillAll(this.layers.farmland, (f) => f.tone)
    fillAll(this.layers.green, C.green)
    // Patches of drier and lusher grass: irregular shapes with a drawn edge.
    const tones = ['rgba(214,192,98,0.26)', 'rgba(86,112,50,0.16)', 'rgba(176,190,98,0.20)']
    this.blobs.forEach((list, i) => {
      ctx.fillStyle = tones[i]
      for (const [x, y, r, seed] of list) {
        if (!pointVisible(x, y, r * 1.4)) continue
        ctx.beginPath()
        for (let k = 0; k <= 9; k++) {
          const a = (k / 9) * Math.PI * 2
          const q = r * (0.62 + 0.7 * windowHash(seed, k % 9, 0, 0))
          const px2 = x + Math.cos(a) * q * 1.35, py2 = y + Math.sin(a) * q * 0.8
          k ? ctx.lineTo(px2, py2) : ctx.moveTo(px2, py2)
        }
        ctx.fill()
      }
    })
    // tufts: little strokes of darker grass, seen close up
    if (s > 1.3) {
      const step = 9
      ctx.strokeStyle = 'rgba(58,84,34,0.42)'
      ctx.lineWidth = Math.max(0.16, 0.8 * px)
      ctx.lineCap = 'round'
      ctx.beginPath()
      for (let gx = Math.floor(view[0] / step); gx <= view[2] / step; gx++) {
        for (let gy = Math.floor(view[1] / step); gy <= view[3] / step; gy++) {
          const h1 = windowHash(11, gx, gy, 0)
          if (h1 < 0.5) continue
          const h2 = windowHash(12, gx, gy, 0)
          const x = (gx + h2) * step, y = (gy + (h1 - 0.5) * 2) * step
          for (const lean of [-0.5, 0.1, 0.6]) {
            ctx.moveTo(x + lean * 0.5, y)
            ctx.lineTo(x + lean * 1.3, y + 1.2)
          }
        }
      }
      ctx.stroke()
      ctx.lineCap = 'butt'
    }
    textured('meadow', 0.75, wholeView)
    textured('grass', 0.6, wholeView)
    fillAll(this.layers.wood, C.wood)
    // Water lies below the quays. The basin is filled with the colour of the
    // quay wall and the water is drawn a wall's height lower inside it, so the
    // wall shows along the far banks; a stone coping then runs round the edge.
    const waters = this.layers.water.filter((f) => visible(f.bbox))
    if (waters.length) {
      const outline = () => {
        ctx.beginPath()
        for (const f of waters) poly(ctx, f.pts)
      }
      outline()
      ctx.fillStyle = C.quayWall
      ctx.fill()
      ctx.save()
      ctx.clip()
      const drop = 2.6 * HEIGHT * s // the wall's height on screen
      ctx.setTransform(m[0] * dpr, m[1] * dpr, m[2] * dpr, m[3] * dpr, m[4] * dpr, (m[5] + drop) * dpr)
      fillAll(waters, C.water)
      textured('water', 0.35, (pattern) => fillAll(waters, pattern))
      // drawn ripples: short light and dark strokes on a jittered grid
      if (s > 0.4) {
        const step = s > 1.5 ? 22 : 34
        const lw = Math.max(0.7, 1.2 * px)
        for (const [color, shift] of [[C.waterLight, 0], [C.waterDark, 0.5]]) {
          ctx.strokeStyle = color
          ctx.lineWidth = lw
          ctx.lineCap = 'round'
          ctx.beginPath()
          for (let gx = Math.floor(view[0] / step); gx <= view[2] / step; gx++) {
            for (let gy = Math.floor(view[1] / step); gy <= view[3] / step; gy++) {
              const h1 = windowHash(77, gx, gy, shift ? 1 : 0), h2 = windowHash(78, gx, gy, shift ? 1 : 0)
              if (h1 < 0.35) continue
              const x = (gx + h2 + shift) * step, y = (gy + h1 * 0.9) * step
              const len = 8 + h2 * 12
              ctx.moveTo(x, y)
              ctx.quadraticCurveTo(x + len / 4, y + 2.2, x + len / 2, y)
              ctx.quadraticCurveTo(x + (len * 3) / 4, y - 2.2, x + len, y)
            }
          }
          ctx.stroke()
        }
        ctx.lineCap = 'butt'
      }
      // darker water at the foot of the wall
      outline()
      ctx.strokeStyle = C.quayFoot
      ctx.lineWidth = Math.max(1.2, 1.5 * px)
      ctx.stroke()
      ctx.restore()
      ground()
      outline()
      ctx.strokeStyle = C.copingEdge
      ctx.lineWidth = Math.max(2.3, 1.8 * px)
      ctx.stroke()
      ctx.strokeStyle = C.coping
      ctx.lineWidth = Math.max(1.7, 1.1 * px)
      ctx.stroke()
    }
    ctx.lineCap = 'round'
    strokeAll(this.layers.river, C.water, Math.max(9, 2 * px))

    // --- railways ---
    ctx.lineCap = 'butt'
    strokeAll(this.layers.rail, C.rail, Math.max(3.2, 1.2 * px))
    if (s > 1) {
      ctx.setLineDash([0.4, 1.2])
      strokeAll(this.layers.rail, 'rgba(210,200,185,0.6)', 2.4)
      ctx.setLineDash([])
    }

    // --- public roads ---
    ctx.lineCap = 'round'
    const major = (f) => f.cls === 'motorway' || f.cls === 'trunk' || f.cls === 'primary'
    strokeAll(this.layers.road, C.roadCase, (f) => (s > 0.25 || major(f) ? Math.max(ROAD_WIDTH[f.cls] + 1.6, 2 * px) : null))
    strokeAll(this.layers.road, C.asphalt, (f) => (s > 0.25 || major(f) ? Math.max(ROAD_WIDTH[f.cls], 1.1 * px) : null))
    if (s > 0.9) {
      ctx.lineCap = 'butt'
      ctx.setLineDash([3, 6])
      strokeAll(this.layers.road, C.roadLine, (f) => (f.oneway || f.cls === 'residential' ? null : 0.22))
      ctx.setLineDash([])
      // lane lines on dual carriageways
      ctx.setLineDash([3, 9])
      strokeAll(this.layers.road, C.roadLine, (f) => (f.oneway && (f.cls === 'motorway' || f.cls === 'trunk') && !f.link ? 0.2 : null))
      ctx.setLineDash([])
    }

    // --- car parks ---
    fillAll(this.layers.parking, C.parking, 'rgba(40,42,48,0.5)', Math.max(0.3, 0.6 * px))
    textured('asphalt', 0.7, (pattern) => fillAll(this.layers.parking, pattern))
    // parked cars: flat marks from a distance, little 3D cars up close (drawn with the buildings)
    const cars3d = s > 1.5
    if (s > 0.85 && !cars3d) this.#cars(ctx, visible)

    // --- aprons ---
    fillAll(this.layers.apron, C.apron, C.apronEdge, Math.max(0.8, px))
    textured('concrete', 0.85, (pattern) => fillAll(this.layers.apron, pattern))
    if (s > 0.35) {
      for (const f of this.layers.apron) {
        if (!visible(f.bbox)) continue
        if (!f.axis) f.axis = longestEdgeAngle(f.pts)
        ctx.save()
        ctx.beginPath()
        poly(ctx, f.pts)
        ctx.clip()
        const [x0, y0, x1, y1] = f.bbox
        const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2
        const R = Math.hypot(x1 - x0, y1 - y0) / 2
        const ax = Math.cos(f.axis), ay = Math.sin(f.axis)
        ctx.strokeStyle = C.apronJoint
        ctx.lineWidth = Math.max(0.18, 0.7 * px)
        ctx.beginPath()
        const step = s > 1.6 ? 15 : 30
        for (let k = -R; k <= R; k += step) {
          ctx.moveTo(cx + ax * k - ay * -R, cy + ay * k + ax * -R)
          ctx.lineTo(cx + ax * k - ay * R, cy + ay * k + ax * R)
          ctx.moveTo(cx + ax * -R - ay * k, cy + ay * -R + ax * k)
          ctx.lineTo(cx + ax * R - ay * k, cy + ay * R + ax * k)
        }
        ctx.stroke()
        ctx.restore()
      }
    }

    // --- apron paint: edge line, wing-clearance lines and equipment boxes ---
    if (s > 0.6) {
      const aprons = this.layers.apron.filter((f) => visible(f.bbox))
      if (aprons.length) {
        ctx.save()
        ctx.beginPath()
        for (const f of aprons) poly(ctx, f.pts)
        ctx.clip() // nothing of this lands on grass or taxiways
        ctx.lineCap = 'butt'
        // a white line along the apron's edge (half of the stroke is clipped away), red inside it
        ctx.strokeStyle = 'rgba(250,248,240,0.95)'
        ctx.lineWidth = Math.max(1.6, 2.4 * px)
        for (const f of aprons) strokeLine(ctx, f.pts)
        if (s > 1.2) {
          ctx.strokeStyle = '#d8482f'
          ctx.lineWidth = Math.max(0.5, 0.9 * px)
          for (const f of aprons) strokeLine(ctx, f.pts)
        }
        if (s > 0.9) {
          for (const st of this.stands) {
            if (!pointVisible(st.x, st.y, 60)) continue
            const nx = -st.uy, ny = st.ux
            const at = (f, r) => [st.x + st.ux * f + nx * r, st.y + st.uy * f + ny * r]
            // wing-clearance lines either side of the stand
            ctx.strokeStyle = 'rgba(250,248,240,0.85)'
            ctx.lineWidth = Math.max(0.3, 0.8 * px)
            ctx.setLineDash([2.5, 2.5])
            ctx.beginPath()
            for (const side of [-19, 19]) {
              const a = at(-40, side), b = at(3, side)
              ctx.moveTo(a[0], a[1])
              ctx.lineTo(b[0], b[1])
            }
            ctx.stroke()
            ctx.setLineDash([])
            // equipment parking boxes ahead of the wingtips
            ctx.strokeStyle = '#d8482f'
            ctx.lineWidth = Math.max(0.35, 0.9 * px)
            ctx.beginPath()
            for (const side of [-11, 11]) {
              for (const half of [2.2, 0.9]) {
                const c = [[6 - half, side - half], [6 + half, side - half], [6 + half, side + half], [6 - half, side + half]].map(([f, r]) => at(f, r))
                ctx.moveTo(c[0][0], c[0][1])
                for (let k = 1; k < 4; k++) ctx.lineTo(c[k][0], c[k][1])
                ctx.closePath()
              }
            }
            ctx.stroke()
          }
        }
        ctx.restore()
      }
    }

    // --- airside and other service roads ---
    if (s > 0.3) {
      ctx.lineCap = 'round'
      if (s > 0.8) strokeAll(this.layers.service, 'rgba(250,248,240,0.9)', ROAD_WIDTH.service + 0.9)
      strokeAll(this.layers.service, C.service, Math.max(ROAD_WIDTH.service, 0.9 * px))
    }

    // --- taxiways ---
    ctx.lineCap = 'round'
    strokeAll(this.layers.taxiway, C.taxiShoulder, (f) => (f.lane ? null : Math.max(f.w + 7, 2 * px)))
    strokeAll(this.layers.taxiway, C.taxiway, (f) => (f.lane ? null : Math.max(f.w, 1.5 * px)))
    // double yellow edge lines: a yellow band with asphalt laid back inside it,
    // all taxiways together so that junctions stay clear
    if (s > 0.9) {
      strokeAll(this.layers.taxiway, C.taxiLine, (f) => (f.lane ? null : f.w - 1.6))
      strokeAll(this.layers.taxiway, C.taxiway, (f) => (f.lane ? null : f.w - 2.6))
    }
    textured('asphalt', 0.75, (pattern) => strokeAll(this.layers.taxiway, pattern, (f) => (f.lane ? null : Math.max(f.w, 1.5 * px))))
    if (s > 0.16) strokeAll(this.layers.taxiway, C.taxiLine, Math.max(0.5, 0.75 * px))

    // --- runways ---
    ctx.lineCap = 'butt'
    for (const f of this.layers.runway) {
      ctx.strokeStyle = C.runwayShoulder
      ctx.lineWidth = f.w + 15
      strokeLine(ctx, f.pts)
    }
    for (const f of this.layers.runway) {
      ctx.strokeStyle = C.runway
      ctx.lineWidth = f.w
      strokeLine(ctx, f.pts)
    }
    textured('asphalt', 0.75, (pattern) => {
      ctx.strokeStyle = pattern
      for (const f of this.layers.runway) {
        ctx.lineWidth = f.w
        strokeLine(ctx, f.pts)
      }
    })
    for (const r of this.runways) this.#runwayMarkings(ctx, r, px)

    // --- holding points and stands ---
    if (s > 0.5) {
      ctx.lineCap = 'butt'
      for (const h of this.holds) {
        if (!pointVisible(h.x, h.y)) continue
        const nx = -h.uy, ny = h.ux
        const half = h.w / 2 - 1.5
        for (const [off, dash, color, lw] of [
          [0, null, '#1d1e22', 3.4],
          [-0.9, null, C.taxiLine, 0.5],
          [-0.2, null, C.taxiLine, 0.5],
          [0.7, [1.2, 1.2], C.taxiLine, 0.9],
        ]) {
          ctx.strokeStyle = color
          ctx.lineWidth = lw
          ctx.setLineDash(dash || [])
          ctx.beginPath()
          ctx.moveTo(h.x + h.ux * off + nx * half, h.y + h.uy * off + ny * half)
          ctx.lineTo(h.x + h.ux * off - nx * half, h.y + h.uy * off - ny * half)
          ctx.stroke()
        }
        ctx.setLineDash([])
      }
    }
    if (s > 0.3) {
      ctx.lineCap = 'round'
      strokeAll(this.layers.stand, C.taxiLine, Math.max(0.45, 0.7 * px))
    }
    if (s > 0.9) {
      ctx.lineCap = 'butt'
      ctx.font = '700 4px system-ui, sans-serif'
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      for (const st of this.stands) {
        if (!pointVisible(st.x, st.y)) continue
        const nx = -st.uy, ny = st.ux
        // stop bar
        ctx.strokeStyle = C.taxiLine
        ctx.lineWidth = 0.6
        ctx.beginPath()
        ctx.moveTo(st.x + nx * 3, st.y + ny * 3)
        ctx.lineTo(st.x - nx * 3, st.y - ny * 3)
        ctx.stroke()
        if (st.ref && s > 1.5) {
          const x = st.x + st.ux * 6, y = st.y + st.uy * 6
          ctx.save()
          // text reads for a pilot taxiing in: "up" is the direction of travel
          ctx.transform(st.uy, -st.ux, -st.ux, -st.uy, x, y)
          const w = ctx.measureText(st.ref).width + 2.4
          ctx.fillStyle = '#1d1e22'
          ctx.fillRect(-w / 2, -3, w, 6)
          ctx.fillStyle = C.taxiLine
          ctx.fillText(st.ref, 0, 0.3)
          ctx.restore()
        }
      }
    }

    // light fittings set into the pavement, visible by day when close
    if (s > 1.6) {
      for (const pass of [0, 1]) {
        for (const g of this.airfieldLights()) {
          ctx.fillStyle = pass ? g.color : '#24272c'
          ctx.globalAlpha = pass ? 0.75 : 1
          ctx.beginPath()
          for (const [x, y, ux, uy] of g.list) if (pointVisible(x, y)) barPath(ctx, x, y, ux, uy, g.len + (pass ? 0 : 0.5), g.wid + (pass ? 0 : 0.4))
          ctx.fill()
        }
      }
      ctx.globalAlpha = 1
    }
    const tGround = performance.now()

    // --- cast shadows ---
    // Drawn opaque on a scratch canvas, then blended once, so overlapping
    // shadows do not stack into darker patches.
    const el = Math.max(0.2, sun.el)
    const reach = Math.min(1 / Math.tan(el), 2.4)
    const vx = -sun.sx * reach, vy = -sun.sy * reach
    if (sun.strength > 0.03) {
      const sc = this.shadowCanvas || (this.shadowCanvas = makeCanvas(1, 1))
      if (sc.width !== ctx.canvas.width || sc.height !== ctx.canvas.height) {
        sc.width = ctx.canvas.width
        sc.height = ctx.canvas.height
      }
      const g = sc.getContext('2d')
      g.setTransform(1, 0, 0, 1, 0, 0)
      g.clearRect(0, 0, sc.width, sc.height)
      g.setTransform(m[0] * dpr, m[1] * dpr, m[2] * dpr, m[3] * dpr, m[4] * dpr, m[5] * dpr)
      g.fillStyle = '#121828'
      const cast = (p) => {
        if (p.z1 * reach * s < 0.7) return
        const dx = vx * p.z1, dy = vy * p.z1
        g.beginPath()
        const ring = p.ccw
        g.moveTo(ring[0][0] + dx, ring[0][1] + dy)
        for (let i = 1; i < ring.length; i++) g.lineTo(ring[i][0] + dx, ring[i][1] + dy)
        g.closePath()
        for (const e of p.edges) {
          // each swept wall, wound counter-clockwise so the nonzero rule unions them
          const flip = (e.q[0] - e.p[0]) * dy - (e.q[1] - e.p[1]) * dx <= 0
          const a = flip ? e.q : e.p, b = flip ? e.p : e.q
          g.moveTo(a[0], a[1])
          g.lineTo(b[0], b[1])
          g.lineTo(b[0] + dx, b[1] + dy)
          g.lineTo(a[0] + dx, a[1] + dy)
          g.closePath()
        }
        g.fill()
      }
      const pad = 90 * reach
      for (const b of this.buildings) {
        const bb = b.bbox
        if (bb[2] < view[0] - pad || bb[0] > view[2] + pad || bb[3] < view[1] - pad || bb[1] > view[3] + pad) continue
        cast(b)
      }
      for (const o of this.objects) {
        if (!pointVisible(o.cx, o.cy, pad)) continue
        for (const p of o.prisms) if (p.z0 < 1 || o.bridge) cast(p)
      }
      if (s > 0.35) {
        for (const t of this.trees) {
          if (!pointVisible(t.x, t.y, 30)) continue
          const x = t.x + vx * t.h * 0.6, y = t.y + vy * t.h * 0.6
          g.beginPath()
          g.arc(x, y, t.r, 0, Math.PI * 2)
          g.fill()
        }
      }
      ctx.setTransform(1, 0, 0, 1, 0, 0)
      ctx.globalAlpha = 0.3 * sun.strength
      ctx.drawImage(sc, 0, 0)
      ctx.globalAlpha = 1
    }
    const tShadow = performance.now()

    // --- 3D objects, far to near ---
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.lineJoin = 'round'
    const light = { sx: sun.sx, sy: sun.sy, k: 0.34 * Math.max(0.35, sun.strength) }
    const lod = { outline: s > 0.3, glass: s > 0.5, mullion: s > 1.3, items: s > 0.5, windows: s >= WINDOW_SCALE }
    // Level of detail. Far out a house is a few pixels: houses and trees are
    // then drawn as flat batches of colour instead of one by one.
    const far = s < 0.7
    lod.simple = s < 0.9
    const list = []
    const flatHouses = []
    if (far) {
      // One path per colour, filled every hundred or so shapes: a single path
      // holding thousands of pieces is slow to fill.
      const batches = new Map()
      const batch = (color) => {
        let b = batches.get(color)
        if (!b) batches.set(color, (b = { path: new Path2D(), n: 0 }))
        if (++b.n > 120) {
          ctx.fillStyle = color
          ctx.fill(b.path)
          b.path = new Path2D()
          b.n = 1
        }
        return b.path
      }
      const flush = () => {
        for (const [color, b] of batches) {
          ctx.fillStyle = color
          ctx.fill(b.path)
        }
        batches.clear()
      }
      const sn = cam.sin, cs = cam.cos
      const P0 = [0, 0], P1 = [0, 0], P2 = [0, 0], P3 = [0, 0]
      for (const b of this.buildings) if (b.gable && visible(b.bbox)) flatHouses.push(b)
      for (const b of flatHouses) {
        if (!b.flat) b.flat = [shade(b.wall, 0.95), shade(b.wall, 0.74), shade(b.roof, 1)]
        const top = b.gable.eave
        for (const e of b.edges) {
          if (e.nx * sn + e.ny * cs >= 0) continue
          const path = batch(b.flat[e.nx * cs - e.ny * sn > 0 ? 1 : 0]) // right-hand walls are the shaded ones
          cam.project(e.p[0], e.p[1], 0, P0)
          cam.project(e.q[0], e.q[1], 0, P1)
          cam.project(e.q[0], e.q[1], top, P2)
          cam.project(e.p[0], e.p[1], top, P3)
          path.moveTo(P0[0], P0[1])
          path.lineTo(P1[0], P1[1])
          path.lineTo(P2[0], P2[1])
          path.lineTo(P3[0], P3[1])
          path.closePath()
        }
      }
      flush()
      for (const b of flatHouses) {
        const roof = batch(b.flat[2])
        const z = (b.gable.eave + b.gable.ridge) / 2
        for (let i = 0; i < 4; i++) {
          cam.project(b.pts[i][0], b.pts[i][1], z, P0)
          i ? roof.lineTo(P0[0], P0[1]) : roof.moveTo(P0[0], P0[1])
        }
        roof.closePath()
      }
      flush()
      // trees: square dots when tiny, otherwise two discs each, shade then foliage
      if (s < 0.3) {
        const d = Math.max(1.4, 9 * s)
        let last = -1
        for (const t of this.trees) {
          if (!pointVisible(t.x, t.y)) continue
          if (t.bucket !== last) ctx.fillStyle = TREE_TONES[(last = t.bucket)][1]
          cam.project(t.x, t.y, t.h * 0.6, P0)
          ctx.fillRect(P0[0] - d / 2, P0[1] - d / 2, d, d)
        }
      } else {
        for (const pass of [1, 0]) {
          for (const t of this.trees) {
            if (!pointVisible(t.x, t.y)) continue
            const path = batch(treeTones(t)[pass])
            cam.project(t.x, t.y, t.h * 0.62, P0)
            const r = Math.max(1, t.r * s * (t.conifer ? 0.8 : 1)) * (pass ? 1 : 0.85)
            const y = P0[1] + (pass ? r * 0.2 : -r * 0.1)
            path.moveTo(P0[0] + r, y)
            path.arc(P0[0], y, r, 0, Math.PI * 2)
          }
          flush()
        }
      }
    }
    // Everything else is drawn one by one, far to near. The order depends only
    // on the viewing angle, so it is worked out once per angle and reused.
    const lamps = s > 0.6
    for (const it of this.#sorted(cam)) {
      if (it.b) {
        if ((far && it.b.gable) || !visible(it.b.bbox)) continue
      } else if (it.o) {
        if (!pointVisible(it.o.cx, it.o.cy, 40)) continue
      } else if (it.t) {
        if (far || !pointVisible(it.t.x, it.t.y)) continue
      } else if (it.l) {
        if (!lamps || !pointVisible(it.l.x, it.l.y)) continue
      } else if (!cars3d || !pointVisible(it.car[0], it.car[1])) continue
      list.push(it)
    }
    // kept for the night lights, which are laid over the same buildings in the same order
    this.drawOrder = flatHouses.concat(list.flatMap((it) => (it.b ? [it.b] : it.o ? it.o.prisms : it.l || it.t ? [it.l || it.t] : [])))
    for (const it of list) {
      if (it.b) this.#building(ctx, cam, it.b, light, lod)
      else if (it.o) this.#object(ctx, cam, it.o, light, lod)
      else if (it.l) drawLamp(ctx, cam, it.l)
      else if (it.car) drawCar(ctx, cam, it.car, it.lot.axis, it.i, sun)
      else drawTree(ctx, cam, it.t)
    }
    this.stats = { ground: tGround - t0, shadows: tShadow - tGround, objects: performance.now() - tShadow, count: list.length }
  }

  #cars(ctx, visible) {
    const paths = CAR_COLORS.map(() => [])
    for (const lot of this.layers.parking) {
      if (!visible(lot.bbox) || !lot.cars.length) continue
      const [ax, ay] = lot.axis
      // cars are parked nose-in: long side across the row direction
      const lx = -ay * 2.2, ly = ax * 2.2
      const wx = ax * 0.95, wy = ay * 0.95
      for (const [x, y, c] of lot.cars) paths[c].push(x - lx - wx, y - ly - wy, x + lx - wx, y + ly - wy, x + lx + wx, y + ly + wy, x - lx + wx, y - ly + wy)
    }
    paths.forEach((p, i) => {
      if (!p.length) return
      ctx.fillStyle = CAR_COLORS[i]
      ctx.beginPath()
      for (let k = 0; k < p.length; k += 8) {
        ctx.moveTo(p[k], p[k + 1])
        ctx.lineTo(p[k + 2], p[k + 3])
        ctx.lineTo(p[k + 4], p[k + 5])
        ctx.lineTo(p[k + 6], p[k + 7])
        ctx.closePath()
      }
      ctx.fill()
    })
  }

  #runwayMarkings(ctx, r, px) {
    const { a, ux, uy, len, w } = r
    const nx = -uy, ny = ux
    const at = (s, t) => [a[0] + ux * s + nx * t, a[1] + uy * s + ny * t]
    const rect = (s0, s1, t0, t1) => {
      const p = [at(s0, t0), at(s1, t0), at(s1, t1), at(s0, t1)]
      ctx.moveTo(p[0][0], p[0][1])
      for (let i = 1; i < 4; i++) ctx.lineTo(p[i][0], p[i][1])
      ctx.closePath()
    }

    // Markings are laid out for a 50 m wide, long runway and scaled down for
    // narrower and shorter ones.
    const q = w / 50
    const short = len < 2400
    const reach = Math.min(1, len / 3000)

    // rubber deposits in the touchdown zones
    for (const [d0, d1, alpha] of [[230 * reach, 950 * reach, 0.1], [300 * reach, 780 * reach, 0.12], [380 * reach, 620 * reach, 0.14]]) {
      ctx.fillStyle = `rgba(12,12,14,${alpha})`
      ctx.beginPath()
      for (const end of [0, 1]) {
        const s0 = end ? len - d1 : d0, s1 = end ? len - d0 : d1
        rect(s0, s1, 2.5 * q, 9.5 * q)
        rect(s0, s1, -9.5 * q, -2.5 * q)
      }
      ctx.fill()
    }

    ctx.fillStyle = C.runwayMark
    ctx.beginPath()
    const lw = Math.max(0.9, 0.6 * px)
    rect(0, len, w / 2 - 2, w / 2 - 2 + lw)
    rect(0, len, -w / 2 + 2 - lw, -w / 2 + 2)
    for (let s = 120; s < len - 150; s += 50) rect(s, s + 30, -lw / 2 - 0.4, lw / 2 + 0.4)
    for (const end of [0, 1]) {
      const S = (d) => (end === 0 ? d : len - d)
      const R = (d0, d1, t0, t1) => rect(Math.min(S(d0), S(d1)), Math.max(S(d0), S(d1)), t0, t1)
      for (let k = 0; k < 6; k++) {
        const t = (3 + k * 3.5) * q
        R(6, 36, t, t + 1.8 * q)
        R(6, 36, -t - 1.8 * q, -t)
      }
      const aim = short ? 300 : 400
      R(aim, aim + (short ? 45 : 60), 6 * q, 15 * q)
      R(aim, aim + (short ? 45 : 60), -15 * q, -6 * q)
      for (const d of short ? [150, 450] : [150, 300, 600, 750]) {
        R(d, d + 22, 6 * q, 8 * q)
        R(d, d + 22, 9.5 * q, 11.5 * q)
        R(d, d + 22, -8 * q, -6 * q)
        R(d, d + 22, -11.5 * q, -9.5 * q)
      }
    }
    ctx.fill()

    ctx.font = `700 ${Math.round(15 * q)}px system-ui, sans-serif`
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    for (const [label, s, dir] of [[r.west, 60, 1], [r.east, len - 60, -1]]) {
      const [x, y] = at(s, 0)
      const upx = ux * dir, upy = uy * dir
      ctx.save()
      // local text axes: right = (up.y, -up.x), down = -up
      ctx.transform(upy, -upx, -upx, -upy, x, y)
      ctx.fillText(label, 0, 0)
      ctx.restore()
    }
  }

  #building(ctx, cam, b, light, lod) {
    if (b.gable) return drawGable(ctx, cam, b, light, lod)
    drawPrism(ctx, cam, b, light, lod)
    if (b.items && lod.items) {
      const items = b.items
      if (items.length > 1) items.sort((p, q) => cam.depth(q.cx, q.cy) - cam.depth(p.cx, p.cy))
      for (const it of items) drawPrism(ctx, cam, it, light, lod)
    }
  }

  #object(ctx, cam, o, light, lod) {
    for (const p of o.prisms) drawPrism(ctx, cam, p, light, lod)
    if (o.ball) {
      const [x, y] = cam.project(o.cx, o.cy, o.ball.z)
      const r = Math.max(1.5, o.ball.r * cam.scale)
      const g = ctx.createRadialGradient(x - r * 0.3, y - r * 0.4, r * 0.1, x, y, r)
      g.addColorStop(0, '#ffffff')
      g.addColorStop(1, '#b9bec6')
      ctx.fillStyle = g
      ctx.beginPath()
      ctx.arc(x, y, r, 0, Math.PI * 2)
      ctx.fill()
      ctx.strokeStyle = C.outline
      ctx.lineWidth = 0.7
      ctx.stroke()
    }
  }

  // Every static 3D thing, far to near, for the camera's viewing angle.
  #sorted(cam) {
    const cache = this.orderCache || (this.orderCache = new Map())
    const key = cam.angle.toFixed(4)
    let order = cache.get(key)
    if (order) return order
    order = []
    for (const b of this.buildings) order.push({ d: cam.depth(b.cx, b.cy), b })
    for (const o of this.objects) order.push({ d: cam.depth(o.cx, o.cy), o })
    for (const t of this.trees) order.push({ d: cam.depth(t.x, t.y), t })
    for (const l of this.lamps) order.push({ d: cam.depth(l.x, l.y), l })
    for (const lot of this.layers.parking) for (let i = 0; i < lot.cars.length; i++) order.push({ d: cam.depth(lot.cars[i][0], lot.cars[i][1]), car: lot.cars[i], lot, i })
    order.sort((p, q) => q.d - p.d)
    if (cache.size >= 3) cache.delete(cache.keys().next().value) // keep the last few angles only
    cache.set(key, order)
    return order
  }

  // Buildings and structures standing in front of the ground point (x, y), as
  // seen by `cam`: the ones that can hide something `radius` metres wide there.
  occludersFor(x, y, radius, cam) {
    if (!this.buildingGrid) {
      // every building, filed under each 100 m square its outline touches
      this.buildingGrid = new Map()
      this.tallest = 0
      for (const b of this.buildings) {
        this.tallest = Math.max(this.tallest, b.z1)
        for (let cx = Math.floor(b.bbox[0] / 100); cx <= Math.floor(b.bbox[2] / 100); cx++) {
          for (let cy = Math.floor(b.bbox[1] / 100); cy <= Math.floor(b.bbox[3] / 100); cy++) {
            const key = `${cx},${cy}`
            if (!this.buildingGrid.has(key)) this.buildingGrid.set(key, [])
            this.buildingGrid.get(key).push(b)
          }
        }
      }
    }
    const out = []
    const depth = cam.depth(x, y)
    // a building's picture reaches up the screen by about 1.7 m of ground per metre of height
    const far = radius + this.tallest * 1.7
    const seen = new Set()
    for (let cx = Math.floor((x - far) / 100); cx <= Math.floor((x + far) / 100); cx++) {
      for (let cy = Math.floor((y - far) / 100); cy <= Math.floor((y + far) / 100); cy++) {
        for (const b of this.buildingGrid.get(`${cx},${cy}`) || []) {
          const reach = radius + b.z1 * 1.7
          const bb = b.bbox
          if (x < bb[0] - reach || x > bb[2] + reach || y < bb[1] - reach || y > bb[3] + reach) continue
          if (seen.has(b)) continue
          seen.add(b)
          if (inside(b.pts, x, y)) continue
          const n = nearestOnRing(b.pts, x, y)
          if (n.d > reach || cam.depth(n.x, n.y) >= depth) continue
          out.push(b)
        }
      }
    }
    for (const o of this.objects) {
      if (Math.hypot(o.cx - x, o.cy - y) > radius + o.tall * 1.7 || cam.depth(o.cx, o.cy) >= depth) continue
      out.push(...o.prisms)
    }
    // trees standing in front
    const reach = radius + 34
    for (let cx = Math.floor((x - reach) / 40); cx <= Math.floor((x + reach) / 40); cx++) {
      for (let cy = Math.floor((y - reach) / 40); cy <= Math.floor((y + reach) / 40); cy++) {
        for (const t of this.treeGrid.get(`${cx},${cy}`) || []) {
          if (cam.depth(t.x, t.y) >= depth || Math.hypot(t.x - x, t.y - y) > radius + t.r + t.h * 1.7) continue
          out.push(t)
        }
      }
    }
    return out
  }

  // Every light fitting on the airfield, grouped by kind. Each light is
  // [x, y, ux, uy]: where it is and the direction its bar lies along.
  airfieldLights() {
    if (this.fittings) return this.fittings
    const edge = [], centre = [], green = [], red = [], taxi = [], taxiEdge = [], hold = []
    for (const r of this.runways) {
      const { a, ux, uy, len, w } = r
      const nx = -uy, ny = ux
      for (let d = 0; d <= len; d += 60) for (const t of [w / 2, -w / 2]) edge.push([a[0] + ux * d + nx * t, a[1] + uy * d + ny * t, ux, uy])
      for (let d = 15; d < len; d += 30) centre.push([a[0] + ux * d, a[1] + uy * d, ux, uy])
      for (let t = -w / 2 + 1.5; t <= w / 2 - 1.4; t += 3) {
        for (const d of [4, len - 4]) green.push([a[0] + ux * d + nx * t, a[1] + uy * d + ny * t, nx, ny])
        for (const d of [1.5, len - 1.5]) red.push([a[0] + ux * d + nx * t, a[1] + uy * d + ny * t, nx, ny])
      }
    }
    for (const f of this.layers.taxiway) {
      sample(f.pts, 30, (x, y, ux, uy) => taxi.push([x, y, ux, uy]))
      if (!f.lane) sample(f.pts, 55, (x, y, ux, uy) => {
        for (const t of [f.w / 2, -f.w / 2]) taxiEdge.push([x - uy * t, y + ux * t, ux, uy])
      })
    }
    for (const h of this.holds) for (let k = -2; k <= 2; k++) hold.push([h.x - h.uy * k * (h.w / 5.5), h.y + h.ux * k * (h.w / 5.5), -h.uy, h.ux])
    return (this.fittings = [
      { list: taxi, color: 'rgba(120,255,160,0.95)', glow: '60,220,120', len: 1.2, wid: 0.45, reach: 3.5 },
      { list: taxiEdge, color: 'rgba(120,160,255,0.95)', glow: '70,120,255', len: 0.7, wid: 0.6, reach: 3 },
      { list: hold, color: 'rgba(255,205,90,1)', glow: '255,180,50', len: 1, wid: 0.5, reach: 3 },
      { list: centre, color: 'rgba(255,255,245,0.95)', glow: '255,250,225', len: 1.6, wid: 0.45, reach: 4 },
      { list: edge, color: 'rgba(255,255,240,1)', glow: '255,250,225', len: 1.4, wid: 0.7, reach: 7 },
      { list: green, color: 'rgba(120,255,150,1)', glow: '70,240,110', len: 1.4, wid: 0.6, reach: 5 },
      { list: red, color: 'rgba(255,90,80,1)', glow: '255,50,40', len: 1.4, wid: 0.6, reach: 4.5 },
    ])
  }

  // ---- night lights ---------------------------------------------------------

  renderLights(ctx, cam, dpr) {
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height)
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    const W = cam.width
    const H = cam.height
    const P = [0, 0]
    const s = cam.scale
    const size = Math.max(0.9, Math.min(2.4, s * 2.2))
    // no lights out in the cloud bank at the edge of the map
    const lim = this.lightLimit
    const inRange = (x, y) => {
      if (!lim) return true
      const q = ((x - lim.cx) / lim.rx) ** 2 + ((y - lim.cy) / lim.ry) ** 2
      if (q < 0.75) return true
      // thin the lights out towards the edge instead of cutting them off on a line
      return q < 1 && ((Math.abs(x * 7.13 + y * 3.71) % 1) > (q - 0.75) * 4)
    }

    const dots = (color, list, r = size) => {
      ctx.fillStyle = color
      ctx.beginPath()
      for (const [x, y, z = 0] of list) {
        if (!inRange(x, y)) continue
        cam.project(x, y, z, P)
        if (P[0] < -5 || P[1] < -5 || P[0] > W + 5 || P[1] > H + 5) continue
        ctx.moveTo(P[0] + r, P[1])
        ctx.arc(P[0], P[1], r, 0, Math.PI * 2)
      }
      ctx.fill()
    }
    const glow = (color, list, r, squash = 1) => {
      for (const [x, y, z = 0] of list) {
        if (!inRange(x, y)) continue
        cam.project(x, y, z, P)
        if (P[0] < -r || P[1] < -r || P[0] > W + r || P[1] > H + r) continue
        ctx.save()
        ctx.translate(P[0], P[1])
        ctx.scale(1, squash)
        const g = ctx.createRadialGradient(0, 0, 0, 0, 0, r)
        g.addColorStop(0, color)
        g.addColorStop(1, 'rgba(0,0,0,0)')
        ctx.fillStyle = g
        ctx.fillRect(-r, -r, r * 2, r * 2)
        ctx.restore()
      }
    }

    ctx.globalCompositeOperation = 'lighter'

    // Airfield lights lie on the pavement: each is a short lit bar along the
    // line it marks, with a pool of its own light on the surface round it.
    // They are drawn in ground coordinates, so they foreshorten with the map.
    {
      const m = cam.groundMatrix()
      ctx.setTransform(m[0] * dpr, m[1] * dpr, m[2] * dpr, m[3] * dpr, m[4] * dpr, m[5] * dpr)
      const px = 1 / s
      for (const g of this.airfieldLights()) {
        const L = Math.max(g.len, 2.6 * px), Wd = Math.max(g.wid, 1.3 * px), R = Math.max(g.reach * 0.3, 2.2 * px)
        const sprite = glowSprite(g.glow)
        for (const [x, y] of g.list) if (inRange(x, y)) ctx.drawImage(sprite, x - R, y - R, R * 2, R * 2)
        ctx.fillStyle = g.color
        ctx.beginPath()
        for (const [x, y, ux, uy] of g.list) if (inRange(x, y)) barPath(ctx, x, y, ux, uy, L, Wd)
        ctx.fill()
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    }

    // Windows, building by building from the back. Each building first wipes
    // whatever lights lie behind its outline, then gets its own windows on the
    // walls facing the viewer: nothing shines through a wall or hangs in the air.
    const sn = cam.sin, cs = cam.cos
    const wipe = s > 0.45 // zoomed far out the dots are too small for it to matter
    for (const b of this.drawOrder || []) {
      if (b.lamp) {
        // a pool of light on the road under the lamp, and the lit head itself
        if (!inRange(b.x, b.y)) continue
        glow('rgba(255,214,150,0.9)', [[b.x + b.ax * b.arm, b.y + b.ay * b.arm, b.h - 0.2]], Math.max(2, 1.3 * s))
        continue
      }
      if (wipe) {
        ctx.globalCompositeOperation = 'destination-out'
        ctx.fillStyle = '#000'
        if (b.edges) silhouette(ctx, cam, b)
        else {
          treeSilhouette(ctx, cam, b) // a tree's crown hides the lights behind it
        }
        ctx.globalCompositeOperation = 'lighter'
      }
      if (!b.edges) continue
      if (!b.win || (b.house && !b.lit) || !inRange(b.cx, b.cy)) continue
      cam.project(b.cx, b.cy, 0, P)
      if (P[0] < -120 || P[1] < -120 || P[0] > W + 120 || P[1] > H + 250) continue
      // A lit window is the window itself filled with light. Zoomed out, fewer
      // are lit (a subset of the same ones) and each is at least a pixel.
      const top = b.gable ? b.gable.eave : b.z1
      const share = b.win.p * Math.min(1, Math.max(0.35, s / WINDOW_SCALE))
      const tiny = s < WINDOW_SCALE
      const tones = b.win.curtain ? COOL_LIGHT : WARM_LIGHT
      for (let tone = 0; tone < 3; tone++) {
        let any = false
        ctx.beginPath()
        for (let i = 0; i < b.edges.length; i++) {
          const e = b.edges[i]
          if (e.nx * sn + e.ny * cs >= 0) continue
          eachWindow(b, e, top, (d, z, row, col) => {
            const h = windowHash(b.seed, i, row, col)
            if (h >= share || ((h * 9973) | 0) % 3 !== tone) return
            const mid = (d + b.win.w / 2) / e.len
            if (selfHidden(b, e.p[0] + (e.q[0] - e.p[0]) * mid, e.p[1] + (e.q[1] - e.p[1]) * mid, z + b.win.h / 2, cam)) return
            any = true
            if (tiny) {
              const k = (d + b.win.w / 2) / e.len
              cam.project(e.p[0] + (e.q[0] - e.p[0]) * k, e.p[1] + (e.q[1] - e.p[1]) * k, z + b.win.h / 2, P)
              const ww = Math.max(1.1, b.win.w * s), hh = Math.max(1.1, b.win.h * s * 0.85)
              ctx.rect(P[0] - ww / 2, P[1] - hh / 2, ww, hh)
            } else windowQuad(ctx, cam, e, d, z, b.win.w, b.win.h)
          })
        }
        if (any) {
          ctx.fillStyle = tones[tone]
          ctx.fill()
        }
      }
    }
    if (this.controlTower) {
      const t = this.controlTower
      glow('rgba(150,220,255,0.55)', [[t.x, t.y, t.h - 16]], Math.max(8, 16 * s))
      dots('rgba(255,60,50,1)', [[t.x, t.y, t.h]], size * 1.2)
    }

    ctx.globalCompositeOperation = 'source-over'
  }
}

const WARM_LIGHT = ['rgba(255,214,150,0.95)', 'rgba(255,192,118,0.9)', 'rgba(244,238,214,0.9)']
const COOL_LIGHT = ['rgba(214,232,244,0.8)', 'rgba(190,220,240,0.75)', 'rgba(236,240,232,0.8)']

// A rectangle `len` long and `wid` wide centred on (x, y), lying along (ux, uy).
function barPath(ctx, x, y, ux, uy, len, wid) {
  const hx = (ux * len) / 2, hy = (uy * len) / 2, wx = (-uy * wid) / 2, wy = (ux * wid) / 2
  ctx.moveTo(x - hx - wx, y - hy - wy)
  ctx.lineTo(x + hx - wx, y + hy - wy)
  ctx.lineTo(x + hx + wx, y + hy + wy)
  ctx.lineTo(x - hx + wx, y - hy + wy)
  ctx.closePath()
}

// Soft round patch of light in the given "r,g,b" colour, made once per colour.
const glowSprites = new Map()
function glowSprite(rgbText) {
  let c = glowSprites.get(rgbText)
  if (c) return c
  c = makeCanvas(64, 64)
  const g = c.getContext('2d')
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32)
  grad.addColorStop(0, `rgba(${rgbText},0.55)`)
  grad.addColorStop(0.35, `rgba(${rgbText},0.2)`)
  grad.addColorStop(1, `rgba(${rgbText},0)`)
  g.fillStyle = grad
  g.fillRect(0, 0, 64, 64)
  glowSprites.set(rgbText, c)
  return c
}

// ---- windows ----------------------------------------------------------------

const WINDOW_SCALE = 1.1 // from this zoom every window is drawn on its own

// Stable pseudo-random number in 0..1 for one window of one building.
function windowHash(seed, edge, row, col) {
  let h = (seed ^ (edge * 374761393) ^ (row * 668265263) ^ (col * 2246822519)) >>> 0
  h = Math.imul(h ^ (h >>> 15), 2246822519) >>> 0
  h = Math.imul(h ^ (h >>> 13), 3266489917) >>> 0
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296
}

// Calls fn(d, z, row, col) for every window on wall `e`: d is the distance of
// its left side along the wall, z its sill height.
function eachWindow(b, e, top, fn) {
  const w = b.win
  const usable = e.len - 1.4
  let n = Math.floor(usable / w.step)
  if (n < 1) {
    if (usable < w.w) return
    n = 1
  }
  const start = (e.len - n * w.step) / 2 + (w.step - w.w) / 2
  for (let row = 0, z = b.z0 + w.sill; z + w.h <= top - 0.35; row++, z += w.floor) {
    for (let col = 0; col < n; col++) {
      const d = start + col * w.step
      if (e.portals && e.portals.some((p) => z - b.z0 < p.h + 0.3 && d + w.w > p.d0 - 0.4 && d < p.d1 + 0.4)) continue
      if (e.doors && z - b.z0 < 2.3 && e.doors.some((p) => d + w.w > p.d0 - 0.35 && d < p.d1 + 0.35)) continue
      fn(d, z, row, col)
    }
  }
}

const W0 = [0, 0], W1 = [0, 0], W2 = [0, 0], W3 = [0, 0]

// Adds one window's outline on wall `e` to the current path.
function windowQuad(ctx, cam, e, d, z, w, h) {
  const ux = (e.q[0] - e.p[0]) / e.len, uy = (e.q[1] - e.p[1]) / e.len
  cam.project(e.p[0] + ux * d, e.p[1] + uy * d, z, W0)
  cam.project(e.p[0] + ux * (d + w), e.p[1] + uy * (d + w), z, W1)
  cam.project(e.p[0] + ux * (d + w), e.p[1] + uy * (d + w), z + h, W2)
  cam.project(e.p[0] + ux * d, e.p[1] + uy * d, z + h, W3)
  ctx.moveTo(W0[0], W0[1])
  ctx.lineTo(W1[0], W1[1])
  ctx.lineTo(W2[0], W2[1])
  ctx.lineTo(W3[0], W3[1])
  ctx.closePath()
}

// Is the point (x, y, z) on a wall of `b` hidden behind another part of the
// same building? Follows the line of sight from the point towards the viewer:
// it is hidden if that line re-enters the footprint while still below the roof.
function selfHidden(b, x, y, z, cam) {
  if (b.convex) return false
  const vx = -cam.sin, vy = -cam.cos // towards the viewer along the ground
  const rise = SIGHT_RISE // metres the sight line climbs per metre travelled
  let first = Infinity
  for (const e of b.edges) {
    const ex = e.q[0] - e.p[0], ey = e.q[1] - e.p[1]
    const den = vx * ey - vy * ex
    if (Math.abs(den) < 1e-9) continue
    const dx = e.p[0] - x, dy = e.p[1] - y
    const dist = (dx * ey - dy * ex) / den
    const t = (dx * vy - dy * vx) / den
    if (dist > 0.3 && t >= 0 && t <= 1 && dist < first) first = dist
  }
  return first < Infinity && z + first * rise < b.z1
}
const SIGHT_RISE = 0.5 / 0.85 // camera SQUASH / HEIGHT

// Daytime: dark glass in every window of one wall.
function dayWindows(ctx, cam, b, e, top) {
  if (b.win.frame && cam.scale > 1.8) {
    // white-painted frames and sills
    ctx.beginPath()
    eachWindow(b, e, top, (d, z) => windowQuad(ctx, cam, e, d - 0.12, z - 0.16, b.win.w + 0.24, b.win.h + 0.28))
    ctx.fillStyle = '#efece4'
    ctx.fill()
  }
  ctx.beginPath()
  eachWindow(b, e, top, (d, z) => windowQuad(ctx, cam, e, d, z, b.win.w, b.win.h))
  ctx.fillStyle = b.win.frame ? HOUSE_GLASS : GLAZING
  ctx.fill()
}

// ---- prism drawing -----------------------------------------------------------

const A = [0, 0], B = [0, 0], Cc = [0, 0], D = [0, 0]

function wallLum(e, light) {
  return 0.68 + light.k * Math.max(0, e.nx * light.sx + e.ny * light.sy) + 0.05
}

function drawPrism(ctx, cam, p, light, lod) {
  const { pts, edges, z0, z1 } = p
  const c = cam.cos, n = cam.sin
  const s = cam.scale
  // walls facing the viewer; a building with wings needs them painted far to near
  let order = edges
  if (!p.convex) {
    const mid = (e) => cam.depth((e.p[0] + e.q[0]) / 2, (e.p[1] + e.q[1]) / 2)
    order = edges.slice().sort((a, b) => mid(b) - mid(a))
  }
  for (const e of order) {
    if (e.nx * n + e.ny * c >= 0) continue
    cam.project(e.p[0], e.p[1], z0, A)
    cam.project(e.q[0], e.q[1], z0, B)
    cam.project(e.q[0], e.q[1], z1, Cc)
    cam.project(e.p[0], e.p[1], z1, D)
    ctx.beginPath()
    ctx.moveTo(A[0], A[1])
    ctx.lineTo(B[0], B[1])
    ctx.lineTo(Cc[0], Cc[1])
    ctx.lineTo(D[0], D[1])
    ctx.closePath()
    const lum = wallLum(e, light)
    ctx.fillStyle = shade(p.wall, lum)
    ctx.fill()
    if (lod.outline) {
      ctx.strokeStyle = C.outline
      ctx.lineWidth = 0.75
      ctx.stroke()
    }
    if (p.win && lod.windows && !p.win.curtain) dayWindows(ctx, cam, p, e, z1)
    else if (p.glass && lod.glass && e.len * s > 6) glaze(ctx, cam, p, e, lum, lod)
    if (e.portals) {
      // tunnel mouths: a dark opening with a lighter surround
      for (const pt of e.portals) {
        ctx.beginPath()
        windowQuad(ctx, cam, e, pt.d0 - 0.5, z0, pt.d1 - pt.d0 + 1, pt.h + 0.5)
        ctx.fillStyle = shade(p.wall, lum * 0.78)
        ctx.fill()
        ctx.beginPath()
        windowQuad(ctx, cam, e, pt.d0, z0, pt.d1 - pt.d0, pt.h)
        ctx.fillStyle = '#12151a'
        ctx.fill()
      }
    }
  }
  // roof
  ctx.beginPath()
  for (let i = 0; i < pts.length; i++) {
    cam.project(pts[i][0], pts[i][1], z1, A)
    i ? ctx.lineTo(A[0], A[1]) : ctx.moveTo(A[0], A[1])
  }
  ctx.closePath()
  ctx.fillStyle = shade(p.roof, 1)
  ctx.fill()
  if (lod.outline) {
    ctx.strokeStyle = C.outline
    ctx.lineWidth = s > 1.5 ? 1.1 : 0.85
    ctx.stroke()
  }
  // the roof deck inside its parapet, with the seams of its covering
  if (p.inset && lod.outline && s > 0.7) {
    ctx.beginPath()
    for (let i = 0; i < p.inset.length; i++) {
      cam.project(p.inset[i][0], p.inset[i][1], z1, A)
      i ? ctx.lineTo(A[0], A[1]) : ctx.moveTo(A[0], A[1])
    }
    ctx.closePath()
    ctx.fillStyle = shade(p.roof, 0.955)
    ctx.fill()
    ctx.strokeStyle = C.inkSoft
    ctx.lineWidth = 0.6
    ctx.stroke()
    if (p.seams != null && s > 1) {
      ctx.save()
      ctx.clip()
      const ax = Math.cos(p.seams), ay = Math.sin(p.seams)
      const [x0, y0, x1, y1] = p.bbox
      const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2
      const R = Math.hypot(x1 - x0, y1 - y0) / 2
      ctx.strokeStyle = 'rgba(70,56,48,0.2)'
      ctx.lineWidth = 0.6
      ctx.beginPath()
      for (let k = -R; k <= R; k += 7) {
        cam.project(cx + ax * k + ay * R, cy + ay * k - ax * R, z1, A)
        cam.project(cx + ax * k - ay * R, cy + ay * k + ax * R, z1, B)
        ctx.moveTo(A[0], A[1])
        ctx.lineTo(B[0], B[1])
      }
      ctx.stroke()
      ctx.restore()
    }
  }
}

// Window treatment for one wall.
function glaze(ctx, cam, p, e, lum, lod) {
  const { z0, z1 } = p
  const h = z1 - z0
  const band = (za, zb, style) => {
    cam.project(e.p[0], e.p[1], za, A)
    cam.project(e.q[0], e.q[1], za, B)
    cam.project(e.q[0], e.q[1], zb, Cc)
    cam.project(e.p[0], e.p[1], zb, D)
    ctx.beginPath()
    ctx.moveTo(A[0], A[1])
    ctx.lineTo(B[0], B[1])
    ctx.lineTo(Cc[0], Cc[1])
    ctx.lineTo(D[0], D[1])
    ctx.closePath()
    ctx.fillStyle = style
    ctx.fill()
  }
  const lines = (step, style, width) => {
    ctx.strokeStyle = style
    ctx.lineWidth = width
    ctx.beginPath()
    for (let d = step; d < e.len - 0.5; d += step) {
      const k = d / e.len
      const x = e.p[0] + (e.q[0] - e.p[0]) * k, y = e.p[1] + (e.q[1] - e.p[1]) * k
      cam.project(x, y, z0 + (p.glass === 'curtain' ? 1.2 : 0), A)
      cam.project(x, y, z1 - 0.8, B)
      ctx.moveTo(A[0], A[1])
      ctx.lineTo(B[0], B[1])
    }
    ctx.stroke()
  }

  if (p.glass === 'curtain') {
    // glazed terminal: plinth, floor plates, mullions, roof fascia
    band(z0, z0 + 1.2, shade([150, 152, 156], lum))
    band(z1 - 0.9, z1, shade([196, 200, 205], lum))
    for (let z = z0 + 5; z < z1 - 2; z += 4.5) band(z, z + 0.5, 'rgba(215,228,236,0.55)')
    band(z0 + 1.2 + (h - 2.1) * 0.55, z1 - 0.9, 'rgba(255,255,255,0.10)') // sky reflection
    if (lod.mullion) lines(4.5, 'rgba(20,40,60,0.45)', 0.6)
  } else if (p.glass === 'bands') {
    for (let z = z0 + 2.2; z < z1 - 1.2; z += 3.5) band(z, z + 1.5, GLAZING)
    if (lod.mullion) lines(3, shade(p.wall, lum * 0.92), 0.8)
  } else if (p.glass === 'stripe') {
    band(z0 + h * 0.55, z0 + h * 0.72, GLAZING)
  } else if (p.glass === 'bridge') {
    band(z0 + 0.9, z0 + 1.9, 'rgba(30,46,66,0.7)')
  } else if (p.glass === 'cab') {
    band(z0 + 1.5, z1 - 1, 'rgba(120,200,235,0.35)')
    if (lod.mullion) lines(2.5, 'rgba(15,30,45,0.6)', 0.7)
  }
}

// A house whose outline is nearly a rectangle (a small porch or bay aside) is
// replaced by that rectangle, so that it can be given a proper pitched roof.
function squaredUp(pts) {
  const a = longestEdgeAngle(pts)
  const ax = Math.cos(a), ay = Math.sin(a)
  let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity
  for (const [x, y] of pts) {
    const u = x * ax + y * ay, v = -x * ay + y * ax
    u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v)
  }
  if (Math.abs(signedArea(pts)) < 0.8 * (u1 - u0) * (v1 - v0)) return null
  return [[u0, v0], [u1, v0], [u1, v1], [u0, v1]].map(([u, v]) => [u * ax - v * ay, u * ay + v * ax])
}

// Pitched roof for small rectangular houses: ridge along the long axis.
// A long one is a terrace: a row of houses about 5.5 m wide, each with its own
// front door, and a chimney stack on every party wall.
function gableFor(b) {
  const e = b.edges
  const longFirst = e[0].len >= e[1].len
  const mid = (k) => [(e[k].p[0] + e[k].q[0]) / 2, (e[k].p[1] + e[k].q[1]) / 2]
  // short edges hold the gable ends; long edges carry the roof slopes
  const shorts = longFirst ? [1, 3] : [0, 2]
  const longs = longFirst ? [0, 2] : [1, 3]
  const span = Math.min(e[0].len, e[1].len), run = Math.max(e[0].len, e[1].len)
  const eave = b.z1 * 0.72
  const g = { shorts, longs, mids: { [shorts[0]]: mid(shorts[0]), [shorts[1]]: mid(shorts[1]) }, eave, ridge: eave + Math.min(3.4, span * 0.42) }
  const units = Math.max(1, Math.min(14, Math.round(run / 5.5)))
  // chimneys along the ridge
  const m0 = g.mids[shorts[0]], m1 = g.mids[shorts[1]]
  g.ridgeDir = [(m1[0] - m0[0]) / run, (m1[1] - m0[1]) / run]
  g.chimneys = []
  const spots = units === 1 ? [0.22] : Array.from({ length: units - 1 }, (_, i) => (i + 1) / units)
  for (const t of spots) g.chimneys.push([m0[0] + (m1[0] - m0[0]) * t, m0[1] + (m1[1] - m0[1]) * t])
  // front doors on one long wall; windows keep clear of them
  const front = e[longs[b.seed % 2]]
  const unit = front.len / units
  front.doors = []
  for (let i = 0; i < units; i++) {
    const d = i * unit + unit * 0.2
    if (d + 1 < front.len - 0.3) front.doors.push({ d0: d, d1: d + 0.95, h: 2.05, color: DOORS[(b.seed + i * 7) % DOORS.length] })
  }
  return g
}

function drawGable(ctx, cam, b, light, lod) {
  const g = b.gable
  const e = b.edges
  const c = cam.cos, n = cam.sin
  const s = cam.scale
  const quad = (pts, fill) => {
    ctx.beginPath()
    pts.forEach(([x, y, z], i) => {
      cam.project(x, y, z, A)
      i ? ctx.lineTo(A[0], A[1]) : ctx.moveTo(A[0], A[1])
    })
    ctx.closePath()
    ctx.fillStyle = fill
    ctx.fill()
    if (lod.outline && !lod.simple) {
      ctx.strokeStyle = C.outline
      ctx.lineWidth = 0.5
      ctx.stroke()
    }
  }
  // walls
  for (let k = 0; k < 4; k++) {
    const ed = e[k]
    if (ed.nx * n + ed.ny * c >= 0) continue
    const lum = wallLum(ed, light)
    const top = [[ed.q[0], ed.q[1], g.eave]]
    if (g.mids[k]) top.push([g.mids[k][0], g.mids[k][1], g.ridge])
    top.push([ed.p[0], ed.p[1], g.eave])
    quad([[ed.p[0], ed.p[1], 0], [ed.q[0], ed.q[1], 0], ...top], shade(b.wall, lum))
    if (b.win && lod.windows) dayWindows(ctx, cam, b, ed, g.eave)
    if (ed.doors && lod.windows) {
      for (const d of ed.doors) {
        // pale surround, then the door in its own colour
        ctx.beginPath()
        windowQuad(ctx, cam, ed, d.d0 - 0.12, 0, d.d1 - d.d0 + 0.24, d.h + 0.14)
        ctx.fillStyle = '#e9e4d8'
        ctx.fill()
        ctx.beginPath()
        windowQuad(ctx, cam, ed, d.d0, 0, d.d1 - d.d0, d.h)
        ctx.fillStyle = d.color
        ctx.fill()
      }
    }
  }
  // roof slopes, far one first; the eaves overhang the walls a little
  const OVER = 0.35
  const slopes = g.longs.slice().sort((i, j) => cam.depth((e[j].p[0] + e[j].q[0]) / 2, (e[j].p[1] + e[j].q[1]) / 2) - cam.depth((e[i].p[0] + e[i].q[0]) / 2, (e[i].p[1] + e[i].q[1]) / 2))
  for (const k of slopes) {
    const ed = e[k]
    const ma = g.mids[(k + 3) % 4], mb = g.mids[(k + 1) % 4]
    const lum = 0.82 + 0.3 * light.k * (ed.nx * light.sx + ed.ny * light.sy) * 2
    const p0 = [ed.p[0] + ed.nx * OVER, ed.p[1] + ed.ny * OVER, g.eave - 0.15]
    const q0 = [ed.q[0] + ed.nx * OVER, ed.q[1] + ed.ny * OVER, g.eave - 0.15]
    quad([p0, q0, [mb[0], mb[1], g.ridge], [ma[0], ma[1], g.ridge]], shade(b.roof, lum))
    if (s > 2.2) {
      // courses of slates or tiles, parallel to the ridge
      ctx.strokeStyle = shade(b.roof, lum * 0.82)
      ctx.lineWidth = 0.6
      ctx.beginPath()
      for (const t of [0.25, 0.5, 0.75]) {
        cam.project(p0[0] + (ma[0] - p0[0]) * t, p0[1] + (ma[1] - p0[1]) * t, p0[2] + (g.ridge - p0[2]) * t, A)
        ctx.moveTo(A[0], A[1])
        cam.project(q0[0] + (mb[0] - q0[0]) * t, q0[1] + (mb[1] - q0[1]) * t, q0[2] + (g.ridge - q0[2]) * t, A)
        ctx.lineTo(A[0], A[1])
      }
      ctx.stroke()
    }
  }
  // ridge tiles
  if (lod.outline && !lod.simple) {
    const m0 = g.mids[g.shorts[0]], m1 = g.mids[g.shorts[1]]
    ctx.strokeStyle = shade(b.roof, 0.7)
    ctx.lineWidth = Math.max(0.8, 0.25 * s)
    ctx.beginPath()
    cam.project(m0[0], m0[1], g.ridge, A)
    ctx.moveTo(A[0], A[1])
    cam.project(m1[0], m1[1], g.ridge, A)
    ctx.lineTo(A[0], A[1])
    ctx.stroke()
  }
  // chimney stacks with a pair of clay pots
  if (s > 0.9) {
    const [dx, dy] = g.ridgeDir
    for (const [x, y] of g.chimneys) {
      box(ctx, cam, x, y, dx, dy, -0.3, 0.3, 0.55, g.ridge - 0.5, g.ridge + 1.3, CHIMNEY)
      if (s > 2) for (const side of [-0.28, 0.28]) box(ctx, cam, x - dy * side, y + dx * side, dx, dy, -0.13, 0.13, 0.13, g.ridge + 1.3, g.ridge + 1.65, '#b9774f')
    }
  }
}

// Rooftop plant: air handling units, skylights and solar arrays.
function roofItems(b, rand) {
  const out = []
  const angle = longestEdgeAngle(b.pts)
  const ax = Math.cos(angle), ay = Math.sin(angle)
  const [x0, y0, x1, y1] = b.bbox
  const want = Math.min(18, 1 + Math.floor(b.area / 650))
  for (let tries = 0; tries < want * 7 && out.length < want; tries++) {
    const x = x0 + rand() * (x1 - x0)
    const y = y0 + rand() * (y1 - y0)
    if (!inside(b.pts, x, y)) continue
    const r = rand()
    let len, wid, h, wall, roof
    if (r < 0.55) {
      len = 3 + rand() * 6
      wid = 2.4 + rand() * 2.6
      h = 1.2 + rand() * 2
      wall = UNIT_WALL
      roof = UNIT_ROOF
    } else if (r < 0.8 || b.area < 2500) {
      len = 6 + rand() * 9
      wid = 2.5 + rand() * 2.5
      h = 0.5
      wall = UNIT_WALL
      roof = SKYLIGHT
    } else {
      len = 12 + rand() * 14
      wid = 7 + rand() * 6
      h = 0.35
      wall = UNIT_WALL
      roof = SOLAR
    }
    const flip = rand() < 0.25
    const rect = rectPts(x, y, flip ? -ay : ax, flip ? ax : ay, len, wid)
    if (!rect.every(([px, py]) => inside(b.pts, px, py))) continue
    if (nearestOnRing(b.pts, x, y).d < Math.max(len, wid) / 2 + 1.5) continue
    out.push(prism(rect, b.z1, b.z1 + h, wall, roof))
  }
  return out
}

// A jet bridge along a polyline: raised tunnel sections, a pillar under each
// joint and a wider cab at the aircraft end.
function bridgeObject(path) {
  const prisms = []
  const z0 = 4.3, z1 = 7.3
  let cx = 0, cy = 0
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1], b = path[i]
    const len = Math.hypot(b[0] - a[0], b[1] - a[1])
    if (len < 0.5) continue
    const ux = (b[0] - a[0]) / len, uy = (b[1] - a[1]) / len
    prisms.push(prism(rectPts((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, ux, uy, len + 1.5, 3.1), z0, z1, BRIDGE_WALL, BRIDGE_ROOF, { glass: 'bridge' }))
  }
  for (let i = 1; i < path.length; i++) {
    const p = path[i]
    const last = i === path.length - 1
    prisms.unshift(prism(ngon(p[0], p[1], last ? 0.9 : 1.3, 6), 0, z0, rgb('#7d8188'), rgb('#7d8188')))
    if (!last) prisms.push(prism(ngon(p[0], p[1], 2.6, 10), z0 - 0.2, z1 + 0.5, BRIDGE_WALL, BRIDGE_ROOF))
    else prisms.push(prism(ngon(p[0], p[1], 2.4, 8), z0 - 0.3, z1 + 0.2, rgb('#aeb3ba'), BRIDGE_ROOF))
  }
  for (const p of path) {
    cx += p[0]
    cy += p[1]
  }
  return { cx: cx / path.length, cy: cy / path.length, tall: 8, prisms, bridge: true }
}

// [shaded underside, canopy] per tone bucket
const TREE_TONES = [0, 1, 2, 3, 4].map((i) => {
  const g = 92 + i * 8.5
  return [`rgb(${(g * 0.42) | 0},${(g * 0.82) | 0},${(g * 0.36) | 0})`, `rgb(${(g * 0.56) | 0},${g | 0},${(g * 0.44) | 0})`]
})

// A parked car: body, glazed cabin and a roof in the body colour. Cars stand
// nose-in across the row, every other one facing the opposite way.
function drawCar(ctx, cam, car, axis, i, sun) {
  const flip = i % 3 === 0 ? -1 : 1
  const hx = -axis[1] * flip, hy = axis[0] * flip
  const [x, y, c] = car
  const color = CAR_COLORS[c]
  const long = c % 3 === 0 ? 2.25 : 2.05 // a few estate cars and vans among them
  if (sun.strength > 0.03) {
    ctx.fillStyle = `rgba(14,20,36,${0.26 * sun.strength})`
    quad(ctx, cam, x - sun.sx * 0.8, y - sun.sy * 0.8, hx, hy, -long, long, 0.95, 0)
    ctx.fill()
  }
  box(ctx, cam, x, y, hx, hy, -long, long, 0.9, 0.22, 0.92, color)
  box(ctx, cam, x, y, hx, hy, -long * 0.62, long * 0.32, 0.8, 0.92, 1.42, '#27303c')
  quad(ctx, cam, x, y, hx, hy, -long * 0.55, long * 0.22, 0.72, 1.43)
  ctx.fillStyle = color
  ctx.fill()
  wheels(ctx, cam, x, y, hx, hy, [-long * 0.62, long * 0.62], 0.9, 0.33)
}

// A street lamp: post, arm over the road, lamp head.
function drawLamp(ctx, cam, l) {
  const s = cam.scale
  ctx.strokeStyle = '#4e545d'
  ctx.lineWidth = Math.max(0.8, 0.22 * s)
  ctx.lineCap = 'round'
  ctx.beginPath()
  cam.project(l.x, l.y, 0, A)
  ctx.moveTo(A[0], A[1])
  cam.project(l.x, l.y, l.h - 0.5, A)
  ctx.lineTo(A[0], A[1])
  cam.project(l.x + l.ax * l.arm * 0.5, l.y + l.ay * l.arm * 0.5, l.h, A)
  ctx.lineTo(A[0], A[1])
  cam.project(l.x + l.ax * l.arm, l.y + l.ay * l.arm, l.h, A)
  ctx.lineTo(A[0], A[1])
  ctx.stroke()
  // lamp head
  ctx.lineWidth = Math.max(1.4, 0.5 * s)
  ctx.strokeStyle = '#d9dde2'
  ctx.beginPath()
  cam.project(l.x + l.ax * (l.arm - 0.7), l.y + l.ay * (l.arm - 0.7), l.h - 0.05, A)
  ctx.moveTo(A[0], A[1])
  cam.project(l.x + l.ax * (l.arm + 0.2), l.y + l.ay * (l.arm + 0.2), l.h - 0.05, A)
  ctx.lineTo(A[0], A[1])
  ctx.stroke()
  ctx.lineCap = 'butt'
}

// ---- path helpers --------------------------------------------------------------

function poly(ctx, pts) {
  ctx.moveTo(pts[0][0], pts[0][1])
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1])
  ctx.closePath()
}

function line(ctx, pts) {
  ctx.moveTo(pts[0][0], pts[0][1])
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1])
}

function strokeLine(ctx, pts) {
  ctx.beginPath()
  line(ctx, pts)
  ctx.stroke()
}

// Calls fn(x, y, ux, uy) every `step` metres along a polyline.
function sample(pts, step, fn) {
  let carry = 0
  for (let i = 1; i < pts.length; i++) {
    const [x0, y0] = pts[i - 1]
    const [x1, y1] = pts[i]
    const len = Math.hypot(x1 - x0, y1 - y0)
    if (!len) continue
    const ux = (x1 - x0) / len, uy = (y1 - y0) / len
    let d = carry
    while (d < len) {
      fn(x0 + ux * d, y0 + uy * d, ux, uy)
      d += step
    }
    carry = d - len
  }
}
