import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { addStickerMetadata } from '../sticker-metadata.js'
import { compressAnimated, encodeStatic, probeMedia } from '../sticker-conversion.js'

const MAX_SECONDS = 25
const MAX_INPUT_BYTES = 20 * 1024 * 1024
const MAX_STICKER_BYTES = 900_000

const tmpFile = ext => path.join(os.tmpdir(), `sticker-${crypto.randomBytes(6).toString('hex')}${ext}`)
const rm = file => { try { fs.unlinkSync(file) } catch {} }

export default {
  name: 's',
  aliases: ['sticker', 'stiker'],
  desc: 'Buat stiker dari gambar atau video/GIF',
  usage: '[--crop]',

  async run({ sock, m, reply }) {
    const source = m.image ? m : m.quoted?.mime?.startsWith('image/') ? m.quoted : m.quoted?.mime?.startsWith('video/') ? m.quoted : m.mime ? m : null
    if (!source) {
      return reply('*Cara pakai .s*\n\n• Kirim/reply gambar atau video, lalu `.s`\n• Tambahkan `--crop` untuk memotong kotak.')
    }
    if (source.mime.startsWith('audio/')) {
      return reply('Untuk stiker biasa kirim gambar atau video/GIF.')
    }

    const files = []
    const tmp = ext => {
      const file = tmpFile(ext)
      files.push(file)
      return file
    }
    const crop = (m.args || []).some(arg => arg.toLower?.() === '--crop')
    try {
      const buffer = await source.download()
      if (!buffer?.length) throw new Error('Media kosong.')
      if (buffer.length > MAX_INPUT_BYTES) throw new Error('File terlalu besar (maks 20 MB).')

      const isVideo = source.mime.startsWith('video/') || source.mime === 'image/gif'
      const input = tmp(isVideo ? '.mp4' : '.img')
      fs.writeFileSync(input, buffer)
      const output = tmp('.webp')

      if (!isVideo) {
        await encodeStatic(input, output, crop)
      } else {
        const info = await probeMedia(input)
        const duration = Math.min(MAX_SECONDS, Math.max(1, info.duration || MAX_SECONDS))
        await compressAnimated(input, output, { crop, duration, fps: info.fps })
      }

      let webp = addStickerMetadata(fs.readFileSync(output))
      if (webp.length > MAX_STICKER_BYTES) {
        throw new Error(`Hasil kompresi ${webp.length} byte melewati batas ${MAX_STICKER_BYTES} byte. Gunakan video lebih pendek atau kualitas sumber yang lebih rendah.`)
      }
      await sock.sendMessage(m.chat, { sticker: webp })
    } finally {
      files.forEach(rm)
    }
  }
}
