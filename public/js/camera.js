// Isometric camera. World coordinates are metres: x east, y north, z up,
// origin at the aerodrome reference point.
//
// Screen = rotate the ground plane by `angle`, squash its vertical axis by
// SQUASH (the classic 2:1 isometric look), then lift by z.

import { AIRPORT } from './airport.js'

export const SQUASH = 0.5
export const HEIGHT = 0.85

export const M_PER_DEG_LAT = 111_320
export const ORIGIN = AIRPORT.origin
export const M_PER_DEG_LON = 111_320 * Math.cos((ORIGIN.lat * Math.PI) / 180)

export const toLocal = (lat, lon) => [(lon - ORIGIN.lon) * M_PER_DEG_LON, (lat - ORIGIN.lat) * M_PER_DEG_LAT]

export class Camera {
  constructor() {
    this.cx = 0 // world point at screen centre
    this.cy = 0
    this.scale = 0.3 // screen px per metre
    this.angle = (25 * Math.PI) / 180 // view rotation
    this.width = 1
    this.height = 1
  }

  get cos() {
    return Math.cos(this.angle)
  }
  get sin() {
    return Math.sin(this.angle)
  }

  // Ground-plane affine transform for ctx.setTransform, relative to a centre.
  groundMatrix(cx = this.cx, cy = this.cy, ox = this.width / 2, oy = this.height / 2) {
    const s = this.scale
    const c = this.cos
    const n = this.sin
    const a = s * c
    const b = -s * SQUASH * n
    const cc = -s * n
    const d = -s * SQUASH * c
    return [a, b, cc, d, ox - a * cx - cc * cy, oy - b * cx - d * cy]
  }

  project(x, y, z = 0, out = [0, 0]) {
    const dx = x - this.cx
    const dy = y - this.cy
    const s = this.scale
    const c = this.cos
    const n = this.sin
    out[0] = this.width / 2 + s * (dx * c - dy * n)
    out[1] = this.height / 2 - s * SQUASH * (dx * n + dy * c) - z * s * HEIGHT
    return out
  }

  // Screen point → world point on the ground plane.
  unproject(px, py) {
    const s = this.scale
    const u = (px - this.width / 2) / s // = dx c - dy n
    const v = -(py - this.height / 2) / (s * SQUASH) // = dx n + dy c
    const c = this.cos
    const n = this.sin
    return [this.cx + u * c + v * n, this.cy - u * n + v * c]
  }

  // Depth along the viewing direction: larger is farther away.
  depth(x, y) {
    return x * this.sin + y * this.cos
  }

  // Screen-space heading (radians, 0 = right, clockwise positive) of a
  // world compass track in degrees.
  screenAngle(trackDeg) {
    const t = (trackDeg * Math.PI) / 180
    const dx = Math.sin(t)
    const dy = Math.cos(t)
    const sx = dx * this.cos - dy * this.sin
    const sy = -SQUASH * (dx * this.sin + dy * this.cos)
    return Math.atan2(sy, sx)
  }
}
