// Trees: a trunk with a crown built from a few overlapping clumps of foliage
// (broadleaf) or stacked tiers (conifer). The same shapes are used to draw a
// tree and to work out what it hides.

// [body, shaded underside, sunlit top] per tone
const BROADLEAF = [
  ['#4f7f3a', '#345a2a', '#7fa650'],
  ['#5a8a3f', '#3b632d', '#8bb158'],
  ['#487838', '#2f5527', '#739b4b'],
  ['#668f45', '#446a31', '#97b862'],
  ['#557f48', '#375a30', '#84a862'],
]
const CONIFER = [
  ['#2f5f3c', '#1f4329', '#4b7c52'],
  ['#356546', '#234a30', '#52845c'],
]
const TRUNK = '#5b4636'

// Gives a tree its shape. `rand` is a 0..1 generator; called once per tree.
export function shapeTree(t, rand) {
  t.conifer = rand() < 0.14
  t.tone = (rand() * (t.conifer ? CONIFER.length : BROADLEAF.length)) | 0
  if (t.conifer) {
    t.h *= 1.15
    t.r *= 0.62
    return t
  }
  // clumps: [east, north, height, radius], low and wide first, the top last
  const r = t.r, h = t.h
  const a = rand() * Math.PI * 2
  t.clumps = [
    [Math.cos(a) * r * 0.5, Math.sin(a) * r * 0.5, h * 0.5, r * 0.72],
    [Math.cos(a + 2.3) * r * 0.5, Math.sin(a + 2.3) * r * 0.5, h * 0.54, r * 0.68],
    [Math.cos(a + 4.3) * r * 0.42, Math.sin(a + 4.3) * r * 0.42, h * 0.58, r * 0.7],
    [0, 0, h * 0.7, r * 0.8],
    [Math.cos(a + 1) * r * 0.2, Math.sin(a + 1) * r * 0.2, h * 0.88, r * 0.52],
  ]
  return t
}

const P = [0, 0], Q = [0, 0]

// The [body, shaded, sunlit] colours of a tree.
export const treeTones = (t) => (t.conifer ? CONIFER : BROADLEAF)[t.tone]

export function drawTree(ctx, cam, t) {
  const s = cam.scale
  const fine = t.r * s > 5
  if (t.r * s < 3.6) {
    // in the middle distance a crown is two discs: shade below, foliage above
    const [body, dark] = treeTones(t)
    cam.project(t.x, t.y, t.h * 0.62, P)
    const r = Math.max(1, t.r * s * (t.conifer ? 0.8 : 1))
    ctx.fillStyle = dark
    ctx.beginPath()
    ctx.arc(P[0], P[1] + r * 0.2, r, 0, Math.PI * 2)
    ctx.fill()
    ctx.fillStyle = body
    ctx.beginPath()
    ctx.arc(P[0], P[1] - r * 0.1, r * 0.85, 0, Math.PI * 2)
    ctx.fill()
    return
  }
  // trunk
  if (t.r * s > 2.5) {
    cam.project(t.x, t.y, 0, P)
    cam.project(t.x, t.y, t.h * (t.conifer ? 0.25 : 0.5), Q)
    ctx.strokeStyle = TRUNK
    ctx.lineWidth = Math.max(1, t.r * s * 0.16)
    ctx.beginPath()
    ctx.moveTo(P[0], P[1])
    ctx.lineTo(Q[0], Q[1])
    ctx.stroke()
  }
  if (t.conifer) {
    const [body, dark, light] = CONIFER[t.tone]
    // three tiers, widest at the bottom
    for (let i = 0; i < 3; i++) {
      const z0 = t.h * (0.18 + i * 0.24), z1 = t.h * (0.62 + i * 0.19)
      const w = t.r * (1 - i * 0.26) * s
      cam.project(t.x, t.y, z0, P)
      cam.project(t.x, t.y, z1, Q)
      ctx.beginPath()
      ctx.moveTo(P[0] - w, P[1])
      ctx.lineTo(Q[0], Q[1])
      ctx.lineTo(P[0] + w, P[1])
      ctx.closePath()
      ctx.fillStyle = body
      ctx.fill()
      // lit left half, shaded right edge
      ctx.beginPath()
      ctx.moveTo(P[0] - w, P[1])
      ctx.lineTo(Q[0], Q[1])
      ctx.lineTo(P[0] - w * 0.15, P[1])
      ctx.closePath()
      ctx.fillStyle = light
      ctx.fill()
      if (fine) {
        ctx.beginPath()
        ctx.moveTo(P[0] + w, P[1])
        ctx.lineTo(Q[0], Q[1])
        ctx.lineTo(P[0] + w * 0.45, P[1])
        ctx.closePath()
        ctx.fillStyle = dark
        ctx.fill()
      }
    }
    return
  }
  const [body, dark, light] = BROADLEAF[t.tone]
  const last = t.clumps.length - 1
  for (let i = 0; i <= last; i++) {
    const [ox, oy, z, r] = t.clumps[i]
    cam.project(t.x + ox, t.y + oy, z, P)
    const R = Math.max(0.8, r * s)
    // shaded underside, body, then a sunlit patch towards the upper left
    ctx.fillStyle = dark
    ctx.beginPath()
    ctx.arc(P[0], P[1] + R * 0.12, R, 0, Math.PI * 2)
    ctx.fill()
    ctx.fillStyle = i >= last - 1 ? light : body
    ctx.beginPath()
    ctx.arc(P[0] - R * 0.08, P[1] - R * 0.1, R * 0.9, 0, Math.PI * 2)
    ctx.fill()
    if (fine && i >= last - 1) {
      ctx.fillStyle = 'rgba(226,240,170,0.35)'
      ctx.beginPath()
      ctx.arc(P[0] - R * 0.3, P[1] - R * 0.32, R * 0.42, 0, Math.PI * 2)
      ctx.fill()
    }
  }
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
    g.moveTo(P[0] + R, P[1] + R * 0.06)
    g.arc(P[0], P[1] + R * 0.06, R * 1.03, 0, Math.PI * 2)
  }
  g.fill()
}
