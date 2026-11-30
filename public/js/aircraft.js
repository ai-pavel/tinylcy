// Live aircraft: dead-reckoned between ADS-B updates, smoothed, and drawn as
// small 3D models built from projected polygons (no sprites), with shadows,
// trails and night lighting.

import { toLocal } from './camera.js'
import { dimensionsOf, liveryOf, airlineOf } from './airlines.js'

const KT = 0.514444 // m/s per knot
const FT = 0.3048
const MIN_PX_LENGTH = 30
const MAX_ALT_FT = 14000

// Layout variants that change the silhouette.
const REAR_ENGINES = new Set(['CRJ9', 'CRJ7', 'CRJX', 'GLF6', 'GLF5', 'GLF4', 'GLEX', 'GL7T', 'GL5T', 'CL35', 'CL60', 'F900', 'FA7X', 'FA8X', 'F2TH', 'E35L', 'E55P', 'C56X', 'C68A', 'C25A', 'C25B', 'C525', 'LJ45', 'B712'])
const HIGH_WING = new Set(['AT76', 'AT75', 'AT72', 'DH8D', 'DH8C', 'A400', 'C130', 'C30J', 'C17'])

// Altitude is compressed so approaching aircraft stay near their ground track.
export const visualHeight = (altFt) => Math.min(altFt * FT, 4000) * 0.3

const angleDiff = (a, b) => ((b - a + 540) % 360) - 180

export class Plane {
  constructor(a, now, stands) {
    this.hex = a.hex
    this.trail = []
    this.born = now
    this.lastTrail = 0
    this.apply(a, now, stands)
    this.x = this.obs.x
    this.y = this.obs.y
    this.alt = this.obs.alt
    this.heading = this.obs.track ?? 0
  }

  apply(a, now, stands) {
    let [x, y] = toLocal(a.lat, a.lon)
    const prev = this.obs
    // Where the nose points. On the ground aircraft report a heading rather
    // than a track; in the air the track is what the eye expects.
    let track = (a.ground ? a.heading ?? a.track : a.track ?? a.heading) ?? null
    // Neither reported: work the direction out from how the aircraft has moved.
    if (!this.anchor) this.anchor = [x, y]
    const moved = Math.hypot(x - this.anchor[0], y - this.anchor[1])
    if (moved > 12) {
      this.course = ((Math.atan2(x - this.anchor[0], y - this.anchor[1]) * 180) / Math.PI + 360) % 360
      this.anchor = [x, y]
    }
    if (track == null && this.course != null && (a.gs ?? 0) >= 2) track = this.course
    this.stand = null
    // A stationary aircraft near a stand line is parked on that stand. Only if
    // it reports no heading at all is it lined up with the stand instead.
    if (a.ground && (a.gs ?? 0) < 2 && stands) {
      let best = null
      for (const st of stands) {
        if (Math.abs(x - st.x) > 150 || Math.abs(y - st.y) > 150) continue
        for (const seg of st.segs) {
          const dx = x - seg.ax, dy = y - seg.ay
          const along = dx * seg.ux + dy * seg.uy
          const lateral = Math.abs(dx * -seg.uy + dy * seg.ux)
          if (along < -8 || along > seg.len + 8 || lateral > 12) continue
          if (!best || lateral < best.lateral) best = { st, seg, along: Math.min(seg.len, Math.max(0, along)), lateral }
        }
      }
      if (best) {
        this.stand = best.st
        if (track == null) {
          track = best.seg.heading
          x = best.seg.ax + best.seg.ux * best.along
          y = best.seg.ay + best.seg.uy * best.along
        }
      }
    }
    if (track == null) track = prev?.track ?? null
    this.info = a
    this.obs = {
      x,
      y,
      t: now - (a.age || 0),
      gs: (a.gs ?? 0) * KT,
      track,
      course: a.track ?? this.course ?? track,
      alt: a.ground ? 0 : a.alt ?? prev?.alt ?? 0,
      vrate: a.vrate ?? 0,
    }
    this.ground = a.ground
    this.seen = now
    this.dims = dimensionsOf(a.type, a.cat)
    this.livery = liveryOf(a.flight, a.hex, a.reg)
    this.airline = airlineOf(a.flight, a.reg)
  }

  step(now, dt) {
    const o = this.obs
    const age = Math.min(Math.max(now - o.t, 0), 20)
    let px = o.x
    let py = o.y
    let palt = o.alt
    if (o.course != null && o.gs > 1.5) {
      const t = (o.course * Math.PI) / 180
      px += Math.sin(t) * o.gs * age
      py += Math.cos(t) * o.gs * age
    }
    if (!this.ground && o.vrate) palt = Math.max(0, o.alt + (o.vrate / 60) * age)

    const k = 1 - Math.exp(-dt * 2.5)
    if (Math.hypot(px - this.x, py - this.y) > 800) {
      this.x = px
      this.y = py
    } else {
      this.x += (px - this.x) * k
      this.y += (py - this.y) * k
    }
    this.alt += (palt - this.alt) * k
    if (o.track != null) this.heading = (this.heading + angleDiff(this.heading, o.track) * Math.min(1, dt * 3) + 360) % 360

    if (!this.ground && now - this.lastTrail > 1.5) {
      this.trail.push([this.x, this.y, this.alt])
      if (this.trail.length > 80) this.trail.shift()
      this.lastTrail = now
    }
    if (this.ground && this.trail.length) this.trail.length = 0
  }

  get callsign() {
    return this.info.flight || this.info.reg || this.hex.toUpperCase()
  }

  get status() {
    const a = this.info
    if (this.ground) {
      if ((a.gs ?? 0) < 1) return this.stand?.ref ? `Parked · stand ${this.stand.ref}` : 'Parked'
      if (a.gs < 35) return 'Taxiing'
      return 'On the runway'
    }
    const alt = a.alt ?? 0
    if (alt < 5000 && (a.vrate ?? 0) < -250) return 'On approach'
    if (alt < 8000 && (a.vrate ?? 0) > 250) return 'Departing'
    return 'Flying'
  }
}

export class Fleet {
  constructor() {
    this.planes = new Map()
    this.hits = []
    this.selected = null
    this.stands = null
    this.occlusion = null // set by the app once the map has loaded
    this.sun = { sx: -0.5, sy: -0.8, reach: 1, strength: 1 }
  }

  update(data, now) {
    const live = new Set()
    for (const a of data.aircraft) {
      if (!a.ground && (a.alt ?? 0) > MAX_ALT_FT) continue
      live.add(a.hex)
      const p = this.planes.get(a.hex)
      if (p) p.apply(a, now, this.stands)
      else this.planes.set(a.hex, new Plane(a, now, this.stands))
    }
    for (const [hex, p] of this.planes) {
      if (!live.has(hex) && now - p.seen > 45 && p !== this.selected) this.planes.delete(hex)
    }
  }

  step(now, dt) {
    for (const p of this.planes.values()) p.step(now, dt)
  }

  counts() {
    let ground = 0
    let air = 0
    for (const p of this.planes.values()) p.ground ? ground++ : air++
    return { ground, air }
  }

  draw(ctx, cam, night, now) {
    const list = [...this.planes.values()]
    list.sort((a, b) => (a.ground === b.ground ? cam.depth(b.x, b.y) - cam.depth(a.x, a.y) : a.ground ? -1 : 1))
    this.hits = []
    const P = [0, 0]
    const W = cam.width
    const H = cam.height

    // trails first, under everything
    ctx.lineWidth = 1.5
    for (const p of list) {
      if (p.trail.length < 2) continue
      ctx.beginPath()
      for (let i = 0; i < p.trail.length; i++) {
        const [x, y, alt] = p.trail[i]
        cam.project(x, y, visualHeight(alt), P)
        i ? ctx.lineTo(P[0], P[1]) : ctx.moveTo(P[0], P[1])
      }
      cam.project(p.x, p.y, visualHeight(p.alt), P)
      ctx.lineTo(P[0], P[1])
      ctx.strokeStyle = p === this.selected ? 'rgba(255,120,60,0.85)' : night > 0.5 ? 'rgba(190,210,255,0.25)' : 'rgba(255,255,255,0.35)'
      ctx.stroke()
    }

    for (const p of list) {
      cam.project(p.x, p.y, 0, P)
      if (P[0] < -250 || P[0] > W + 250 || P[1] < -500 || P[1] > H + 250) continue
      const fade = Math.min(1, (now - p.born) / 1.5) * (now - p.seen > 20 ? Math.max(0, 1 - (now - p.seen - 20) / 20) : 1)
      ctx.globalAlpha = fade
      const paint = (g) => drawPlane(g, cam, p, night, now, this.hits, p === this.selected, this.sun)
      if (p.ground && this.occlusion) {
        // aircraft on the ground pass behind the buildings in front of them
        const k = Math.max(1, MIN_PX_LENGTH / (p.dims.length * cam.scale))
        this.occlusion.draw(ctx, cam, p.hex, p.x, p.y, Math.max(p.dims.length, p.dims.span) * 0.7 * k + 8, paint)
      } else paint(ctx)
      ctx.globalAlpha = 1
    }

    // labels on top: outlined text, like chart annotations
    ctx.font = 'italic 700 11px ui-rounded, system-ui, sans-serif'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.lineJoin = 'round'
    for (const h of this.hits) {
      const p = h.plane
      const selected = p === this.selected
      if (!selected && cam.scale <= 0.22 && p.ground) continue // zoomed far out, parked aircraft go unlabelled
      const text = p.callsign
      const x = h.x
      const y = h.y - Math.min(h.r, 34) - 11
      ctx.lineWidth = 3
      ctx.strokeStyle = selected ? 'rgba(120,40,10,0.9)' : 'rgba(20,26,40,0.8)'
      ctx.strokeText(text, x, y)
      ctx.fillStyle = selected ? '#ffb38f' : '#f3f6fb'
      ctx.fillText(text, x, y)
    }
  }

  pick(x, y) {
    let best = null
    let bestD = 28
    for (const h of this.hits) {
      const d = Math.hypot(h.x - x, h.y - y) - h.r * 0.5
      if (d < bestD) {
        bestD = d
        best = h.plane
      }
    }
    return best
  }
}

// ---- model -----------------------------------------------------------------

const hexToRgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))
const tone = (hex, k) => {
  const [r, g, b] = hexToRgb(hex)
  return `rgb(${Math.min(255, r * k) | 0},${Math.min(255, g * k) | 0},${Math.min(255, b * k) | 0})`
}
const OUTLINE = 'rgba(30,26,36,0.85)'
const WING = '#c5cad1'

function drawPlane(ctx, cam, p, night, now, hits, selected, sun) {
  const { length, span, engines, rotor } = p.dims
  const type = p.info.type
  const k = Math.max(1, MIN_PX_LENGTH / (length * cam.scale))
  const L = length * k
  const S = span * k
  const half = S / 2
  const fr = Math.max(L * 0.052, 1.5 * k) // fuselage radius
  const t = (p.heading * Math.PI) / 180
  const fx = Math.sin(t), fy = Math.cos(t) // forward
  const rx = Math.cos(t), ry = -Math.sin(t) // right
  const zv = p.ground ? 0 : visualHeight(p.alt)
  const zc = zv + (p.ground ? fr * 1.9 : fr) // fuselage centreline height
  const zLo = zc - fr * 0.55
  const zHi = zc + fr * 0.75
  const px = L * cam.scale // length on screen
  const detail = px > 42
  const P = [0, 0]
  // which side of the aircraft faces the viewer
  const near = rx * cam.sin + ry * cam.cos < 0 ? 1 : -1

  // pts: [forward, right, up] relative to (ox, oy, z)
  const path = (pts, z, ox = p.x, oy = p.y) => {
    ctx.beginPath()
    for (let i = 0; i < pts.length; i++) {
      const [f, r, dz = 0] = pts[i]
      cam.project(ox + fx * f + rx * r, oy + fy * f + ry * r, z + dz, P)
      i ? ctx.lineTo(P[0], P[1]) : ctx.moveTo(P[0], P[1])
    }
    ctx.closePath()
  }
  const fill = (pts, z, color, stroke = true) => {
    path(pts, z)
    ctx.fillStyle = color
    ctx.fill()
    if (stroke) ctx.stroke()
  }
  const mirror = (pts) => pts.map(([f, r, z]) => [f, -r, z])

  const hull = (w) => [
    [0.5 * L, 0], [0.487 * L, 0.42 * w], [0.46 * L, 0.76 * w], [0.415 * L, w], [-0.2 * L, w], [-0.39 * L, 0.56 * w], [-0.5 * L, 0.15 * w],
    [-0.5 * L, -0.15 * w], [-0.39 * L, -0.56 * w], [-0.2 * L, -w], [0.415 * L, -w], [0.46 * L, -0.76 * w], [0.487 * L, -0.42 * w],
  ]
  const rear = REAR_ENGINES.has(type)
  const high = HIGH_WING.has(type)
  const sweep = (rear ? 0.36 : high ? 0.08 : 0.44) * (half - fr)
  const rootLE = (rear ? 0.02 : 0.13) * L
  const dihedral = half * 0.07
  const zW = high ? zc + fr * 0.7 : zc - fr * 0.45
  const wing = [
    [rootLE, fr * 0.5, 0],
    [rootLE - sweep, half, dihedral],
    [rootLE - sweep - 0.05 * L, half, dihedral],
    [rootLE - 0.19 * L, fr * 0.5, 0],
  ]
  const sh = Math.max(S * 0.18, fr * 2.4)
  const hsweep = 0.55 * (sh - fr)
  const stab = [[-0.36 * L, fr * 0.3, 0], [-0.36 * L - hsweep, sh, 0], [-0.36 * L - hsweep - 0.045 * L, sh, 0], [-0.48 * L, fr * 0.25, 0]]
  const finH = Math.max(L * 0.16, fr * 2.8)
  const fin = [[-0.27 * L, 0, 0], [-0.485 * L, 0, 0], [-0.515 * L, 0, finH], [-0.435 * L, 0, finH]]

  // --- shadow on the ground ---
  const lift = p.ground ? zc : 0
  const sox = p.x - sun.sx * sun.reach * lift
  const soy = p.y - sun.sy * sun.reach * lift
  const shadowAlpha = (p.ground ? 0.3 : Math.max(0.08, 0.22 - zv / 3500)) * (1 - night * 0.5)
  ctx.fillStyle = `rgba(14,20,36,${shadowAlpha})`
  for (const shape of [hull(fr), wing, mirror(wing), stab, mirror(stab)]) {
    path(shape.map(([f, r]) => [f, r]), 0, sox, soy)
    ctx.fill()
  }

  // height stalk for airborne aircraft
  if (!p.ground) {
    const A = cam.project(p.x, p.y, 0, [0, 0])
    const B = cam.project(p.x, p.y, zv, [0, 0])
    ctx.strokeStyle = night > 0.5 ? 'rgba(200,215,255,0.25)' : 'rgba(255,255,255,0.3)'
    ctx.lineWidth = 1
    ctx.setLineDash([2, 3])
    ctx.beginPath()
    ctx.moveTo(A[0], A[1])
    ctx.lineTo(B[0], B[1])
    ctx.stroke()
    ctx.setLineDash([])
  }

  if (selected) {
    const C = cam.project(p.x, p.y, 0, [0, 0])
    const r = Math.max(16, px * 0.75)
    ctx.strokeStyle = 'rgba(255,107,53,0.95)'
    ctx.lineWidth = 2
    ctx.beginPath()
    ctx.ellipse(C[0], C[1], r, r * 0.5, 0, 0, Math.PI * 2)
    ctx.stroke()
  }

  const lv = p.livery
  ctx.strokeStyle = OUTLINE
  ctx.lineWidth = px > 60 ? 0.9 : 0.7
  ctx.lineJoin = 'round'

  if (rotor) {
    // helicopter: pod, tail boom, spinning disc
    fill(hull(fr * 1.5).map(([f, r]) => [f * 0.55 + 0.1 * L, r]), zLo, tone(lv.tail, 0.7))
    fill([[-0.1 * L, fr * 0.25], [-0.5 * L, fr * 0.12], [-0.5 * L, -fr * 0.12], [-0.1 * L, -fr * 0.25]], zc, tone(lv.tail, 0.85))
    fill(hull(fr * 1.5).map(([f, r]) => [f * 0.55 + 0.1 * L, r]), zHi, lv.tail)
    fill([[0.3 * L, fr * 0.9], [0.22 * L, fr * 1.2], [0.22 * L, -fr * 1.2], [0.3 * L, -fr * 0.9]], zHi, '#1f2733', false)
    const disc = []
    for (let i = 0; i < 20; i++) {
      const a = (i / 20) * Math.PI * 2
      disc.push([0.1 * L + Math.cos(a) * half, Math.sin(a) * half])
    }
    fill(disc, zHi + fr, 'rgba(50,60,70,0.16)', false)
    const spin = now * 14
    ctx.strokeStyle = 'rgba(40,46,56,0.7)'
    ctx.lineWidth = 1.2
    for (const a of [spin, spin + Math.PI / 2]) {
      path([[0.1 * L + Math.cos(a) * half, Math.sin(a) * half], [0.1 * L - Math.cos(a) * half, -Math.sin(a) * half]], zHi + fr)
      ctx.stroke()
    }
  } else {
    const engineColor = lv.engine || lv.belly || '#d3d7dc'
    const nacelle = (f, r, z, nl, nr) => {
      const body = (w) => [[f, r - w * 0.8], [f, r + w * 0.8], [f - nl * 0.75, r + w], [f - nl, r + w * 0.7], [f - nl, r - w * 0.7], [f - nl * 0.75, r - w]]
      fill(body(nr), z - nr * 0.5, tone(engineColor, 0.62))
      fill(body(nr), z + nr * 0.5, engineColor)
      if (detail) {
        fill([[f, r - nr * 0.8], [f, r + nr * 0.8], [f - nl * 0.16, r + nr * 0.86], [f - nl * 0.16, r - nr * 0.86]], z + nr * 0.5, '#c9ced6', false)
        fill([[f + nl * 0.02, r - nr * 0.7], [f + nl * 0.02, r + nr * 0.7], [f + nl * 0.02, r + nr * 0.7, -nr], [f + nl * 0.02, r - nr * 0.7, -nr]], z + nr * 0.5, '#20252e', false)
      }
    }
    const wingEngines = (side) => {
      if (rear || engines < 2) return
      const fracs = engines >= 4 ? [0.3, 0.6] : [0.33]
      const nr = fr * (engines >= 4 ? 0.5 : length > 50 ? 0.68 : 0.6)
      for (const frac of fracs) {
        const r = side * (fr + frac * (half - fr))
        const f = rootLE - sweep * frac + 0.075 * L
        nacelle(f, r, zW + dihedral * frac - nr * (high ? 0.2 : 1.1), 0.135 * L, nr)
      }
    }
    const drawWing = (side) => {
      const w = side > 0 ? wing : mirror(wing)
      fill(w, zW, WING)
      if (detail) {
        // flap and aileron line
        ctx.save()
        ctx.strokeStyle = 'rgba(40,50,70,0.35)'
        ctx.lineWidth = 0.7
        path([[rootLE - 0.14 * L, side * fr * 0.9, 0], [rootLE - sweep - 0.035 * L, side * half * 0.93, dihedral * 0.93]], zW)
        ctx.stroke()
        ctx.restore()
      }
      if (span > 24 && !high) {
        // winglet
        fill([[rootLE - sweep, side * half, dihedral], [rootLE - sweep - 0.05 * L, side * half, dihedral], [rootLE - sweep - 0.062 * L, side * half * 1.01, dihedral + half * 0.13], [rootLE - sweep - 0.03 * L, side * half * 1.01, dihedral + half * 0.13]], zW, lv.winglet || lv.tail)
      }
    }
    const rearEngine = (side) => nacelle(-0.2 * L, side * fr * 1.75, zc + fr * 0.35, 0.15 * L, fr * 0.62)
    const tTail = rear || type === 'DH8D'
    const sideStab = (side) => stab.map(([f, r, z]) => [f, side * r, z])

    // far side first
    if (!high) {
      wingEngines(-near)
      wingEngines(near)
      drawWing(-near)
      drawWing(near)
    }
    if (!tTail) fill(sideStab(-near), zc + fr * 0.15, WING)
    if (rear) rearEngine(-near)

    // fuselage: shaded lower hull, lit upper hull, highlight along the spine
    fill(hull(fr), zLo, lv.belly || tone(lv.body, 0.7))
    fill(hull(fr * 0.97), zHi, lv.body)
    if (lv.aft) fill([[-0.12 * L, fr * 0.97], [-0.39 * L, 0.56 * fr], [-0.5 * L, 0.15 * fr], [-0.5 * L, -0.15 * fr], [-0.39 * L, -0.56 * fr], [-0.24 * L, -fr * 0.97]], zHi, lv.aft, false)
    if (px > 30) {
      path([[0.44 * L, 0.3 * fr], [-0.3 * L, 0.3 * fr], [-0.45 * L, 0.08 * fr], [-0.45 * L, -0.08 * fr], [-0.3 * L, -0.3 * fr], [0.44 * L, -0.3 * fr]], zHi + fr * 0.2)
      ctx.fillStyle = 'rgba(255,255,255,0.3)'
      ctx.fill()
      // cockpit glazing
      fill([[0.468 * L, 0.5 * fr], [0.44 * L, 0.84 * fr], [0.425 * L, 0.84 * fr], [0.445 * L, 0], [0.425 * L, -0.84 * fr], [0.44 * L, -0.84 * fr], [0.468 * L, -0.5 * fr]], zHi, '#1c2430', false)
    }
    // cabin windows on the side facing the viewer
    if (detail) {
      ctx.save()
      ctx.strokeStyle = 'rgba(24,32,48,0.7)'
      ctx.lineWidth = Math.max(1, fr * cam.scale * 0.22)
      ctx.setLineDash([ctx.lineWidth, ctx.lineWidth * 1.3])
      path([[0.4 * L, near * fr], [-0.26 * L, near * fr]], (zLo + zHi) / 2 + fr * 0.2)
      ctx.stroke()
      ctx.restore()
    }

    // cheatline along the side facing the viewer
    if (lv.cheat && px > 30) {
      ctx.save()
      ctx.strokeStyle = lv.cheat
      ctx.lineWidth = Math.max(1, fr * cam.scale * 0.28)
      ctx.beginPath()
      for (const [i, f] of [0.43, 0.2, -0.1, -0.41].entries()) {
        cam.project(p.x + fx * f * L + rx * near * fr * (i === 3 ? 0.6 : 1), p.y + fy * f * L + ry * near * fr * (i === 3 ? 0.6 : 1), (zLo + zHi) / 2 - fr * 0.12, P)
        i ? ctx.lineTo(P[0], P[1]) : ctx.moveTo(P[0], P[1])
      }
      ctx.stroke()
      ctx.restore()
    }
    // airline titles painted along the roof, towards the viewer's side
    if (lv.titles && px > 70) {
      const o = cam.project(p.x + fx * 0.17 * L + rx * near * fr * 0.42, p.y + fy * 0.17 * L + ry * near * fr * 0.42, zHi, [0, 0])
      const F = cam.project(p.x + fx * (0.17 * L + 1) + rx * near * fr * 0.42, p.y + fy * (0.17 * L + 1) + ry * near * fr * 0.42, zHi, [0, 0])
      const R = cam.project(p.x + fx * 0.17 * L + rx * (near * fr * 0.42 + 1), p.y + fy * 0.17 * L + ry * (near * fr * 0.42 + 1), zHi, [0, 0])
      // text x-axis along the fuselage, pointing right on screen; y-axis across it, kept unmirrored
      let ax = [F[0] - o[0], F[1] - o[1]], ay = [R[0] - o[0], R[1] - o[1]]
      if (ax[0] < 0) ax = [-ax[0], -ax[1]]
      if (ax[0] * ay[1] - ax[1] * ay[0] < 0) ay = [-ay[0], -ay[1]]
      ctx.save()
      ctx.transform(ax[0], ax[1], ay[0], ay[1], o[0], o[1])
      const size = fr * 0.62
      ctx.font = `700 ${size}px system-ui, sans-serif`
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.fillStyle = lv.titleColor || lv.tail
      const maxWidth = 0.42 * L
      const w = ctx.measureText(lv.titles).width
      if (w > maxWidth) ctx.scale(maxWidth / w, 1)
      ctx.fillText(lv.titles, 0, 0)
      ctx.restore()
    }

    if (rear) rearEngine(near)
    if (!tTail) fill(sideStab(near), zc + fr * 0.15, WING)
    if (high) {
      drawWing(-near)
      drawWing(near)
      wingEngines(-near)
      wingEngines(near)
    }

    // fin, then a T-tail on top of it
    fill(fin, zHi - fr * 0.1, lv.tail)
    // tail art, laid out in the fin's own coordinates: u along the chord
    // (0 = leading edge), v up the fin (0 = root)
    const finZ = zHi - fr * 0.1
    const finPt = (u, v) => {
      const front = -0.27 - 0.165 * v, back = -0.485 - 0.03 * v
      return [(front + (back - front) * u) * L, 0, v * finH]
    }
    const art = (uv, color) => fill(uv.map(([u, v]) => finPt(u, v)), finZ, color, false)
    const stripe = lv.stripe || lv.accent
    if (lv.tailArt && px > 26) {
      const [kind, c1, c2] = lv.tailArt
      if (kind === 'cross') {
        art([[0.4, 0.22], [0.6, 0.22], [0.6, 0.78], [0.4, 0.78]], c1)
        art([[0.2, 0.4], [0.8, 0.4], [0.8, 0.6], [0.2, 0.6]], c1)
      } else if (kind === 'disc') {
        const pts = []
        for (let i = 0; i < 14; i++) pts.push([0.5 + Math.cos((i / 14) * Math.PI * 2) * 0.27, 0.52 + Math.sin((i / 14) * Math.PI * 2) * 0.27])
        art(pts, c1)
        if (c2) art(pts.map(([u, v]) => [0.5 + (u - 0.5) * 0.55, 0.52 + (v - 0.52) * 0.55]), c2)
      } else if (kind === 'ribbon') {
        art([[0, 0.2], [1, 0.52], [1, 0.74], [0, 0.36]], c1)
        art([[0, 0.36], [1, 0.74], [1, 0.84], [0, 0.43]], c2)
      } else if (kind === 'bands') {
        const n = c1.length
        c1.forEach((c, i) => art([[0, 0.3 + (i * 0.6) / n], [1, 0.3 + (i * 0.6) / n], [1, 0.3 + ((i + 1) * 0.6) / n], [0, 0.3 + ((i + 1) * 0.6) / n]], c))
      } else if (kind === 'half') {
        art([[0, 0.5], [1, 0.5], [1, 1], [0, 1]], c1)
      }
      ctx.strokeStyle = OUTLINE
      path(fin, finZ)
      ctx.stroke()
    } else if (stripe && stripe !== lv.tail) {
      fill([[-0.36 * L, 0, finH * 0.22], [-0.49 * L, 0, finH * 0.22], [-0.505 * L, 0, finH * 0.56], [-0.405 * L, 0, finH * 0.56]], finZ, stripe, false)
    }
    if (tTail) {
      const top = zHi - fr * 0.1 + finH
      const ts = stab.map(([f, r]) => [f - 0.09 * L, r * 0.85, 0])
      fill(mirror(ts), top, WING)
      fill(ts, top, WING)
    }
  }

  // --- lights ---
  if (night > 0.05 || !p.ground) {
    ctx.globalCompositeOperation = 'lighter'
    const light = (f, r, z, color, rad) => {
      cam.project(p.x + fx * f + rx * r, p.y + fy * f + ry * r, z, P)
      const g = ctx.createRadialGradient(P[0], P[1], 0, P[0], P[1], rad)
      g.addColorStop(0, color)
      g.addColorStop(1, 'rgba(0,0,0,0)')
      ctx.fillStyle = g
      ctx.fillRect(P[0] - rad, P[1] - rad, rad * 2, rad * 2)
    }
    const n = Math.max(night, 0.25)
    const tipF = rootLE - sweep - 0.02 * L
    const z = zW + dihedral
    if (!rotor) {
      light(tipF, -half, z, `rgba(255,40,40,${0.9 * n})`, 5)
      light(tipF, half, z, `rgba(40,255,90,${0.9 * n})`, 5)
    }
    const phase = (now + (parseInt(p.hex, 16) % 97) / 37) % 1.3
    const running = !p.ground || (p.info.gs ?? 0) > 1
    if (phase < 0.12 && (running || night > 0.3)) light(0, 0, zHi + fr * 0.5, `rgba(255,40,30,${n})`, 7)
    if (!p.ground && phase > 0.6 && phase < 0.66) {
      light(tipF, -half, z, `rgba(255,255,255,${n})`, 9)
      light(tipF, half, z, `rgba(255,255,255,${n})`, 9)
    }
    const landingLights = (!p.ground && p.alt < 3500) || (p.ground && (p.info.gs ?? 0) > 30)
    if (landingLights && night > 0.15) light(0.55 * L, 0, zc, `rgba(255,250,220,${0.7 * night})`, Math.max(12, px * 0.9))
    ctx.globalCompositeOperation = 'source-over'
  }

  const C = cam.project(p.x, p.y, zHi, [0, 0])
  hits.push({ plane: p, x: C[0], y: C[1], r: Math.max(9, px / 2) })
}
