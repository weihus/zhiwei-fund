// QR Model 2, version 8-L, byte mode. This fixed size fits pairing links for the
// supported origin, without loading an external script or sending the link elsewhere.
const SIZE = 49
const DATA = 194
const BLOCK = 97
const ECC = 24

function multiply(a: number, b: number): number {
  let product = 0
  for (; b; b >>>= 1) {
    if (b & 1) product ^= a
    a = (a << 1) ^ (a & 128 ? 0x11d : 0)
  }
  return product
}

function remainder(data: number[]): number[] {
  let generator = [1]
  for (let power = 0, root = 1; power < ECC; power++, root = multiply(root, 2)) {
    const next = Array<number>(generator.length + 1).fill(0)
    for (let i = 0; i < generator.length; i++) {
      next[i] ^= generator[i]
      next[i + 1] ^= multiply(generator[i], root)
    }
    generator = next
  }
  const work = [...data, ...Array<number>(ECC).fill(0)]
  for (let i = 0; i < data.length; i++) {
    const factor = work[i]
    for (let j = 0; j < generator.length; j++) work[i + j] ^= multiply(factor, generator[j])
  }
  return work.slice(data.length)
}

function codewords(text: string): number[] {
  const bytes = new TextEncoder().encode(text)
  if (bytes.length > 192) throw new Error('此链接太长，请复制链接配对。')
  const bits: number[] = []
  const append = (number: number, length: number) => {
    for (let i = length - 1; i >= 0; i--) bits.push((number >>> i) & 1)
  }
  append(4, 4)
  append(bytes.length, 8)
  for (const byte of bytes) append(byte, 8)
  append(0, Math.min(4, DATA * 8 - bits.length))
  append(0, (8 - bits.length % 8) % 8)
  const words: number[] = []
  for (let i = 0; i < bits.length; i += 8) words.push(bits.slice(i, i + 8).reduce((n, bit) => (n << 1) | bit, 0))
  for (let pad = 0; words.length < DATA; pad++) words.push(pad % 2 === 0 ? 0xec : 0x11)
  const a = words.slice(0, BLOCK), b = words.slice(BLOCK)
  const checksA = remainder(a), checksB = remainder(b)
  return [...a.flatMap((value, index) => [value, b[index]]), ...checksA.flatMap((value, index) => [value, checksB[index]])]
}

export function pairQrMatrix(link: string): boolean[][] {
  const words = codewords(link)
  const pixels = Array.from({ length: SIZE }, () => Array<boolean>(SIZE).fill(false))
  const reserved = pixels.map(row => [...row])
  const draw = (x: number, y: number, dark: boolean) => {
    if (x < 0 || y < 0 || x >= SIZE || y >= SIZE) return
    pixels[y][x] = dark
    reserved[y][x] = true
  }
  for (const [cx, cy] of [[3, 3], [SIZE - 4, 3], [3, SIZE - 4]]) {
    for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
      const radius = Math.max(Math.abs(dx), Math.abs(dy))
      draw(cx + dx, cy + dy, radius !== 2 && radius !== 4)
    }
  }
  for (const y of [6, 24, 42]) for (const x of [6, 24, 42]) {
    if (reserved[y][x]) continue
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
      draw(x + dx, y + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1)
    }
  }
  for (let i = 8; i < SIZE - 8; i++) {
    if (!reserved[6][i]) draw(i, 6, i % 2 === 0)
    if (!reserved[i][6]) draw(6, i, i % 2 === 0)
  }
  let version = 8
  for (let i = 0; i < 12; i++) version = (version << 1) ^ ((version >>> 11) * 0x1f25)
  version |= 8 << 12
  for (let i = 0; i < 18; i++) {
    const x = SIZE - 11 + i % 3, y = Math.floor(i / 3)
    const dark = Boolean((version >>> i) & 1)
    draw(x, y, dark); draw(y, x, dark)
  }
  // Format code for error correction L and mask 0 (checkerboard).
  const format = 0x77c4
  const bit = (i: number) => Boolean((format >>> i) & 1)
  for (let i = 0; i < 6; i++) draw(8, i, bit(i))
  draw(8, 7, bit(6)); draw(8, 8, bit(7)); draw(7, 8, bit(8))
  for (let i = 9; i < 15; i++) draw(14 - i, 8, bit(i))
  for (let i = 0; i < 8; i++) draw(SIZE - 1 - i, 8, bit(i))
  for (let i = 8; i < 15; i++) draw(8, SIZE - 15 + i, bit(i))
  draw(8, SIZE - 8, true)

  let offset = 0
  for (let right = SIZE - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5
    for (let i = 0; i < SIZE; i++) for (let col = 0; col < 2; col++) {
      const x = right - col, y = ((right + 1) & 2) === 0 ? SIZE - 1 - i : i
      if (!reserved[y][x]) {
        const data = ((words[offset >>> 3] >>> (7 - (offset & 7))) & 1) !== 0
        pixels[y][x] = data !== ((x + y) % 2 === 0)
        offset++
      }
    }
  }
  if (offset !== words.length * 8) throw new Error('Invalid QR layout')
  return pixels
}

export function pairQrPath(link: string): string {
  return pairQrMatrix(link).flatMap((row, y) => row.map((dark, x) => dark ? `M${x + 4} ${y + 4}h1v1h-1z` : '')).join('')
}
