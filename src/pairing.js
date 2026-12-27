import crypto from 'node:crypto'
import readline from 'node:readline'
import { cli, paint, stdoutIsTTY } from './cli.js'

export const PAIRING_CODE_TTL_MS = 60_000

const ANSI_PATTERN = /\x1b\[[0-9;]*m/g
const visibleLength = text => String(text).replace(ANSI_PATTERN, '').length

function renderBox({ title, rows = [], minWidth = 56, borderColor = 'purple', titleColor = 'pink' }) {
  const normalizedRows = rows.map(row => (typeof row === 'string' ? { text: row } : row))
  const contentWidth = Math.max(
    minWidth,
    ...[title, ...normalizedRows.map(row => row.text)].map(text => visibleLength(text) + 4)
  )
  const horizontalBorder = (left, right) => paint(borderColor, `${left}${'─'.repeat(contentWidth)}${right}`)
  const lines = [horizontalBorder('╭', '╮')]

  const titlePadding = contentWidth - visibleLength(title)
  const titleLeft = Math.floor(titlePadding / 2)
  const titleRight = titlePadding - titleLeft
  lines.push(
    paint(borderColor, '│')
    + ' '.repeat(titleLeft)
    + paint(titleColor, title)
    + ' '.repeat(titleRight)
    + paint(borderColor, '│')
  )
  lines.push(horizontalBorder('├', '┤'))

  for (const row of normalizedRows) {
    const length = visibleLength(row.text)
    const leftPadding = row.center ? Math.floor((contentWidth - length) / 2) : 2
    const rightPadding = contentWidth - length - leftPadding
    lines.push(
      paint(borderColor, '│')
      + ' '.repeat(leftPadding)
      + row.text
      + ' '.repeat(rightPadding)
      + paint(borderColor, '│')
    )
  }
  lines.push(horizontalBorder('╰', '╯'))
  return lines.map(line => `  ${line}`).join('\n')
}

export function showPairingMenu() {
  const option = (number, label, detail) =>
    `${paint('green', `[${number}]`)}  ${paint('white', label.padEnd(12))}  ${paint('gray', '·')}  ${paint('gray', detail)}`
  const rows = [
    option(1, 'Kode Pairing', '8 digit · berlaku 1 menit'),
    option(2, 'QR Code', 'pairing.png · hapus otomatis saat terhubung')
  ]
  console.log('')
  console.log(renderBox({ title: 'METODE PAIRING WHATSAPP', rows, minWidth: 62 }))
  console.log('')
}

export function normalizePhoneNumber(input) {
  const digits = String(input ?? '').replace(/\D/g, '')
  if (digits.startsWith('0')) return `62${digits.slice(1)}`
  return digits
}

export function isValidPhoneNumber(phone) {
  return /^628\d{5,12}$/.test(phone)
}

export function generatePairingCode() {
  return crypto.randomInt(0, 100_000_000).toString().padStart(8, '0')
}

function createPrompter() {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: false })
  const queuedLines = []
  const pendingAsks = []
  let closed = false

  const finishPending = (pending, line) => {
    if (!process.stdin.isTTY) process.stdout.write('\n')
    pending.resolve(line)
  }

  rl.on('line', line => {
    const pending = pendingAsks.shift()
    if (pending) finishPending(pending, line)
    else queuedLines.push(line)
  })

  const inputClosedError = () => Object.assign(
    new Error('Input terminal ditutup sebelum pairing selesai.'),
    { code: 'INPUT_CLOSED' }
  )

  rl.on('close', () => {
    closed = true
    if (!pendingAsks.length) return
    process.stdout.write('\n')
    while (pendingAsks.length) {
      pendingAsks.shift().reject(inputClosedError())
    }
  })

  return {
    ask(question) {
      if (closed && !queuedLines.length) return Promise.reject(inputClosedError())
      process.stdout.write(question)
      if (queuedLines.length) {
        const line = queuedLines.shift()
        if (!process.stdin.isTTY) process.stdout.write('\n')
        return Promise.resolve(line)
      }
      return new Promise((resolve, reject) => pendingAsks.push({ resolve, reject }))
    },
    close() {
      rl.close()
      process.stdin.pause()
    }
  }
}

export async function askPairingChoice() {
  const prompter = createPrompter()
  try {
    showPairingMenu()
    let method = null
    while (!method) {
      const answer = (await prompter.ask(`  ${paint('blue', '›')} ${paint('white', 'Pilih metode pairing [1/2]: ')}`)).trim()
      if (answer === '1') method = 'code'
      else if (answer === '2') method = 'qr'
      else cli.error('opsi', 'Pilihan tidak valid. Ketik 1 untuk Kode Pairing atau 2 untuk QR Code.')
    }

    let phone = null
    if (method === 'code') {
      while (!phone) {
        const answer = (await prompter.ask(`  ${paint('blue', '›')} ${paint('white', 'Nomor WhatsApp (format 628XXXXX): ')}`)).trim()
        const normalized = normalizePhoneNumber(answer)
        if (isValidPhoneNumber(normalized)) {
          phone = normalized
        } else {
          cli.error('nomor', 'Format salah. Gunakan format 628XXXXX (contoh: 6281234567890).')
        }
      }
      cli.success('opsi', `Kode Pairing · nomor ${phone}`)
    } else {
      cli.success('opsi', 'QR Code · file pairing.png di folder utama bot')
    }
    console.log('')
    return { method, phone }
  } finally {
    prompter.close()
  }
}

export function showPairingCodePanel({ phone, code, ttlMs = PAIRING_CODE_TTL_MS, onExpire }) {
  const rows = [
    '',
    { text: paint('green', `${code.slice(0, 4)}  -  ${code.slice(4)}`), center: true },
    '',
    '1. Buka WhatsApp › Perangkat Tertaut',
    '2. Ketuk "Tautkan Perangkat"',
    '3. Pilih "Tautkan dengan nomor telepon"',
    '4. Masukkan 8 digit kode di atas',
    '',
    `${paint('gray', 'Nomor')} : ${paint('white', phone)}`
  ]
  console.log('')
  console.log(renderBox({ title: 'KODE PAIRING WHATSAPP', rows, minWidth: 60 }))

  const startedAt = Date.now()
  let stopped = false
  let interval = null
  let expireTimer = null

  const countdownLine = remainingMs => {
    const totalSeconds = Math.max(0, Math.ceil(remainingMs / 1000))
    const minutes = String(Math.floor(totalSeconds / 60)).padStart(2, '0')
    const seconds = String(totalSeconds % 60).padStart(2, '0')
    const ratio = Math.max(0, Math.min(1, remainingMs / ttlMs))
    const barWidth = 24
    const filled = Math.round(ratio * barWidth)
    const color = ratio > 0.5 ? 'green' : ratio > 0.2 ? 'yellow' : 'red'
    const bar = `${paint(color, '█'.repeat(filled))}${paint('gray', '░'.repeat(barWidth - filled))}`
    return `  ${paint(color, '●')} ${paint('gray', 'Berlaku')} ${paint('white', `${minutes}:${seconds}`)}  ${bar}`
  }

  const clearCountdownLine = () => {
    if (stdoutIsTTY) process.stdout.write('\r\x1b[2K')
  }

  if (stdoutIsTTY) {
    process.stdout.write(countdownLine(ttlMs))
    interval = setInterval(() => {
      if (stopped) return
      const remaining = Math.max(0, ttlMs - (Date.now() - startedAt))
      process.stdout.write(`\r\x1b[2K${countdownLine(remaining)}`)
    }, 200)
  } else {
    console.log(countdownLine(ttlMs))
  }

  expireTimer = setTimeout(() => {
    if (stopped) return
    stopped = true
    clearInterval(interval)
    clearCountdownLine()
    onExpire?.()
  }, ttlMs)

  return {
    stop() {
      if (stopped) return
      stopped = true
      clearInterval(interval)
      clearTimeout(expireTimer)
      clearCountdownLine()
    }
  }
}

export function showQrPanel() {
  const rows = [
    '',
    `${paint('gray', 'File')}    : ${paint('white', 'pairing.png')}`,
    `${paint('gray', 'Lokasi')}  : ${paint('white', 'folder utama bot')}`,
    '',
    '1. Buka WhatsApp › Perangkat Tertaut',
    '2. Ketuk "Tautkan Perangkat"',
    '3. Scan QR Code dari file pairing.png',
    '',
    paint('gray', 'pairing.png otomatis dihapus setelah terhubung.')
  ]
  console.log('')
  console.log(renderBox({ title: 'QR CODE PAIRING', rows, minWidth: 58 }))

  let active = false
  let finished = false
  return {
    status(message) {
      if (finished) return
      const line = `  ${paint('green', '●')} ${paint('gray', message)}`
      if (stdoutIsTTY) process.stdout.write(`\r\x1b[2K${line}`)
      else if (!active) console.log(line)
      active = true
    },
    stop() {
      if (finished) return
      finished = true
      if (active && stdoutIsTTY) process.stdout.write('\r\x1b[2K')
      active = false
    }
  }
}
