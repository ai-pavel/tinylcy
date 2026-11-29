// Ground traffic. None of this is live data: it is set dressing.
//
//  - service vehicles wander the airside service roads;
//  - a parked aircraft gets a turnaround crew round it: steps, a baggage tug
//    with carts, sometimes a fuel bowser and a ground power unit, and cones.

const MIN_SCALE = 0.6 // below this vehicles would be specks

const KINDS = {
  van: { speed: 7, boxes: [[-2.4, 2.4, 1.0, 0.3, 2.1, '#eef0f2'], [1.2, 2.4, 0.95, 1.3, 2.0, '#27303c']] },
  pickup: { speed: 8, beacon: true, boxes: [[-2.5, 2.5, 0.95, 0.3, 1.2, '#f2c230'], [-0.2, 1.5, 0.9, 1.2, 1.9, '#f2c230'], [0.2, 1.4, 0.85, 1.3, 1.85, '#27303c']] },
  fuel: { speed: 5, beacon: true, boxes: [[-4, 1.6, 1.25, 0.5, 2.9, '#d9dde2'], [1.8, 4, 1.2, 0.4, 2.6, '#f4f5f6'], [2.9, 4, 1.15, 1.4, 2.5, '#27303c']] },
  fire: { speed: 9, beacon: true, boxes: [[-4.2, 4.2, 1.3, 0.5, 3.1, '#c9d42c'], [-4.2, 1.5, 1.32, 2.2, 3.3, '#b8271f'], [2.6, 4.2, 1.25, 1.6, 3.0, '#27303c']] },
  tug: { speed: 5, beacon: true, boxes: [[-1.5, 1.5, 0.8, 0.3, 1.1, '#f4f5f6'], [-0.9, 0.3, 0.7, 1.1, 1.8, '#27303c']] },
  bus: { speed: 6, boxes: [[-6, 6, 1.3, 0.4, 3.1, '#f4f5f6'], [-5.6, 5.6, 1.32, 1.5, 2.5, '#27303c']] },
}
const FLEET_MIX = ['van', 'pickup', 'van', 'tug', 'pickup', 'fuel', 'van', 'bus', 'pickup', 'tug', 'fire', 'van']

function rng(seed) {
  let s = seed >>> 0 || 1
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296)
}

function inside(pts, x, y) {
  let c = false
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const xi = pts[i][0], yi = pts[i][1], xj = pts[j][0], yj = pts[j][1]
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c
  }
  return c
}

const key = (p) => `${Math.round(p[0] * 2)},${Math.round(p[1] * 2)}`

export class GroundTraffic {
  constructor(map) {
    this.vehicles = []
    this.roads = []
    const aero = map.layers.aerodrome[0]
    if (!aero) return

    // Airside service roads, split wherever two of them share a point so that
    // every junction is at a road end.
    // ...but not the aisles of car parks, where they would drive through parked cars
    const lots = map.layers.parking
    const inLot = ([x, y]) => lots.some((l) => x >= l.bbox[0] && x <= l.bbox[2] && y >= l.bbox[1] && y <= l.bbox[3] && inside(l.pts, x, y))
    const raw = map.layers.service.filter((f) => f.pts.every(([x, y]) => inside(aero.pts, x, y)) && !f.pts.some(inLot))
    const uses = new Map()
    for (const f of raw) for (const p of f.pts) uses.set(key(p), (uses.get(key(p)) || 0) + 1)
    for (const f of raw) {
      let piece = [f.pts[0]]
      for (let i = 1; i < f.pts.length; i++) {
        piece.push(f.pts[i])
        if (i < f.pts.length - 1 && uses.get(key(f.pts[i])) > 1) {
          this.#addRoad(piece)
          piece = [f.pts[i]]
        }
      }
      this.#addRoad(piece)
    }
    this.ends = new Map() // junction → [[road, end]]
    this.roads.forEach((r, i) => {
      for (const end of [0, 1]) {
        const k = key(end ? r.pts.at(-1) : r.pts[0])
        if (!this.ends.has(k)) this.ends.set(k, [])
        this.ends.get(k).push([i, end])
      }
    })

    const rand = rng(2024)
    const usable = this.roads.filter((r) => r.len > 25)
    if (!usable.length) return
    const count = Math.min(FLEET_MIX.length, Math.max(3, Math.round(usable.length / 3)))
    for (let i = 0; i < count; i++) {
      const road = this.roads.indexOf(usable[(rand() * usable.length) | 0])
      this.vehicles.push({ id: 'v' + i, kind: FLEET_MIX[i], road, dir: rand() < 0.5 ? 1 : -1, d: rand() * this.roads[road].len, wait: rand() * 20, rand: rng(i * 977 + 5), x: 0, y: 0, hx: 0, hy: 1 })
    }
    for (const v of this.vehicles) this.#place(v)
  }

  #addRoad(pts) {
    if (pts.length < 2) return
    const cum = [0]
    for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]))
    if (cum.at(-1) > 1) this.roads.push({ pts, cum, len: cum.at(-1) })
  }

  #place(v) {
    const r = this.roads[v.road]
    const d = Math.min(r.len, Math.max(0, v.d))
    let i = 1
    while (i < r.cum.length - 1 && r.cum[i] < d) i++
    const a = r.pts[i - 1], b = r.pts[i]
    const seg = r.cum[i] - r.cum[i - 1] || 1
    const t = (d - r.cum[i - 1]) / seg
    const ux = ((b[0] - a[0]) / seg) * v.dir, uy = ((b[1] - a[1]) / seg) * v.dir
    // keep left of the centreline (it is Britain)
    v.x = a[0] + (b[0] - a[0]) * t - uy * 1.3
    v.y = a[1] + (b[1] - a[1]) * t + ux * 1.3
    // ease the heading round corners
    v.hx += (ux - v.hx) * 0.25
    v.hy += (uy - v.hy) * 0.25
  }

  step(dt) {
    for (const v of this.vehicles) {
      if (v.wait > 0) {
        v.wait -= dt
        continue
      }
      const r = this.roads[v.road]
      v.d += KINDS[v.kind].speed * dt * v.dir
      if (v.d > r.len || v.d < 0) {
        const end = v.d > r.len ? 1 : 0
        const options = (this.ends.get(key(end ? r.pts.at(-1) : r.pts[0])) || []).filter(([i]) => i !== v.road)
        if (options.length) {
          const [next, at] = options[(v.rand() * options.length) | 0]
          v.road = next
          v.dir = at === 0 ? 1 : -1
          v.d = at === 0 ? 0 : this.roads[next].len
        } else {
          // dead end: park for a while, then head back
          v.dir = -v.dir
          v.d = end ? r.len : 0
          v.wait = 8 + v.rand() * 40
        }
        if (v.rand() < 0.08) v.wait = 5 + v.rand() * 25
      }
      this.#place(v)
    }
  }

  draw(ctx, cam, night, now, occlusion, fleet) {
    if (cam.scale < MIN_SCALE) return
    const units = []
    const onScreen = (x, y) => {
      const [sx, sy] = cam.project(x, y)
      return sx > -40 && sy > -40 && sx < cam.width + 40 && sy < cam.height + 40
    }
    for (const v of this.vehicles) {
      if (!onScreen(v.x, v.y)) continue
      units.push({ key: v.id, x: v.x, y: v.y, r: 8, paint: (g) => drawVehicle(g, cam, v.x, v.y, v.hx, v.hy, v.kind, night, now, v.wait <= 0) })
    }
    for (const p of fleet.planes.values()) {
      if (!p.ground || !p.stand || (p.info.gs ?? 0) >= 1 || !onScreen(p.x, p.y)) continue
      for (const u of turnaround(p, cam, night, now)) units.push(u)
    }
    units.sort((a, b) => cam.depth(b.x, b.y) - cam.depth(a.x, a.y))
    for (const u of units) occlusion.draw(ctx, cam, u.key, u.x, u.y, u.r, u.paint)
  }
}

// Equipment round a parked aircraft, positioned in the aircraft's own frame.
function turnaround(p, cam, night, now) {
  const t = (p.heading * Math.PI) / 180
  const fx = Math.sin(t), fy = Math.cos(t), rx = Math.cos(t), ry = -Math.sin(t)
  const L = p.dims.length, half = p.dims.span / 2
  const fr = Math.max(L * 0.052, 1.5)
  const seed = parseInt(p.hex, 16) || 1
  const at = (f, r) => [p.x + fx * f + rx * r, p.y + fy * f + ry * r]
  const out = []
  const add = (name, f, r, hx, hy, kind) => {
    const [x, y] = at(f, r)
    out.push({ key: p.hex + name, x, y, r: 9, paint: (g) => drawVehicle(g, cam, x, y, hx, hy, kind, night, now, false) })
  }
  // steps at the forward left door
  {
    const [x, y] = at(0.34 * L, -fr - 2.6)
    out.push({ key: p.hex + 'steps', x, y, r: 6, paint: (g) => {
      box(g, cam, x, y, rx, ry, -2.4, 2.2, 0.8, 0, 0.5, '#dfe3e8')
      for (let i = 0; i < 5; i++) box(g, cam, x, y, rx, ry, -2.2 + i * 0.85, -1.4 + i * 0.85, 0.75, 0.5, 0.9 + i * 0.5, i % 2 ? '#c9ced6' : '#e9ecf0')
    } })
  }
  // baggage tug and carts by the rear hold, on the right
  add('tug', -0.22 * L + 7, fr + 5.5, fx, fy, 'tug')
  for (let i = 0; i < 2 + (seed % 2); i++) {
    const [x, y] = at(-0.22 * L + 2.8 - i * 3.6, fr + 5.5)
    out.push({ key: p.hex + 'cart' + i, x, y, r: 5, paint: (g) => {
      box(g, cam, x, y, fx, fy, -1.5, 1.5, 0.8, 0.35, 0.6, '#7d8793')
      box(g, cam, x, y, fx, fy, -1.3, 1.3, 0.7, 0.6, 1.5, ['#3f5f8a', '#8a4b3f', '#4d6b4a', '#6b6f78'][(seed + i) % 4])
      wheels(g, cam, x, y, fx, fy, [-1, 1], 0.8, 0.25)
    } })
  }
  if (seed % 3 !== 0) add('fuel', 0.02 * L, -(fr + half * 0.45), fx, fy, 'fuel')
  if (seed % 2 === 0) {
    const [x, y] = at(0.46 * L, 4.5)
    out.push({ key: p.hex + 'gpu', x, y, r: 4, paint: (g) => box(g, cam, x, y, fx, fy, -1.3, 1.3, 0.8, 0.3, 1.3, '#f2c230') })
  }
  // cones at the nose, the tail and both wingtips
  if (cam.scale > 1.2) {
    for (const [f, r] of [[0.5 * L + 2, 0], [-0.5 * L - 2, 0], [-0.05 * L, half + 1.5], [-0.05 * L, -half - 1.5]]) {
      const [x, y] = at(f, r)
      out.push({ key: `${p.hex}cone${f | 0}${r | 0}`, x, y, r: 2, paint: (g) => box(g, cam, x, y, fx, fy, -0.3, 0.3, 0.3, 0, 0.7, '#ff7a1a') })
    }
  }
  return out
}

function drawVehicle(g, cam, x, y, hx, hy, kind, night, now, moving) {
  const spec = KINDS[kind]
  const n = Math.hypot(hx, hy) || 1
  hx /= n
  hy /= n
  // contact shadow
  g.fillStyle = `rgba(14,20,36,${0.28 * (1 - night * 0.5)})`
  const [f0, f1, w] = spec.boxes[0]
  quad(g, cam, x + 0.5, y - 0.5, hx, hy, f0, f1, w + 0.2, 0)
  g.fill()
  for (const [a, b, wid, z0, z1, color] of spec.boxes) box(g, cam, x, y, hx, hy, a, b, wid, z0, z1, color)
  // an axle near each end, and a third on the long vehicles
  const axles = f1 - f0 > 7 ? [f0 + 1.1, f0 + 2.3, f1 - 1.3] : [f0 + 0.75, f1 - 0.75]
  wheels(g, cam, x, y, hx, hy, axles, w, f1 - f0 > 7 ? 0.5 : kind === 'tug' ? 0.3 : 0.36)
  const top = Math.max(...spec.boxes.map((s) => s[4]))
  const glow = (f, z, color, r) => {
    const [sx, sy] = cam.project(x + hx * f, y + hy * f, z)
    const grad = g.createRadialGradient(sx, sy, 0, sx, sy, r)
    grad.addColorStop(0, color)
    grad.addColorStop(1, 'rgba(0,0,0,0)')
    g.fillStyle = grad
    g.fillRect(sx - r, sy - r, r * 2, r * 2)
  }
  // the roof beacon: an unlit amber dome by day, flashing only after dark
  if (spec.beacon) {
    box(g, cam, x, y, hx, hy, -0.2, 0.2, 0.2, top, top + 0.3, '#d98a1c')
    if (night > 0.3 && (now * 1.6 + x) % 1 < 0.35) glow(0, top + 0.3, `rgba(255,170,30,${night})`, 3 + 4 * night)
  }
  // headlights: two small lit lamps on the nose, no beam on the ground
  if (night > 0.3 && moving) for (const side of [-0.6, 0.6]) {
    const [sx, sy] = cam.project(x + hx * f1 + hy * side * w, y + hy * f1 - hx * side * w, 0.7)
    const r = Math.max(1, 0.25 * cam.scale)
    g.fillStyle = `rgba(255,246,214,${0.95 * night})`
    g.fillRect(sx - r, sy - r, r * 2, r * 2)
  }
}

const Q = [[0, 0], [0, 0], [0, 0], [0, 0]]

// Wheels on the side of a vehicle that faces the viewer: dark tyres with a
// pale hub, at the given positions along its length. `w` is its half-width.
export function wheels(g, cam, x, y, hx, hy, along, w, r = 0.36) {
  const R = r * cam.scale * 0.92
  if (R < 0.7) return
  const rx = hy, ry = -hx
  for (const side of [1, -1]) {
    if (side * (rx * cam.sin + ry * cam.cos) >= 0) continue // far side: hidden by the body
    for (const f of along) {
      const [sx, sy] = cam.project(x + hx * f + rx * side * w, y + hy * f + ry * side * w, r)
      g.fillStyle = '#17191d'
      g.beginPath()
      g.arc(sx, sy, R, 0, Math.PI * 2)
      g.fill()
      if (R > 1.6) {
        g.fillStyle = '#9da3ab'
        g.beginPath()
        g.arc(sx, sy, R * 0.42, 0, Math.PI * 2)
        g.fill()
      }
    }
  }
}

// The rectangle f0..f1 along the heading, ±w across it, at height z.
export function quad(g, cam, x, y, hx, hy, f0, f1, w, z) {
  const rx = hy, ry = -hx
  const c = [[f0, -w], [f1, -w], [f1, w], [f0, w]]
  g.beginPath()
  for (let i = 0; i < 4; i++) {
    cam.project(x + hx * c[i][0] + rx * c[i][1], y + hy * c[i][0] + ry * c[i][1], z, Q[i])
    i ? g.lineTo(Q[i][0], Q[i][1]) : g.moveTo(Q[i][0], Q[i][1])
  }
  g.closePath()
}

const hexRgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16))
const tone = (h, k) => {
  const [r, gg, b] = hexRgb(h)
  return `rgb(${Math.min(255, r * k) | 0},${Math.min(255, gg * k) | 0},${Math.min(255, b * k) | 0})`
}

// An upright box: the two sides facing the viewer, then the top.
export function box(g, cam, x, y, hx, hy, f0, f1, w, z0, z1, color) {
  const rx = hy, ry = -hx
  const corner = (f, r, z, out) => cam.project(x + hx * f + rx * r, y + hy * f + ry * r, z, out)
  const sides = [
    [[f1, -w], [f1, w], hx, hy, 0.86], // front
    [[f0, w], [f0, -w], -hx, -hy, 0.7], // back
    [[f1, w], [f0, w], rx, ry, 0.78], // right
    [[f0, -w], [f1, -w], -rx, -ry, 0.92], // left
  ]
  const outline = cam.scale > 2
  g.lineWidth = 0.6
  g.strokeStyle = 'rgba(22,28,42,0.55)'
  for (const [a, b, nx, ny, lum] of sides) {
    if (nx * cam.sin + ny * cam.cos >= 0) continue
    corner(a[0], a[1], z0, Q[0])
    corner(b[0], b[1], z0, Q[1])
    corner(b[0], b[1], z1, Q[2])
    corner(a[0], a[1], z1, Q[3])
    g.beginPath()
    g.moveTo(Q[0][0], Q[0][1])
    for (let i = 1; i < 4; i++) g.lineTo(Q[i][0], Q[i][1])
    g.closePath()
    g.fillStyle = tone(color, lum)
    g.fill()
    if (outline) g.stroke()
  }
  quad(g, cam, x, y, hx, hy, f0, f1, w, z1)
  g.fillStyle = color
  g.fill()
  if (outline) g.stroke()
}
