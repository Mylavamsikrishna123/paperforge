import zlib from "node:zlib";

export interface ZipEntry {
  name: string;
  data: Buffer;
}

export interface DecodeZipOptions {
  maxCompressedBytes?: number;
  maxEntries?: number;
  maxTotalBytes?: number;
}

export const DEFAULT_MAX_COMPRESSED_BYTES = 25 * 1024 * 1024;
export const DEFAULT_MAX_ENTRIES = 250;
export const DEFAULT_MAX_TOTAL_BYTES = 50 * 1024 * 1024;
const LOCAL_FILE_SIG = 0x04034b50;
const CENTRAL_DIR_SIG = 0x02014b50;
const EOCD_SIG = 0x06054b50;
const ZIP64_EOCD_LOCATOR_SIG = 0x07064b50;
const WRAPPER_KEEP_DIRS = new Set(["sections", "chapters", "figures", "images", "img", "assets", "bib", "src", "styles"]);

export function formatZipBytes(bytes: number): string {
  const MB = 1024 * 1024;
  const KB = 1024;
  if (bytes >= MB) {
    const mb = bytes / MB;
    return `${Number.isInteger(mb) ? mb : mb.toFixed(1)} MB`;
  }
  if (bytes >= KB) {
    const kb = bytes / KB;
    return `${Number.isInteger(kb) ? kb : kb.toFixed(1)} KB`;
  }
  return `${bytes} bytes`;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function computeCrc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export class ZipFormatError extends Error {
  readonly status = 400;
}

function toDosTimeDate(date: Date): { dosTime: number; dosDate: number } {
  const year = Math.max(1980, date.getFullYear());
  const dosTime =
    ((date.getHours() & 0x1f) << 11) |
    ((date.getMinutes() & 0x3f) << 5) |
    ((date.getSeconds() >> 1) & 0x1f);
  const dosDate =
    (((year - 1980) & 0x7f) << 9) |
    (((date.getMonth() + 1) & 0x0f) << 5) |
    (date.getDate() & 0x1f);
  return { dosTime, dosDate };
}

/**
 * Encodes an array of relative-path files into a standard PKZIP archive using DEFLATE when smaller.
 */
export function encodeZip(entries: ZipEntry[]): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  const { dosTime, dosDate } = toDosTimeDate(new Date());
  let offset = 0;

  for (const entry of entries) {
    const cleanName = entry.name.replace(/\\/g, "/").replace(/^\/+/, "");
    const nameBuf = Buffer.from(cleanName, "utf8");
    const crc = computeCrc32(entry.data);
    const deflated = zlib.deflateRawSync(entry.data);
    const useDeflate = deflated.length < entry.data.length;
    const payload = useDeflate ? deflated : entry.data;
    const method = useDeflate ? 8 : 0;

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(LOCAL_FILE_SIG, 0);
    localHeader.writeUInt16LE(20, 4); // version needed 2.0
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(payload.length, 18);
    localHeader.writeUInt32LE(entry.data.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, payload);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(CENTRAL_DIR_SIG, 0);
    centralHeader.writeUInt16LE(20, 4); // version made by
    centralHeader.writeUInt16LE(20, 6); // version needed
    centralHeader.writeUInt16LE(0x0800, 8); // UTF-8 filename flag
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(payload.length, 20);
    centralHeader.writeUInt32LE(entry.data.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + payload.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(EOCD_SIG, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralBuf, eocd]);
}

function normalizeZipPath(rawName: string): string {
  if (rawName.includes("\0")) {
    throw new ZipFormatError("ZIP entry contains invalid NUL byte.");
  }
  const normalized = rawName.replace(/\\/g, "/");
  if (normalized.startsWith("/") || /^[A-Za-z]:/.test(normalized)) {
    throw new ZipFormatError(`ZIP entry uses disallowed absolute path: ${rawName}`);
  }
  const parts = normalized.split("/").filter((p) => p.length > 0 && p !== ".");
  if (parts.some((p) => p === "..")) {
    throw new ZipFormatError(`ZIP entry escapes project directory: ${rawName}`);
  }
  return parts.join("/");
}

/**
 * Unwraps a single top-level wrapper folder (common in Overleaf and Prism exports) when all files sit under it.
 */
export function stripSharedWrapperDir(entries: ZipEntry[]): ZipEntry[] {
  if (entries.length === 0 || !entries.every((e) => e.name.includes("/"))) {
    return entries;
  }
  const firstTop = entries[0].name.split("/")[0];
  if (!firstTop || WRAPPER_KEEP_DIRS.has(firstTop.toLowerCase())) {
    return entries;
  }
  const prefix = `${firstTop}/`;
  const allMatch = entries.every((e) => e.name.startsWith(prefix));
  const hasRootLevelFile = entries.some((e) => !e.name.slice(prefix.length).includes("/"));
  if (!allMatch || !hasRootLevelFile) {
    return entries;
  }
  return entries.map((e) => ({ name: e.name.slice(prefix.length), data: e.data }));
}

/**
 * Decodes a PKZIP buffer safely, verifying CRC32 and enforcing entry-count, size, and path-safety limits.
 */
export function decodeZip(zipBuf: Buffer, options: DecodeZipOptions = {}): ZipEntry[] {
  const maxCompressedBytes = options.maxCompressedBytes ?? DEFAULT_MAX_COMPRESSED_BYTES;
  const maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
  const maxTotalBytes = options.maxTotalBytes ?? DEFAULT_MAX_TOTAL_BYTES;

  if (zipBuf.length > maxCompressedBytes) {
    throw new ZipFormatError(
      `This zip is ${formatZipBytes(zipBuf.length)} compressed; the limit is ${formatZipBytes(maxCompressedBytes)}.`
    );
  }
  if (zipBuf.length < 22) {
    throw new ZipFormatError("Archive is too small to be a valid ZIP file.");
  }

  let eocdOffset = -1;
  const minOffset = Math.max(0, zipBuf.length - 65557);
  for (let i = zipBuf.length - 22; i >= minOffset; i--) {
    if (zipBuf.readUInt32LE(i) === EOCD_SIG) {
      const commentLen = zipBuf.readUInt16LE(i + 20);
      if (i + 22 + commentLen === zipBuf.length) {
        eocdOffset = i;
        break;
      }
    }
  }
  if (eocdOffset < 0) {
    throw new ZipFormatError("Invalid ZIP file: End of Central Directory record missing.");
  }

  const diskNo = zipBuf.readUInt16LE(eocdOffset + 4);
  const cdDiskNo = zipBuf.readUInt16LE(eocdOffset + 6);
  const totalEntries = zipBuf.readUInt16LE(eocdOffset + 10);
  const cdSize = zipBuf.readUInt32LE(eocdOffset + 12);
  const cdOffset = zipBuf.readUInt32LE(eocdOffset + 16);

  const hasZip64Locator = eocdOffset >= 20 && zipBuf.readUInt32LE(eocdOffset - 20) === ZIP64_EOCD_LOCATOR_SIG;
  if (hasZip64Locator || totalEntries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    throw new ZipFormatError(
      `ZIP64 archives are not supported. Re-create the archive as a standard ZIP (under ${formatZipBytes(maxCompressedBytes)} compressed and ${maxEntries} files).`
    );
  }
  if (diskNo !== 0 || cdDiskNo !== 0) {
    throw new ZipFormatError("Multi-disk ZIP archives are not supported. Upload a single standard ZIP file.");
  }
  if (totalEntries > maxEntries) {
    throw new ZipFormatError(`This zip has ${totalEntries} files; the limit is ${maxEntries}.`);
  }
  if (cdOffset + cdSize > eocdOffset) {
    throw new ZipFormatError("Corrupted ZIP central directory bounds.");
  }

  const out: ZipEntry[] = [];
  const seenPaths = new Set<string>();
  let cursor = cdOffset;
  let totalBytes = 0;

  for (let idx = 0; idx < totalEntries; idx++) {
    if (cursor + 46 > eocdOffset || zipBuf.readUInt32LE(cursor) !== CENTRAL_DIR_SIG) {
      throw new ZipFormatError("Invalid ZIP central directory entry.");
    }
    const flags = zipBuf.readUInt16LE(cursor + 8);
    const method = zipBuf.readUInt16LE(cursor + 10);
    const expectedCrc = zipBuf.readUInt32LE(cursor + 16);
    const compressedSize = zipBuf.readUInt32LE(cursor + 20);
    const uncompressedSize = zipBuf.readUInt32LE(cursor + 24);
    const nameLen = zipBuf.readUInt16LE(cursor + 28);
    const extraLen = zipBuf.readUInt16LE(cursor + 30);
    const commentLen = zipBuf.readUInt16LE(cursor + 32);
    const localOffset = zipBuf.readUInt32LE(cursor + 42);

    const headerEnd = cursor + 46 + nameLen + extraLen + commentLen;
    if (headerEnd > eocdOffset) {
      throw new ZipFormatError("Truncated ZIP central directory header.");
    }
    const rawName = zipBuf.subarray(cursor + 46, cursor + 46 + nameLen).toString("utf8");
    cursor = headerEnd;

    if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff || localOffset === 0xffffffff) {
      throw new ZipFormatError(
        `ZIP64 archives are not supported (${rawName}). Re-create the archive as a standard ZIP (under ${formatZipBytes(maxCompressedBytes)} compressed and ${maxEntries} files).`
      );
    }
    if ((flags & 1) !== 0) {
      throw new ZipFormatError(
        `Encrypted (password-protected) ZIP archives are not supported (${rawName}). Remove the password and upload an unencrypted ZIP.`
      );
    }
    if (rawName.endsWith("/")) continue;

    const cleanName = normalizeZipPath(rawName);
    if (!cleanName || cleanName.startsWith("__MACOSX/") || cleanName.split("/").pop() === ".DS_Store") {
      continue;
    }

    // Reject ambiguous destinations before import can clear or overwrite the workspace.
    const pathKey = cleanName.toLowerCase();
    if (seenPaths.has(pathKey)) {
      throw new ZipFormatError(`Duplicate ZIP entry: ${cleanName}`);
    }
    seenPaths.add(pathKey);

    if (totalBytes + uncompressedSize > maxTotalBytes) {
      let declaredTotal = totalBytes + uncompressedSize;
      let scan = cursor;
      for (let rest = idx + 1; rest < totalEntries; rest++) {
        if (scan + 46 > eocdOffset || zipBuf.readUInt32LE(scan) !== CENTRAL_DIR_SIG) break;
        const restSize = zipBuf.readUInt32LE(scan + 24);
        const restNameLen = zipBuf.readUInt16LE(scan + 28);
        const restExtraLen = zipBuf.readUInt16LE(scan + 30);
        const restCommentLen = zipBuf.readUInt16LE(scan + 32);
        const restEnd = scan + 46 + restNameLen + restExtraLen + restCommentLen;
        if (restEnd > eocdOffset) break;
        const restName = zipBuf.subarray(scan + 46, scan + 46 + restNameLen).toString("utf8");
        scan = restEnd;
        if (!restName.endsWith("/") && restSize !== 0xffffffff) {
          declaredTotal += restSize;
        }
      }
      throw new ZipFormatError(
        `This zip is ${formatZipBytes(declaredTotal)} uncompressed; the limit is ${formatZipBytes(maxTotalBytes)}.`
      );
    }

    if (localOffset + 30 > zipBuf.length || zipBuf.readUInt32LE(localOffset) !== LOCAL_FILE_SIG) {
      throw new ZipFormatError(`Corrupted local file header for ${cleanName}.`);
    }
    const localNameLen = zipBuf.readUInt16LE(localOffset + 26);
    const localExtraLen = zipBuf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > zipBuf.length) {
      throw new ZipFormatError(`Truncated compressed payload for ${cleanName}.`);
    }

    const compressedSlice = zipBuf.subarray(dataStart, dataEnd);
    let data: Buffer;
    if (method === 0) {
      data = Buffer.from(compressedSlice);
    } else if (method === 8) {
      try {
        data = zlib.inflateRawSync(compressedSlice, { maxOutputLength: maxTotalBytes - totalBytes });
      } catch (err) {
        const code = (err as NodeJS.ErrnoException)?.code;
        if (code === "ERR_BUFFER_TOO_LARGE" || err instanceof RangeError) {
          throw new ZipFormatError(
            `This zip expands beyond the ${formatZipBytes(maxTotalBytes)} uncompressed limit (while reading ${cleanName}).`
          );
        }
        throw err;
      }
    } else {
      throw new ZipFormatError(`Unsupported compression method ${method} for ${cleanName}.`);
    }

    if (computeCrc32(data) !== expectedCrc) {
      throw new ZipFormatError(`CRC32 checksum mismatch for ${cleanName}.`);
    }
    totalBytes += data.length;
    if (totalBytes > maxTotalBytes) {
      throw new ZipFormatError(
        `This zip is ${formatZipBytes(totalBytes)} uncompressed; the limit is ${formatZipBytes(maxTotalBytes)}.`
      );
    }
    out.push({ name: cleanName, data });
  }

  return stripSharedWrapperDir(out);
}
