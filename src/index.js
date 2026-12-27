import 'dotenv/config'
import { cli, showCliBanner } from './cli.js'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import pino from 'pino'
import QRCode from 'qrcode'
import {
  DisconnectReason,
  downloadContentFromMessage,
  getContentType,
  makeWASocket,
  normalizeMessageContent,
  useMultiFileAuthState
} from '@whiskeysockets/baileys'
import {
  PAIRING_CODE_TTL_MS,
  askPairingChoice,
  generatePairingCode,
  showPairingCodePanel,
  showQrPanel
} from './pairing.js'
import saudio from './commands/saudio.js'
import sticker from './commands/sticker.js'

const PREFIX = '.'
const LOGGER = pino({ level: process.env.LOG_LEVEL || 'silent' })
const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const AUTH_DIR = path.join(ROOT_DIR, 'auth')
const QR_PATH = path.join(ROOT_DIR, 'pairing.png')
const RECONNECT_DELAY_MS = 2000
const FORCE_PAIRING = process.argv.includes('--pair')
const COMMANDS = new Map(
  [sticker, ...sticker.aliases.map(alias => ({ ...sticker, name: alias })), saudio, ...saudio.aliases.map(alias => ({ ...saudio, name: alias }))]
    .map(command => [command.name, command])
)

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

function isSessionReady(creds) {
  return Boolean(creds?.me?.id && creds?.account && creds?.signalIdentities?.length)
}

function localClock(date = new Date()) {
  return [date.getHours(), date.getMinutes(), date.getSeconds()]
    .map(value => String(value).padStart(2, '0'))
    .join(':')
}

async function hasStoredSession() {
  try {
    const { state } = await useMultiFileAuthState(AUTH_DIR)
    return isSessionReady(state.creds)
  } catch (error) {
    cli.warn('auth', `Gagal membaca sesi tersimpan: ${error.message}`)
    return false
  }
}

async function clearAuthDir() {
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      await fs.rm(AUTH_DIR, { recursive: true, force: true })
      return
    } catch (error) {
      if (attempt === 3) throw error
      await sleep(200)
    }
  }
}

async function removePairingQr() {
  try {
    await fs.unlink(QR_PATH)
    return true
  } catch (error) {
    if (error.code === 'ENOENT') return false
    cli.warn('qr', `Gagal menghapus pairing.png: ${error.message}`)
    return false
  }
}

async function saveQrImage(qr) {
  await QRCode.toFile(QR_PATH, qr, {
    type: 'png',
    width: 640,
    margin: 2,
    errorCorrectionLevel: 'M',
    color: { dark: '#000000', light: '#ffffff' }
  })
}

function bindCredsSaver(sock, saveCreds) {
  let pending = Promise.resolve()
  sock.ev.on('creds.update', () => {
    pending = pending.then(() => saveCreds()).catch(error => {
      console.error('[auth] Gagal menyimpan kredensial:', error)
    })
  })
  return { flush: () => pending }
}

async function endSocket(sock) {
  try {
    await sock.end()
  } catch (error) {
    console.error('[socket] Gagal menutup koneksi:', error)
  }
}

async function finalizePairSuccess(creds, saveCreds) {
  await creds.flush()
  await saveCreds().catch(error => console.error('[auth] Gagal menyimpan kredensial:', error))
  cli.success('pairing', 'Perangkat berhasil ditautkan.')
  const removed = await removePairingQr()
  if (removed) cli.success('qr', 'pairing.png dihapus otomatis.')
}

async function mediaToBuffer(mediaMessage, type) {
  const stream = await downloadContentFromMessage(mediaMessage, type)
  const chunks = []
  for await (const chunk of stream) chunks.push(chunk)
  return Buffer.concat(chunks)
}

function getMedia(content) {
  const normalized = normalizeMessageContent(content) || content
  const type = getContentType(normalized)
  if (type !== 'videoMessage' && type !== 'audioMessage' && type !== 'imageMessage') return null

  const mediaMessage = normalized[type]
  return {
    mime: mediaMessage.mimetype || (type === 'videoMessage' ? 'video/mp4' : type === 'imageMessage' ? 'image/jpeg' : 'audio/ogg'),
    msg: mediaMessage,
    image: type === 'imageMessage',
    download: () => mediaToBuffer(mediaMessage, type === 'videoMessage' ? 'video' : type === 'imageMessage' ? 'image' : 'audio')
  }
}

async function handleMessage(sock, rawMessage) {
  if (!rawMessage.message || rawMessage.key.fromMe) return
  const content = normalizeMessageContent(rawMessage.message) || rawMessage.message
  const type = getContentType(content)
  const body = content?.conversation
    || content?.extendedTextMessage?.text
    || content?.imageMessage?.caption
    || content?.videoMessage?.caption
    || content?.documentMessage?.caption
    || ''

  if (typeof body !== 'string' || !body.startsWith(PREFIX)) return

  const [commandName, ...args] = body.slice(PREFIX.length).trim().split(/\s+/)
  if (!commandName) return
  const command = COMMANDS.get(commandName.toLowerCase())
  if (!command) return
  console.log(`[command] Menjalankan .${commandName.toLowerCase()}`)

  const contextInfo = content?.[type]?.contextInfo
  const quotedContent = contextInfo?.quotedMessage
  const m = {
    chat: rawMessage.key.remoteJid,
    args,
    ...getMedia(content),
    quoted: quotedContent ? getMedia(quotedContent) : null,
    raw: rawMessage
  }
  const reply = text => sock.sendMessage(m.chat, { text }, { quoted: rawMessage })

  try {
    await command.run({ sock, m, reply })
  } catch (error) {
    console.error('[command]', error)
    await reply(`❌ Gagal menjalankan perintah: ${error.message}`)
  }
}

function attachMessageHandler(sock) {
  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    cli.info('messages', `type=${type}, jumlah=${messages.length}`)
    if (type !== 'notify') return
    for (const message of messages) {
      try {
        await handleMessage(sock, message)
      } catch (error) {
        console.error('[message]', error)
      }
    }
  })
}

async function runSession() {
  const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR)
  const sock = makeWASocket({
    auth: state,
    logger: LOGGER
  })
  const creds = bindCredsSaver(sock, saveCreds)
  attachMessageHandler(sock)

  return new Promise(resolve => {
    let settled = false

    const finish = async (result, { end = false } = {}) => {
      if (settled) return
      settled = true
      if (end) await endSocket(sock)
      await creds.flush()
      resolve(result)
    }

    sock.ev.on('connection.update', ({ connection, lastDisconnect, qr }) => {
      if (settled) return
      if (connection === 'connecting') cli.info('connection', 'Menghubungkan ke WhatsApp...')
      if (qr) {
        cli.warn('session', 'Sesi tersimpan tidak dapat digunakan. Mengulang pairing...')
        void finish({ type: 'reauth' }, { end: true })
        return
      }
      if (connection === 'open') {
        cli.success('connection', 'WhatsApp terhubung.')
        void removePairingQr().then(removed => {
          if (removed) cli.success('qr', 'pairing.png dihapus otomatis.')
        })
      }
      if (connection === 'close') {
        const status = lastDisconnect?.error?.output?.statusCode
        const reason = lastDisconnect?.error?.message || 'alasan tidak tersedia'
        cli.error('connection', `Terputus${status ? ` (${status})` : ''}: ${reason}`)
        void finish({ type: 'closed', status, reason })
      }
    })
  })
}

async function runQrAttempt() {
  const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR)
  const sock = makeWASocket({
    auth: state,
    logger: LOGGER
  })
  const creds = bindCredsSaver(sock, saveCreds)

  return new Promise(resolve => {
    let settled = false
    let paired = false
    let pairedPromise = null
    let pairedFallback = null
    let panel = null
    let qrQueue = Promise.resolve()
    let announcedConnecting = false

    const finish = async (result, { end = false } = {}) => {
      if (settled) return
      settled = true
      clearTimeout(pairedFallback)
      panel?.stop()
      if (pairedPromise) await pairedPromise
      await qrQueue
      if (end) await endSocket(sock)
      await removePairingQr()
      await creds.flush()
      resolve(result)
    }

    const markPaired = () => {
      if (paired) return pairedPromise
      paired = true
      panel?.stop()
      pairedPromise = (async () => {
        await qrQueue
        await finalizePairSuccess(creds, saveCreds)
      })()
      pairedFallback = setTimeout(() => {
        void finish({ type: 'paired' }, { end: true })
      }, 8000)
      return pairedPromise
    }

    const queueQrImage = qr => {
      qrQueue = qrQueue
        .then(async () => {
          if (settled || paired) return
          await saveQrImage(qr)
          if (settled || paired) {
            await removePairingQr()
            return
          }
          if (!panel) panel = showQrPanel()
          panel.status(`QR aktif · diperbarui ${localClock()} · menunggu dipindai...`)
        })
        .catch(error => {
          cli.error('qr', `Gagal menyimpan pairing.png: ${error.message}`)
        })
    }

    sock.ev.on('connection.update', ({ connection, lastDisconnect, qr, isNewLogin }) => {
      if (settled) return
      if (connection === 'connecting' && !announcedConnecting) {
        announcedConnecting = true
        cli.info('connection', 'Menghubungkan ke WhatsApp...')
      }
      if (qr) queueQrImage(qr)
      if (isNewLogin) {
        void markPaired()
        return
      }
      if (connection === 'close') {
        if (paired) {
          void finish({ type: 'paired' })
        } else {
          const status = lastDisconnect?.error?.output?.statusCode
          const reason = lastDisconnect?.error?.message || 'alasan tidak tersedia'
          void finish({ type: 'closed', status, reason })
        }
        return
      }
      if (connection === 'open') {
        void (async () => {
          await markPaired()
          await finish({ type: 'paired' }, { end: true })
        })()
      }
    })
  })
}

async function runCodeAttempt(phone) {
  const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR)
  const sock = makeWASocket({
    auth: state,
    logger: LOGGER
  })
  const creds = bindCredsSaver(sock, saveCreds)

  return new Promise(resolve => {
    let settled = false
    let paired = false
    let pairedPromise = null
    let pairedFallback = null
    let requesting = false
    let countdown = null

    const finish = async (result, { end = false } = {}) => {
      if (settled) return
      settled = true
      countdown?.stop()
      clearTimeout(pairedFallback)
      if (pairedPromise) await pairedPromise
      if (end) await endSocket(sock)
      await creds.flush()
      resolve(result)
    }

    const markPaired = () => {
      if (paired) return pairedPromise
      paired = true
      countdown?.stop()
      countdown = null
      pairedPromise = finalizePairSuccess(creds, saveCreds)
      pairedFallback = setTimeout(() => {
        void finish({ type: 'paired' }, { end: true })
      }, 8000)
      return pairedPromise
    }

    sock.ev.on('connection.update', ({ connection, lastDisconnect, qr, isNewLogin }) => {
      if (settled) return
      if (connection === 'connecting') cli.info('connection', `Menghubungkan ke WhatsApp (${phone})...`)
      if (isNewLogin) {
        void markPaired()
        return
      }
      if (qr && !requesting && !paired && !countdown) {
        requesting = true
        const code = generatePairingCode()
        void (async () => {
          try {
            const issuedCode = await sock.requestPairingCode(phone, code)
            requesting = false
            if (settled || paired) return
            countdown = showPairingCodePanel({
              phone,
              code: issuedCode,
              ttlMs: PAIRING_CODE_TTL_MS,
              onExpire: () => {
                if (settled || paired) return
                void finish({ type: 'expired' }, { end: true })
              }
            })
          } catch (error) {
            requesting = false
            if (settled || paired) return
            await finish({ type: 'codeError', error }, { end: true })
          }
        })()
      }
      if (connection === 'close') {
        if (paired) {
          void finish({ type: 'paired' })
        } else {
          const status = lastDisconnect?.error?.output?.statusCode
          const reason = lastDisconnect?.error?.message || 'alasan tidak tersedia'
          void finish({ type: 'closed', status, reason })
        }
        return
      }
      if (connection === 'open') {
        if (paired) {
          void finish({ type: 'paired' }, { end: true })
        } else {
          void (async () => {
            await markPaired()
            await finish({ type: 'paired' }, { end: true })
          })()
        }
      }
    })
  })
}

async function runPairingFlow({ method, phone }) {
  if (method === 'qr') {
    while (true) {
      const outcome = await runQrAttempt()
      if (outcome.type === 'paired') return
      const detail = outcome.reason ? `: ${outcome.reason}` : ''
      cli.warn('connection', `QR belum terpindai (koneksi ditutup${detail}). Menyiapkan QR baru...`)
      await sleep(RECONNECT_DELAY_MS)
    }
  }

  const ttlSeconds = Math.round(PAIRING_CODE_TTL_MS / 1000)
  let attempt = 0
  while (true) {
    attempt += 1
    await clearAuthDir()
    const outcome = await runCodeAttempt(phone)
    if (outcome.type === 'paired') return
    if (outcome.type === 'expired') {
      cli.warn('pairing', `Kode #${attempt} kedaluwarsa setelah ${ttlSeconds} detik. Membuat kode baru...`)
      continue
    }
    if (outcome.type === 'codeError') {
      cli.error('pairing', `Gagal meminta kode pairing: ${outcome.error?.message || outcome.error}`)
      cli.info('pairing', 'Mencoba lagi dalam 3 detik...')
      await sleep(3000)
      continue
    }
    cli.warn('connection', `Terputus sebelum pairing selesai${outcome.status ? ` (${outcome.status})` : ''}: ${outcome.reason || 'alasan tidak tersedia'}`)
    await sleep(RECONNECT_DELAY_MS)
  }
}

async function main() {
  showCliBanner()
  const hasSession = !FORCE_PAIRING && await hasStoredSession()
  let step = hasSession ? 'session' : 'pairing'

  while (true) {
    if (step === 'pairing') {
      const choice = await askPairingChoice()
      await clearAuthDir()
      await removePairingQr()
      await runPairingFlow(choice)
      step = 'session'
      continue
    }

    const outcome = await runSession()
    if (outcome.type === 'reauth') {
      await clearAuthDir()
      step = 'pairing'
      continue
    }
    if (outcome.status === DisconnectReason.loggedOut) {
      cli.warn('session', 'Sesi keluar. Hapus sesi lama dan tautkan ulang perangkat.')
      await clearAuthDir()
      step = 'pairing'
      continue
    }
    await sleep(RECONNECT_DELAY_MS)
    step = 'session'
  }
}

main().catch(error => {
  if (error?.code === 'INPUT_CLOSED') {
    cli.warn('input', error.message)
  } else {
    console.error('[startup]', error)
  }
  process.exitCode = 1
})
