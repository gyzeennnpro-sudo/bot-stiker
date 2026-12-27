import fs from 'node:fs'
import { execFile } from 'node:child_process'
import { cli } from './cli.js'

const FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg'
const BORDER_RADIUS_PX = 20
const CORNER_CENTER = 512 - 1 - BORDER_RADIUS_PX
const RADIUS_SQUARED = BORDER_RADIUS_PX ** 2
const ROUND_CORNER_MASK = [
  `lt(X\\,${BORDER_RADIUS_PX})*lt(Y\\,${BORDER_RADIUS_PX})*gt((X-${BORDER_RADIUS_PX})*(X-${BORDER_RADIUS_PX})+(Y-${BORDER_RADIUS_PX})*(Y-${BORDER_RADIUS_PX})\\,${RADIUS_SQUARED})`,
  `gt(X\\,${CORNER_CENTER})*lt(Y\\,${BORDER_RADIUS_PX})*gt((X-${CORNER_CENTER})*(X-${CORNER_CENTER})+(Y-${BORDER_RADIUS_PX})*(Y-${BORDER_RADIUS_PX})\\,${RADIUS_SQUARED})`,
  `lt(X\\,${BORDER_RADIUS_PX})*gt(Y\\,${CORNER_CENTER})*gt((X-${BORDER_RADIUS_PX})*(X-${BORDER_RADIUS_PX})+(Y-${CORNER_CENTER})*(Y-${CORNER_CENTER})\\,${RADIUS_SQUARED})`,
  `gt(X\\,${CORNER_CENTER})*gt(Y\\,${CORNER_CENTER})*gt((X-${CORNER_CENTER})*(X-${CORNER_CENTER})+(Y-${CORNER_CENTER})*(Y-${CORNER_CENTER})\\,${RADIUS_SQUARED})`
].join('+')
const ROUNDED_CORNERS = `geq=r='r(X\\,Y)':g='g(X\\,Y)':b='b(X\\,Y)':a='if(${ROUND_CORNER_MASK}\\,0\\,alpha(X\\,Y))'`
const FILTER_PAD = `scale=512:512:force_original_aspect_ratio=decrease:flags=lanczos,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=0x00000000,format=rgba,${ROUNDED_CORNERS}`
const FILTER_CROP = `crop=min(iw\\,ih):min(iw\\,ih),scale=512:512:flags=lanczos,format=rgba,${ROUNDED_CORNERS}`

const rm = file => { try { fs.unlinkSync(file) } catch {} }

function run(cmd, args, timeoutMs = 180000) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: timeoutMs, maxBuffer: 50 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) {
        error.stderr = stderr
        reject(error)
        return
      }
      resolve(stdout)
    })
  })
}

export async function probeMedia(file) {
  let stderr = ''
  try {
    await run(FFMPEG, ['-hide_banner', '-i', file], 10000)
  } catch (error) {
    stderr = String(error.stderr || '')
  }
  const duration = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(stderr)
  const fps = /(?:,|\s)(\d+(?:\.\d+)?)\s+fps/.exec(stderr)
  return {
    duration: duration ? Number(duration[1]) * 3600 + Number(duration[2]) * 60 + Number(duration[3]) : 0,
    fps: fps && Number(fps[1]) > 0 ? Number(fps[1]) : 15
  }
}

export async function encodeStatic(input, output, crop, quality = 70) {
  await run(FFMPEG, [
    '-y', '-i', input,
    '-frames:v', '1',
    '-vf', crop ? FILTER_CROP : FILTER_PAD,
    '-c:v', 'libwebp', '-lossless', '0', '-compression_level', '6',
    '-q:v', String(quality), '-an', output
  ], 90000)
}

async function encodeAnimated(input, output, { crop, duration, fps, quality, innerSize }) {
  const filter = crop
    ? `fps=${fps},crop='min(iw\\,ih)':'min(iw\\,ih)',scale=${innerSize}:${innerSize}:flags=lanczos,scale=512:512:flags=lanczos,format=rgba,setsar=1,${ROUNDED_CORNERS}`
    : `fps=${fps},scale=${innerSize}:${innerSize}:force_original_aspect_ratio=decrease:flags=lanczos,format=rgba,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=0x00000000,setsar=1,${ROUNDED_CORNERS}`
  const attempts = [
    ['libwebp_anim', ['-vsync', '0']],
    ['libwebp', ['-fps_mode', 'passthrough']]
  ]

  let lastError
  for (const [codec, syncArgs] of attempts) {
    try {
      await run(FFMPEG, [
        '-y', '-i', input, '-t', String(duration), '-vf', filter, '-threads', '2',
        '-c:v', codec, '-lossless', '0', '-compression_level', '2',
        '-q:v', String(quality), '-loop', '0', '-preset', 'default',
        '-map_metadata', '-1', '-an', ...syncArgs, output
      ])
      if (fs.existsSync(output) && fs.statSync(output).size > 0) return
    } catch (error) {
      lastError = error
      rm(output)
    }
  }
  throw lastError || new Error('FFmpeg gagal membuat WebP animasi.')
}

function rungs(duration, requestedFps, crop = false, fixedProfile = null) {
  if (fixedProfile) {
    const profiles = fixedProfile.profiles || [[70, 512], [60, 512], [50, 448], [40, 384], [30, 320]]
    return profiles.map(([quality, innerSize]) => [fixedProfile.fps, quality, innerSize])
  }
  if (crop) {
    if (duration <= 6) {
      return [[Math.min(requestedFps, 15), 68, 512], [Math.min(requestedFps, 12), 58, 512], [Math.min(requestedFps, 10), 48, 512]]
    }
    if (duration <= 12) {
      return [[Math.min(requestedFps, 12), 62, 512], [Math.min(requestedFps, 10), 52, 512], [Math.min(requestedFps, 8), 42, 512]]
    }
    return [[Math.min(requestedFps, 10), 58, 512], [Math.min(requestedFps, 8), 48, 448], [Math.min(requestedFps, 6), 18, 384], [4, 18, 320]]
  }
  if (duration <= 6) {
    return [[Math.min(requestedFps, 15), 58, 512], [Math.min(requestedFps, 12), 48, 512], [Math.min(requestedFps, 10), 38, 448]]
  }
  if (duration <= 12) {
    return [[Math.min(requestedFps, 12), 55, 512], [Math.min(requestedFps, 10), 46, 512], [Math.min(requestedFps, 8), 38, 448]]
  }
  return [[Math.min(requestedFps, 10), 48, 512], [Math.min(requestedFps, 8), 38, 448], [Math.min(requestedFps, 6), 28, 384], [4, 20, 320]]
}

export async function compressAnimated(input, output, { crop, duration, fps, targetBytes = 1_350_000, fixedProfile = null }) {
  let selected
  let profile
  const profiles = rungs(duration, Math.min(15, fps), crop, fixedProfile)
  rm(output)
  let [probeFps, probeQuality, probeSize] = profiles[0]
  await encodeAnimated(input, output, { crop, duration, fps: probeFps, quality: probeQuality, innerSize: probeSize })
  selected = fs.readFileSync(output)
  profile = { fps: probeFps, quality: probeQuality, innerSize: probeSize }
  const probeReachedTarget = selected.length <= targetBytes
  cli.info(
    'perkiraan',
    `Profil awal ${probeFps} FPS | kualitas ${probeQuality} | resolusi ${probeSize}px | ` +
    `${selected.length.toLocaleString('id-ID')} byte | target ${targetBytes.toLocaleString('id-ID')} byte | ` +
    `${probeReachedTarget ? 'target tercapai' : 'perlu kompresi lebih agresif'}`
  )

  let startIndex = 0
  if (!probeReachedTarget && profiles.length > 1) {
    const ratio = Math.max(0.05, Math.min(0.95, targetBytes / selected.length))
    startIndex = Math.min(
      profiles.length - 1,
      Math.max(1, Math.round((1 - ratio) * (profiles.length - 1)))
    )
    const [, estimatedQuality, estimatedSize] = profiles[startIndex]
    cli.info(
      'perkiraan',
      `Estimasi mulai dari tahap ${startIndex + 1}/${profiles.length} | kualitas ${estimatedQuality} | resolusi ${estimatedSize}px`
    )
  }

  for (let index = probeReachedTarget ? 0 : startIndex; index < profiles.length; index++) {
    const [rFps, quality, innerSize] = profiles[index]
    if (!probeReachedTarget || index > 0) {
      rm(output)
      await encodeAnimated(input, output, { crop, duration, fps: rFps, quality, innerSize })
      selected = fs.readFileSync(output)
      profile = { fps: rFps, quality, innerSize }
    }
    const reachedTarget = selected.length <= targetBytes
    cli.info(
      'kompresi',
      `${index + 1}/${profiles.length} | ` +
      `${rFps} FPS | kualitas ${quality} | resolusi ${innerSize}px | ` +
      `${selected.length.toLocaleString('id-ID')} byte | target ${targetBytes.toLocaleString('id-ID')} byte | ` +
      `${reachedTarget ? 'target tercapai' : 'di atas target'}`
    )
    if (reachedTarget) break
    if (probeReachedTarget) break
  }
  if (!selected) throw new Error('Gagal membuat WebP animasi.')
  if (selected.length > targetBytes) {
    cli.warn(
      'kompresi',
      `Semua profil selesai | ukuran akhir ${selected.length.toLocaleString('id-ID')} byte ` +
      `| target ${targetBytes.toLocaleString('id-ID')} byte | masih di atas target`
    )
  }
  return { bytes: selected.length, profile }
}
