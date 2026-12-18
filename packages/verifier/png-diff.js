const zlib = require('zlib');

function checkedArea(width, height) {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) ||
      width < 1 || height < 1 || width * height > 16 * 1024 * 1024) {
    throw new Error('Invalid or oversized PNG dimensions');
  }
  return width * height;
}

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/** Decode 8-bit RGB/RGBA/Grayscale/GA PNG buffer using Node built-in zlib */
function decodePng(buffer) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  if (!buffer.subarray(0, 8).equals(sig)) {
    throw new Error('Invalid PNG signature');
  }

  let offset = 8;
  let width = 0, height = 0, bitDepth = 8, colorType = 6;
  const idatChunks = [];

  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString('ascii', offset + 4, offset + 8);
    const data = buffer.subarray(offset + 8, offset + 8 + length);
    offset += 12 + length;
    if (offset > buffer.length) throw new Error('Truncated PNG chunk');

    if (type === 'IHDR') {
      if (length !== 13 || data[12] !== 0) throw new Error('Invalid or interlaced PNG header');
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
    } else if (type === 'IDAT') {
      idatChunks.push(data);
    } else if (type === 'IEND') {
      break;
    }
  }

  if (bitDepth !== 8) {
    throw new Error(`Unsupported PNG bitDepth=${bitDepth}`);
  }

  const bppMap = { 0: 1, 2: 3, 4: 2, 6: 4 };
  const bpp = bppMap[colorType];
  if (!bpp) throw new Error(`Unsupported PNG colorType=${colorType}`);

  checkedArea(width, height);
  const stride = width * bpp;
  const maxOutputLength = (stride + 1) * height;
  const raw = zlib.inflateSync(Buffer.concat(idatChunks), { maxOutputLength });
  if (raw.length !== maxOutputLength) throw new Error('Truncated PNG pixels');
  const pixels = Buffer.alloc(width * height * 4);
  const prevRow = Buffer.alloc(stride);
  const curRow = Buffer.alloc(stride);

  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    const filterType = raw[rowStart];

    for (let x = 0; x < stride; x++) {
      const byte = raw[rowStart + 1 + x];
      const a = x >= bpp ? curRow[x - bpp] : 0;
      const b = prevRow[x];
      const c = x >= bpp ? prevRow[x - bpp] : 0;

      if (filterType === 0) curRow[x] = byte;
      else if (filterType === 1) curRow[x] = (byte + a) & 0xff;
      else if (filterType === 2) curRow[x] = (byte + b) & 0xff;
      else if (filterType === 3) curRow[x] = (byte + ((a + b) >> 1)) & 0xff;
      else if (filterType === 4) curRow[x] = (byte + paethPredictor(a, b, c)) & 0xff;
      else throw new Error(`Unsupported PNG filter=${filterType}`);
    }

    for (let x = 0; x < width; x++) {
      const outIdx = (y * width + x) * 4;
      const inIdx = x * bpp;
      if (colorType === 6) {
        pixels[outIdx] = curRow[inIdx];
        pixels[outIdx + 1] = curRow[inIdx + 1];
        pixels[outIdx + 2] = curRow[inIdx + 2];
        pixels[outIdx + 3] = curRow[inIdx + 3];
      } else if (colorType === 2) {
        pixels[outIdx] = curRow[inIdx];
        pixels[outIdx + 1] = curRow[inIdx + 1];
        pixels[outIdx + 2] = curRow[inIdx + 2];
        pixels[outIdx + 3] = 255;
      } else if (colorType === 4) {
        pixels[outIdx] = pixels[outIdx + 1] = pixels[outIdx + 2] = curRow[inIdx];
        pixels[outIdx + 3] = curRow[inIdx + 1];
      } else {
        pixels[outIdx] = pixels[outIdx + 1] = pixels[outIdx + 2] = curRow[inIdx];
        pixels[outIdx + 3] = 255;
      }
    }
    curRow.copy(prevRow);
  }

  return { width, height, pixels };
}

/** Compare two PNG buffers (global + optional per-node region MAE / match ratio) */
function comparePngBuffers(bufA, bufB, { regions = [], channelTol = 28, dpr = 1 } = {}) {
  const imgA = decodePng(bufA);
  const imgB = decodePng(bufB);
  const w = Math.min(imgA.width, imgB.width);
  const h = Math.min(imgA.height, imgB.height);

  function evalRect(rx, ry, rw, rh) {
    const x0 = Math.max(0, Math.floor(rx));
    const y0 = Math.max(0, Math.floor(ry));
    const x1 = Math.min(w, Math.ceil(rx + rw));
    const y1 = Math.min(h, Math.ceil(ry + rh));
    let count = 0;
    let matched = 0;
    let maeSum = 0;

    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const idxA = (y * imgA.width + x) * 4;
        const idxB = (y * imgB.width + x) * 4;
        const aA = imgA.pixels[idxA + 3] / 255;
        const aB = imgB.pixels[idxB + 3] / 255;
        const dr = Math.abs(imgA.pixels[idxA] * aA - imgB.pixels[idxB] * aB);
        const dg = Math.abs(imgA.pixels[idxA + 1] * aA - imgB.pixels[idxB + 1] * aB);
        const db = Math.abs(imgA.pixels[idxA + 2] * aA - imgB.pixels[idxB + 2] * aB);
        const da = Math.abs(imgA.pixels[idxA + 3] - imgB.pixels[idxB + 3]);
        const maxDiff = Math.max(dr, dg, db, da);
        maeSum += (dr + dg + db + da) / (4 * 255);
        if (maxDiff <= channelTol) matched++;
        count++;
      }
    }

    return {
      pixelCount: count,
      matchRatio: count > 0 ? Number((matched / count).toFixed(4)) : 1,
      mae: count > 0 ? Number((maeSum / count).toFixed(4)) : 0
    };
  }

  const global = evalRect(0, 0, w, h);
  const regionResults = regions.map(reg => ({
    id: reg.id,
    ...evalRect(reg.x * dpr, reg.y * dpr, reg.width * dpr, reg.height * dpr)
  }));

  return {
    dimensions: { a: { width: imgA.width, height: imgA.height }, b: { width: imgB.width, height: imgB.height } },
    global,
    regions: regionResults
  };
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.allocUnsafe(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.allocUnsafe(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  if (checkedArea(width, height) * 4 !== rgba.byteLength) throw new Error('Invalid PNG pixel buffer length');
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.allocUnsafe(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.allocUnsafe(height * (stride + 1));
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0;
    const srcStart = y * stride;
    Buffer.from(rgba.buffer, rgba.byteOffset + srcStart, stride).copy(raw, rowStart + 1);
  }

  const compressed = zlib.deflateSync(raw, { level: 6 });
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function generateDiffPng(bufA, bufB, opts = {}) {
  const imgA = decodePng(bufA);
  const imgB = decodePng(bufB);
  const width = Math.max(imgA.width, imgB.width);
  const height = Math.max(imgA.height, imgB.height);
  const threshold = Number.isFinite(opts.pixelThreshold)
    ? opts.pixelThreshold
    : (Number.isFinite(opts.threshold) ? opts.threshold : 0.1);
  const maxDelta = threshold * 255;
  const alpha = Number.isFinite(opts.alpha) ? opts.alpha : 0.25;

  const out = new Uint8ClampedArray(checkedArea(width, height) * 4);
  let diffPixelCount = 0;
  const totalPixels = width * height;

  const engine = opts.engine || 'legacy';
  if (engine === 'pixelmatch') {
    if (imgA.width !== imgB.width || imgA.height !== imgB.height) throw new Error('Pixelmatch requires an aligned viewport');
    const pixelmatch = require('pixelmatch').default;
    diffPixelCount = pixelmatch(imgA.pixels, imgB.pixels, out, width, height, {
      threshold, alpha, diffColor: [255, 45, 85], includeAA: Boolean(opts.includeAA)
    });
  } else if (engine !== 'legacy') {
    throw new Error('Unknown PNG comparison engine');
  } else for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const dstIdx = (y * width + x) * 4;
      const inA = x < imgA.width && y < imgA.height;
      const inB = x < imgB.width && y < imgB.height;
      if (!inA || !inB) {
        diffPixelCount++;
        out[dstIdx] = 255;
        out[dstIdx + 1] = 59;
        out[dstIdx + 2] = 48;
        out[dstIdx + 3] = 255;
        continue;
      }
      const idxA = (y * imgA.width + x) * 4;
      const idxB = (y * imgB.width + x) * 4;
      const pixA = imgA.pixels || imgA.data;
      const pixB = imgB.pixels || imgB.data;
      const dr = Math.abs(pixA[idxA] - pixB[idxB]);
      const dg = Math.abs(pixA[idxA + 1] - pixB[idxB + 1]);
      const db = Math.abs(pixA[idxA + 2] - pixB[idxB + 2]);
      const da = Math.abs(pixA[idxA + 3] - pixB[idxB + 3]);
      const delta = Math.max(dr, dg, db, da);

      if (delta > maxDelta) {
        diffPixelCount++;
        out[dstIdx] = 255;
        out[dstIdx + 1] = 45;
        out[dstIdx + 2] = 85;
        out[dstIdx + 3] = 255;
      } else {
        const lum = Math.round(0.299 * pixA[idxA] + 0.587 * pixA[idxA + 1] + 0.114 * pixA[idxA + 2]);
        const bg = Math.round(255 * (1 - alpha) + lum * alpha);
        out[dstIdx] = bg;
        out[dstIdx + 1] = bg;
        out[dstIdx + 2] = bg;
        out[dstIdx + 3] = 255;
      }
    }
  }

  // Both engines use identical pink marks. Pixelmatch AA exclusions are yellow and
  // unchanged pixels are grayscale. Count the same pixels as the global verdict.
  const regions = (opts.regions || []).map(({id, x, y, width: w, height: h, maxDiffPercent}) => {
    const x0 = Math.floor(x), y0 = Math.floor(y);
    const x1 = Math.ceil(x + w), y1 = Math.ceil(y + h);
    if (![x, y, w, h].every(Number.isFinite) || w <= 0 || h <= 0 || x0 < 0 || y0 < 0 ||
        x1 > width || y1 > height) throw new Error('Invalid or out-of-frame critical region: ' + id);
    let count = 0;
    for (let v = y0; v < y1; v++) for (let u = x0; u < x1; u++) {
      const i = 4 * (v * width + u);
      if (out[i] === 255 && out[i + 1] === 45 && out[i + 2] === 85) count++;
    }
    const pixelCount = (x1 - x0) * (y1 - y0);
    return { id, x, y, width: w, height: h, maxDiffPercent, pixelCount, diffPixelCount: count,
      diffPercent: Number((100 * count / pixelCount).toFixed(4)), passed: 100 * count <= maxDiffPercent * pixelCount };
  });
  const diffPercent = totalPixels > 0 ? Number(((diffPixelCount / totalPixels) * 100).toFixed(3)) : 0;
  const similarity = totalPixels > 0 ? Number((1 - diffPixelCount / totalPixels).toFixed(4)) : 1;
  return {
    diffPngBuffer: encodePng(width, height, out),
    regions,
    width,
    height,
    totalPixels,
    diffPixelCount,
    diffPercent,
    similarity,
    dimensionMismatch: imgA.width !== imgB.width || imgA.height !== imgB.height,
  };
}

// Only the approved reference can be resampled. The scale is derived from the
// configured viewport, never from the dimensions of the candidate capture.
function scaleReference({ width, height, pixels }, scale) {
  if (!Number.isFinite(scale) || scale <= 0) throw new Error('Invalid design scale');
  const w = Math.round(width * scale), h = Math.round(height * scale);
  const out = Buffer.alloc(checkedArea(w, h) * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const x0 = x * width / w, x1 = (x + 1) * width / w;
    const y0 = y * height / h, y1 = (y + 1) * height / h;
    // Area sampling in premultiplied alpha avoids fringes on transparent icons.
    let red = 0, green = 0, blue = 0, alpha = 0;
    for (let v = Math.floor(y0); v < y1; v++) for (let u = Math.floor(x0); u < x1; u++) {
      const i = (v * width + u) * 4;
      const a = (Math.min(u + 1, x1) - Math.max(u, x0)) *
        (Math.min(v + 1, y1) - Math.max(v, y0)) * pixels[i + 3];
      red += pixels[i] * a;
      green += pixels[i + 1] * a;
      blue += pixels[i + 2] * a;
      alpha += a;
    }
    const o = (y * w + x) * 4;
    if (alpha > 0) {
      out[o] = Math.round(red / alpha);
      out[o + 1] = Math.round(green / alpha);
      out[o + 2] = Math.round(blue / alpha);
      out[o + 3] = Math.round(alpha / ((x1 - x0) * (y1 - y0)));
    }
  }
  return encodePng(w, h, out);
}

function cropCapture({width, height, pixels}, {x, y, width: w, height: h}) {
  if (![x, y].every(Number.isSafeInteger) || x < 0 || y < 0 || x + w > width || y + h > height) {
    throw new Error('Component is outside screenshot');
  }
  const out = Buffer.alloc(checkedArea(w, h) * 4);
  for (let row = 0; row < h; row++) {
    const start = 4 * ((y + row) * width + x);
    pixels.copy(out, 4 * row * w, start, start + w * 4);
  }
  return encodePng(w, h, out);
}

module.exports = {
  scaleReference,
  cropCapture,
  decodePng,
  comparePngBuffers,
  encodePng,
  generateDiffPng
};
