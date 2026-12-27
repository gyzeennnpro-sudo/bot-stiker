const originalLog = console.log.bind(console)
const FONT = {
  B: ['██████╗ ', '██╔══██╗', '██████╔╝', '██╔══██╗', '██████╔╝', '╚═════╝ '],
  E: ['███████╗', '██╔════╝', '█████╗  ', '██╔══╝  ', '███████╗', '╚══════╝'],
  I: ['██╗', '██║', '██║', '██║', '██║', '╚═╝'],
  K: ['██╗  ██╗', '██║ ██╔╝', '█████╔╝ ', '██╔═██╗ ', '██║  ██╗', '╚═╝  ╚═╝'],
  O: [' ██████╗', '██╔═══██╗', '██║   ██║', '██║   ██║', '╚██████╔╝', ' ╚═════╝ '],
  R: ['██████╗ ', '██╔══██╗', '██████╔╝', '██╔══██╗', '██║  ██║', '╚═╝  ╚═╝'],
  S: ['███████╗', '██╔════╝', '███████╗', '╚════██║', '███████║', '╚══════╝'],
  T: ['████████╗', '╚══██╔══╝', '   ██║   ', '   ██║   ', '   ██║   ', '   ╚═╝   ']
}

function renderTitle(text) {
  return Array.from({ length: 6 }, (_, row) =>
    [...text].map(character => character === ' ' ? '  ' : FONT[character][row]).join('  ')
  ).join('\n')
}

console.log = (...args) => {
  const message = args[0]
  if (typeof message === 'string' && message.includes('█████╗')) {
    console.log = originalLog
    const label = '⚡  ALFARI DEV  ⚡'
    const width = 34
    const padding = Math.floor((width - label.length) / 2)
    const rightPadding = width - label.length - padding
    const border = '═'.repeat(width)
    originalLog(`\n${renderTitle('BOT STIKER')}\n\n╔${border}╗\n║${' '.repeat(padding)}${label}${' '.repeat(rightPadding)}║\n╚${border}╝\n\nStatus  : ONLINE READY\n`)
    return
  }
  originalLog(...args)
}
