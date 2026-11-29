// Paints map tiles off the main thread, so the page keeps animating while the
// map is redrawn. One tile per turn of the event loop, so that "drop" messages
// for tiles nobody wants any more are heard in between.

import { createCore } from './tile-core.js'

let core = null
let busy = false
const queue = []

self.onmessage = async (e) => {
  const m = e.data
  if (m.type === 'init') {
    try {
      const res = await fetch(m.mapUrl)
      if (!res.ok) throw new Error(`map: HTTP ${res.status}`)
      core = await createCore(await res.json())
      postMessage({ type: 'ready' })
      pump()
    } catch (err) {
      postMessage({ type: 'failed', message: String(err) })
    }
  } else if (m.type === 'tile') {
    queue.push(m)
    pump()
  } else if (m.type === 'drop') {
    for (let i = queue.length - 1; i >= 0; i--) if (!m.keep.includes(queue[i].gen)) queue.splice(i, 1)
  }
}

function pump() {
  if (busy || !core || !queue.length) return
  busy = true
  setTimeout(() => {
    const m = queue.shift()
    if (m) {
      try {
        const t0 = performance.now()
        const r = core.render(m)
        const day = r.day.transferToImageBitmap()
        const lights = r.lights ? r.lights.transferToImageBitmap() : null
        postMessage({ type: 'tile', gen: m.gen, key: m.key, day, lights, ms: performance.now() - t0 }, lights ? [day, lights] : [day])
      } catch (err) {
        postMessage({ type: 'tile', gen: m.gen, key: m.key, day: null, lights: null, ms: 0, error: String(err) })
      }
    }
    busy = false
    pump()
  }, 0)
}
