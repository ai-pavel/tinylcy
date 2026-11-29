// The static map on screen: a cache of painted tiles, filled in by a worker.
//
// A "level" is one set of tiles: one scale, viewing angle and lighting. While
// the camera pans, the tiles it needs are requested and drawn as they arrive.
// When the scale, angle or light changes a new level is started, and the old
// one stays on screen, stretched or turned to fit, until the new one covers
// the view.

import { createCore } from './tile-core.js'

export const TILE = 512 // CSS pixels
const RING = 1 // tiles kept ready beyond the edge of the view
const KEEP = 3 // tiles further out than this are thrown away

export class TileLayer {
  // bounds: [west, south, east, north] of the map in metres
  constructor({ mapUrl, data, map, bounds, useWorker = true, onFirstPaint }) {
    this.bounds = bounds
    this.onFirstPaint = onFirstPaint
    this.level = null
    this.prev = null
    this.gen = 0
    this.ready = false
    this.mode = null
    this.stats = { tiles: 0, paintMs: 0, wallMs: 0 } // of the last level to finish
    const fallback = () => this.#startLocal(data, map)
    if (useWorker && typeof Worker !== 'undefined' && typeof OffscreenCanvas !== 'undefined') {
      try {
        this.worker = new Worker(new URL('./tile-worker.js', import.meta.url), { type: 'module' })
        this.worker.onmessage = (e) => {
          const m = e.data
          if (m.type === 'ready') {
            this.mode = 'worker'
            this.ready = true
          } else if (m.type === 'failed') {
            console.warn('tile worker:', m.message)
            this.worker.terminate()
            this.worker = null
            fallback()
          } else if (m.type === 'tile') this.#receive(m)
        }
        this.worker.onerror = (e) => {
          if (this.ready) return console.error('tile worker', e.message)
          this.worker.terminate()
          this.worker = null
          fallback()
        }
        this.worker.postMessage({ type: 'init', mapUrl })
        return
      } catch (err) {
        console.warn('tile worker unavailable:', err.message)
      }
    }
    fallback()
  }

  // No worker: paint tiles on the page, one per turn of the event loop.
  async #startLocal(data, map) {
    this.queue = []
    this.core = await createCore(data, map)
    this.mode = 'page'
    this.ready = true
    const pump = () => {
      const m = this.queue.shift()
      if (m && this.#levelOf(m.gen)) {
        const t0 = performance.now()
        try {
          const r = this.core.render(m)
          this.#receive({ gen: m.gen, key: m.key, day: r.day, lights: r.lights, ms: performance.now() - t0 })
        } catch (err) {
          this.#receive({ gen: m.gen, key: m.key, day: null, lights: null, ms: 0, error: String(err) })
        }
      }
      setTimeout(pump, this.queue.length ? 0 : 30)
    }
    pump()
  }

  #levelOf(gen) {
    return this.level?.gen === gen ? this.level : this.prev?.gen === gen ? this.prev : null
  }

  #receive(m) {
    const level = this.#levelOf(m.gen)
    const tile = level?.tiles.get(m.key)
    if (!tile || tile.state !== 'pending') {
      m.day?.close?.()
      m.lights?.close?.()
      return
    }
    if (m.error) console.warn('tile', m.key, m.error)
    tile.state = 'ready'
    tile.day = m.day
    tile.lights = m.lights
    level.paintMs += m.ms
    level.painted++
  }

  #dispose(level) {
    if (!level) return
    for (const t of level.tiles.values()) {
      t.day?.close?.()
      t.lights?.close?.()
    }
    level.tiles.clear()
  }

  #newLevel(cam, sun, lights, dpr) {
    const s = cam.scale, c = Math.cos(cam.angle), n = Math.sin(cam.angle)
    // world metres → view space, as for a camera centred on the origin
    const ref = new DOMMatrix([s * c, -s * 0.5 * n, -s * n, -s * 0.5 * c, 0, 0])
    const [x0, y0, x1, y1] = this.bounds
    let u0 = Infinity, v0 = Infinity, u1 = -Infinity, v1 = -Infinity
    for (const [x, y] of [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]) {
      const p = ref.transformPoint({ x, y })
      u0 = Math.min(u0, p.x); u1 = Math.max(u1, p.x); v0 = Math.min(v0, p.y); v1 = Math.max(v1, p.y)
    }
    return {
      gen: ++this.gen,
      scale: cam.scale,
      angle: cam.angle,
      dpr,
      sun: { sx: sun.sx, sy: sun.sy, el: sun.el, strength: sun.strength },
      sunKey: sun.key,
      lights,
      ref,
      inverse: ref.inverse(),
      // tiles that hold any of the map at all
      box: [Math.floor(u0 / TILE), Math.floor((v0 - 120 * s) / TILE), Math.floor(u1 / TILE), Math.floor(v1 / TILE)],
      tiles: new Map(),
      started: performance.now(),
      paintMs: 0,
      painted: 0,
      complete: false,
    }
  }

  // The range of tiles of `level` under the screen: [i0, j0, i1, j1].
  #range(level, cam, pad) {
    const toView = level.ref.multiply(new DOMMatrix(cam.groundMatrix()).inverse())
    let u0 = Infinity, v0 = Infinity, u1 = -Infinity, v1 = -Infinity
    for (const [x, y] of [[0, 0], [cam.width, 0], [cam.width, cam.height], [0, cam.height]]) {
      const p = toView.transformPoint({ x, y })
      u0 = Math.min(u0, p.x); u1 = Math.max(u1, p.x); v0 = Math.min(v0, p.y); v1 = Math.max(v1, p.y)
    }
    const b = level.box
    return [
      Math.max(b[0], Math.floor(u0 / TILE) - pad),
      Math.max(b[1], Math.floor(v0 / TILE) - pad),
      Math.min(b[2], Math.floor(u1 / TILE) + pad),
      Math.min(b[3], Math.floor(v1 / TILE) + pad),
    ]
  }

  // Call once a frame. `gesture` is true while the view is being zoomed or turned.
  update(cam, sun, wantLights, dpr, gesture) {
    if (!this.ready) return
    let L = this.level
    const sameView = L && L.scale === cam.scale && L.angle === cam.angle
    const farOff = L && Math.abs(cam.scale / L.scale - 1) > 0.6
    if (!L || L.sunKey !== sun.key || L.dpr !== dpr || (wantLights && !L.lights) || (!sameView && (!gesture || farOff))) {
      // keep whichever of the two older levels has something to show
      if (L && (L.complete || !this.prev)) {
        this.#dispose(this.prev)
        this.prev = L
      } else this.#dispose(L)
      L = this.level = this.#newLevel(cam, sun, wantLights, dpr)
      // tiles asked for by levels that no longer exist need not be painted
      const keep = this.prev ? [this.prev.gen, L.gen] : [L.gen]
      if (this.worker) this.worker.postMessage({ type: 'drop', keep })
      else if (this.queue) this.queue = this.queue.filter((m) => keep.includes(m.gen))
    }
    if (gesture && !(L.scale === cam.scale && L.angle === cam.angle)) return // nothing new until the view settles

    const view = this.#range(L, cam, 0)
    let [i0, j0, i1, j1] = this.#range(L, cam, RING)
    if ((i1 - i0 + 1) * (j1 - j0 + 1) > 90) [i0, j0, i1, j1] = view
    const ci = (view[0] + view[2]) / 2, cj = (view[1] + view[3]) / 2
    const missing = []
    for (let i = i0; i <= i1; i++) {
      for (let j = j0; j <= j1; j++) {
        const key = `${i},${j}`
        if (!L.tiles.has(key)) {
          L.tiles.set(key, { i, j, state: 'pending', day: null, lights: null })
          missing.push({ key, i, j, d: Math.hypot(i - ci, j - cj) })
        }
      }
    }
    missing.sort((a, b) => a.d - b.d)
    for (const m of missing) {
      const msg = { type: 'tile', gen: L.gen, key: m.key, i: m.i, j: m.j, size: TILE, dpr: L.dpr, scale: L.scale, angle: L.angle, sun: L.sun, lights: L.lights }
      if (this.worker) this.worker.postMessage(msg)
      else this.queue.push(msg)
    }
    // forget tiles left far behind
    for (const [key, t] of L.tiles) {
      if (t.i < i0 - KEEP || t.i > i1 + KEEP || t.j < j0 - KEEP || t.j > j1 + KEEP) {
        if (t.state === 'ready') {
          t.day?.close?.()
          t.lights?.close?.()
          L.tiles.delete(key)
        }
      }
    }
    // the view is covered: the older level can go
    let covered = true
    for (let i = view[0]; i <= view[2] && covered; i++) for (let j = view[1]; j <= view[3]; j++) if (L.tiles.get(`${i},${j}`)?.state !== 'ready') { covered = false; break }
    if (covered) {
      if (!L.complete) {
        L.complete = true
        this.stats = { tiles: L.painted, paintMs: L.paintMs, wallMs: performance.now() - L.started }
        if (this.onFirstPaint) {
          this.onFirstPaint()
          this.onFirstPaint = null
        }
      }
      // the older level goes once the view has caught up with the newer one
      if (this.prev && !(this.prev.angle === this.shownAngle && L.angle !== this.shownAngle)) {
        this.#dispose(this.prev)
        this.prev = null
      }
    }
  }

  // Draws the day picture or the night lights. The context must be scaled to CSS pixels.
  draw(ctx, cam, kind) {
    this.shownAngle = cam.angle
    const M = new DOMMatrix(cam.groundMatrix())
    // the newer level goes underneath: it fills in round the older picture, which is dropped once covered
    const levels = [this.level, this.prev].filter(Boolean)
    // a level painted for another viewing angle is never shown turned to fit
    const exact = levels.some((L) => L.angle === cam.angle)
    for (const L of levels) {
      if (exact && L.angle !== cam.angle) continue
      const T = M.multiply(L.inverse)
      let { a, b, c, d, e, f } = T
      if (Math.abs(a - 1) < 1e-9 && Math.abs(d - 1) < 1e-9 && Math.abs(b) < 1e-9 && Math.abs(c) < 1e-9) {
        // a plain shift: land on whole device pixels so tiles meet without seams
        a = d = 1
        b = c = 0
        e = Math.round(e * L.dpr) / L.dpr
        f = Math.round(f * L.dpr) / L.dpr
      }
      const [i0, j0, i1, j1] = this.#range(L, cam, 0)
      ctx.save()
      ctx.transform(a, b, c, d, e, f)
      for (const t of L.tiles.values()) {
        if (t.i < i0 || t.i > i1 || t.j < j0 || t.j > j1) continue
        const image = t[kind]
        if (image) ctx.drawImage(image, t.i * TILE, t.j * TILE, TILE, TILE)
      }
      ctx.restore()
    }
  }
}
