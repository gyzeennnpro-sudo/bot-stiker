const enabled = Boolean(process.stdout.isTTY) && process.env.NO_COLOR !== '1'
export const stdoutIsTTY = Boolean(process.stdout.isTTY)

const ansi = enabled
  ? {
      reset: '\x1b[0m',
      pink: '\x1b[38;5;213m',
      purple: '\x1b[38;5;141m',
      blue: '\x1b[38;5;117m',
      white: '\x1b[38;5;255m',
      gray: '\x1b[38;5;245m',
      green: '\x1b[38;5;120m',
      yellow: '\x1b[38;5;221m',
      red: '\x1b[38;5;203m'
    }
  : Object.fromEntries(['reset', 'pink', 'purple', 'blue', 'white', 'gray', 'green', 'yellow', 'red'].map(key => [key, '']))

export const paint = (color, text) => `${ansi[color]}${text}${ansi.reset}`

function pad(label, width = 13) {
  return label.toLowerCase().padEnd(width)
}

export const cli = {
  info: (label, detail = '') => console.log(`  ${paint('blue', '›')} ${paint('gray', pad(label))} ${paint('white', detail)}`),
  success: (label, detail = '') => console.log(`  ${paint('green', '✓')} ${paint('gray', pad(label))} ${paint('white', detail)}`),
  warn: (label, detail = '') => console.log(`  ${paint('yellow', '!')} ${paint('gray', pad(label))} ${paint('yellow', detail)}`),
  error: (label, detail = '') => console.log(`  ${paint('red', '✗')} ${paint('gray', pad(label))} ${paint('red', detail)}`),
  system: (label, detail = '') => console.log(`  ${paint('gray', '·')} ${paint('gray', pad(label))} ${paint('gray', detail)}`)
}

export function showCliBanner() {
  const title = [
    '██████╗  ██████╗ ████████╗',
    '██╔══██╗██╔═══██╗╚══██╔══╝',
    '██████╔╝██║   ██║   ██║',
    '██╔══██╗██║   ██║   ██║',
    '██████╔╝╚██████╔╝   ██║',
    '╚═════╝  ╚═════╝    ╚═╝'
  ]
  console.log('')
  title.forEach((line, index) => {
    const color = index < 2 ? 'pink' : index < 4 ? 'purple' : 'blue'
    console.log(paint(color, line))
  })
  console.log('')
  console.log(`  ${paint('pink', 'BOT STIKER')} ${paint('gray', '—')} ${paint('blue', 'ALFARI DEV')}`)
  console.log(`  ${paint('gray', 'Status')}  ${paint('green', '● ONLINE READY')}`)
  console.log('')
}
