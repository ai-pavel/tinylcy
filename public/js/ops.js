// Works out which runways are in use from what aircraft are doing: aircraft
// low and descending on the extended centreline are landing, climbing ones
// are departing. Votes decay over ten minutes.

const WINDOW = 600 // seconds

export class RunwayOps {
  constructor(runways) {
    this.runways = runways
    this.votes = [] // { t, use: 'arr'|'dep', name }
  }

  observe(fleet, now) {
    for (const p of fleet.planes.values()) {
      if (p.ground || now - p.seen > 5) continue
      const a = p.info
      const alt = a.alt ?? 99999
      if (alt > 3000 || a.track == null) continue
      const vr = a.vrate ?? 0
      const use = vr < -300 ? 'arr' : vr > 300 ? 'dep' : null
      if (!use) continue
      const eastbound = Math.abs(((a.track - 90 + 540) % 360) - 180) < 25
      const westbound = Math.abs(((a.track - 270 + 540) % 360) - 180) < 25
      if (!eastbound && !westbound) continue
      let best = null
      let bestD = 400
      for (const r of this.runways) {
        // distance from the extended centreline
        const dx = p.x - r.a[0]
        const dy = p.y - r.a[1]
        const off = Math.abs(dx * -r.uy + dy * r.ux)
        const along = dx * r.ux + dy * r.uy
        if (along < -15000 || along > r.len + 15000) continue
        if (off < bestD) {
          bestD = off
          best = r
        }
      }
      if (!best) continue
      const name = eastbound ? best.west : best.east
      const key = p.hex + use
      if (this.votes.some((v) => v.key === key && now - v.t < 120)) continue
      this.votes.push({ t: now, use, name, key })
    }
    this.votes = this.votes.filter((v) => now - v.t < WINDOW)
  }

  summary() {
    const pick = (use) => {
      const c = {}
      for (const v of this.votes) if (v.use === use) c[v.name] = (c[v.name] || 0) + 1
      return Object.entries(c).sort((a, b) => b[1] - a[1])[0]?.[0] || null
    }
    const arr = pick('arr')
    const dep = pick('dep')
    const any = arr || dep
    const direction = any ? (any.startsWith('27') ? 'Westerly' : 'Easterly') : null
    return { arr, dep, direction }
  }
}
