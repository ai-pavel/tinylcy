// Sun position, day/night factor and weather effects driven by the METAR.

import { ORIGIN } from './camera.js'

export const sunElevation = (date) => sunPosition(date).elevation

// Solar elevation and azimuth in degrees (NOAA approximation, good to ~0.5°).
// Azimuth is measured clockwise from north.
export function sunPosition(date, lat = ORIGIN.lat, lon = ORIGIN.lon) {
  const rad = Math.PI / 180
  const jd = date.getTime() / 86400000 + 2440587.5
  const n = jd - 2451545.0
  const L = (280.46 + 0.9856474 * n) % 360
  const g = ((357.528 + 0.9856003 * n) % 360) * rad
  const lambda = (L + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * rad
  const eps = (23.439 - 0.0000004 * n) * rad
  const dec = Math.asin(Math.sin(eps) * Math.sin(lambda))
  const ra = Math.atan2(Math.cos(eps) * Math.sin(lambda), Math.cos(lambda))
  const gmst = (18.697374558 + 24.06570982441908 * n) % 24
  const lst = (gmst * 15 + lon) * rad
  const ha = lst - ra
  const el = Math.asin(Math.sin(lat * rad) * Math.sin(dec) + Math.cos(lat * rad) * Math.cos(dec) * Math.cos(ha))
  const az = Math.atan2(Math.sin(ha), Math.cos(ha) * Math.sin(lat * rad) - Math.tan(dec) * Math.cos(lat * rad)) + Math.PI
  return { elevation: el / rad, azimuth: ((az / rad) % 360 + 360) % 360 }
}

// 0 = full day, 1 = full night; civil twilight blends between them.
export function nightFactor(elevation) {
  const t = (4 - elevation) / 10 // +4° → 0, -6° → 1
  const c = Math.min(1, Math.max(0, t))
  return c * c * (3 - 2 * c)
}

// Tint applied over the day-coloured map.
export function skyTint(night, elevation) {
  if (night <= 0) return null
  // warm dusk near the horizon, deep blue at night
  const dusk = Math.max(0, 1 - Math.abs(elevation + 1) / 5)
  const r = Math.round(30 + 90 * dusk)
  const g = Math.round(40 + 30 * dusk)
  const b = Math.round(90 - 10 * dusk)
  return { color: `rgb(${r},${g},${b})`, alpha: 0.72 * night }
}

export class WeatherFx {
  constructor() {
    this.metar = null
    this.drops = []
    this.clouds = []
    for (let i = 0; i < 10; i++) this.clouds.push({ x: Math.random(), y: Math.random(), r: 0.12 + Math.random() * 0.18 })
  }

  set(metar) {
    this.metar = metar
  }

  get kind() {
    const wx = this.metar?.wx || ''
    if (/SN|SG|PL/.test(wx)) return 'snow'
    if (/RA|DZ|SH/.test(wx)) return 'rain'
    if (/FG|BR|HZ/.test(wx)) return 'mist'
    return null
  }

  get cloudCover() {
    const order = { FEW: 0.2, SCT: 0.4, BKN: 0.7, OVC: 1 }
    let best = 0
    for (const c of this.metar?.clouds || []) best = Math.max(best, order[c.cover] || 0)
    return best
  }

  // Cloud shadows drifting over the ground.
  drawShadows(ctx, w, h, dt, night) {
    if (!this.metar) return
    // wdir is a number or 'VRB' (variable); fall back to the prevailing south-westerly
    const wdir = Number.isFinite(Number(this.metar.wdir)) ? Number(this.metar.wdir) : 240
    const windDir = (wdir * Math.PI) / 180
    const windSpd = Number(this.metar.wspd) || 4
    // wind blows FROM wdir: movement is opposite direction; screen approx
    const mx = -Math.sin(windDir)
    const my = Math.cos(windDir) * 0.5

    // cloud shadows drifting across the ground (daytime only)
    const cover = this.cloudCover
    if (cover > 0 && night < 0.8) {
      const speed = 0.002 + windSpd * 0.0004
      for (const c of this.clouds) {
        c.x = (c.x + mx * speed * dt + 1.4) % 1.4
        c.y = (c.y + my * speed * dt + 1.4) % 1.4
        const cx = (c.x - 0.2) * w
        const cy = (c.y - 0.2) * h
        const r = c.r * Math.max(w, h)
        const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r)
        g.addColorStop(0, `rgba(20,30,50,${0.13 * cover * (1 - night)})`)
        g.addColorStop(1, 'rgba(20,30,50,0)')
        ctx.fillStyle = g
        ctx.fillRect(cx - r, cy - r, r * 2, r * 2)
      }
    }

  }

  // Rain, snow or mist, in front of the whole scene. Drawn after the night
  // tint: under it the drops would be darkened to nothing.
  drawPrecipitation(ctx, w, h, dt, night) {
    if (!this.metar) return
    const wdir = Number.isFinite(Number(this.metar.wdir)) ? Number(this.metar.wdir) : 240
    const mx = -Math.sin((wdir * Math.PI) / 180)
    const windSpd = Number(this.metar.wspd) || 4
    const kind = this.kind
    if (kind === 'mist') {
      ctx.fillStyle = `rgba(220,225,232,${night > 0.5 ? 0.12 : 0.25})`
      ctx.fillRect(0, 0, w, h)
      return
    }
    if (!kind) return
    const heavy = /\+/.test(this.metar.wx)
    const target = Math.round(((w * h) / 9000) * (heavy ? 2.5 : 1))
    while (this.drops.length < target) this.drops.push({ x: Math.random() * w, y: Math.random() * h, v: 0.7 + Math.random() * 0.6 })
    this.drops.length = target
    const snow = kind === 'snow'
    ctx.strokeStyle = night > 0.5 ? 'rgba(200,214,245,0.42)' : 'rgba(235,240,250,0.4)'
    ctx.fillStyle = 'rgba(255,255,255,0.85)'
    ctx.lineWidth = 1
    ctx.beginPath()
    const fall = (snow ? 60 : 700) * dt
    const drift = mx * windSpd * (snow ? 4 : 6) * dt
    for (const d of this.drops) {
      d.y += fall * d.v
      d.x += drift * d.v
      if (d.y > h) {
        d.y -= h + 10
        d.x = Math.random() * w
      }
      if (d.x > w) d.x -= w
      if (d.x < 0) d.x += w
      if (snow) {
        ctx.moveTo(d.x + 1.5, d.y)
        ctx.arc(d.x, d.y, 1.5, 0, Math.PI * 2)
      } else {
        ctx.moveTo(d.x, d.y)
        ctx.lineTo(d.x - drift * 0.6 - 3, d.y - 14 * d.v)
      }
    }
    snow ? ctx.fill() : ctx.stroke()
  }
}
