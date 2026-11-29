// Ground detail textures. The source images (public/textures/*.jpg, made by
// scripts/gen-textures.mjs) are turned into seamless, brightness-neutral
// detail maps: they are blended over the map's own colours, so they add
// surface variation without changing the palette.

const SIZE = 512
// name → [tile size in metres, contrast target (std-dev in 0..255 levels)]
const SPEC = {
  meadow: [150, 30],
  grass: [42, 20],
  concrete: [60, 22],
  asphalt: [40, 20],
  water: [140, 24],
}

const canvas = (n) => {
  const c = document.createElement('canvas')
  c.width = c.height = n
  return c
}

function load(src) {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('texture ' + src))
    img.src = src
  })
}

// Removes large-scale brightness and colour drift (vignettes, gradients) and
// centres every channel on mid-grey, leaving only local detail.
function detailMap(img, target) {
  const c = canvas(SIZE)
  const g = c.getContext('2d', { willReadFrequently: true })
  g.drawImage(img, 0, 0, SIZE, SIZE)
  const small = canvas(20)
  small.getContext('2d').drawImage(c, 0, 0, 20, 20)
  const blur = canvas(SIZE)
  const bg = blur.getContext('2d', { willReadFrequently: true })
  bg.imageSmoothingQuality = 'high'
  bg.drawImage(small, 0, 0, SIZE, SIZE)
  const a = g.getImageData(0, 0, SIZE, SIZE)
  const b = bg.getImageData(0, 0, SIZE, SIZE).data
  const d = a.data
  let sum = 0
  for (let i = 0; i < d.length; i += 4) {
    const l = (d[i] - b[i]) * 0.3 + (d[i + 1] - b[i + 1]) * 0.59 + (d[i + 2] - b[i + 2]) * 0.11
    sum += l * l
  }
  const std = Math.sqrt(sum / (d.length / 4)) || 1
  const gain = Math.min(3.5, target / std)
  for (let i = 0; i < d.length; i += 4) {
    d[i] = 128 + (d[i] - b[i]) * gain
    d[i + 1] = 128 + (d[i + 1] - b[i + 1]) * gain
    d[i + 2] = 128 + (d[i + 2] - b[i + 2]) * gain
  }
  g.putImageData(a, 0, 0)
  return c
}

// Makes an image tile: one axis at a time, the image is laid over a copy of
// itself shifted by half, with its own edges faded out.
function seamless(src) {
  let cur = src
  for (const axis of ['x', 'y']) {
    const out = canvas(SIZE)
    const g = out.getContext('2d')
    const h = SIZE / 2
    if (axis === 'x') {
      g.drawImage(cur, h, 0)
      g.drawImage(cur, h - SIZE, 0)
    } else {
      g.drawImage(cur, 0, h)
      g.drawImage(cur, 0, h - SIZE)
    }
    const top = canvas(SIZE)
    const t = top.getContext('2d')
    t.drawImage(cur, 0, 0)
    const fade = axis === 'x' ? t.createLinearGradient(0, 0, SIZE, 0) : t.createLinearGradient(0, 0, 0, SIZE)
    fade.addColorStop(0, 'rgba(0,0,0,0)')
    fade.addColorStop(0.3, 'rgba(0,0,0,1)')
    fade.addColorStop(0.7, 'rgba(0,0,0,1)')
    fade.addColorStop(1, 'rgba(0,0,0,0)')
    t.globalCompositeOperation = 'destination-in'
    t.fillStyle = fade
    t.fillRect(0, 0, SIZE, SIZE)
    g.drawImage(top, 0, 0)
    cur = out
  }
  return cur
}

// Canvas patterns are not mip-mapped, so smaller copies are prepared by hand.
function mips(src) {
  const levels = [src]
  for (let n = SIZE / 2; n >= 32; n /= 2) {
    const c = canvas(n)
    const g = c.getContext('2d')
    g.imageSmoothingQuality = 'high'
    g.drawImage(levels.at(-1), 0, 0, n, n)
    levels.push(c)
  }
  return levels
}

export async function loadTextures() {
  const out = {}
  await Promise.all(
    Object.entries(SPEC).map(async ([name, [tile, target]]) => {
      try {
        const img = await load(`/textures/${name}.jpg`)
        out[name] = { tile, levels: mips(seamless(detailMap(img, target))) }
      } catch (err) {
        console.warn(err.message) // the map simply stays untextured
      }
    }),
  )
  return out
}

// A fill/stroke style for drawing `tex` in a context whose units are metres.
// `pxPerMetre` is the device-pixel scale. Returns null when a tile would be so
// small on screen that it would only add noise; `alpha` fades it in.
export function texturePattern(ctx, tex, pxPerMetre) {
  if (!tex) return null
  const span = tex.tile * pxPerMetre // device pixels per tile
  if (span < 22) return null
  let level = 0
  while (level < tex.levels.length - 1 && tex.levels[level].width / 2 >= span * 0.8) level++
  const img = tex.levels[level]
  const pattern = ctx.createPattern(img, 'repeat')
  const k = tex.tile / img.width
  pattern.setTransform(new DOMMatrix([k, 0, 0, k, 0, 0]))
  return { pattern, alpha: Math.min(1, (span - 22) / 50) }
}
