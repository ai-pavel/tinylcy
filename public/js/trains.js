// Light-rail trains, animated from live arrival predictions.
//
// The feed says "a train towards X reaches station S at time T", not where
// trains are. Each prediction is turned into a position on the track by
// running the train backwards from the station at line speed; predictions
// that land close together are the same train seen from different stations.

import { box } from './vehicles.js'

const LINE_SPEED = 10 // m/s between stations, averaged over a run
const BRAKE = 12 // seconds spent slowing into a station
const DWELL = 25 // seconds stopped at a platform
const SAME_TRAIN = 500 // predictions this close along the track are one train
const CAR = 27, GAP = 1, CARS = 3
const SLICE = 4.5 // a car is drawn in short pieces so it bends with the track and can be part-hidden

const key = (p) => `${Math.round(p[0] * 5)},${Math.round(p[1] * 5)}`

// Finds the two running tracks through the stations (in order, west to east)
// in the light-rail ways. Returns [eastbound, westbound]; each is
// { pts, cum, len, stops: { key: distance } } running west to east.
export function buildTracks(ways, stations) {
  const nodes = new Map() // key → { p, edges: [[key, length]] }
  const node = (p) => {
    const k = key(p)
    if (!nodes.has(k)) nodes.set(k, { p, edges: [] })
    return k
  }
  for (const w of ways) {
    for (let i = 1; i < w.pts.length; i++) {
      const a = node(w.pts[i - 1]), b = node(w.pts[i])
      const l = Math.hypot(w.pts[i][0] - w.pts[i - 1][0], w.pts[i][1] - w.pts[i - 1][1])
      nodes.get(a).edges.push([b, l])
      nodes.get(b).edges.push([a, l])
    }
  }
  const used = new Set() // rails taken by the first track
  const edgeKey = (a, b) => (a < b ? a + '|' + b : b + '|' + a)

  const dijkstra = (from) => {
    const dist = new Map([[from, 0]]), prev = new Map(), done = new Set()
    for (;;) {
      let best = null
      for (const [k, d] of dist) if (!done.has(k) && (best == null || d < dist.get(best))) best = k
      if (best == null) break
      done.add(best)
      for (const [to, l] of nodes.get(best).edges) {
        // the second track prefers rails the first did not take, but may share
        // them where the two cross over
        const d = dist.get(best) + l * (used.has(edgeKey(best, to)) ? 25 : 1)
        if (!dist.has(to) || d < dist.get(to)) {
          dist.set(to, d)
          prev.set(to, best)
        }
      }
    }
    return { dist, prev }
  }
  const pathTo = (prev, to) => {
    const out = [to]
    while (prev.has(out[0])) out.unshift(prev.get(out[0]))
    return out
  }
  const nearest = (x, y, taken) => {
    let best = null, bd = 260 // track nodes are sparse on straight runs
    for (const [k, n] of nodes) {
      if (taken.has(k)) continue
      const d = Math.hypot(n.p[0] - x, n.p[1] - y)
      if (d < bd) {
        bd = d
        best = k
      }
    }
    return best
  }

  const tracks = []
  const taken = new Set()
  for (let pass = 0; pass < 2; pass++) {
    const stops = stations.map((s) => nearest(s.x, s.y, taken))
    if (stops.some((s) => !s)) break
    let keys = [stops[0]]
    let ok = true
    for (let i = 1; i < stops.length && ok; i++) {
      const { dist, prev } = dijkstra(stops[i - 1])
      if (!dist.has(stops[i])) ok = false
      else keys = keys.concat(pathTo(prev, stops[i]).slice(1))
    }
    if (!ok) break
    // run on to the ends of the mapped line, west of the first stop and east of the last
    const inPath = new Set(keys)
    const extend = (from, sign) => {
      const { dist, prev } = dijkstra(from)
      let end = null
      for (const k of dist.keys()) {
        const route = pathTo(prev, k)
        if (route.length < 2 || inPath.has(route[1])) continue // must leave away from the stations
        if (end == null || nodes.get(k).p[0] * sign > nodes.get(end).p[0] * sign) end = k
      }
      return end ? pathTo(prev, end) : [from]
    }
    keys = extend(stops[0], -1).reverse().concat(keys.slice(1), extend(stops.at(-1), 1).slice(1))
    for (let i = 1; i < keys.length; i++) used.add(edgeKey(keys[i - 1], keys[i]))
    for (const k of keys) taken.add(k)
    const pts = keys.map((k) => nodes.get(k).p)
    const cum = [0]
    for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]))
    const track = { pts, cum, len: cum.at(-1), stops: {} }
    // a platform is where the track passes closest to the station
    for (const s of stations) {
      let best = Infinity
      for (let i = 1; i < pts.length; i++) {
        const a = pts[i - 1], b = pts[i]
        const dx = b[0] - a[0], dy = b[1] - a[1]
        const t = Math.min(1, Math.max(0, ((s.x - a[0]) * dx + (s.y - a[1]) * dy) / (dx * dx + dy * dy || 1)))
        const d = Math.hypot(a[0] + dx * t - s.x, a[1] + dy * t - s.y)
        if (d < best) {
          best = d
          track.stops[s.key] = cum[i - 1] + (cum[i] - cum[i - 1]) * t
        }
      }
    }
    tracks.push(track)
  }
  if (!tracks.length) return null
  if (tracks.length === 1) return [tracks[0], tracks[0]]
  // Trains keep left: the eastbound track is the northern one.
  const mid = stations[Math.floor(stations.length / 2)].key
  const a = at(tracks[0], tracks[0].stops[mid]), b = at(tracks[1], tracks[1].stops[mid])
  const side = (b[0] - a[0]) * -a[3] + (b[1] - a[1]) * a[2] // > 0: track 1 lies to the left of track 0
  return side > 0 ? [tracks[1], tracks[0]] : [tracks[0], tracks[1]]
}

// Position and direction at distance d along a track: [x, y, ux, uy].
export function at(track, d) {
  const { pts, cum } = track
  d = Math.min(track.len, Math.max(0, d))
  let lo = 1, hi = cum.length - 1
  while (lo < hi) {
    const m = (lo + hi) >> 1
    if (cum[m] < d) lo = m + 1
    else hi = m
  }
  const a = pts[lo - 1], b = pts[lo]
  const seg = cum[lo] - cum[lo - 1] || 1
  const t = (d - cum[lo - 1]) / seg
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, (b[0] - a[0]) / seg, (b[1] - a[1]) / seg]
}

export class RailTraffic {
  constructor(map, stations, line) {
    this.line = line
    this.trains = []
    this.predictions = []
    this.serial = 0
    this.selected = null
    this.hits = []
    const ordered = line.order.map((k) => stations.find((s) => s.key === k)).filter(Boolean)
    this.rim = map.rim
    this.tracks = ordered.length >= 2 ? buildTracks(map.layers.rail.filter((f) => f.light), ordered) : null
    // stretches of each track that run inside a building, metre by metre
    for (const track of this.tracks || []) {
      if (track.hidden) continue
      track.hidden = new Uint8Array(Math.ceil(track.len) + 1)
      for (let d = 0; d < track.hidden.length; d++) {
        const [x, y] = at(track, d)
        if (map.inTunnel(x, y)) track.hidden[d] = 1
      }
    }
  }

  // arrivals: [{ station, towards, expected }] as served by /api/trains
  update(arrivals) {
    if (!this.tracks) return
    this.predictions = arrivals
      .filter((a) => this.line.order.includes(a.station))
      .map((a) => ({ station: a.station, east: this.line.eastbound.test(a.towards || a.destination || ''), t: Date.parse(a.expected) / 1000, towards: a.towards }))
  }

  step(dt, now) {
    if (!this.tracks) return
    for (const east of [true, false]) {
      const track = this.tracks[east ? 0 : 1]
      const sign = east ? 1 : -1
      // where each prediction puts its train right now
      const seen = []
      for (const p of this.predictions) {
        if (p.east !== east || track.stops[p.station] == null) continue
        const wait = p.t - now
        if (wait < -DWELL) continue
        const run = wait <= 0 ? 0 : wait >= BRAKE ? LINE_SPEED * (wait - BRAKE / 2) : (LINE_SPEED * wait * wait) / (2 * BRAKE)
        seen.push({ d: track.stops[p.station] - sign * run, wait, towards: p.towards, station: p.station })
      }
      seen.sort((a, b) => a.d - b.d)
      // predictions close together are one train; the soonest stop speaks for it
      const groups = []
      for (const s of seen) {
        const g = groups.at(-1)
        if (g && s.d - g.last < SAME_TRAIN) {
          g.last = s.d
          if (s.wait < g.best.wait) g.best = s
        } else groups.push({ last: s.d, best: s })
      }
      const mine = this.trains.filter((t) => t.east === east)
      for (const t of mine) t.matched = false
      for (const g of groups) {
        const target = g.best.d
        if (target < -150 || target > track.len + 150) continue // not on the map yet
        let train = null
        for (const t of mine) if (!t.matched && Math.abs(t.d - target) < SAME_TRAIN + 150 && (!train || Math.abs(t.d - target) < Math.abs(train.d - target))) train = t
        if (!train) {
          train = { id: ++this.serial, east, d: target, alpha: 0, towards: g.best.towards }
          this.trains.push(train)
        }
        train.matched = true
        train.target = target
        train.towards = g.best.towards
        // the stop this train reaches next, and in how many seconds
        train.next = { station: g.best.station, wait: Math.max(0, g.best.wait) }
      }
      for (const t of mine) {
        // a train with no prediction left has passed its last station here: it runs on off the map
        if (!t.matched) {
          t.target = t.d + sign * LINE_SPEED * 2
          t.next = null
        }
        const want = (t.target - t.d) * Math.min(1, dt * 1.5)
        t.d += Math.max(-22 * dt, Math.min(22 * dt, want))
        const gone = t.d < -60 || t.d > track.len + 60
        t.alpha = Math.max(0, Math.min(1, t.alpha + (gone ? -dt : dt)))
        if (gone && t.alpha === 0) t.dead = true
      }
    }
    this.trains = this.trains.filter((t) => !t.dead)
  }

  draw(ctx, cam, night, occlusion) {
    this.hits = []
    if (!this.tracks || cam.scale < 0.18) return
    const pieces = []
    for (const t of this.trains) {
      const track = this.tracks[t.east ? 0 : 1]
      const sign = t.east ? 1 : -1
      const perCar = Math.round(CAR / SLICE)
      for (let i = 0; i < CARS; i++) {
        // car 0 is the rear, the last one leads
        const centre = t.d + sign * (i - (CARS - 1) / 2) * (CAR + GAP)
        for (let k = 0; k < perCar; k++) {
          const d = centre + sign * (k - (perCar - 1) / 2) * SLICE
          if (d < 0 || d > track.len || track.hidden[Math.round(d)]) continue // off the map, or inside a building
          const [x, y, ux, uy] = at(track, d)
          const [sx, sy] = cam.project(x, y)
          if (sx < -40 || sy < -40 || sx > cam.width + 40 || sy > cam.height + 40) continue
          // trains fade out before the cloud bank at the edge of the map
          const rim = this.rim
          const f = Math.hypot((x - rim.cx) / rim.rx, (y - rim.cy) / rim.ry)
          const clear = Math.min(1, (0.88 - f) / 0.1)
          if (clear <= 0) continue
          this.hits.push({ train: t, x: sx, y: sy - 2 * cam.scale })
          pieces.push({ key: `rail${t.id}-${i}-${k}`, x, y, hx: ux * sign, hy: uy * sign, alpha: t.alpha * clear, picked: t === this.selected, lead: i === CARS - 1 && k === perCar - 1, end: k === 0 ? -1 : k === perCar - 1 ? 1 : 0, depth: cam.depth(x, y) })
        }
      }
    }
    pieces.sort((a, b) => b.depth - a.depth)
    // the selected train is outlined: a thick red line round every piece first,
    // which the train itself then covers except at its outer edge
    for (const p of pieces) {
      if (!p.picked) continue
      occlusion.draw(ctx, cam, p.key + 'o', p.x, p.y, 6, (g) => {
        g.globalAlpha = p.alpha
        outlineSlice(g, cam, p)
        g.globalAlpha = 1
      })
    }
    for (const p of pieces) {
      occlusion.draw(ctx, cam, p.key, p.x, p.y, 5, (g) => {
        g.globalAlpha = p.alpha
        drawSlice(g, cam, p, night)
        g.globalAlpha = 1
      })
    }
    // the selected train's label, shown even while it is inside a station
    const t = this.selected
    if (t && !t.dead) {
      const [x, y] = at(this.tracks[t.east ? 0 : 1], t.d)
      const [sx, sy] = cam.project(x, y, 3.6)
      const text = `DLR → ${t.towards || '?'}`
      ctx.font = 'italic 700 11px ui-rounded, system-ui, sans-serif'
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.lineJoin = 'round'
      ctx.lineWidth = 3
      ctx.strokeStyle = 'rgba(110,20,10,0.9)'
      ctx.strokeText(text, sx, sy - 16)
      ctx.fillStyle = '#ffb0a0'
      ctx.fillText(text, sx, sy - 16)
    }
  }

  // The train under the screen point, if any.
  pick(x, y) {
    let best = null, bd = 16
    for (const h of this.hits) {
      const d = Math.hypot(h.x - x, h.y - y)
      if (d < bd) {
        bd = d
        best = h.train
      }
    }
    return best
  }
}

// Strokes the outline of one piece of a train as seen on screen.
function outlineSlice(g, cam, p) {
  const { x, y, hx, hy } = p
  const h = SLICE / 2 + 0.2
  const pts = []
  for (const f of [-h, h]) for (const r of [-1.36, 1.36]) for (const z of [0.5, 3.65]) pts.push(cam.project(x + hx * f + hy * r, y + hy * f - hx * r, z, [0, 0]))
  // convex hull of the eight projected corners
  pts.sort((a, b) => a[0] - b[0] || a[1] - b[1])
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])
  const hull = []
  for (const pass of [pts, pts.slice().reverse()]) {
    const start = hull.length
    for (const q of pass) {
      while (hull.length - start >= 2 && cross(hull.at(-2), hull.at(-1), q) <= 0) hull.pop()
      hull.push(q)
    }
    hull.pop()
  }
  g.beginPath()
  hull.forEach((q, i) => (i ? g.lineTo(q[0], q[1]) : g.moveTo(q[0], q[1])))
  g.closePath()
  g.lineJoin = 'round'
  g.lineWidth = 5
  g.strokeStyle = '#ff3b24'
  g.stroke()
}

function drawSlice(g, cam, p, night) {
  const { x, y, hx, hy } = p
  const h = SLICE / 2
  box(g, cam, x, y, hx, hy, -h, h, 1.35, 0.5, 1.9, '#c9202a') // lower body, DLR red
  // window band: dark glass by day, lit saloon at night; solid at the car ends
  const glass = night > 0.4 ? '#f3dfae' : '#22303f'
  box(g, cam, x, y, hx, hy, p.end < 0 ? -h + 0.7 : -h, p.end > 0 ? h - 0.7 : h, 1.36, 1.9, 2.9, glass)
  box(g, cam, x, y, hx, hy, -h, h, 1.35, 2.9, 3.4, '#c9202a')
  box(g, cam, x, y, hx, hy, -h, h, 1.0, 3.4, 3.65, '#9aa1aa') // roof equipment
  if (p.lead && night > 0.3) {
    for (const side of [-0.8, 0.8]) {
      const [sx, sy] = cam.project(x + hx * h + hy * side, y + hy * h - hx * side, 1.2)
      const r = Math.max(1, 0.3 * cam.scale)
      g.fillStyle = `rgba(255,246,214,${0.95 * night})`
      g.fillRect(sx - r, sy - r, r * 2, r * 2)
    }
  }
}
