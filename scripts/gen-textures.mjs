// Generates the ground detail textures with an image model on together.ai and
// writes them to public/textures/.
//
//   TOGETHER_API_KEY=... node scripts/gen-textures.mjs            # all
//   TOGETHER_API_KEY=... node scripts/gen-textures.mjs grass water # some
//
// The client turns each image into a seamless greyscale detail map at load
// time, so these only need to be even, shadow-free, straight-down surfaces.
// Costs a few cents per image; the outputs are committed, so this only needs
// re-running to change the look.

import { mkdir, writeFile } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'

const MODEL = process.env.TEXTURE_MODEL || 'black-forest-labs/FLUX.1.1-pro'
const KEY = process.env.TOGETHER_API_KEY
if (!KEY) {
  console.error('Set TOGETHER_API_KEY')
  process.exit(1)
}

// Prompts are phrased as material maps on purpose: asking for "airport apron"
// or "taxiway" makes the model paint joints and markings into the surface.
const COMMON =
  'Seamless tileable PBR albedo texture map, viewed exactly top-down, perfectly even exposure across the whole image, flat diffuse lighting, no shadows, no vignette, no gradient, no objects, no text, no borders, no lines.'

const TEXTURES = {
  grass:
    'Short mown lawn grass with irregular natural patchiness: random drier yellow-green patches, darker clover patches, small bare specks. Random organic distribution, no stripes, no rows.',
  meadow:
    'Rough pasture seen from high above: irregular random blotches of green and straw-coloured grass, scattered tussocks and weeds, mottled organic noise pattern. No circles, no rings, no stripes, no rows.',
  concrete:
    'One continuous slab of old weathered light grey concrete: blotchy stains, water marks, faint rust-brown and dark oil spots, fine pitting and speckle. No joints, no seams, no cracks, no tiles, no grid.',
  asphalt:
    'Old worn dark grey asphalt tarmac: fine stone aggregate speckle, blotchy tonal variation, a few faint darker tar patches. Absolutely no paint, no road markings, no white or yellow lines, no cracks.',
  water:
    'Lake water surface from above covered uniformly with small wind ripples and wavelets, deep blue-green, fine detail everywhere, same brightness in every part of the image.',
}

const wanted = process.argv.slice(2)
const names = wanted.length ? wanted : Object.keys(TEXTURES)
const outDir = new URL('../public/textures/', import.meta.url)
await mkdir(outDir, { recursive: true })

for (const name of names) {
  const prompt = TEXTURES[name]
  if (!prompt) {
    console.warn(`unknown texture "${name}"`)
    continue
  }
  process.stdout.write(`${name}: generating… `)
  const res = await fetch('https://api.together.xyz/v1/images/generations', {
    method: 'POST',
    headers: { authorization: `Bearer ${KEY}`, 'content-type': 'application/json' },
    body: JSON.stringify({ model: MODEL, prompt: `${prompt} ${COMMON}`, width: 1024, height: 1024, n: 1, response_format: 'b64_json' }),
  })
  if (!res.ok) {
    console.log(`failed: HTTP ${res.status} ${(await res.text()).slice(0, 300)}`)
    continue
  }
  const json = await res.json()
  const item = json.data?.[0]
  const bytes = item?.b64_json ? Buffer.from(item.b64_json, 'base64') : item?.url ? Buffer.from(await (await fetch(item.url)).arrayBuffer()) : null
  if (!bytes) {
    console.log('failed: no image in response')
    continue
  }
  const raw = new URL(`${name}.src`, outDir)
  const out = new URL(`${name}.jpg`, outDir)
  await writeFile(raw, bytes)
  try {
    // macOS: downscale to 512 px JPEG. Elsewhere, convert the .src file by hand.
    execFileSync('sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', '82', '-Z', '512', raw.pathname, '--out', out.pathname], { stdio: 'ignore' })
    execFileSync('rm', [raw.pathname])
    console.log(`ok → public/textures/${name}.jpg`)
  } catch {
    console.log(`saved original as public/textures/${name}.src (sips not available: convert to a 512 px ${name}.jpg)`)
  }
}
