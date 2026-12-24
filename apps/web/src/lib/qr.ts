/**
 * Self-contained ISO/IEC 18004 QR Code encoder (Versions 1–10, Byte mode, ECC Level M).
 * Produces an exact boolean module matrix for SVG rendering with zero external dependencies.
 */

interface VersionSpec {
  version: number
  size: number
  ecPerBlock: number
  blocks: readonly [count: number, dataCodewords: number][]
  alignment: readonly number[]
}

// ISO/IEC 18004 Table 9 (ECC Level M) & Annex E alignment coordinates.
const VERSIONS: readonly VersionSpec[] = [
  { version: 1, size: 21, ecPerBlock: 10, blocks: [[1, 16]], alignment: [] },
  { version: 2, size: 25, ecPerBlock: 16, blocks: [[1, 28]], alignment: [6, 18] },
  { version: 3, size: 29, ecPerBlock: 26, blocks: [[1, 44]], alignment: [6, 22] },
  { version: 4, size: 33, ecPerBlock: 18, blocks: [[2, 32]], alignment: [6, 26] },
  { version: 5, size: 37, ecPerBlock: 24, blocks: [[2, 43]], alignment: [6, 30] },
  { version: 6, size: 41, ecPerBlock: 16, blocks: [[4, 27]], alignment: [6, 34] },
  { version: 7, size: 45, ecPerBlock: 18, blocks: [[4, 31]], alignment: [6, 22, 38] },
  {
    version: 8,
    size: 49,
    ecPerBlock: 22,
    blocks: [
      [2, 38],
      [2, 39],
    ],
    alignment: [6, 24, 42],
  },
  {
    version: 9,
    size: 53,
    ecPerBlock: 22,
    blocks: [
      [3, 36],
      [2, 37],
    ],
    alignment: [6, 26, 46],
  },
  {
    version: 10,
    size: 57,
    ecPerBlock: 26,
    blocks: [
      [4, 43],
      [1, 44],
    ],
    alignment: [6, 28, 50],
  },
]

function gfMul(a: number, b: number): number {
  let x = a
  let y = b
  let result = 0
  while (y > 0) {
    if (y & 1) result ^= x
    x <<= 1
    if (x & 0x100) x ^= 0x11d
    y >>>= 1
  }
  return result
}

function rsGeneratorPoly(degree: number): Uint8Array {
  let poly = new Uint8Array([1])
  let root = 1
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1)
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j]
      next[j + 1] ^= gfMul(poly[j], root)
    }
    poly = next
    root = gfMul(root, 2)
  }
  return poly
}

function rsRemainder(data: Uint8Array, ecCount: number): Uint8Array {
  const gen = rsGeneratorPoly(ecCount)
  const rem = new Uint8Array(ecCount)
  for (const byte of data) {
    const factor = byte ^ rem[0]
    rem.copyWithin(0, 1)
    rem[ecCount - 1] = 0
    for (let i = 0; i < ecCount; i++) {
      rem[i] ^= gfMul(gen[i + 1], factor)
    }
  }
  return rem
}

function selectVersion(byteLength: number): VersionSpec {
  for (const spec of VERSIONS) {
    const capacity = spec.blocks.reduce((sum, [count, cw]) => sum + count * cw, 0)
    const headerBits = 4 + (spec.version <= 9 ? 8 : 16)
    if (Math.ceil((headerBits + byteLength * 8) / 8) <= capacity) {
      return spec
    }
  }
  throw new Error('QR payload exceeds supported version 10 capacity')
}

function buildCodewords(bytes: Uint8Array, spec: VersionSpec): Uint8Array {
  const totalData = spec.blocks.reduce((sum, [count, cw]) => sum + count * cw, 0)
  const bits: number[] = []
  const pushBits = (value: number, length: number) => {
    for (let i = length - 1; i >= 0; i--) bits.push((value >>> i) & 1)
  }

  // Byte mode indicator (0100) + byte length
  pushBits(0b0100, 4)
  pushBits(bytes.length, spec.version <= 9 ? 8 : 16)
  for (const byte of bytes) pushBits(byte, 8)

  // Terminator (up to 4 zero bits) + byte alignment
  const maxBits = totalData * 8
  for (let i = 0; i < 4 && bits.length < maxBits; i++) bits.push(0)
  while (bits.length % 8 !== 0) bits.push(0)

  const data = new Uint8Array(totalData)
  for (let i = 0; i < bits.length / 8; i++) {
    let value = 0
    for (let b = 0; b < 8; b++) value = (value << 1) | bits[i * 8 + b]
    data[i] = value
  }
  const pads = [0xec, 0x11]
  for (let i = bits.length / 8, p = 0; i < totalData; i++, p ^= 1) {
    data[i] = pads[p]
  }

  // Split into RS blocks and interleave data + error correction codewords.
  const dataBlocks: Uint8Array[] = []
  const ecBlocks: Uint8Array[] = []
  let offset = 0
  for (const [count, cw] of spec.blocks) {
    for (let i = 0; i < count; i++) {
      const slice = data.subarray(offset, offset + cw)
      offset += cw
      dataBlocks.push(slice)
      ecBlocks.push(rsRemainder(slice, spec.ecPerBlock))
    }
  }

  const maxDataLen = Math.max(...dataBlocks.map((b) => b.length))
  const out: number[] = []
  for (let i = 0; i < maxDataLen; i++) {
    for (const block of dataBlocks) {
      if (i < block.length) out.push(block[i])
    }
  }
  for (let i = 0; i < spec.ecPerBlock; i++) {
    for (const block of ecBlocks) out.push(block[i])
  }
  return new Uint8Array(out)
}

function maskBit(mask: number, r: number, c: number): boolean {
  switch (mask) {
    case 0:
      return (r + c) % 2 === 0
    case 1:
      return r % 2 === 0
    case 2:
      return c % 3 === 0
    case 3:
      return (r + c) % 3 === 0
    case 4:
      return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0
    case 5:
      return ((r * c) % 2) + ((r * c) % 3) === 0
    case 6:
      return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0
    default:
      return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0
  }
}

function formatBitsForMask(mask: number): number {
  // ECC Level M = 00 (2 bits) + mask (3 bits)
  const data = mask & 0b111
  let rem = data
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537)
  return ((data << 10) | rem) ^ 0x5412
}

function versionBits(version: number): number {
  let rem = version
  for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25)
  return (version << 12) | rem
}

function penaltyScore(modules: boolean[][]): number {
  const n = modules.length
  let score = 0

  // Rule 1: adjacent modules in row/column with same color
  for (let r = 0; r < n; r++) {
    let runColor = modules[r][0]
    let runLen = 1
    for (let c = 1; c < n; c++) {
      if (modules[r][c] === runColor) {
        runLen++
        if (runLen === 5) score += 3
        else if (runLen > 5) score += 1
      } else {
        runColor = modules[r][c]
        runLen = 1
      }
    }
  }
  for (let c = 0; c < n; c++) {
    let runColor = modules[0][c]
    let runLen = 1
    for (let r = 1; r < n; r++) {
      if (modules[r][c] === runColor) {
        runLen++
        if (runLen === 5) score += 3
        else if (runLen > 5) score += 1
      } else {
        runColor = modules[r][c]
        runLen = 1
      }
    }
  }

  // Rule 2: 2x2 blocks of same color
  for (let r = 0; r < n - 1; r++) {
    for (let c = 0; c < n - 1; c++) {
      const v = modules[r][c]
      if (v === modules[r][c + 1] && v === modules[r + 1][c] && v === modules[r + 1][c + 1]) score += 3
    }
  }

  // Rule 4: dark/light balance
  let dark = 0
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (modules[r][c]) dark++
    }
  }
  const percent = (dark * 100) / (n * n)
  score += Math.floor(Math.abs(percent - 50) / 5) * 10
  return score
}

export interface QrMatrix {
  size: number
  modules: boolean[][]
}

export function encodeQr(text: string): QrMatrix {
  const bytes = new TextEncoder().encode(text)
  const spec = selectVersion(bytes.length)
  const size = spec.size
  const codewords = buildCodewords(bytes, spec)

  const base: boolean[][] = Array.from({ length: size }, () => Array<boolean>(size).fill(false))
  const isFn: boolean[][] = Array.from({ length: size }, () => Array<boolean>(size).fill(false))

  const setFn = (r: number, c: number, dark: boolean) => {
    if (r >= 0 && r < size && c >= 0 && c < size) {
      base[r][c] = dark
      isFn[r][c] = true
    }
  }

  // Timing patterns
  for (let i = 0; i < size; i++) {
    setFn(6, i, i % 2 === 0)
    setFn(i, 6, i % 2 === 0)
  }

  // Finder patterns + separators
  const drawFinder = (cx: number, cy: number) => {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const dist = Math.max(Math.abs(dx), Math.abs(dy))
        setFn(cy + dy, cx + dx, dist !== 2 && dist !== 4)
      }
    }
  }
  drawFinder(3, 3)
  drawFinder(size - 4, 3)
  drawFinder(3, size - 4)

  // Alignment patterns
  for (const r of spec.alignment) {
    for (const c of spec.alignment) {
      if ((r < 8 && c < 8) || (r < 8 && c >= size - 8) || (r >= size - 8 && c < 8)) continue
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          setFn(r + dy, c + dx, Math.max(Math.abs(dx), Math.abs(dy)) !== 1)
        }
      }
    }
  }

  // Reserve format info + dark module
  for (let i = 0; i <= 8; i++) {
    if (i !== 6) {
      setFn(8, i, false)
      setFn(i, 8, false)
    }
  }
  for (let i = 0; i < 8; i++) {
    setFn(8, size - 1 - i, false)
    setFn(size - 1 - i, 8, false)
  }
  setFn(size - 8, 8, true)

  // Version info (V7+)
  if (spec.version >= 7) {
    const vBits = versionBits(spec.version)
    for (let i = 0; i < 18; i++) {
      const bit = ((vBits >>> i) & 1) !== 0
      const a = size - 11 + (i % 3)
      const b = Math.floor(i / 3)
      setFn(a, b, bit)
      setFn(b, a, bit)
    }
  }

  // Place data bits
  let bitIdx = 0
  const totalBits = codewords.length * 8
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5
    for (let vert = 0; vert < size; vert++) {
      const upward = ((right + 1) & 2) === 0
      const r = upward ? size - 1 - vert : vert
      for (let j = 0; j < 2; j++) {
        const c = right - j
        if (!isFn[r][c]) {
          const bit = bitIdx < totalBits ? ((codewords[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1) !== 0 : false
          base[r][c] = bit
          bitIdx++
        }
      }
    }
  }

  const writeFormat = (grid: boolean[][], mask: number) => {
    const bits = formatBitsForMask(mask)
    for (let i = 0; i <= 5; i++) grid[8][i] = ((bits >>> (14 - i)) & 1) !== 0
    grid[8][7] = ((bits >>> 8) & 1) !== 0
    grid[8][8] = ((bits >>> 7) & 1) !== 0
    grid[7][8] = ((bits >>> 6) & 1) !== 0
    for (let i = 9; i < 15; i++) grid[14 - i][8] = ((bits >>> (14 - i)) & 1) !== 0

    for (let i = 0; i < 8; i++) grid[8][size - 1 - i] = ((bits >>> i) & 1) !== 0
    for (let i = 8; i < 15; i++) grid[size - 15 + i][8] = ((bits >>> i) & 1) !== 0
    grid[size - 8][8] = true
  }

  let bestGrid = base
  let bestScore = Number.POSITIVE_INFINITY
  for (let mask = 0; mask < 8; mask++) {
    const candidate = base.map((row, r) => row.map((cell, c) => (!isFn[r][c] && maskBit(mask, r, c) ? !cell : cell)))
    writeFormat(candidate, mask)
    const score = penaltyScore(candidate)
    if (score < bestScore) {
      bestScore = score
      bestGrid = candidate
    }
  }

  return { size, modules: bestGrid }
}

export function qrSvgPath(matrix: QrMatrix): string {
  const parts: string[] = []
  for (let r = 0; r < matrix.size; r++) {
    for (let c = 0; c < matrix.size; c++) {
      if (matrix.modules[r][c]) parts.push(`M${c},${r}h1v1h-1z`)
    }
  }
  return parts.join('')
}
