import { createHash } from 'node:crypto'

const STICKER_PACK_ID = createHash('sha256')
  .update('bot-stiker|BOT|AlfariDev')
  .digest('hex')
  .replace(/^(.{8})(.{4})(.{4})(.{4})(.{12}).*$/, '$1-$2-$3-$4-$5')

function createStickerExif() {
  const json = Buffer.from(JSON.stringify({
    'sticker-pack-id': STICKER_PACK_ID,
    'sticker-pack-name': 'BOT',
    'sticker-pack-publisher': 'AlfariDev',
    emojis: ['🔊']
  }), 'utf8')
  const tiff = Buffer.alloc(26)
  tiff.set([0x49, 0x49, 0x2a, 0x00], 0)
  tiff.writeUInt32LE(8, 4)
  tiff.writeUInt16LE(1, 8)
  tiff.writeUInt16LE(0x5741, 10)
  tiff.writeUInt16LE(7, 12)
  tiff.writeUInt32LE(json.length, 14)
  tiff.writeUInt32LE(26, 18)
  tiff.writeUInt32LE(0, 22)
  return Buffer.concat([tiff, json])
}

function readChunks(webp) {
  if (
    !Buffer.isBuffer(webp)
    || webp.length < 12
    || webp.toString('ascii', 0, 4) !== 'RIFF'
    || webp.toString('ascii', 8, 12) !== 'WEBP'
  ) {
    throw new Error('Buffer WebP tidak valid.')
  }

  const chunks = []
  let offset = 12
  while (offset < webp.length) {
    if (offset + 8 > webp.length) throw new Error('Chunk WebP tidak lengkap.')
    const size = webp.readUInt32LE(offset + 4)
    const start = offset + 8
    const end = start + size
    if (end > webp.length) throw new Error('Ukuran chunk WebP tidak valid.')
    chunks.push({
      id: webp.toString('ascii', offset, offset + 4),
      data: webp.subarray(start, end)
    })
    offset = end + (size & 1)
  }
  return chunks
}

function makeChunk(id, data) {
  const header = Buffer.alloc(8)
  header.write(id, 0, 4, 'ascii')
  header.writeUInt32LE(data.length, 4)
  return data.length & 1
    ? Buffer.concat([header, data, Buffer.from([0])])
    : Buffer.concat([header, data])
}

function getDimensions(chunks) {
  const extended = chunks.find(chunk => chunk.id === 'VP8X')
  if (extended?.data.length >= 10) {
    return {
      width: 1 + extended.data.readUIntLE(4, 3),
      height: 1 + extended.data.readUIntLE(7, 3),
      flags: extended.data[0]
    }
  }

  const lossless = chunks.find(chunk => chunk.id === 'VP8L')
  if (lossless?.data.length >= 5 && lossless.data[0] === 0x2f) {
    const [b1, b2, b3, b4] = lossless.data.subarray(1, 5)
    return {
      width: 1 + (b1 | ((b2 & 0x3f) << 8)),
      height: 1 + ((b2 >> 6) | (b3 << 2) | ((b4 & 0x0f) << 10)),
      flags: b4 & 0x10 ? 0x10 : 0
    }
  }

  const lossy = chunks.find(chunk =>
    chunk.id === 'VP8 '
    && chunk.data.length >= 10
    && chunk.data[3] === 0x9d
    && chunk.data[4] === 0x01
    && chunk.data[5] === 0x2a
  )
  if (lossy) {
    return {
      width: lossy.data.readUInt16LE(6) & 0x3fff,
      height: lossy.data.readUInt16LE(8) & 0x3fff,
      flags: chunks.some(chunk => chunk.id === 'ALPH') ? 0x10 : 0
    }
  }
  throw new Error('Dimensi WebP tidak terbaca.')
}

export function addStickerMetadata(webp) {
  const chunks = readChunks(webp).filter(chunk => chunk.id !== 'EXIF')
  let extended = chunks.find(chunk => chunk.id === 'VP8X')

  if (!extended) {
    const { width, height, flags } = getDimensions(chunks)
    const data = Buffer.alloc(10)
    data[0] = flags | 0x08 | (chunks.some(chunk => chunk.id === 'ANIM') ? 0x02 : 0)
    data.writeUIntLE(width - 1, 4, 3)
    data.writeUIntLE(height - 1, 7, 3)
    extended = { id: 'VP8X', data }
    chunks.unshift(extended)
  } else {
    extended.data = Buffer.from(extended.data)
    extended.data[0] |= 0x08
  }

  chunks.push({ id: 'EXIF', data: createStickerExif() })
  const body = Buffer.concat([
    Buffer.from('WEBP', 'ascii'),
    ...chunks.map(chunk => makeChunk(chunk.id, chunk.data))
  ])
  const riff = Buffer.alloc(8)
  riff.write('RIFF', 0, 4, 'ascii')
  riff.writeUInt32LE(body.length, 4)
  return Buffer.concat([riff, body])
}
