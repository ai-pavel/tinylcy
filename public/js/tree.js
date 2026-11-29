// Trees, drawn like the ones on an illustrated map: one rounded, lobed crown
// with an ink outline, a shaded side and a lit side, on a short trunk.
// Conifers are a stack of pointed tiers. The same shapes are used to draw a
// tree and to work out what it hides.

// [body, shade, light] per tone
const BROADLEAF = [
  ['#4f8f45', '#35693a', '#7ab35a'],
  ['#5a9a48', '#3c7340', '#86bd5e'],
  ['#468640', '#2f6036', '#6fa852'],
  ['#639d44', '#427538', '#90c05a'],
  ['#4d8a52', '#346544', '#77ad66'],
]
const CONIFER = [
  ['#356b47', '#234d34', '#4f8a5c'],
  ['#2f6340', '#1f462e', '#487f54'],
]
const INK = '#1d3324'
const TRUNK = '#5b4636'

// Gives a tree its shape. `rand` is a 0..1 generator; called once per tree.
export function shapeTree(t, rand) {
  t.conifer = rand() < 0.14
  t.tone = (rand() * (t.conifer ? CONIFER.length : BROADLEAF.length)) | 0
  if (t.conifer) {
    t.h *= 1.1
    t.r *= 0.55
    return t
  }
  // The crown: a ring of lobes round a slightly higher middle, all near one
  // height, so that it reads as a single rounded mass.
  t.r *= 0.8
  const r = t.r, h = t.h * 0.85
  t.h = h
  const n = 5 + ((rand() * 2) | 0)
  const turn = rand() * Math.PI * 2
  t.clumps = []
  for (let i = 0; i < n; i++) {
    const a = turn + (i / n) * Math.PI * 2
    const d = r * (0.5 + rand() * 0.12)
    t.clumps.push([Math.cos(a) * d, Math.sin(a) * d, h * (0.56 + rand() * 0.05), r * (0.5 + rand() * 0.1)])
  }
  t.clumps.push([0, 0, h * 0.7, r * 0.66])
  return t
}

const P = [0, 0], Q = [0, 0]
const SPOTS = []

// The [body, shaded, sunlit] colours of a tree.
export const treeTones = (t) => (t.conifer ? CONIFER : BROADLEAF)[t.tone]

export function drawTree(ctx, cam, t) {
  const s = cam.scale
  const [body, dark, light] = treeTones(t)
  const size = t.r * s // crown radius on screen
  if (size < 3.2) {
    // in the middle distance: a dot with a dark rim and a lit cap
    cam.project(t.x, t.y, t.h * 0.62, P)
    const r = Math.max(1, size * (t.conifer ? 1.2 : 1))
    ctx.fillStyle = dark
    ctx.beginPath()
    ctx.arc(P[0], P[1] + r * 0.18, r, 0, Math.PI * 2)
    ctx.fill()
    ctx.fillStyle = body
    ctx.beginPath()
    ctx.arc(P[0] - r * 0.08, P[1] - r * 0.1, r * 0.82, 0, Math.PI * 2)
    ctx.fill()
    return
  }
  const line = Math.min(1.3, 0.5 + size * 0.05) // ink width
  // trunk
  cam.project(t.x, t.y, 0, P)
  cam.project(t.x, t.y, t.h * (t.conifer ? 0.22 : 0.5), Q)
  ctx.strokeStyle = TRUNK
  ctx.lineWidth = Math.max(1, size * 0.16)
  ctx.beginPath()
  ctx.moveTo(P[0], P[1])
  ctx.lineTo(Q[0], Q[1])
  ctx.stroke()

  if (t.conifer) {
    // three tiers, widest at the bottom; each lit on the left
    for (let i = 0; i < 3; i++) {
      const z0 = t.h * (0.16 + i * 0.25), z1 = t.h * (0.6 + i * 0.2)
      const w = t.r * (1 - i * 0.25) * s
      cam.project(t.x, t.y, z0, P)
      cam.project(t.x, t.y, z1, Q)
      ctx.beginPath()
      ctx.moveTo(P[0] - w, P[1])
      ctx.lineTo(Q[0], Q[1])
      ctx.lineTo(P[0] + w, P[1])
      ctx.closePath()
      ctx.fillStyle = dark
      ctx.fill()
      ctx.strokeStyle = INK
      ctx.lineWidth = line
      ctx.lineJoin = 'round'
      ctx.stroke()
      ctx.beginPath()
      ctx.moveTo(P[0] - w * 0.86, P[1] - 0.5)
      ctx.lineTo(Q[0], Q[1] + 1)
      ctx.lineTo(P[0] + w * 0.1, P[1] - 0.5)
      ctx.closePath()
      ctx.fillStyle = i === 2 ? light : body
      ctx.fill()
    }
    return
  }

  // where each lobe falls on screen
  const n = t.clumps.length
  for (let i = 0; i < n; i++) {
    const [ox, oy, z, r] = t.clumps[i]
    cam.project(t.x + ox, t.y + oy, z, P)
    const spot = SPOTS[i] || (SPOTS[i] = [0, 0, 0])
    spot[0] = P[0]
    spot[1] = P[1]
    spot[2] = Math.max(1, r * s)
  }
  const pass = (color, grow, dx, dy, k, from = 0) => {
    ctx.fillStyle = color
    ctx.beginPath()
    for (let i = from; i < n; i++) {
      const [x, y, R] = SPOTS[i]
      ctx.moveTo(x + dx * R + R * k + grow, y + dy * R)
      ctx.arc(x + dx * R, y + dy * R, R * k + grow, 0, Math.PI * 2)
    }
    ctx.fill()
  }
  pass(INK, line, 0, 0, 1) // the outline: everything a little larger, in ink
  pass(dark, 0, 0, 0, 1) // the shaded underside of every lobe
  pass(body, 0, -0.14, -0.17, 0.82) // the leaves, leaving a dark crescent lower right
  if (size > 6) pass(light, 0, -0.3, -0.34, 0.4, n - 3) // sun on the top lobes
}

// Fills the outline of the tree's crown: what it hides behind it.
export function treeSilhouette(g, cam, t) {
  const s = cam.scale
  if (t.conifer) {
    cam.project(t.x, t.y, t.h * 0.18, P)
    cam.project(t.x, t.y, t.h, Q)
    const w = t.r * s
    g.beginPath()
    g.moveTo(P[0] - w, P[1])
    g.lineTo(Q[0], Q[1])
    g.lineTo(P[0] + w, P[1])
    g.closePath()
    g.fill()
    return
  }
  g.beginPath()
  for (const [ox, oy, z, r] of t.clumps) {
    cam.project(t.x + ox, t.y + oy, z, P)
    const R = Math.max(0.8, r * s)
    g.moveTo(P[0] + R + 1, P[1])
    g.arc(P[0], P[1], R + 1, 0, Math.PI * 2)
  }
  g.fill()
}
