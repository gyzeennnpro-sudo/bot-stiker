import { cli, showCliBanner } from './cli.js'
import 'dotenv/config'
import pino from 'pino'
import path from 'node:path'
import qrcode from 'qrcode-terminal'
import {
  DisconnectReason,
  downloadContentFromMessage,
  getContentType,
  makeWASocket,
  normalizeMessageContent,
  useMultiFileAuthState
} from '@whiskeysockets/baileys'
import saudio from './commands/saudio.js'
import sticker from './commands/sticker.js'

const PREFIX = '.'
const LOGGER = pino({ level: process.env.LOG_LEVEL || 'silent' })
const COMMANDS = new Map(
  [sticker, ...sticker.aliases.map(alias => ({ ...sticker, name: alias })), saudio, ...saudio.aliases.map(alias => ({ ...saudio, name: alias }))]
    .map(command => [command.name, command])
)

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

async function startBot() {
  showCliBanner()
  const authPath = path.resolve('auth')
  const { state, saveCreds } = await useMultiFileAuthState(authPath)

  const sock = makeWASocket({
    auth: state,
    logger: LOGGER
  })

  sock.ev.on('creds.update', saveCreds)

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
  sock.ev.on('connection.update', ({ connection, lastDisconnect, qr }) => {
    if (connection === 'connecting') cli.info('connection', 'Menghubungkan ke WhatsApp...')
    if (connection === 'open') cli.success('connection', 'WhatsApp terhubung.')
    if (qr) {
      cli.info('qr', 'Pindai QR lewat WhatsApp > Perangkat tertaut')
      qrcode.generate(qr, { small: true })
    }
    if (connection === 'close') {
      const status = lastDisconnect?.error?.output?.statusCode
      const reason = lastDisconnect?.error?.message || 'alasan tidak tersedia'
      cli.error('connection', `Terputus${status ? ` (${status})` : ''}: ${reason}`)
      if (status === DisconnectReason.loggedOut) {
        cli.warn('session', 'Sesi keluar. Hapus folder auth dan tautkan ulang.')
        return
      }
      setTimeout(() => {
        startBot().catch(error => console.error('[reconnect]', error))
      }, 2000)
    }
  })
}

startBot().catch(error => {
  console.error('[startup]', error)
  process.exitCode = 1
})
