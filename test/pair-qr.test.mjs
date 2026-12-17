import assert from 'node:assert/strict'
import test from 'node:test'
import { pairQrMatrix } from '../web/sync/pairQr.ts'

// Decode the byte stream using the fixed version-8 functional regions, then
// verify both interleaved blocks at every Reed–Solomon root.
function readMatrix(matrix) {
  const size = matrix.length
  const reserved = (x, y) =>
    (x <= 8 && y <= 8) || (x >= 41 && y <= 8) || (x <= 8 && y >= 41) ||
    (x >= 38 && x <= 40 && y <= 5) || (x <= 5 && y >= 38 && y <= 40) ||
    x === 6 || y === 6 || [[24,6],[6,24],[24,24],[42,24],[24,42],[42,42]]
      .some(([cx, cy]) => Math.abs(cx-x) <= 2 && Math.abs(cy-y) <= 2)
  const bytes = []
  let byte = 0, count = 0, ascending = true
  for (let right = size - 1; right > 0; right -= 2, ascending = !ascending) {
    if (right === 6) right--
    for (let index = 0; index < size; index++) {
      const y = ascending ? size - index - 1 : index
      for (const x of [right, right - 1]) {
        if (reserved(x, y)) continue
        byte = (byte << 1) | Number(matrix[y][x] !== ((x + y) % 2 === 0))
        if (++count === 8) { bytes.push(byte); byte = 0; count = 0 }
      }
    }
  }
  assert.equal(count, 0)
  assert.equal(bytes.length, 242)
  return [bytes.filter((_, index) => index % 2 === 0), bytes.filter((_, index) => index % 2 === 1)]
}

function shiftX(value) { return (value << 1) ^ (value >= 128 ? 285 : 0) }
function evaluateAt(block, power) {
  return block.reduce((value, coefficient) => {
    for (let shift = 0; shift < power; shift++) value = shiftX(value)
    return value ^ coefficient
  }, 0)
}

test('local QR encodes a complete pairing URL, supports the full byte capacity and has valid redundancy', () => {
  const link = 'https://example.invalid/#pair=ZP1.' + 'N'.repeat(156)
  const matrix = pairQrMatrix(link)
  assert.equal(matrix.length, 49)
  let version = 0
  for (let i = 0; i < 18; i++) version |= Number(matrix[Math.floor(i / 3)][38 + i % 3]) << i
  assert.equal(version, 0x085bc)
  const blocks = readMatrix(matrix)
  for (const block of blocks) for (let root = 0; root < 24; root++) assert.equal(evaluateAt(block, root), 0)
  const bytes = blocks.flatMap(block => block.slice(0, 97))
  assert.equal(bytes[0] >> 4, 4)
  const length = ((bytes[0] & 15) << 4) | (bytes[1] >> 4)
  assert.equal(length, link.length)
  const decoded = new TextDecoder().decode(Uint8Array.from({ length }, (_, i) => ((bytes[i+1] & 15) << 4) | (bytes[i+2] >> 4)))
  assert.equal(decoded, link)
  assert.throws(() => pairQrMatrix('X'.repeat(193)), /太长/)
})
