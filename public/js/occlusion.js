// Hides things on the ground behind the buildings that stand in front of them.
//
// The map is a flat picture drawn once; aircraft and vehicles are drawn over
// it every frame. To put one of them behind a building it is painted onto a
// scratch canvas, the silhouettes of the buildings in front of it are erased
// from that canvas, and what is left is copied onto the screen.

import { treeSilhouette } from './tree.js'

export class Occlusion {
  constructor(map) {
    this.map = map
    this.canvas = document.createElement('canvas')
    this.g = this.canvas.getContext('2d')
    this.cache = new Map() // key → { sig, list }
  }

  // Which buildings stand in front of the ground point (x, y)? Cached while
  // the point and the view direction stay put.
  lookup(key, x, y, radius, cam) {
    const sig = `${Math.round(x)},${Math.round(y)},${radius | 0},${cam.angle}`
    const hit = this.cache.get(key)
    if (hit && hit.sig === sig) return hit.list
    const list = this.map.occludersFor(x, y, radius, cam)
    this.cache.set(key, { sig, list })
    if (this.cache.size > 400) this.cache.delete(this.cache.keys().next().value)
    return list
  }

  // Calls paint(context) so that its output is hidden behind buildings in
  // front of (x, y). `radius` is the painted thing's reach in metres.
  draw(ctx, cam, key, x, y, radius, paint) {
    const list = this.lookup(key, x, y, radius, cam)
    if (!list.length) return paint(ctx)

    const dpr = ctx.getTransform().a
    const c = this.canvas
    if (c.width !== ctx.canvas.width || c.height !== ctx.canvas.height) {
      c.width = ctx.canvas.width
      c.height = ctx.canvas.height
    }
    const [px, py] = cam.project(x, y, 0)
    const R = radius * cam.scale + 16
    const bx = Math.max(0, Math.floor(px - R))
    const by = Math.max(0, Math.floor(py - R))
    const bw = Math.min(cam.width, Math.ceil(px + R)) - bx
    const bh = Math.min(cam.height, Math.ceil(py + R)) - by
    if (bw <= 0 || bh <= 0) return

    const g = this.g
    g.setTransform(dpr, 0, 0, dpr, 0, 0)
    g.clearRect(bx, by, bw, bh)
    g.save()
    g.beginPath()
    g.rect(bx, by, bw, bh)
    g.clip()
    paint(g)
    g.globalAlpha = 1
    g.globalCompositeOperation = 'destination-out'
    g.fillStyle = '#000'
    for (const p of list) silhouette(g, cam, p)
    g.restore()
    ctx.drawImage(c, bx * dpr, by * dpr, bw * dpr, bh * dpr, bx, by, bw, bh)
  }
}

const A = [0, 0], B = [0, 0], C = [0, 0], D = [0, 0]

// Fills the screen outline of an extruded footprint: its roof and every wall.
// Each piece is filled on its own: one combined path would let walls with
// opposite winding cancel each other out.
export function silhouette(g, cam, p) {
  if (!p.edges) return treeSilhouette(g, cam, p)
  const top = p.gable ? p.gable.ridge : p.z1
  g.beginPath()
  for (let i = 0; i < p.pts.length; i++) {
    cam.project(p.pts[i][0], p.pts[i][1], top, A)
    i ? g.lineTo(A[0], A[1]) : g.moveTo(A[0], A[1])
  }
  g.closePath()
  g.fill()
  for (const e of p.edges) {
    cam.project(e.p[0], e.p[1], p.z0, A)
    cam.project(e.q[0], e.q[1], p.z0, B)
    cam.project(e.q[0], e.q[1], top, C)
    cam.project(e.p[0], e.p[1], top, D)
    g.beginPath()
    g.moveTo(A[0], A[1])
    g.lineTo(B[0], B[1])
    g.lineTo(C[0], C[1])
    g.lineTo(D[0], D[1])
    g.closePath()
    g.fill()
  }
}
