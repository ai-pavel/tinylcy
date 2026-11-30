import { Camera } from './camera.js'
import { MapLayer } from './map-layer.js'
import { Fleet } from './aircraft.js'
import { AIRLINES, liveryOf } from './airlines.js'
import { RunwayOps } from './ops.js'
import { WeatherFx, nightFactor, skyTint, sunPosition } from './sky.js'
import { TileLayer } from './tiles.js'
import { AIRPORT } from './airport.js'
import { Occlusion } from './occlusion.js'
import { GroundTraffic } from './vehicles.js'
import { RailTraffic } from './trains.js'

const $ = (id) => document.getElementById(id)
const canvas = $('map')
const ctx = canvas.getContext('2d')
const cam = new Camera()
const fleet = new Fleet()
const weatherFx = new WeatherFx()

let map = null
let tiles = null // the painted map: tiles made by a worker
let occlusion = null
let traffic = null
let rail = null
let ops = null
let dpr = 1
let stations = []
let trains = []
let selectedStation = null
let follow = false
let timeMode = 'live' // live | day | night
let lastDataAt = 0
// ?clean=1 shows the bare map only (no panels, aircraft, labels, cloud or weather): used to render tiles
const clean = new URLSearchParams(location.search).has('clean')
if (clean) document.body.classList.add('clean')
let wanted = (new URLSearchParams(location.search).get('flight') || '').toUpperCase() || null

let sun = { sx: -0.57, sy: -0.82, el: 0.66, strength: 1, key: '' }
let lastZoomAt = 0
let pendingAngle = null // a turn that has been asked for and is being painted in the background

const nowSec = () => Date.now() / 1000
const clamp = (v, a, b) => Math.min(b, Math.max(a, v))

// ---- setup -----------------------------------------------------------------

function resize() {
  dpr = Math.min(window.devicePixelRatio || 1, 2)
  cam.width = window.innerWidth
  cam.height = window.innerHeight
  canvas.width = Math.round(cam.width * dpr)
  canvas.height = Math.round(cam.height * dpr)
  cam.scale = Math.max(cam.scale, minScale())
}

function fitView() {
  cam.cx = 0
  cam.cy = 0
  // roughly fit the runway and its surroundings (≈ 2.4 km) across the screen
  cam.scale = clamp(cam.width / 2400, 0.2, 1.2)
  // optional deep-link: ?zoom=1.2&x=-1500&y=200&rot=25&time=day
  const q = new URLSearchParams(location.search)
  if (q.has('zoom')) cam.scale = clamp(Number(q.get('zoom')) || cam.scale, minScale(), 6)
  if (q.has('x')) cam.cx = Number(q.get('x')) || 0
  if (q.has('y')) cam.cy = Number(q.get('y')) || 0
  if (q.has('rot')) cam.angle = ((Number(q.get('rot')) || 0) * Math.PI) / 180
  if (['day', 'night', 'live'].includes(q.get('time'))) {
    timeMode = q.get('time')
    $('time-mode').textContent = { live: '◐', day: '☀', night: '☾' }[timeMode]
  }
}

async function boot() {
  resize()
  fitView()
  const mapUrl = `/data/${AIRPORT.mapFile}`
  const data = await fetch(mapUrl).then((r) => r.json())
  map = new MapLayer(data)
  Object.assign(WORLD, map.rim)
  const loaded = () => {
    $('loading')?.classList.add('done')
    setTimeout(() => $('loading')?.remove(), 500)
  }
  // ?worker=0 paints the map on the page itself, as browsers without worker canvases do
  tiles = new TileLayer({ mapUrl, data, map, bounds: map.bounds, useWorker: new URLSearchParams(location.search).get('worker') !== '0', onFirstPaint: loaded })
  setTimeout(loaded, 8000) // never leave the loading screen up for good
  ops = new RunwayOps(map.runways)
  fleet.stands = map.stands
  occlusion = new Occlusion(map)
  fleet.occlusion = occlusion
  traffic = new GroundTraffic(map)
  stations = buildStations(map.stations)
  rail = new RailTraffic(map, stations, AIRPORT.railLine)

  pollAircraft()
  pollTrains()
  pollArrivals()
  pollWeather()
  requestAnimationFrame(frame)
}

function buildStations(nodes) {
  const keys = AIRPORT.stations.map((s) => [new RegExp('^' + s.match + '$', 'i'), s.key, s.name])
  const acc = new Map()
  for (const n of nodes) {
    if (!n.name) continue
    const k = keys.find(([re]) => re.test(n.name))
    if (!k) continue
    const e = acc.get(k[1]) || { key: k[1], name: k[2], x: 0, y: 0, n: 0 }
    e.x += n.at[0]
    e.y += n.at[1]
    e.n++
    acc.set(k[1], e)
  }
  return [...acc.values()].map((e) => ({ key: e.key, name: e.name, x: e.x / e.n, y: e.y / e.n }))
}

// ---- data polling ------------------------------------------------------------

async function pollAircraft() {
  try {
    const res = await fetch('/api/aircraft', { cache: 'no-store' })
    if (!res.ok) throw new Error(res.status)
    const data = await res.json()
    // the server says how old its data is; positions are dated accordingly
    fleet.update(data, nowSec() - (Number(res.headers.get('x-data-age')) || 0))
    if (wanted) {
      // deep link: ?flight=BAW117 (callsign, registration or hex) selects and follows it
      const p = [...fleet.planes.values()].find((p) => [p.info.flight, p.info.reg, p.hex].some((v) => v && v.toUpperCase() === wanted))
      if (p) {
        select(p)
        follow = true
        wanted = null
      }
    }
    collect(fleet)
    lastDataAt = nowSec()
  } catch (err) {
    console.warn('aircraft', err)
  }
  // movement between updates is worked out on the page, so this need not be frequent
  setTimeout(pollAircraft, document.hidden ? 30000 : 5000)
}

async function pollTrains() {
  try {
    const data = await fetch('/api/trains').then((r) => r.json())
    trains = data.arrivals || []
    rail?.update(trains)
    renderTrains()
  } catch (err) {
    console.warn('trains', err)
  }
  setTimeout(pollTrains, 30000)
}

let arrivals = []
let departures = []
async function pollArrivals() {
  try {
    const data = await fetch('/api/arrivals').then((r) => r.json())
    if (data.arrivals) {
      arrivals = data.arrivals
      departures = data.departures || []
      renderArrivals(data.pending)
      renderDepartures()
    }
  } catch (err) {
    console.warn('arrivals', err)
  }
  setTimeout(pollArrivals, document.hidden ? 60000 : 15000)
}

function renderDepartures() {
  const rows = departures.slice(0, 5).map((a) => {
    const lv = liveryOf(a.flight, a.hex)
    const onMap = fleet.planes.has(a.hex)
    const to = a.destination ? `${escapeHtml(a.destination.city || a.destination.code)} (${escapeHtml(a.destination.code)})` : 'Destination unknown'
    const moving = a.status === 'Taxiing' || a.status === 'Taking off' || a.status === 'Airborne'
    return `<div class="arrival${onMap ? '' : ' far'}${fleet.selected?.hex === a.hex ? ' selected' : ''}" data-hex="${escapeHtml(a.hex)}" title="${onMap ? 'Show on the map' : 'Already off the map'}"><span class="chip-tail" style="background:linear-gradient(135deg, ${lv.tail} 60%, ${lv.stripe || lv.accent || lv.tail} 60%)"></span><span class="flight">${escapeHtml(a.flight)}</span><span class="eta${moving ? ' now' : ''}">${escapeHtml(a.status)}</span><span class="from">${to}${a.type ? ' · ' + escapeHtml(a.type) : ''}</span></div>`
  })
  $('departure-list').innerHTML = rows.join('') || '<div class="train-row muted" style="margin-top:8px">No flights getting ready to leave</div>'
  $('departures-updated').textContent = departures.length ? 'live' : ''
}

function renderArrivals(pending) {
  const rows = arrivals.slice(0, 6).map((a) => {
    const lv = liveryOf(a.flight, a.hex)
    const onMap = fleet.planes.has(a.hex)
    const from = a.origin ? `${escapeHtml(a.origin.city || a.origin.code)} (${escapeHtml(a.origin.code)})` : 'Origin unknown'
    const eta = a.eta <= 1 ? 'landing' : `${a.eta} min`
    return `<div class="arrival${onMap ? '' : ' far'}${fleet.selected?.hex === a.hex ? ' selected' : ''}" data-hex="${escapeHtml(a.hex)}" title="${onMap ? 'Show on the map' : `${a.nm} nm out, not on the map yet`}"><span class="chip-tail" style="background:linear-gradient(135deg, ${lv.tail} 60%, ${lv.stripe || lv.accent || lv.tail} 60%)"></span><span class="flight">${escapeHtml(a.flight)}</span><span class="eta${a.eta <= 3 ? ' now' : ''}">${eta}</span><span class="from">${from}${a.type ? ' · ' + escapeHtml(a.type) : ''}</span></div>`
  })
  $('arrival-list').innerHTML = rows.join('') || `<div class="train-row muted" style="margin-top:8px">${pending ? 'Looking up inbound flights…' : 'No inbound flights in range'}</div>`
  $('arrivals-updated').textContent = arrivals.length ? 'estimated' : ''
}

async function pollWeather() {
  try {
    const m = await fetch('/api/weather').then((r) => r.json())
    if (m.raw) {
      weatherFx.set(m)
      renderWeather(m)
    }
  } catch (err) {
    console.warn('weather', err)
  }
  setTimeout(pollWeather, 10 * 60000)
}

// ---- frame -----------------------------------------------------------------

let lastFrame = performance.now()
let opsTick = 0
let uiTick = 0

function frame(t) {
  requestAnimationFrame(frame)
  try {
    draw(t)
  } catch (err) {
    // one bad frame (odd data, a transient canvas error) must not stop the loop
    console.error(err)
  }
}

function draw(t) {
  const dt = Math.min(0.1, Math.max(0, (t - lastFrame) / 1000))
  lastFrame = t
  const now = nowSec()

  fleet.step(now, dt)
  if (follow && fleet.selected) {
    const p = fleet.selected
    cam.cx += (p.x - cam.cx) * Math.min(1, dt * 4)
    cam.cy += (p.y - cam.cy) * Math.min(1, dt * 4)
  }

  if (!follow) {
    // keep the camera over the modelled area
    cam.cx = clamp(cam.cx, WORLD.cx - WORLD.rx * 0.85, WORLD.cx + WORLD.rx * 0.85)
    cam.cy = clamp(cam.cy, WORLD.cy - WORLD.ry * 0.85, WORLD.cy + WORLD.ry * 0.85)
  }

  const { elevation, azimuth } = sunPosition(new Date())
  const night = timeMode === 'day' ? 0 : timeMode === 'night' ? 1 : nightFactor(elevation)
  document.body.classList.toggle('night', night > 0.5)
  sun = sunLight(elevation, azimuth)
  fleet.sun = { sx: sun.sx, sy: sun.sy, reach: Math.min(1 / Math.tan(Math.max(0.2, sun.el)), 2.4), strength: sun.strength }

  const W = cam.width
  const H = cam.height
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.fillStyle = '#9aa659'
  ctx.fillRect(0, 0, W, H)

  // The painted map. While the view is being zoomed or turned the tiles on
  // hand are shown stretched or turned to fit; new ones are asked for once it settles.
  const gesture = performance.now() - lastZoomAt < 160
  // tiles are prepared for the view being turned to, and shown for the current one
  const aim = pendingAngle == null ? cam : Object.assign(new Camera(), cam, { angle: pendingAngle })
  tiles.update(aim, sun, night > 0.02, dpr, gesture)
  if (pendingAngle != null && tiles.level?.complete && tiles.level.angle === pendingAngle) {
    cam.angle = pendingAngle
    pendingAngle = null
  }
  tiles.draw(ctx, cam, 'day')

  if (!clean) {
    drawCloudBank(now)
    weatherFx.drawShadows(ctx, W, H, dt, night)
  }

  const tint = skyTint(night, timeMode === 'night' ? -20 : elevation)
  if (tint) {
    ctx.globalCompositeOperation = 'multiply'
    ctx.globalAlpha = tint.alpha
    ctx.fillStyle = tint.color
    ctx.fillRect(0, 0, W, H)
    ctx.globalAlpha = 1
    ctx.globalCompositeOperation = 'source-over'
  }
  if (night > 0.02) {
    ctx.globalAlpha = night
    ctx.globalCompositeOperation = 'lighter'
    tiles.draw(ctx, cam, 'lights')
    ctx.globalCompositeOperation = 'source-over'
    ctx.globalAlpha = 1
  }

  if (!clean) {
    drawTerminalLabels(night)
    rail.step(dt, now)
    rail.draw(ctx, cam, night, occlusion)
    traffic.step(dt)
    traffic.draw(ctx, cam, night, now, occlusion, fleet)
    fleet.draw(ctx, cam, night, now)
    weatherFx.drawPrecipitation(ctx, W, H, dt, night)
    drawStations(now, night)
  }

  if (now - opsTick > 2) {
    opsTick = now
    ops.observe(fleet, now)
    renderRunways()
  }
  if (now - uiTick > 0.5) {
    uiTick = now
    renderStats()
    renderPlaneCard()
    syncTrainRow()
  }
}

// The real sun drives shadows and wall shading while it is usefully high;
// otherwise a fixed, pleasant afternoon light is used.
function sunLight(elevation, azimuth) {
  const live = timeMode === 'live' && elevation >= 7
  const az = ((live ? azimuth : 258) * Math.PI) / 180
  const el = ((live ? elevation : 36) * Math.PI) / 180
  const strength = timeMode === 'day' ? 1 : timeMode === 'night' ? 0 : live ? 1 : clamp((elevation + 3) / 10, 0, 1)
  const key = `${Math.round((az * 180) / Math.PI / 4)}:${Math.round((el * 180) / Math.PI / 3)}:${Math.round(strength * 6)}`
  return { sx: Math.sin(az), sy: Math.cos(az), el, strength, key }
}

// A bank of cloud hides the edge of the modelled area. Puffs are anchored to
// the ground and drift slowly round the rim.
const WORLD = { cx: 0, cy: 0, rx: 3000, ry: 2000, cut: 1.22 } // set from the map's bounds at start-up
const puffSprite = (() => {
  const c = document.createElement('canvas')
  c.width = c.height = 128
  const g = c.getContext('2d')
  const grad = g.createRadialGradient(64, 64, 4, 64, 64, 64)
  grad.addColorStop(0, 'rgba(232,237,243,1)')
  grad.addColorStop(0.55, 'rgba(226,232,239,0.85)')
  grad.addColorStop(1, 'rgba(222,229,237,0)')
  g.fillStyle = grad
  g.fillRect(0, 0, 128, 128)
  return c
})()
const puffs = (() => {
  let seed = 4242
  const rand = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296)
  const list = []
  for (let i = 0; i < 300; i++) list.push({ a: rand() * Math.PI * 2, f: 1.02 + rand() * rand() * 0.7, r: 380 + rand() * 520, speed: 0.6 + rand() })
  return list.sort((p, q) => q.f - p.f)
})()

function drawCloudBank(now) {
  const W = cam.width
  const H = cam.height
  // solid cloud beyond the rim
  const m = cam.groundMatrix()
  ctx.beginPath()
  ctx.rect(0, 0, W, H)
  ctx.save()
  ctx.transform(m[0], m[1], m[2], m[3], m[4], m[5])
  ctx.ellipse(WORLD.cx, WORLD.cy, WORLD.rx * WORLD.cut, WORLD.ry * WORLD.cut, 0, 0, Math.PI * 2)
  ctx.restore()
  ctx.fillStyle = '#e0e6ed'
  ctx.fill('evenodd')
  const P = [0, 0]
  for (const p of puffs) {
    const a = p.a + now * 0.0006 * p.speed
    cam.project(WORLD.cx + Math.cos(a) * WORLD.rx * p.f, WORLD.cy + Math.sin(a) * WORLD.ry * p.f, 0, P)
    const rw = p.r * (WORLD.rx / 4650) * cam.scale
    const rh = rw * 0.72
    if (P[0] < -rw || P[0] > W + rw || P[1] < -rh || P[1] > H + rh) continue
    ctx.drawImage(puffSprite, P[0] - rw, P[1] - rh, rw * 2, rh * 2)
  }
}

function drawTerminalLabels(night) {
  if (cam.scale < 0.14) return
  ctx.font = '800 12px Nunito, system-ui, sans-serif'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  for (const t of map.terminalLabels) {
    const [x, y] = cam.project(t.x, t.y, t.h + 60)
    const w = ctx.measureText(t.label).width + 14
    ctx.fillStyle = night > 0.5 ? 'rgba(20,28,48,0.7)' : 'rgba(31,42,68,0.78)'
    pill(x - w / 2, y - 10, w, 20)
    ctx.fill()
    ctx.fillStyle = '#fff'
    ctx.fillText(t.label, x, y + 0.5)
  }
}

function drawStations(now, night) {
  const soon = nextTrainByStation()
  for (const s of stations) {
    const [gx, gy] = cam.project(s.x, s.y, 0)
    const [x, y] = cam.project(s.x, s.y, 28)
    s.sx = x
    s.sy = y
    ctx.strokeStyle = night > 0.5 ? 'rgba(220,230,255,0.4)' : 'rgba(31,42,68,0.35)'
    ctx.lineWidth = 1.5
    ctx.beginPath()
    ctx.moveTo(gx, gy)
    ctx.lineTo(x, y)
    ctx.stroke()
    const next = soon.get(s.key)
    const arriving = next != null && next < 45
    if (arriving) {
      const r = 12 + ((now * 20) % 14)
      ctx.strokeStyle = `rgba(28,63,148,${1 - (r - 12) / 14})`
      ctx.lineWidth = 2
      ctx.beginPath()
      ctx.arc(x, y, r, 0, Math.PI * 2)
      ctx.stroke()
    }
    // roundel
    ctx.lineWidth = 3.5
    ctx.strokeStyle = '#00afad' // DLR roundel
    ctx.fillStyle = '#fff'
    ctx.beginPath()
    ctx.arc(x, y, 8, 0, Math.PI * 2)
    ctx.fill()
    ctx.stroke()
    ctx.fillStyle = '#1c3f94'
    ctx.fillRect(x - 11, y - 2.5, 22, 5)
    if (selectedStation === s.key || cam.scale > 0.45) {
      ctx.font = '700 11px Nunito, system-ui, sans-serif'
      ctx.textAlign = 'left'
      ctx.textBaseline = 'middle'
      const label = s.name + (next != null ? ` · ${next < 45 ? 'now' : Math.round(next / 60) + ' min'}` : '')
      const w = ctx.measureText(label).width + 12
      ctx.fillStyle = night > 0.5 ? 'rgba(20,28,48,0.75)' : 'rgba(255,255,255,0.9)'
      pill(x + 14, y - 9, w, 18)
      ctx.fill()
      ctx.fillStyle = night > 0.5 ? '#e6ecff' : '#1f2a44'
      ctx.fillText(label, x + 20, y + 0.5)
    }
  }
}

function pill(x, y, w, h) {
  const r = h / 2
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.arcTo(x + w, y, x + w, y + h, r)
  ctx.arcTo(x + w, y + h, x, y + h, r)
  ctx.arcTo(x, y + h, x, y, r)
  ctx.arcTo(x, y, x + w, y, r)
  ctx.closePath()
}

// ---- UI panels ---------------------------------------------------------------

function renderStats() {
  const { air, ground } = fleet.counts()
  $('count-air').textContent = air
  $('count-ground').textContent = ground
  $('clock').textContent =
    new Date().toLocaleTimeString('en-GB', { timeZone: AIRPORT.timezone, hour: '2-digit', minute: '2-digit' }) + ' London'
  document.querySelector('.dot').classList.toggle('stale', nowSec() - lastDataAt > 20)
}

function renderRunways() {
  const s = ops.summary()
  const el = $('runways-value')
  if (!s.arr && !s.dep) {
    el.textContent = 'No recent movements'
    return
  }
  el.textContent = [s.arr && `Landing ${s.arr}`, s.dep && `Departing ${s.dep}`].filter(Boolean).join(' · ')
  $('runways').title = s.direction ? `${s.direction} operations` : ''
}

function renderWeather(m) {
  const wind = m.wdir === 'VRB' || m.wdir == null ? `VRB ${m.wspd}kt` : `${String(m.wdir).padStart(3, '0')}° ${m.wspd}kt${m.wgst ? ' G' + m.wgst : ''}`
  const words = describeWx(m)
  $('weather-value').textContent = `${m.temp}°C · ${words} · ${wind}`
  $('weather').title = m.raw
}

function describeWx(m) {
  const wx = m.wx || ''
  if (/TS/.test(wx)) return 'Thunderstorm'
  if (/SN/.test(wx)) return 'Snow'
  if (/\+RA|\+SHRA/.test(wx)) return 'Heavy rain'
  if (/RA|SH/.test(wx)) return 'Rain'
  if (/DZ/.test(wx)) return 'Drizzle'
  if (/FG/.test(wx)) return 'Fog'
  if (/BR|HZ/.test(wx)) return 'Mist'
  return { CLR: 'Clear', SKC: 'Clear', CAVOK: 'Clear', NSC: 'Clear', FEW: 'Mostly clear', SCT: 'Partly cloudy', BKN: 'Cloudy', OVC: 'Overcast' }[m.cover] || 'Clear'
}

function nextTrainByStation() {
  const out = new Map()
  const t = Date.now()
  for (const a of trains) {
    const s = (Date.parse(a.expected) - t) / 1000
    if (s < -30) continue
    if (!out.has(a.station) || out.get(a.station) > s) out.set(a.station, Math.max(0, s))
  }
  return out
}

const STATION_ORDER = AIRPORT.stations.map((s) => [s.key, s.name])

function renderTrains() {
  const list = $('train-list')
  const t = Date.now()
  const html = []
  for (const [key, name] of STATION_ORDER) {
    const rows = new Map()
    for (const a of trains) {
      if (a.station !== key) continue
      const s = (Date.parse(a.expected) - t) / 1000
      if (s < -30) continue
      const k = a.line + '|' + a.towards
      if (!rows.has(k)) rows.set(k, { line: a.line, towards: a.towards, etas: [] })
      const r = rows.get(k)
      if (r.etas.length < 2) r.etas.push(s)
    }
    const sorted = [...rows.values()].sort((a, b) => a.etas[0] - b.etas[0]).slice(0, 3)
    html.push(`<div class="station${selectedStation === key ? ' highlight' : ''}" data-station="${key}"><div class="station-name">${name}</div>`)
    if (!sorted.length) html.push('<div class="train-row muted">No trains due</div>')
    for (const r of sorted) {
      const first = r.etas[0] < 45
      const etas = `<span class="eta${first ? ' now' : ''}">${r.etas.map((s) => (s < 45 ? 'due' : Math.round(s / 60) + ' min')).join(', ')}</span>`
      const picked = trainRowKey === `${key}|${r.towards}`
      html.push(
        `<div class="train-row${picked ? ' selected' : ''}"><span class="line-pill ${escapeHtml(r.line)}">${escapeHtml(AIRPORT.lines[r.line] || r.line)}</span><span class="towards">${escapeHtml(r.towards || '—')}</span>${etas}</div>`,
      )
    }
    html.push('</div>')
  }
  list.innerHTML = html.join('')
  $('trains-updated').textContent = 'TfL · live'
}
setInterval(renderTrains, 15000)

const escapeHtml = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])

// plane card
let routeFor = null
function renderPlaneCard() {
  const p = fleet.selected
  const card = $('plane-card')
  if (!p) {
    card.hidden = true
    return
  }
  card.hidden = false
  const a = p.info
  $('pc-call').textContent = p.callsign
  $('pc-airline').textContent = p.livery.name || p.airline?.code || (a.reg ? 'Private / unknown operator' : 'Unknown operator')
  const tail = $('pc-tail')
  tail.style.background = `linear-gradient(135deg, ${p.livery.tail} 60%, ${p.livery.stripe || p.livery.accent || p.livery.tail} 60%)`
  $('pc-type').textContent = p.dims.name || a.type || '—'
  $('pc-reg').textContent = a.reg || '—'
  $('pc-status').textContent = p.status
  $('pc-alt').textContent = p.ground ? 'Ground' : a.alt != null ? `${Math.round(a.alt).toLocaleString('en-GB')} ft` : '—'
  $('pc-speed').textContent = a.gs != null ? `${Math.round(a.gs)} kt` : '—'
  $('pc-heading').textContent = a.track != null ? `${Math.round(a.track)}°` : '—'
  $('pc-vrate').textContent = !p.ground && a.vrate ? `${a.vrate > 0 ? '+' : ''}${Math.round(a.vrate)} ft/min` : '—'
  $('pc-squawk').textContent = a.squawk || '—'
  $('pc-link').href = `https://globe.adsb.fi/?icao=${p.hex}`
  $('pc-follow').classList.toggle('active', follow)
  $('pc-follow').textContent = follow ? 'Following' : 'Follow'

  const cs = a.flight
  if (cs && routeFor !== cs) {
    routeFor = cs
    $('pc-route').textContent = ''
    fetch(`/api/route/${encodeURIComponent(cs)}`)
      .then((r) => r.json())
      .then(({ route }) => {
        if (routeFor !== cs) return
        if (!route || !route.origin || !route.destination) {
          $('pc-route').innerHTML = '<small>Route unknown</small>'
          return
        }
        const o = route.origin
        const d = route.destination
        $('pc-route').innerHTML = `${escapeHtml(o.iata || o.icao)} → ${escapeHtml(d.iata || d.icao)}<small>${escapeHtml(o.city || o.name)} → ${escapeHtml(d.city || d.name)}</small>`
      })
      .catch(() => {})
  } else if (!cs) {
    routeFor = null
    $('pc-route').innerHTML = ''
  }
}

// Selecting a train opens the Trains panel and marks its row: the service
// towards its destination at the station it reaches next.
let trainRowKey = null
function selectTrain(t) {
  if (!rail || rail.selected === t) return
  rail.selected = t
  if (t) setPanel('trains', false)
  trainRowKey = undefined // force the panel to redraw, with or without a marked row
  syncTrainRow()
}
function syncTrainRow() {
  const t = rail?.selected
  if (t && t.dead) return selectTrain(null)
  const key = t && t.next ? `${t.next.station}|${t.towards}` : t ? 'leaving' : null
  if (key === trainRowKey) return
  trainRowKey = key
  renderTrains()
  document.querySelector('.train-row.selected')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
}

function select(p) {
  fleet.selected = p
  if (!p) follow = false
  routeFor = null
  renderPlaneCard()
}

// ---- collection ----------------------------------------------------------------

const COLLECTION_KEY = `tiny${AIRPORT.code.toLowerCase()}.collection.v1`
let collection = {}
try {
  collection = JSON.parse(localStorage.getItem(COLLECTION_KEY) || '{}')
} catch {
  collection = {}
}
const counted = new Set()

function collect(fleet) {
  let changed = false
  for (const p of fleet.planes.values()) {
    const code = p.airline?.code
    if (!code || !AIRLINES[code] || counted.has(p.hex)) continue
    counted.add(p.hex)
    const e = collection[code] || { count: 0, first: Date.now() }
    e.count++
    collection[code] = e
    changed = true
  }
  if (changed) {
    try {
      localStorage.setItem(COLLECTION_KEY, JSON.stringify(collection))
    } catch {
      // storage unavailable: collection stays in memory for this visit
    }
  }
}

function renderCollection() {
  const codes = Object.keys(AIRLINES)
  const seen = codes.filter((c) => collection[c])
  $('collection-summary').textContent = `${seen.length} of ${codes.length} airlines spotted. Liveries you see on the map are collected here.`
  const sorted = [...codes].sort((a, b) => (collection[b]?.count || 0) - (collection[a]?.count || 0) || AIRLINES[a].name.localeCompare(AIRLINES[b].name))
  $('collection-grid').innerHTML = sorted
    .map((c) => {
      const a = AIRLINES[c]
      const got = collection[c]
      return `<div class="livery${got ? '' : ' locked'}" title="${escapeHtml(a.name)}"><span class="swatch" style="background:${a.tail}"><i style="background:${a.stripe || a.accent}"></i></span><span>${escapeHtml(a.name)}</span><span class="count">${got ? '×' + got.count : '?'}</span></div>`
    })
    .join('')
}

// ---- input ---------------------------------------------------------------------

const pointers = new Map()
let dragStart = null
let pinch = null

canvas.addEventListener('pointerdown', (e) => {
  canvas.setPointerCapture(e.pointerId)
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY })
  if (pointers.size === 1) dragStart = { x: e.clientX, y: e.clientY, cx: cam.cx, cy: cam.cy, moved: false }
  if (pointers.size === 2) {
    const [a, b] = [...pointers.values()]
    pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), scale: cam.scale }
    dragStart = null
  }
})

canvas.addEventListener('pointermove', (e) => {
  if (!pointers.has(e.pointerId)) {
    hover(e)
    return
  }
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY })
  if (pinch && pointers.size === 2) {
    const [a, b] = [...pointers.values()]
    const d = Math.hypot(a.x - b.x, a.y - b.y)
    zoomAt((a.x + b.x) / 2, (a.y + b.y) / 2, (pinch.scale * d) / pinch.d / cam.scale)
    return
  }
  if (dragStart) {
    const dx = e.clientX - dragStart.x
    const dy = e.clientY - dragStart.y
    if (Math.hypot(dx, dy) > 4) {
      dragStart.moved = true
      follow = false
      canvas.classList.add('dragging')
    }
    if (dragStart.moved) {
      const [x0, y0] = cam.unproject(dragStart.x, dragStart.y)
      const [x1, y1] = cam.unproject(e.clientX, e.clientY)
      cam.cx -= x1 - x0
      cam.cy -= y1 - y0
      dragStart.x = e.clientX
      dragStart.y = e.clientY
    }
  }
})

const endPointer = (e) => {
  const wasClick = dragStart && !dragStart.moved && pointers.size === 1
  pointers.delete(e.pointerId)
  canvas.classList.remove('dragging')
  if (pointers.size < 2) pinch = null
  if (wasClick && e.type === 'pointerup') click(e.clientX, e.clientY)
  if (pointers.size === 0) dragStart = null
}
canvas.addEventListener('pointerup', endPointer)
canvas.addEventListener('pointercancel', endPointer)

function hover(e) {
  const hit = fleet.pick(e.clientX, e.clientY) || rail?.pick(e.clientX, e.clientY) || stationAt(e.clientX, e.clientY)
  canvas.classList.toggle('pointer', !!hit)
}

function stationAt(x, y) {
  return stations.find((s) => s.sx != null && Math.hypot(s.sx - x, s.sy - y) < 14)
}

function click(x, y) {
  const p = fleet.pick(x, y)
  if (p) {
    selectTrain(null)
    select(p)
    return
  }
  const train = rail.pick(x, y)
  if (train) {
    select(null)
    selectTrain(train)
    return
  }
  selectTrain(null)
  const s = stationAt(x, y)
  if (s) {
    selectedStation = selectedStation === s.key ? null : s.key
    setPanel('trains', false)
    renderTrains()
    document.querySelector(`[data-station="${s.key}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
    return
  }
  selectedStation = null
  renderTrains()
  select(null)
}

canvas.addEventListener(
  'wheel',
  (e) => {
    e.preventDefault()
    const k = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015))
    zoomAt(e.clientX, e.clientY, k)
  },
  { passive: false },
)

// How far out the view may go: a little over three kilometres across, the airport and
// its surroundings. Further out there is only cloud, and aircraft passing by
// that have nothing to do with this airport.
const minScale = () => clamp(cam.width / 3300, 0.2, 0.7)

function zoomAt(px, py, k) {
  const next = clamp(cam.scale * k, minScale(), 6)
  const [wx, wy] = cam.unproject(px, py)
  cam.scale = next
  if (!follow) {
    const [ax, ay] = cam.unproject(px, py)
    cam.cx += wx - ax
    cam.cy += wy - ay
  }
  lastZoomAt = performance.now()
}

// Turns the view. The map for the new angle is painted in the background
// first; the view then switches to it in one step. Repeated presses add up.
function rotate(deg) {
  const full = Math.PI * 2
  pendingAngle = ((((pendingAngle ?? cam.angle) + (deg * Math.PI) / 180) % full) + full) % full
}

function cycleTime() {
  timeMode = { live: 'day', day: 'night', night: 'live' }[timeMode]
  $('time-mode').title = `Time of day: ${timeMode} (N)`
  $('time-mode').textContent = { live: '◐', day: '☀', night: '☾' }[timeMode]
}

function toggleLabels() {
  fleet.labels = !fleet.labels
  $('labels').classList.toggle('on', fleet.labels)
}

window.addEventListener('keydown', (e) => {
  if (e.target.closest?.('input, textarea') || e.metaKey || e.ctrlKey) return
  const c = { x: cam.width / 2, y: cam.height / 2 }
  if (e.key === '+' || e.key === '=') zoomAt(c.x, c.y, 1.25)
  else if (e.key === '-' || e.key === '_') zoomAt(c.x, c.y, 0.8)
  else if (e.key === 'q' || e.key === 'Q') rotate(-15)
  else if (e.key === 'e' || e.key === 'E') rotate(15)
  else if (e.key === 'l' || e.key === 'L') toggleLabels()
  else if (e.key === 'n' || e.key === 'N') cycleTime()
  else if ((e.key === 'f' || e.key === 'F') && fleet.selected) follow = !follow
  else if (e.key === 'Escape') {
    select(null)
    selectTrain(null)
  }
  else return
  e.preventDefault()
})

$('zoom-in').onclick = () => zoomAt(cam.width / 2, cam.height / 2, 1.35)
$('zoom-out').onclick = () => zoomAt(cam.width / 2, cam.height / 2, 1 / 1.35)
$('rot-left').onclick = () => rotate(-15)
$('rot-right').onclick = () => rotate(15)
$('labels').onclick = toggleLabels
$('labels').classList.add('on')
$('time-mode').onclick = cycleTime
$('pc-close').onclick = () => select(null)
$('pc-follow').onclick = () => {
  follow = !follow
  renderPlaneCard()
}
// Side panels fold away to their title. Trains start folded; arrivals start
// open except on a phone. The reader's own choice is remembered.
function setPanel(id, collapsed, remember = false) {
  $(id).classList.toggle('collapsed', collapsed)
  $(id + '-toggle').setAttribute('aria-expanded', String(!collapsed))
  if (remember) {
    try {
      localStorage.setItem(`tiny.panel.${id}`, collapsed ? '1' : '0')
    } catch {
      // storage unavailable: the choice lasts for this visit only
    }
  }
}
for (const [id, byDefault] of [['arrivals', window.innerWidth < 640], ['departures', window.innerWidth < 640], ['trains', true]]) {
  let saved = null
  try {
    saved = localStorage.getItem(`tiny.panel.${id}`)
  } catch {
    saved = null
  }
  setPanel(id, saved == null ? byDefault : saved === '1')
  $(id + '-toggle').onclick = () => setPanel(id, !$(id).classList.contains('collapsed'), true)
}
$('arrival-list').onclick = $('departure-list').onclick = (e) => {
  const row = e.target.closest('[data-hex]')
  const p = row && fleet.planes.get(row.dataset.hex)
  if (!p) return
  selectTrain(null)
  select(p)
  follow = true
  renderArrivals()
  renderDepartures()
}
$('open-about').onclick = () => $('about').showModal()
$('open-collection').onclick = () => {
  renderCollection()
  $('collection').showModal()
}
for (const d of document.querySelectorAll('dialog')) {
  d.addEventListener('click', (e) => {
    if (e.target === d || e.target.closest('[data-close]')) d.close()
  })
}

window.addEventListener('resize', resize)

// handle for debugging from the console / automated checks
window.__tiny = {
  fleet,
  cam,
  get traffic() { return traffic },
  get map() { return map },
  get rail() { return rail },
  get tiles() { return tiles },
  // total painting time of the tiles for the current view, wherever they were painted
  get renderMs() { return tiles ? tiles.stats.paintMs : 0 },
}

boot().catch((err) => {
  console.error(err)
  $('loading').textContent = 'Could not load the map. Is the server running?'
})
