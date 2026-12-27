/*
 * saudio.js — Stiker Beraudio (Audio Sticker)
 *
 * Cara pakai:
 *   • Kirim / balas video  → .sa               (animasi + suara)
 *   • Kirim / balas video  → .sa --static      (gambar diam + suara)
 *   • Kirim / balas video  → .sa crop          (kotak crop + suara)
 *   • Balas voice note     → .sa               (stiker beraudio, gambar cover bot)
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { addStickerMetadata } from '../sticker-metadata.js'
import { compressAnimated, encodeStatic } from '../sticker-conversion.js'
import { cli } from '../cli.js'

const MAX_SECONDS = 30
const MAX_BYTES = 20 * 1024 * 1024
const MAX_STICKER_BYTES = 1_100_000
const COMPRESSION_TARGET_BYTES = 1_050_000
const PROCESSING_REACTION = '⏰'
const FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg'
const COVER_IMAGE = fileURLToPath(new URL('../../assets/cover.ppm', import.meta.url))
const WM_PUBLISHER_NAME = 'AlfariDev'

const STICKER_SIZE = 512
const CROP_BORDER_RADIUS_PX = 10
const CROP_CORNER_CENTER = STICKER_SIZE - 1 - CROP_BORDER_RADIUS_PX
const CROP_RADIUS_SQUARED = CROP_BORDER_RADIUS_PX ** 2
const FILTER_PAD = 'scale=512:512:force_original_aspect_ratio=decrease,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=0x00000000,format=rgba'
const ROUND_CORNERS_ALPHA = [
  `lt(X\\,${CROP_BORDER_RADIUS_PX})*lt(Y\\,${CROP_BORDER_RADIUS_PX})*gt((X-${CROP_BORDER_RADIUS_PX})*(X-${CROP_BORDER_RADIUS_PX})+(Y-${CROP_BORDER_RADIUS_PX})*(Y-${CROP_BORDER_RADIUS_PX})\\,${CROP_RADIUS_SQUARED})`,
  `gt(X\\,${CROP_CORNER_CENTER})*lt(Y\\,${CROP_BORDER_RADIUS_PX})*gt((X-${CROP_CORNER_CENTER})*(X-${CROP_CORNER_CENTER})+(Y-${CROP_BORDER_RADIUS_PX})*(Y-${CROP_BORDER_RADIUS_PX})\\,${CROP_RADIUS_SQUARED})`,
  `lt(X\\,${CROP_BORDER_RADIUS_PX})*gt(Y\\,${CROP_CORNER_CENTER})*gt((X-${CROP_BORDER_RADIUS_PX})*(X-${CROP_BORDER_RADIUS_PX})+(Y-${CROP_CORNER_CENTER})*(Y-${CROP_CORNER_CENTER})\\,${CROP_RADIUS_SQUARED})`,
  `gt(X\\,${CROP_CORNER_CENTER})*gt(Y\\,${CROP_CORNER_CENTER})*gt((X-${CROP_CORNER_CENTER})*(X-${CROP_CORNER_CENTER})+(Y-${CROP_CORNER_CENTER})*(Y-${CROP_CORNER_CENTER})\\,${CROP_RADIUS_SQUARED})`
].join('+')
const FILTER_CROP = `crop=min(iw\\,ih):min(iw\\,ih),scale=${STICKER_SIZE}:${STICKER_SIZE},format=rgba,geq=r='r(X\\,Y)':g='g(X\\,Y)':b='b(X\\,Y)':a='if(${ROUND_CORNERS_ALPHA}\\,0\\,alpha(X\\,Y))'`

const tmpFile = ext => path.join(os.tmpdir(), `saudio-${crypto.randomBytes(6).toString('hex')}${ext}`)
const rm = (...files) => files.flat().forEach(file => { try { fs.unlinkSync(file) } catch {} })

async function setReaction(sock, jid, key, text, action) {
  try {
    await sock.sendMessage(jid, { react: { text, key } })
    return true
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    cli.warn('reaksi', `${action} gagal: ${message}`)
    return false
  }
}

function run(cmd, args, timeoutMs = 90000) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: timeoutMs, maxBuffer: 50 * 1024 * 1024 }, (error, _, stderr) => {
      if (error) {
        error.stderr = stderr
        reject(error)
        return
      }
      resolve()
    })
  })
}

function parseFlags(args) {
  const flags = { crop: false, static: false }
  for (const arg of args) {
    const value = arg.toLowerCase().replace(/^--/, '')
    if (value === 'crop') flags.crop = true
    if (value === 'static') flags.static = true
  }
  return flags
}

async function probe(file) {
  let text = ''
  try {
    await run(FFMPEG, ['-hide_banner', '-i', file], 10000)
  } catch (error) {
    text = String(error.stderr || '')
  }
  const duration = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(text)
  const video = /Stream #\d+:\d+(?:\([^)]*\))?.*Video:.*?(\d+(?:\.\d+)?) fps/.exec(text)
  return {
    hasAudio: /Stream #\d+:\d+.*Audio:/.test(text),
    duration: duration ? Number(duration[1]) * 3600 + Number(duration[2]) * 60 + Number(duration[3]) : 0,
    fps: video && Number(video[1]) > 0 ? Number(video[1]) : 15
  }
}

async function toVideoWebp(input, output, { isStatic, crop, sourceFps, sourceDuration }) {
  // Keep the animation and extracted sound based on the same source timeline.
  // Short clips use their full duration; only the 30-second command limit trims long clips.
  const stickerDuration = Math.min(MAX_SECONDS, Math.max(1, sourceDuration || MAX_SECONDS))
  if (isStatic) await encodeStatic(input, output, crop, 90)
  else {
    await compressAnimated(input, output, {
      crop,
      duration: stickerDuration,
      fps: Math.min(15, sourceFps || 15),
      targetBytes: COMPRESSION_TARGET_BYTES,
      fixedProfile: crop ? {
        fps: 10,
        profiles: [[68, 512], [58, 512], [48, 448], [38, 384], [28, 320], [18, 320], [18, 256], [10, 256], [10, 192], [8, 160], [5, 128], [5, 96]]
      } : null
    })
  }

  const size = addStickerMetadata(fs.readFileSync(output)).length
  cli.success('saudio', `Hasil akhir (.s): ${size.toLocaleString('id-ID')} byte | limit ${MAX_STICKER_BYTES.toLocaleString('id-ID')} byte`)
  if (size <= MAX_STICKER_BYTES) return stickerDuration

  const type = isStatic ? 'Stiker' : 'Animasi'
  throw new Error(`${type} hasil kompresi melebihi ${MAX_STICKER_BYTES} byte (${size} byte). Coba gunakan video yang lebih pendek atau .sa --static.`)
}

async function extractAudio(input, output, duration) {
  const args = ['-y', '-i', input, '-map', '0:a:0', '-vn',
    '-t', String(duration), '-c:a', 'libopus', '-b:a', '48k', '-ar', '48000', '-ac', '1', output]
  try {
    await run(FFMPEG, args, 60000)
  } catch {
    const pcm = `${output}.pcm`
    await run(FFMPEG, ['-y', '-i', input, '-map', '0:a:0', '-vn',
      '-t', String(duration), '-c:a', 'pcm_s16le', '-ar', '48000', '-ac', '1', pcm], 60000)
    try {
      await run(FFMPEG, ['-y', '-f', 's16le', '-ar', '48000', '-ac', '1', '-i', pcm,
        '-c:a', 'libopus', '-b:a', '48k', output], 30000)
    } finally {
      rm(pcm)
    }
  }
  if (fs.statSync(output).size < 100) {
    throw new Error('Audio tidak berhasil diekstrak (file kosong). Pastikan video punya suara.')
  }
}

async function sendAudioSticker(sock, jid, { webp, audio, isAnimated }) {
  const sticker = addStickerMetadata(webp)
  if (sticker.length > MAX_STICKER_BYTES) {
    throw new Error('Stiker hasil konversi terlalu besar untuk dikirim dengan stabil.')
  }

  return sock.sendMessage(jid, {
    sticker,
    sound: audio,
    isAnimated,
    mimetype: 'image/webp',
    width: 512,
    height: 512
  })
}

export default {
  name: 'sa',
  aliases: ['saudio', 'audiosticker', 'stickeraudio', 'stikeraudio'],
  desc: `Stiker beraudio dari video/audio (maks ${MAX_SECONDS} detik)`,
  usage: '[crop] [static]',

  async run({ sock, m, reply }) {
    const isMedia = source => source && /^(video|audio)\//.test(source.mime || '')
    const source = isMedia(m.quoted) ? m.quoted : isMedia(m) ? m : null
    if (!source) {
      cli.warn('saudio', 'Tidak menemukan media video/audio pada pesan atau balasannya.')
      return reply(
        '*Cara pakai .sa*\n\n' +
        '• Kirim / balas *video* → `.sa` (animasi + suara)\n' +
        '• Kirim / balas *video* → `.sa static` (diam + suara)\n' +
        '• Kirim / balas *video* → `.sa crop` (kotak + suara)\n' +
        '• Balas *voice note*    → `.sa` (stiker beraudio)\n\n' +
        `_Author: ${WM_PUBLISHER_NAME}_`
      )
    }

    const flags = parseFlags(m.args || [])
    const isVideo = source.mime.startsWith('video/')
    const files = []
    const tmp = ext => {
      const file = tmpFile(ext)
      files.push(file)
      return file
    }
    const commandKey = m.raw?.key
    let clockReactionAdded = false
    let sentStickerKey

    if (commandKey) {
      clockReactionAdded = await setReaction(sock, m.chat, commandKey, PROCESSING_REACTION, 'proses')
    }

    try {
      cli.info('saudio', `Mulai membuat stiker ${isVideo ? 'video' : 'audio'}.`)
      cli.info('download', `Mengunduh ${isVideo ? 'video' : 'audio'}...`)
      const buffer = await source.download()
      cli.success('media', `Diterima (${buffer.length.toLocaleString('id-ID')} byte).`)
      if (buffer.length > MAX_BYTES) return reply('❌ File terlalu besar (maks 20 MB).')

      const input = tmp(isVideo ? '.mp4' : '.bin')
      fs.writeFileSync(input, buffer)
      const info = await probe(input)
      if (!info.hasAudio) {
        return reply(isVideo
          ? '❌ Video ini tidak punya suara.\nUntuk stiker biasa pakai *.sticker*.'
          : '❌ File audio tidak terbaca.')
      }

      const webpFile = tmp('.webp')
      let stickerDuration = Math.min(MAX_SECONDS, Math.max(1, info.duration || MAX_SECONDS))
      if (isVideo) {
        stickerDuration = await toVideoWebp(input, webpFile, {
          isStatic: flags.static,
          crop: flags.crop,
          sourceFps: info.fps,
          sourceDuration: info.duration
        })
      } else {
        await encodeStatic(COVER_IMAGE, webpFile, flags.crop, 90)
      }

      const oggFile = tmp('.ogg')
      await extractAudio(input, oggFile, stickerDuration)
      const webp = fs.readFileSync(webpFile)
      const audio = fs.readFileSync(oggFile)
      cli.success('siap', `Stiker ${webp.length.toLocaleString('id-ID')} byte | audio ${audio.length.toLocaleString('id-ID')} byte`)

      cli.info('kirim', 'Mengirim stiker beraudio...')
      const sent = await sendAudioSticker(sock, m.chat, {
        webp,
        audio,
        isAnimated: isVideo && !flags.static
      })
      sentStickerKey = sent?.key
      cli.success('kirim', `Selesai (ID: ${sent?.key?.id || 'tidak tersedia'}).`)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      cli.error('saudio', `Gagal: ${message}`)
      if (error?.stderr) {
        const detail = String(error.stderr).trim().split(/\r?\n/).slice(-3).join('\n')
        if (detail) cli.error('ffmpeg', detail)
      }
      const userMessage = message.includes('Sticker sound must be readable and at most 30 seconds long')
        ? 'deyy MAX 30dtk oyy!! 😠😠'
        : `❌ Gagal: ${message}`
      return reply(userMessage)
    } finally {
      if (clockReactionAdded && commandKey) {
        await setReaction(sock, m.chat, commandKey, '', 'penghapusan')
      }
      rm(files)
    }

    if (sentStickerKey) {
      await setReaction(sock, m.chat, sentStickerKey, '✅', 'stiker selesai')
    }
  }
}
