/**
 * Generador de códigos QR 100% offline en JavaScript puro (ISO/IEC 18004).
 * Soporta modo Byte, Error Correction Level L, Versiones 1 a 10 (hasta 271 bytes).
 * Sin dependencias externas ni CDN — ideal para fichas de rescate en montaña.
 */

// Capacidad de codewords de datos y bloques ECC para Nivel L (Versiones 1..10)
const VERSION_TABLE = [
  null,
  { totalCodewords: 26, ecPerBlock: 7, blocks: [[1, 19]] },
  { totalCodewords: 44, ecPerBlock: 10, blocks: [[1, 34]] },
  { totalCodewords: 70, ecPerBlock: 15, blocks: [[1, 55]] },
  { totalCodewords: 100, ecPerBlock: 20, blocks: [[1, 80]] },
  { totalCodewords: 134, ecPerBlock: 26, blocks: [[1, 108]] },
  { totalCodewords: 172, ecPerBlock: 18, blocks: [[2, 68]] },
  { totalCodewords: 196, ecPerBlock: 20, blocks: [[2, 78]] },
  { totalCodewords: 242, ecPerBlock: 24, blocks: [[2, 97]] },
  { totalCodewords: 292, ecPerBlock: 30, blocks: [[2, 116]] },
  { totalCodewords: 346, ecPerBlock: 18, blocks: [[2, 68], [2, 69]] }
];

const ALIGNMENT_POSITIONS = [
  [],
  [],
  [6, 18],
  [6, 22],
  [6, 26],
  [6, 30],
  [6, 34],
  [6, 22, 38],
  [6, 24, 42],
  [6, 26, 46],
  [6, 28, 50]
];

// Tablas GF(256) con polinomio primitivo 0x11D
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) {
    GF_EXP[i] = GF_EXP[i - 255];
  }
})();

function gfMul(a, b) {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(degree) {
  let poly = [1];
  for (let i = 0; i < degree; i++) {
    const next = new Array(poly.length + 1).fill(0);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function rsComputeEcc(data, ecCount) {
  const gen = rsGeneratorPoly(ecCount);
  const res = new Uint8Array(ecCount);
  for (let i = 0; i < data.length; i++) {
    const factor = data[i] ^ res[0];
    res.copyWithin(0, 1);
    res[ecCount - 1] = 0;
    for (let j = 0; j < ecCount; j++) {
      res[j] ^= gfMul(gen[j + 1], factor);
    }
  }
  return res;
}

function chooseVersion(byteLen) {
  for (let v = 1; v < VERSION_TABLE.length; v++) {
    const info = VERSION_TABLE[v];
    const dataCapacity = info.blocks.reduce((sum, [count, cw]) => sum + count * cw, 0);
    const headerBits = 4 + (v <= 9 ? 8 : 16);
    const maxBytes = Math.floor((dataCapacity * 8 - headerBits) / 8);
    if (byteLen <= maxBytes) return v;
  }
  return VERSION_TABLE.length - 1;
}

function encodeDataCodewords(bytes, version) {
  const info = VERSION_TABLE[version];
  const totalDataCw = info.blocks.reduce((sum, [count, cw]) => sum + count * cw, 0);
  const bits = [];

  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i--) {
      bits.push((val >>> i) & 1);
    }
  };

  const countBits = version <= 9 ? 8 : 16;
  const maxBytes = Math.floor((totalDataCw * 8 - 4 - countBits) / 8);
  const clipped = bytes.slice(0, maxBytes);

  // Mode indicator: Byte (0100)
  pushBits(0b0100, 4);
  pushBits(clipped.length, countBits);
  for (const b of clipped) pushBits(b, 8);

  // Terminator (hasta 4 bits de 0)
  const totalBits = totalDataCw * 8;
  const termLen = Math.min(4, totalBits - bits.length);
  pushBits(0, termLen);

  // Alinear a múltiplo de 8
  while (bits.length % 8 !== 0) bits.push(0);

  const codewords = [];
  for (let i = 0; i < bits.length; i += 8) {
    let val = 0;
    for (let j = 0; j < 8; j++) val = (val << 1) | bits[i + j];
    codewords.push(val);
  }

  // Pad codewords alternando 0xEC y 0x11
  const padBytes = [0xec, 0x11];
  let padIdx = 0;
  while (codewords.length < totalDataCw) {
    codewords.push(padBytes[padIdx % 2]);
    padIdx++;
  }

  // Dividir en bloques y calcular ECC
  const dataBlocks = [];
  const eccBlocks = [];
  let offset = 0;
  for (const [count, cwLen] of info.blocks) {
    for (let b = 0; b < count; b++) {
      const slice = codewords.slice(offset, offset + cwLen);
      offset += cwLen;
      dataBlocks.push(slice);
      eccBlocks.push(Array.from(rsComputeEcc(slice, info.ecPerBlock)));
    }
  }

  // Interleaving
  const interleaved = [];
  const maxDataLen = Math.max(...dataBlocks.map((b) => b.length));
  for (let i = 0; i < maxDataLen; i++) {
    for (const blk of dataBlocks) {
      if (i < blk.length) interleaved.push(blk[i]);
    }
  }
  for (let i = 0; i < info.ecPerBlock; i++) {
    for (const blk of eccBlocks) {
      interleaved.push(blk[i]);
    }
  }
  return interleaved;
}

function buildMatrix(version, codewords) {
  const size = version * 4 + 17;
  const matrix = Array.from({ length: size }, () => new Int8Array(size));
  const isFunc = Array.from({ length: size }, () => new Uint8Array(size));

  const setModule = (r, c, dark, func = true) => {
    if (r < 0 || r >= size || c < 0 || c >= size) return;
    matrix[r][c] = dark ? 1 : 0;
    if (func) isFunc[r][c] = 1;
  };

  // Patrones de búsqueda (Finder Patterns) + separadores
  const drawFinder = (row, col) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = row + dr;
        const c = col + dc;
        if (r < 0 || r >= size || c < 0 || c >= size) continue;
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const isBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
        const isCenter = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
        setModule(r, c, inOuter && (isBorder || isCenter), true);
      }
    }
  };

  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    setModule(6, i, i % 2 === 0, true);
    setModule(i, 6, i % 2 === 0, true);
  }

  // Alignment patterns
  const aligns = ALIGNMENT_POSITIONS[version];
  for (const r of aligns) {
    for (const c of aligns) {
      if (isFunc[r][c]) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dist = Math.max(Math.abs(dr), Math.abs(dc));
          setModule(r + dr, c + dc, dist !== 1, true);
        }
      }
    }
  }

  // Dark module + reservar áreas de formato
  setModule(size - 8, 8, true, true);
  for (let i = 0; i < 9; i++) {
    if (!isFunc[8][i]) setModule(8, i, false, true);
    if (!isFunc[i][8]) setModule(i, 8, false, true);
  }
  for (let i = 0; i < 8; i++) {
    setModule(8, size - 1 - i, false, true);
    setModule(size - 1 - i, 8, false, true);
  }

  // Reservar versión (v >= 7)
  if (version >= 7) {
    let rem = version;
    for (let i = 0; i < 12; i++) {
      rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
    }
    const verBits = (version << 12) | rem;
    for (let i = 0; i < 18; i++) {
      const bit = ((verBits >>> i) & 1) === 1;
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      setModule(a, b, bit, true);
      setModule(b, a, bit, true);
    }
  }

  // Colocar bits de datos en zigzag
  const dataBits = [];
  for (const cw of codewords) {
    for (let i = 7; i >= 0; i--) dataBits.push((cw >>> i) & 1);
  }

  let bitIdx = 0;
  let upward = true;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let i = 0; i < size; i++) {
      const r = upward ? size - 1 - i : i;
      for (let j = 0; j < 2; j++) {
        const c = right - j;
        if (!isFunc[r][c]) {
          matrix[r][c] = bitIdx < dataBits.length ? dataBits[bitIdx++] : 0;
        }
      }
    }
    upward = !upward;
  }

  // Aplicar máscara 0 ((r + c) % 2 === 0) y escribir bits de formato para EC=L (01) + Mask=0 (000)
  const mask = 0;
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (!isFunc[r][c] && (r + c) % 2 === 0) {
        matrix[r][c] ^= 1;
      }
    }
  }

  // Formato BCH para EC=L (01) y Mask=0 (000) => 5 bits = 0b01000
  const formatData = (0b01 << 3) | mask;
  let rem = formatData;
  for (let i = 0; i < 10; i++) {
    rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  }
  const fmtBits = ((formatData << 10) | rem) ^ 0x5412;

  for (let i = 0; i <= 5; i++) matrix[8][i] = (fmtBits >>> (14 - i)) & 1;
  matrix[8][7] = (fmtBits >>> 8) & 1;
  matrix[8][8] = (fmtBits >>> 7) & 1;
  matrix[7][8] = (fmtBits >>> 6) & 1;
  for (let i = 9; i < 15; i++) matrix[14 - i][8] = (fmtBits >>> (14 - i)) & 1;

  for (let i = 0; i < 8; i++) matrix[size - 1 - i][8] = (fmtBits >>> (14 - i)) & 1;
  for (let i = 8; i < 15; i++) matrix[8][size - 15 + i] = (fmtBits >>> (14 - i)) & 1;

  return matrix;
}

/**
 * Genera la matriz booleana del código QR para cualquier texto UTF-8.
 */
export function generateQRMatrix(text) {
  const encoder = new TextEncoder();
  const bytes = Array.from(encoder.encode(String(text || '')));
  const version = chooseVersion(bytes.length);
  const codewords = encodeDataCodewords(bytes, version);
  return {
    version,
    size: version * 4 + 17,
    matrix: buildMatrix(version, codewords)
  };
}

/**
 * Genera un SVG nítido y liviano del código QR (100% offline).
 */
export function generateQRSvg(text, { pixelSize = 220, margin = 4, fg = '#14211D', bg = '#FFFFFF' } = {}) {
  const { size, matrix } = generateQRMatrix(text);
  const full = size + margin * 2;
  let path = '';
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (matrix[r][c]) {
        path += `M${c + margin},${r + margin}h1v1h-1z`;
      }
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${full} ${full}" width="${pixelSize}" height="${pixelSize}" role="img" aria-label="Código QR de Plan de Marcha"><rect width="${full}" height="${full}" fill="${bg}"/><path d="${path}" fill="${fg}"/></svg>`;
}
