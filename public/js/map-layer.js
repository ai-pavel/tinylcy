// Static map: ground, runways, taxiways, buildings, jet bridges and trees,
// drawn once per view change into an offscreen canvas. A second offscreen
// canvas holds the night lights.
//
// Everything is procedural from OpenStreetMap geometry: there are no sprites.
// Ground features are drawn through an affine "ground" transform in metres;
// 3D objects are extruded prisms drawn far-to-near (painter's algorithm).

const C = {
  land: '#8fa46a',
  aerodrome: '#8ea664',
  green: '#86a05f',
  farmland: ['#a3ab6c', '#97a763', '#aaa874', '#9db06c', '#a5a068'],
  wood: '#5d7f45',
  water: '#4f7f9c',
  shore: '#7fa9bd',
  asphalt: '#5c5f67',
  roadCase: '#474a51',
  service: '#8b8881',
  roadLine: 'rgba(245,245,240,0.8)',
  parking: '#66696f',
  apron: '#c6bcab',
  apronEdge: '#aaa192',
  apronJoint: 'rgba(60,50,40,0.10)',
  taxiShoulder: '#7c8272',
  taxiway: '#555962',
  taxiLine: '#e8b923',
  runwayShoulder: '#6d7076',
  runway: '#3c3f46',
  runwayMark: '#eeeeea',
  rail: '#4b4743',
  outline: 'rgba(26,30,42,0.55)',
  shadow: 'rgba(18,24,44,',
}

const ROAD_WIDTH = { motorway: 13, trunk: 10.5, primary: 9, secondary: 8, tertiary: 7, unclassified: 6.5, residential: 6, service: 4.6 }
const ROAD_ORDER = ['service', 'residential', 'unclassified', 'tertiary', 'secondary', 'primary', 'trunk', 'motorway']
const CAR_COLORS = ['#e9eaeb', '#b6b9be', '#2c2f36', '#7b7f87', '#963a33', '#34507c', '#d8d3c4']

import { texturePattern } from './textures.js'
import { AIRPORT } from './airport.js'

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
  return { pts, edges, z0, z1, wall, roof, cx: cx / pts.length, cy: cy / pts.length, ccw: sign > 0 ? pts : pts.slice().reverse(), ...extra }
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

const ROOFS = ['#8e9299', '#9b9ea4', '#a6a8ac', '#868990', '#b0ada6', '#93979d'].map(rgb)
const WALLS = ['#bfbcb5', '#cbc8c1', '#b1b4b9', '#d0cbc0', '#b9b5ad'].map(rgb)
const HOUSE_ROOFS = ['#8b5b4b', '#7b5044', '#6c6761', '#95624f', '#605b59', '#7f584a'].map(rgb)
const HOUSE_WALLS = ['#dccfba', '#cdbda4', '#b9917a', '#e2d8c6', '#c2a58c'].map(rgb)
const GLASS = rgb('#3f6d86')
const UNIT_WALL = rgb('#8f9298')
const UNIT_ROOF = rgb('#b4b7bc')
const SKYLIGHT = rgb('#48697f')
const SOLAR = rgb('#26334c')
const BRIDGE_WALL = rgb('#c9cdd3')
const BRIDGE_ROOF = rgb('#e1e4e8')

function styleFor(f, rand) {
  if (f.terminal) return { wall: GLASS, roof: rgb(pick(['#a3a9b1', '#9aa1aa', '#adb2b8'], rand())), glass: 'curtain' }
  if (f.tank) return { wall: rgb('#d9d9d4'), roof: rgb('#c4c5c2') }
  if (f.hangar) return { wall: rgb('#c4c8cc'), roof: rgb('#a2a9b0'), glass: f.h > 14 ? 'stripe' : null }
  if (f.carpark) return { wall: rgb('#aeaaa2'), roof: rgb('#6f7278'), glass: 'bands' }
  if (f.house) return { wall: pick(HOUSE_WALLS, rand()), roof: pick(HOUSE_ROOFS, rand()) }
  return { wall: pick(WALLS, rand()), roof: pick(ROOFS, rand()), glass: f.h >= 10 ? 'bands' : null }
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

    const rand = rng(1234)
    const terminalBest = new Map()
    const nodes = { hold: [], gate: [], tower: [], mast: [], tree: [] }

    for (const f of data.features) {
      if (f.at) {
        if (f.kind === 'station') this.stations.push(f)
        else if (nodes[f.kind]) nodes[f.kind].push(f)
        continue
      }
      if (!f.pts) continue
      f.bbox = bboxOf(f.pts)
      if (f.kind === 'building') {
        if (!f.closed || f.pts.length < 4) continue
        const pts = f.pts.slice(0, -1)
        const area = Math.abs(signedArea(pts))
        if (area < 4) continue
        const b = prism(pts, f.z0 || 0, f.h, null, null, { bbox: f.bbox, area, house: !!f.house, terminal: !!f.terminal, tank: !!f.tank, name: f.name })
        Object.assign(b, styleFor(f, rand))
        b.lit = rand() < 0.45
        b.seed = (rand() * 1e9) | 0
        if (b.house && pts.length === 4 && area < 400) b.gable = gableFor(b)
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
    this.#parkCars()
    this.#buildStands()
    this.#buildHolds(nodes.hold)
    this.#buildTowers(nodes.tower, nodes.mast)
  }

  // ---- derived geometry ------------------------------------------------------

  #plantTrees(mapped) {
    this.#growTrees(mapped)
    for (const t of this.trees) t.bucket = Math.min(TREE_TONES.length - 1, (t.tone * TREE_TONES.length) | 0)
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
          if (!inside(f.pts, tx, ty)) continue
          this.trees.push({ x: tx, y: ty, r: 4 + rand() * 3.5, h: 8 + rand() * 8, tone: rand() })
          if (this.trees.length > 45000) return
        }
      }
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
      this.blobs[(rand() * 3) | 0].push([x, y, 25 + rand() * rand() * 150])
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
      const cars = []
      // rows of bays: two rows back to back, then an aisle
      let v = -R
      let row = 0
      while (v < R && cars.length < 700) {
        for (let u = -R; u < R; u += 2.7) {
          if (rand() > 0.6) continue
          const x = cx + ax * u - ay * v
          const y = cy + ay * u + ax * v
          if (!inside(pts, x, y)) continue
          if (nearestOnRing(pts, x, y).d < 3) continue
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
    const tones = ['rgba(176,168,104,0.20)', 'rgba(70,100,52,0.16)', 'rgba(160,190,110,0.16)']
    this.blobs.forEach((list, i) => {
      ctx.fillStyle = tones[i]
      for (const [x, y, r] of list) {
        if (!pointVisible(x, y, r)) continue
        ctx.beginPath()
        ctx.arc(x, y, r, 0, Math.PI * 2)
        ctx.fill()
      }
    })
    textured('meadow', 0.75, wholeView)
    textured('grass', 0.6, wholeView)
    fillAll(this.layers.wood, C.wood)
    fillAll(this.layers.water, C.water, C.shore, Math.max(2.5, 1.5 * px))
    textured('water', 0.35, (pattern) => fillAll(this.layers.water, pattern))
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
    if (s > 0.85) this.#cars(ctx, visible)

    // --- aprons ---
    fillAll(this.layers.apron, C.apron, C.apronEdge, Math.max(0.8, px))
    textured('concrete', 0.85, (pattern) => fillAll(this.layers.apron, pattern))
    if (s > 0.55) {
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

    // --- airside and other service roads ---
    if (s > 0.3) {
      ctx.lineCap = 'round'
      if (s > 1.4) strokeAll(this.layers.service, 'rgba(245,245,240,0.55)', ROAD_WIDTH.service + 0.5)
      strokeAll(this.layers.service, C.service, Math.max(ROAD_WIDTH.service, 0.9 * px))
    }

    // --- taxiways ---
    ctx.lineCap = 'round'
    strokeAll(this.layers.taxiway, C.taxiShoulder, (f) => (f.lane ? null : Math.max(f.w + 7, 2 * px)))
    strokeAll(this.layers.taxiway, C.taxiway, (f) => (f.lane ? null : Math.max(f.w, 1.5 * px)))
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

    const tGround = performance.now()

    // --- cast shadows ---
    // Drawn opaque on a scratch canvas, then blended once, so overlapping
    // shadows do not stack into darker patches.
    const el = Math.max(0.2, sun.el)
    const reach = Math.min(1 / Math.tan(el), 2.4)
    const vx = -sun.sx * reach, vy = -sun.sy * reach
    if (sun.strength > 0.03) {
      const sc = this.shadowCanvas || (this.shadowCanvas = document.createElement('canvas'))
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
    const lod = { outline: s > 0.3, glass: s > 0.5, mullion: s > 1.3, items: s > 0.5 }
    const list = []
    for (const b of this.buildings) if (visible(b.bbox)) list.push({ d: cam.depth(b.cx, b.cy), b })
    for (const o of this.objects) if (pointVisible(o.cx, o.cy, 40)) list.push({ d: cam.depth(o.cx, o.cy), o })
    if (s < 0.3) {
      // too small to overlap anything meaningfully: plain dots, no sorting
      const P = [0, 0]
      const d = Math.max(1.4, 9 * s)
      let last = -1
      for (const t of this.trees) {
        if (!pointVisible(t.x, t.y)) continue
        if (t.bucket !== last) ctx.fillStyle = TREE_TONES[(last = t.bucket)][1]
        cam.project(t.x, t.y, t.h * 0.6, P)
        ctx.fillRect(P[0] - d / 2, P[1] - d / 2, d, d)
      }
    } else {
      for (const t of this.trees) if (pointVisible(t.x, t.y)) list.push({ d: cam.depth(t.x, t.y), t })
    }
    list.sort((p, q) => q.d - p.d)
    for (const it of list) {
      if (it.b) this.#building(ctx, cam, it.b, light, lod)
      else if (it.o) this.#object(ctx, cam, it.o, light, lod)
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

    const dots = (color, list, r = size) => {
      ctx.fillStyle = color
      ctx.beginPath()
      for (const [x, y, z = 0] of list) {
        cam.project(x, y, z, P)
        if (P[0] < -5 || P[1] < -5 || P[0] > W + 5 || P[1] > H + 5) continue
        ctx.moveTo(P[0] + r, P[1])
        ctx.arc(P[0], P[1], r, 0, Math.PI * 2)
      }
      ctx.fill()
    }
    const glow = (color, list, r, squash = 1) => {
      for (const [x, y, z = 0] of list) {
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

    // apron floodlights: pools of light on the ground, bright heads on the masts
    const aprons = this.layers.apron.map((f) => [(f.bbox[0] + f.bbox[2]) / 2, (f.bbox[1] + f.bbox[3]) / 2])
    glow('rgba(255,205,135,0.30)', aprons, Math.max(30, 170 * s), 0.6)
    // masts stand close together: keep each pool faint so they do not add up to a white blob
    glow('rgba(255,215,150,0.10)', this.masts.map(([x, y]) => [x, y, 0]), Math.max(18, 75 * s), 0.6)
    dots('rgba(255,244,214,1)', this.masts, size * 1.3)

    // street lights on public roads
    const streets = []
    for (const f of this.layers.road) if (f.cls !== 'residential' || s > 0.4) sample(f.pts, f.cls === 'motorway' ? 45 : 60, (x, y) => streets.push([x, y, 8]))
    dots('rgba(255,176,92,0.9)', streets, size * 0.85)

    // windows: one glow per house, rows of windows on larger buildings
    const sn = cam.sin, cs = cam.cos
    const houses = []
    const windows = []
    const glass = []
    for (const b of this.buildings) {
      if (b.house || b.z1 < 8 || b.tank) {
        if (b.lit && !b.tank) houses.push([b.cx, b.cy, b.z1 * 0.45])
        continue
      }
      const rand = rng(b.seed)
      const stepZ = s > 0.7 ? 3.5 : 7
      const stepL = s > 0.7 ? 6 : 12
      for (const e of b.edges) {
        if (e.nx * sn + e.ny * cs >= 0 || e.len < 5) continue
        for (let z = b.z0 + 2.4; z < b.z1 - 1; z += stepZ) {
          for (let d = stepL / 2; d < e.len; d += stepL) {
            if (rand() > (b.terminal ? 0.22 : 0.26)) continue
            const k = d / e.len
            ;(b.terminal ? glass : windows).push([e.p[0] + (e.q[0] - e.p[0]) * k, e.p[1] + (e.q[1] - e.p[1]) * k, z])
          }
        }
      }
    }
    dots('rgba(255,206,128,0.85)', houses, size * 0.8)
    dots('rgba(255,222,160,0.8)', windows, size * 0.75)
    dots('rgba(205,228,240,0.6)', glass, size * 0.65)
    if (this.controlTower) {
      const t = this.controlTower
      glow('rgba(150,220,255,0.55)', [[t.x, t.y, t.h - 16]], Math.max(8, 16 * s))
      dots('rgba(255,60,50,1)', [[t.x, t.y, t.h]], size * 1.2)
    }

    // taxiway centreline (green) and edge (blue) lights
    const green = []
    const blue = []
    for (const f of this.layers.taxiway) {
      sample(f.pts, 40, (x, y) => green.push([x, y]))
      if (s > 0.6) {
        sample(f.pts, 55, (x, y, ux, uy) => {
          blue.push([x - uy * (f.w / 2), y + ux * (f.w / 2)])
          blue.push([x + uy * (f.w / 2), y - ux * (f.w / 2)])
        })
      }
    }
    dots('rgba(70,225,120,0.6)', green, size * 0.6)
    dots('rgba(80,130,255,0.75)', blue, size * 0.6)
    dots('rgba(255,190,60,0.9)', this.holds.flatMap((h) => [-1, 0, 1].map((k) => [h.x - h.uy * k * (h.w / 3), h.y + h.ux * k * (h.w / 3)])), size * 0.7)

    // runways: edges, centreline, thresholds, approach lights
    const white = []
    const centre = []
    const red = []
    const greenBar = []
    for (const r of this.runways) {
      const { a, ux, uy, len, w } = r
      const nx = -uy, ny = ux
      for (let d = 0; d <= len; d += 60) {
        white.push([a[0] + ux * d + nx * (w / 2), a[1] + uy * d + ny * (w / 2)])
        white.push([a[0] + ux * d - nx * (w / 2), a[1] + uy * d - ny * (w / 2)])
      }
      for (let d = 15; d < len; d += 30) centre.push([a[0] + ux * d, a[1] + uy * d])
      for (let t = -w / 2; t <= w / 2; t += 5) {
        greenBar.push([a[0] + nx * t, a[1] + ny * t])
        greenBar.push([a[0] + ux * len + nx * t, a[1] + uy * len + ny * t])
        red.push([a[0] - ux * 3 + nx * t, a[1] - uy * 3 + ny * t])
        red.push([a[0] + ux * (len + 3) + nx * t, a[1] + uy * (len + 3) + ny * t])
      }
      for (const [ox, oy, dx, dy] of [[a[0], a[1], -ux, -uy], [a[0] + ux * len, a[1] + uy * len, ux, uy]]) {
        for (let d = 60; d <= Math.min(900, len * 0.3); d += 30) {
          white.push([ox + dx * d, oy + dy * d])
          if (d % 150 === 0) for (const t of [-12, -6, 6, 12]) white.push([ox + dx * d + nx * t, oy + dy * d + ny * t])
        }
      }
    }
    dots('rgba(255,255,235,1)', white, size)
    dots('rgba(255,255,255,0.8)', centre, size * 0.7)
    dots('rgba(90,255,120,1)', greenBar, size)
    dots('rgba(255,60,60,0.8)', red, size * 0.8)

    ctx.globalCompositeOperation = 'source-over'
  }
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
  // walls facing the viewer
  for (const e of edges) {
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
      ctx.lineWidth = 0.6
      ctx.stroke()
    }
    if (p.glass && lod.glass && e.len * s > 6) glaze(ctx, cam, p, e, lum, lod)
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
    ctx.lineWidth = 0.75
    ctx.stroke()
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
    for (let z = z0 + 2.2; z < z1 - 1.2; z += 3.5) band(z, z + 1.5, 'rgba(34,52,74,0.62)')
    if (lod.mullion) lines(3, shade(p.wall, lum * 0.92), 0.8)
  } else if (p.glass === 'stripe') {
    band(z0 + h * 0.55, z0 + h * 0.72, 'rgba(34,52,74,0.5)')
  } else if (p.glass === 'bridge') {
    band(z0 + 0.9, z0 + 1.9, 'rgba(30,46,66,0.7)')
  } else if (p.glass === 'cab') {
    band(z0 + 1.5, z1 - 1, 'rgba(120,200,235,0.35)')
    if (lod.mullion) lines(2.5, 'rgba(15,30,45,0.6)', 0.7)
  }
}

// Pitched roof for small rectangular houses: ridge along the long axis.
function gableFor(b) {
  const e = b.edges
  const longFirst = e[0].len >= e[1].len
  const mid = (k) => [(e[k].p[0] + e[k].q[0]) / 2, (e[k].p[1] + e[k].q[1]) / 2]
  // short edges hold the gable ends; long edges carry the roof slopes
  const shorts = longFirst ? [1, 3] : [0, 2]
  const longs = longFirst ? [0, 2] : [1, 3]
  return { shorts, longs, mids: { [shorts[0]]: mid(shorts[0]), [shorts[1]]: mid(shorts[1]) }, eave: b.z1 * 0.72, ridge: b.z1 * 0.72 + Math.min(3.2, Math.min(e[0].len, e[1].len) * 0.4) }
}

function drawGable(ctx, cam, b, light, lod) {
  const g = b.gable
  const e = b.edges
  const c = cam.cos, n = cam.sin
  const quad = (pts, fill) => {
    ctx.beginPath()
    pts.forEach(([x, y, z], i) => {
      cam.project(x, y, z, A)
      i ? ctx.lineTo(A[0], A[1]) : ctx.moveTo(A[0], A[1])
    })
    ctx.closePath()
    ctx.fillStyle = fill
    ctx.fill()
    if (lod.outline) {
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
  }
  // roof slopes, far one first
  const slopes = g.longs.slice().sort((i, j) => cam.depth((e[j].p[0] + e[j].q[0]) / 2, (e[j].p[1] + e[j].q[1]) / 2) - cam.depth((e[i].p[0] + e[i].q[0]) / 2, (e[i].p[1] + e[i].q[1]) / 2))
  for (const k of slopes) {
    const ed = e[k]
    const ma = g.mids[(k + 3) % 4], mb = g.mids[(k + 1) % 4]
    const lum = 0.82 + 0.3 * light.k * (ed.nx * light.sx + ed.ny * light.sy) * 2
    quad([[ed.p[0], ed.p[1], g.eave], [ed.q[0], ed.q[1], g.eave], [mb[0], mb[1], g.ridge], [ma[0], ma[1], g.ridge]], shade(b.roof, lum))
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

function drawTree(ctx, cam, t) {
  const s = cam.scale
  const r = Math.max(0.8, t.r * s)
  cam.project(t.x, t.y, t.h * 0.7, A)
  const tones = TREE_TONES[t.bucket]
  if (r > 2.5) {
    ctx.fillStyle = tones[0]
    ctx.beginPath()
    ctx.arc(A[0], A[1] + r * 0.18, r, 0, Math.PI * 2)
    ctx.fill()
  }
  ctx.fillStyle = tones[1]
  ctx.beginPath()
  ctx.arc(A[0], A[1], r > 2.5 ? r * 0.92 : r, 0, Math.PI * 2)
  ctx.fill()
  if (r > 2.5) {
    ctx.fillStyle = 'rgba(214,232,150,0.28)'
    ctx.beginPath()
    ctx.arc(A[0] - r * 0.28, A[1] - r * 0.3, r * 0.5, 0, Math.PI * 2)
    ctx.fill()
  }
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
