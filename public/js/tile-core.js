// Paints one tile of the static map. Used inside the tile worker, and on the
// page itself where workers with canvases are not available.
//
// Tiles live in "view space": the screen coordinates the map would have for a
// camera of the tile's scale and angle centred on the world origin. Tile
// (i, j) covers size × size pixels from (i·size, j·size).

import { Camera } from './camera.js'
import { MapLayer, USES_TEXTURES } from './map-layer.js'
import { loadTextures } from './textures.js'
import { makeCanvas } from './canvas-util.js'

export async function createCore(data, existingMap) {
  const map = existingMap || new MapLayer(data)
  map.textures = {}
  if (USES_TEXTURES) {
    try {
      map.textures = await loadTextures()
    } catch {
      // the map simply stays untextured
    }
  }
  const ref = new Camera()
  return {
    // spec: { scale, angle, sun, lights, i, j, size, dpr }
    render(spec) {
      Object.assign(ref, { cx: 0, cy: 0, width: 0, height: 0, scale: spec.scale, angle: spec.angle })
      const [cx, cy] = ref.unproject((spec.i + 0.5) * spec.size, (spec.j + 0.5) * spec.size)
      const cam = new Camera()
      Object.assign(cam, { cx, cy, scale: spec.scale, angle: spec.angle, width: spec.size, height: spec.size })
      const px = Math.round(spec.size * spec.dpr)
      const day = makeCanvas(px, px)
      map.render(day.getContext('2d'), cam, spec.dpr, spec.sun)
      let lights = null
      if (spec.lights) {
        lights = makeCanvas(px, px)
        map.renderLights(lights.getContext('2d'), cam, spec.dpr)
      }
      return { day, lights }
    },
  }
}
