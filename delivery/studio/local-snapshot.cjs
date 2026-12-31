'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const MAX_FILES = 24;
const MAX_FILE_SIZE = 4 * 1024 * 1024;
const READ_CHUNK_SIZE = 64 * 1024;
const BINARY_SAMPLE_SIZE = 8192;

const utf8FatalDecoder = new TextDecoder('utf-8', { fatal: true });

function validateRoot(root) {
  if (typeof root !== 'string' || root.length === 0 || root.includes('\0')) {
    throw new TypeError('root must be a non-empty string without NUL bytes');
  }

  const rootStat = fs.lstatSync(root);
  if (rootStat.isSymbolicLink()) {
    throw new Error('Root path must not be a symbolic link');
  }
  if (!rootStat.isDirectory()) {
    throw new Error('Root path must be a directory');
  }

  const realRoot = fs.realpathSync(root);
  const realRootPrefix = realRoot.endsWith(path.sep) ? realRoot : realRoot + path.sep;
  return { rootPath: root, realRootPrefix };
}

function isForbiddenSegment(segment) {
  const lower = segment.toLowerCase();
  if (lower === '.git') {
    return true;
  }
  if (lower === '.env' || lower.startsWith('.env.') || lower === '.envrc') {
    return true;
  }
  if (lower.includes('credential')) {
    return true;
  }
  return false;
}

function validateRelativePath(relPath) {
  if (typeof relPath !== 'string' || relPath.length === 0) {
    throw new TypeError('Each path must be a non-empty string');
  }
  if (relPath.includes('\0')) {
    throw new Error(`Invalid path containing NUL byte: ${relPath}`);
  }
  if (relPath.includes('\\')) {
    throw new Error(`Backslashes are not allowed in relative path: ${relPath}`);
  }
  if (relPath.startsWith('/') || /^[a-zA-Z]:/.test(relPath) || path.isAbsolute(relPath)) {
    throw new Error(`Path must be strictly relative: ${relPath}`);
  }

  const segments = relPath.split('/');
  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i];
    if (seg === '' || seg === '.' || seg === '..') {
      throw new Error(`Invalid relative path segment in: ${relPath}`);
    }
    if (isForbiddenSegment(seg)) {
      throw new Error(`Forbidden path segment in: ${relPath}`);
    }
  }

  return segments;
}

function trimIncompleteUtf8Tail(buf) {
  const len = buf.length;
  if (len === 0) {
    return buf;
  }

  // Scan back at most 3 bytes to see if the buffer ends mid-character.
  let i = len - 1;
  const minIdx = Math.max(0, len - 4);
  while (i >= minIdx && (buf[i] & 0xc0) === 0x80) {
    i -= 1;
  }
  if (i < minIdx) {
    return buf;
  }

  const lead = buf[i];
  if (lead < 0x80) {
    return buf;
  }

  let expectedLen = 0;
  if ((lead & 0xe0) === 0xc0) {
    expectedLen = 2;
  } else if ((lead & 0xf0) === 0xe0) {
    expectedLen = 3;
  } else if ((lead & 0xf8) === 0xf0) {
    expectedLen = 4;
  } else {
    return buf;
  }

  if (len - i < expectedLen) {
    return buf.subarray(0, i);
  }
  return buf;
}

function isBinaryBuffer(sample, truncated) {
  if (sample.length === 0) {
    return false;
  }

  let suspiciousControlCount = 0;
  for (let i = 0; i < sample.length; i += 1) {
    const byte = sample[i];
    if (byte === 0x00) {
      return true;
    }
    if ((byte < 0x08) || (byte >= 0x0e && byte <= 0x1a) || (byte >= 0x1c && byte <= 0x1f)) {
      suspiciousControlCount += 1;
    }
  }

  if (suspiciousControlCount / sample.length > 0.1) {
    return true;
  }

  const toDecode = truncated ? trimIncompleteUtf8Tail(sample) : sample;
  try {
    utf8FatalDecoder.decode(toDecode);
  } catch {
    return true;
  }

  return false;
}

function inspectFile(rootInfo, relPath, segments) {
  let currentPath = rootInfo.rootPath;

  // Verify every intermediate directory segment is not a symlink.
  for (let i = 0; i < segments.length - 1; i += 1) {
    currentPath = path.join(currentPath, segments[i]);
    let dirStat;
    try {
      dirStat = fs.lstatSync(currentPath);
    } catch (err) {
      if (err && err.code === 'ENOENT') {
        return { file: relPath, hash: null, size: 0, binary: false };
      }
      throw err;
    }
    if (dirStat.isSymbolicLink()) {
      throw new Error(`Symbolic link not allowed in path: ${relPath}`);
    }
    if (!dirStat.isDirectory()) {
      throw new Error(`Non-directory ancestor in path: ${relPath}`);
    }
  }

  const targetPath = path.join(currentPath, segments[segments.length - 1]);
  let targetStat;
  try {
    targetStat = fs.lstatSync(targetPath);
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return { file: relPath, hash: null, size: 0, binary: false };
    }
    throw err;
  }

  if (targetStat.isSymbolicLink()) {
    throw new Error(`Symbolic link not allowed: ${relPath}`);
  }
  if (!targetStat.isFile()) {
    throw new Error(`Target is not a regular file: ${relPath}`);
  }
  if (targetStat.nlink > 1) {
    throw new Error(`Hardlink not allowed: ${relPath}`);
  }
  if (targetStat.size > MAX_FILE_SIZE) {
    throw new Error(`File exceeds ${MAX_FILE_SIZE} byte limit: ${relPath}`);
  }

  const realTarget = fs.realpathSync(targetPath);
  if (!realTarget.startsWith(rootInfo.realRootPrefix)) {
    throw new Error(`Path escapes root directory: ${relPath}`);
  }

  const openFlags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0);
  const fd = fs.openSync(targetPath, openFlags);
  try {
    const fdStat = fs.fstatSync(fd);
    if (!fdStat.isFile()) {
      throw new Error(`Target is not a regular file: ${relPath}`);
    }
    if (fdStat.nlink > 1) {
      throw new Error(`Hardlink not allowed: ${relPath}`);
    }
    if (fdStat.ino !== targetStat.ino || fdStat.dev !== targetStat.dev) {
      throw new Error(`File changed during inspection: ${relPath}`);
    }
    if (fdStat.size > MAX_FILE_SIZE) {
      throw new Error(`File exceeds ${MAX_FILE_SIZE} byte limit: ${relPath}`);
    }

    const hash = crypto.createHash('sha256');
    const chunk = Buffer.allocUnsafe(READ_CHUNK_SIZE);
    const sampleBuf = Buffer.allocUnsafe(Math.min(fdStat.size, BINARY_SAMPLE_SIZE));
    let sampleOffset = 0;
    let totalBytes = 0;

    while (true) {
      const bytesRead = fs.readSync(fd, chunk, 0, chunk.length, null);
      if (bytesRead === 0) {
        break;
      }
      totalBytes += bytesRead;
      if (totalBytes > MAX_FILE_SIZE) {
        throw new Error(`File exceeds ${MAX_FILE_SIZE} byte limit: ${relPath}`);
      }

      const slice = chunk.subarray(0, bytesRead);
      hash.update(slice);

      if (sampleOffset < sampleBuf.length) {
        const toCopy = Math.min(bytesRead, sampleBuf.length - sampleOffset);
        slice.copy(sampleBuf, sampleOffset, 0, toCopy);
        sampleOffset += toCopy;
      }
    }

    const actualSample = sampleBuf.subarray(0, sampleOffset);
    const truncated = totalBytes > sampleOffset;

    return {
      file: relPath,
      hash: hash.digest('hex'),
      size: totalBytes,
      binary: isBinaryBuffer(actualSample, truncated),
    };
  } finally {
    fs.closeSync(fd);
  }
}

function snapshot(root, paths) {
  const rootInfo = validateRoot(root);

  if (!Array.isArray(paths)) {
    throw new TypeError('paths must be an array of relative file paths');
  }
  if (paths.length > MAX_FILES) {
    throw new Error(`Too many paths: maximum is ${MAX_FILES}`);
  }

  const validated = paths.map((relPath) => ({
    relPath,
    segments: validateRelativePath(relPath),
  }));

  const results = [];
  for (let i = 0; i < validated.length; i += 1) {
    const { relPath, segments } = validated[i];
    results.push(inspectFile(rootInfo, relPath, segments));
  }
  return results;
}

module.exports = { snapshot };
