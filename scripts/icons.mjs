// Draws Riff's icon and writes every size the apps and the website need.
//
//   npx electron scripts/icons.mjs        (on Linux without a screen: xvfb-run -a npx electron --no-sandbox scripts/icons.mjs)
//
// The icon is the app's cassette: a blue plate, a paper label with its stripes,
// one pink reel and one yellow reel. Below 64 px the detail turns to mud, so
// small sizes use a second drawing made of whole pixels on a 16 x 16 grid.
// Electron does the drawing because it is already here.

import { app, BrowserWindow } from 'electron'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const PAPER = '#f3efe6'
const BLUE = '#0a6db3'
const PINK = '#ff48b0'
const YELLOW = '#ffbe14'
const PURPLE = '#4a2c92'
const r1 = (n) => Math.round(n * 10) / 10

// "Riff" in Shrikhand (SIL Open Font License), as outlines so no font is needed. 1000 units to the em.
const RIFF =
  'M593 -332Q641 -328 665 -304Q689 -280 689 -241Q689 -226 684 -204L673 -155Q671 -145 671 -141Q671 -128 677 -122Q683 -115 694 -115Q715 -115 724 -109Q734 -103 731 -87Q727 -64 707 -42Q687 -20 650 -6Q614 9 562 9Q496 9 457 -20Q418 -50 418 -105Q418 -126 424 -150L440 -214Q444 -227 444 -241Q444 -264 428 -274Q413 -284 379 -284H341L295 -118Q293 -112 293 -103Q293 -89 300 -79Q307 -69 319 -58Q328 -51 333 -44Q338 -38 338 -31Q338 -14 322 -7Q306 0 275 0H24Q-2 0 -15 -10Q-28 -19 -24 -36Q-22 -45 -16 -50Q-11 -56 0 -63Q17 -73 27 -84Q37 -95 43 -118L165 -549Q169 -562 169 -574Q169 -585 166 -592Q162 -600 156 -610Q147 -623 147 -631Q147 -634 149 -642Q153 -655 166 -660Q180 -666 208 -666H543Q612 -666 664 -645Q715 -624 742 -588Q770 -551 770 -505Q770 -484 764 -463Q748 -405 704 -372Q660 -340 593 -332ZM513 -508Q513 -561 455 -561H413L369 -384H411Q450 -384 472 -403Q495 -422 508 -473Q513 -496 513 -508ZM1131 -447Q1131 -424 1124 -403L1032 -104Q1029 -92 1029 -83Q1029 -70 1034 -62Q1039 -55 1048 -48Q1055 -41 1058 -36Q1061 -32 1059 -25Q1054 -12 1039 -6Q1024 0 993 0H765Q739 0 727 -8Q715 -17 719 -31Q723 -43 740 -52Q755 -60 765 -71Q775 -82 782 -106L869 -395Q872 -404 872 -410Q872 -421 867 -428Q862 -434 852 -441Q842 -449 838 -455Q834 -461 837 -471Q843 -494 900 -512Q957 -529 1019 -529Q1077 -529 1104 -507Q1131 -485 1131 -447ZM1177 -662Q1177 -636 1164 -611Q1150 -586 1126 -570Q1101 -555 1071 -555Q1033 -555 1008 -580Q982 -606 981 -644Q981 -669 994 -694Q1007 -718 1031 -734Q1055 -750 1086 -750Q1125 -750 1151 -724Q1177 -699 1177 -662ZM1747 -627Q1747 -589 1716 -568Q1684 -548 1633 -548Q1586 -548 1560 -571Q1534 -594 1534 -628Q1534 -649 1547 -672Q1517 -672 1497 -658Q1477 -643 1466 -608Q1460 -586 1460 -567Q1460 -543 1468 -530Q1477 -516 1493 -516H1552Q1604 -516 1604 -484Q1604 -480 1602 -472Q1596 -450 1578 -439Q1559 -428 1522 -428H1492L1393 -104Q1390 -92 1390 -83Q1390 -70 1395 -62Q1400 -55 1409 -48Q1416 -41 1419 -36Q1422 -32 1420 -25Q1415 -12 1400 -6Q1385 0 1354 0H1126Q1100 0 1088 -8Q1076 -17 1080 -31Q1084 -43 1101 -52Q1116 -60 1126 -71Q1136 -82 1143 -106L1221 -362Q1226 -377 1226 -393Q1226 -413 1218 -424Q1209 -436 1192 -450Q1181 -459 1176 -466Q1170 -472 1170 -481Q1169 -500 1184 -508Q1198 -516 1239 -516H1264Q1257 -541 1257 -566Q1257 -591 1266 -618Q1285 -669 1348 -704Q1410 -739 1533 -739Q1640 -739 1694 -706Q1747 -674 1747 -627ZM2163 -627Q2163 -589 2132 -568Q2100 -548 2049 -548Q2002 -548 1976 -571Q1950 -594 1950 -628Q1950 -649 1963 -672Q1933 -672 1913 -658Q1893 -643 1882 -608Q1876 -586 1876 -567Q1876 -543 1884 -530Q1893 -516 1909 -516H1968Q2020 -516 2020 -484Q2020 -480 2018 -472Q2012 -450 1994 -439Q1975 -428 1938 -428H1908L1809 -104Q1806 -92 1806 -83Q1806 -70 1811 -62Q1816 -55 1825 -48Q1832 -41 1835 -36Q1838 -32 1836 -25Q1831 -12 1816 -6Q1801 0 1770 0H1542Q1516 0 1504 -8Q1492 -17 1496 -31Q1500 -43 1517 -52Q1532 -60 1542 -71Q1552 -82 1559 -106L1637 -362Q1642 -377 1642 -393Q1642 -413 1634 -424Q1625 -436 1608 -450Q1597 -459 1592 -466Q1586 -472 1586 -481Q1585 -500 1600 -508Q1614 -516 1655 -516H1680Q1673 -541 1673 -566Q1673 -591 1682 -618Q1701 -669 1764 -704Q1826 -739 1949 -739Q2056 -739 2110 -706Q2163 -674 2163 -627Z'

/** A reel: petals of tape in one ink on bare paper, with the toothed hub in the middle. */
function reel(cx, cy, ink) {
  // Each petal is a wedge with a round end, like the bass notes on the reels in the app (lib/reel.ts).
  const petals = 8
  const half = (Math.PI / petals) * 0.86
  const [inner, outer] = [62, 180]
  const mid = outer / (1 + Math.sin(half))
  const at = (r, side) => `${r1(side * r * Math.sin(half))} ${r1(-r * Math.cos(half))}`
  const cap = r1(mid * Math.sin(half))
  const petal = (i) => `<path d="M${at(inner, -1)}L${at(mid, -1)}A${cap} ${cap} 0 0 1 ${at(mid, 1)}L${at(inner, 1)}A${inner} ${inner} 0 0 0 ${at(inner, -1)}Z" transform="rotate(${(i * 360) / petals})"/>`
  const teeth = [0, 60, 120, 180, 240, 300].map((a) => `<rect x="-7" y="-34" width="14" height="18" transform="rotate(${a})"/>`).join('')
  return `<g transform="translate(${cx} ${cy})">
    <circle r="192" fill="${PAPER}"/>
    <g fill="${ink}">${Array.from({ length: petals }, (_, i) => petal(i)).join('')}</g>
    <circle r="40" fill="none" stroke="${BLUE}" stroke-width="15"/>
    <g fill="${BLUE}">${teeth}</g>
  </g>`
}

/** Purple dots growing towards the bottom edge, as if a second plate had been printed there. */
function halftone() {
  const dots = []
  const pitch = 34
  for (let row = 0; row < 14; row++) {
    for (let col = -1; col < 31; col++) {
      const x = col * pitch + (row % 2 ? pitch / 2 : 0)
      const y = 1000 - row * pitch * 0.9
      const r = 15.5 * (1 - row / 14)
      if (r > 1.5) dots.push(`<circle cx="${r1(x)}" cy="${r1(y)}" r="${r1(r)}"/>`)
    }
  }
  return `<g fill="${PURPLE}">${dots.join('')}</g>`
}

const LARGE = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 1000">
  <defs><clipPath id="plate"><rect width="1000" height="1000" rx="224"/></clipPath></defs>
  <g clip-path="url(#plate)">
    <rect width="1000" height="1000" fill="${BLUE}"/>
    ${halftone()}
    <rect x="96" y="112" width="808" height="322" rx="44" fill="${PAPER}"/>
    <rect x="96" y="352" width="808" height="24" fill="${PINK}"/>
    <rect x="96" y="388" width="808" height="24" fill="${YELLOW}"/>
    <path d="${RIFF}" fill="${PINK}" transform="translate(247 322) scale(0.248)"/>
    <path d="${RIFF}" fill="${PURPLE}" transform="translate(239 315) scale(0.248)"/>
    ${reel(288, 676, PINK)}
    ${reel(712, 676, YELLOW)}
  </g>
</svg>
`

const SMALL = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16">
  <rect width="16" height="16" rx="3.5" fill="${BLUE}"/>
  <path d="M2 3a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v3H2z" fill="${PAPER}"/>
  <path d="M2 5h12v1H2z" fill="${PINK}"/>
  <circle cx="4.9" cy="10.8" r="2.9" fill="${PINK}"/>
  <circle cx="11.1" cy="10.8" r="2.9" fill="${YELLOW}"/>
  <circle cx="4.9" cy="10.8" r="1" fill="${BLUE}"/>
  <circle cx="11.1" cy="10.8" r="1" fill="${BLUE}"/>
</svg>
`

/** PNG of `size` pixels, with the drawing inside a margin (a share of the size). */
const draw = (win, size, margin = 0, svg = size < 64 ? SMALL : LARGE) => win.webContents.executeJavaScript(`(async () => {
  const img = new Image()
  img.src = 'data:image/svg+xml;base64,' + ${JSON.stringify(Buffer.from(svg).toString('base64'))}
  await img.decode()
  const c = document.createElement('canvas')
  c.width = c.height = ${size}
  const g = c.getContext('2d')
  const m = Math.round(${size * margin})
  g.drawImage(img, m, m, ${size} - 2 * m, ${size} - 2 * m)
  return c.toDataURL('image/png').split(',')[1]
})()`).then((b64) => Buffer.from(b64, 'base64'))

/** Windows: a small table, then the PNGs. */
function ico(pngs) {
  const head = Buffer.alloc(6 + 16 * pngs.length)
  head.writeUInt16LE(1, 2)
  head.writeUInt16LE(pngs.length, 4)
  let offset = head.length
  pngs.forEach(([size, png], i) => {
    const at = 6 + 16 * i
    head[at] = head[at + 1] = size % 256
    head.writeUInt16LE(1, at + 4)
    head.writeUInt16LE(32, at + 6)
    head.writeUInt32LE(png.length, at + 8)
    head.writeUInt32LE(offset, at + 12)
    offset += png.length
  })
  return Buffer.concat([head, ...pngs.map(([, png]) => png)])
}

/** macOS: named chunks, each a PNG. */
function icns(chunks) {
  const parts = chunks.map(([type, png]) => {
    const head = Buffer.alloc(8)
    head.write(type, 0, 'ascii')
    head.writeUInt32BE(png.length + 8, 4)
    return Buffer.concat([head, png])
  })
  const body = Buffer.concat(parts)
  const head = Buffer.alloc(8)
  head.write('icns', 0, 'ascii')
  head.writeUInt32BE(body.length + 8, 4)
  return Buffer.concat([head, body])
}

const write = (path, data) => {
  mkdirSync(dirname(join(root, path)), { recursive: true })
  writeFileSync(join(root, path), data)
  console.log(path, data.length)
}

app.disableHardwareAcceleration()
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false })
  await win.loadURL('data:text/html,<title>icons</title>')
  write('build/icon.svg', LARGE)
  write('src/renderer/public/icon.svg', SMALL)

  // Apple's icon grid: an 824 px plate in a 1024 px square.
  const mac = (size) => draw(win, size, 100 / 1024)
  write('build/icon.icns', icns([
    ['ic11', await mac(32)], ['ic12', await mac(64)], ['ic07', await mac(128)], ['ic13', await mac(256)],
    ['ic08', await mac(256)], ['ic14', await mac(512)], ['ic09', await mac(512)], ['ic10', await mac(1024)]
  ]))

  const flat = (size) => draw(win, size, size < 64 ? 0 : 0.03)
  const sizes = [16, 24, 32, 48, 64, 128, 256]
  write('build/icon.ico', ico(await Promise.all(sizes.map(async (s) => [s, await flat(s)]))))
  for (const s of [16, 24, 32, 48, 64, 128, 256, 512]) write(`build/icons/${s}x${s}.png`, await flat(s))

  // The website's fallback, and the window's icon on Linux.
  write('src/renderer/public/icon.png', await flat(192))
  // iOS rounds the corners itself and turns see-through pixels black.
  write('src/renderer/public/apple-touch-icon.png', await draw(win, 180, 0, LARGE.replace(' rx="224"', '')))
  app.quit()
}).catch((err) => {
  console.error(err)
  app.exit(1)
})
