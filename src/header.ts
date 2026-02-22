import crypto from 'crypto';

export const HEADER_SIZE = 512;

export interface FileHeader {
  magic: string;
  version: number;
  originalSize: number;
  filename: string;
  checksum: Buffer; // 32 bytes
}

export const MAGIC_BYTES = Buffer.from('FVFB', 'ascii');
export const VERSION = 1;

/**
 * Serializes the file metadata into a 512-byte binary header.
 * 
 * Format:
 * [0-3]   Magic Bytes 'FVFB'
 * [4]     Version (UInt8)
 * [5-12]  Original File Size (BigUInt64BE)
 * [13-14] Filename Length (UInt16BE)
 * [15-270] Filename (UTF-8, max 256 bytes)
 * [271-302] Checksum (SHA-256, 32 bytes)
 * [303-511] Zero Padding
 */
export function serializeHeader(originalSize: number, filename: string, fileData: Buffer): Buffer {
  const header = Buffer.alloc(HEADER_SIZE);
  let offset = 0;

  // 1. Magic Bytes (4 bytes)
  MAGIC_BYTES.copy(header, offset);
  offset += 4;

  // 2. Version (1 byte)
  header.writeUInt8(VERSION, offset);
  offset += 1;

  // 3. Original File Size (8 bytes)
  header.writeBigUInt64BE(BigInt(originalSize), offset);
  offset += 8;

  // 4. Filename
  const filenameBuffer = Buffer.from(filename, 'utf-8');
  if (filenameBuffer.length > 256) {
    throw new Error('Filename exceeds maximum allowed length of 256 bytes');
  }
  
  // Length (2 bytes)
  header.writeUInt16BE(filenameBuffer.length, offset);
  offset += 2;
  
  // Bytes (256 bytes max, padded)
  filenameBuffer.copy(header, offset);
  offset += 256;

  // 5. Checksum (32 bytes)
  const checksum = crypto.createHash('sha256').update(fileData).digest();
  checksum.copy(header, offset);
  offset += 32;

  return header;
}

/**
 * Deserializes a 512-byte binary header back into metadata.
 */
export function deserializeHeader(buffer: Buffer): FileHeader {
  if (buffer.length < HEADER_SIZE) {
    throw new Error(`Buffer too small for header. Expected at least ${HEADER_SIZE} bytes.`);
  }

  let offset = 0;

  // 1. Magic Bytes
  const magic = buffer.subarray(offset, offset + 4).toString('ascii');
  offset += 4;
  if (magic !== 'FVFB') {
    throw new Error('Invalid magic bytes. Not a valid FVFB file.');
  }

  // 2. Version
  const version = buffer.readUInt8(offset);
  offset += 1;
  if (version !== VERSION) {
    throw new Error(`Unsupported version version: ${version}`);
  }

  // 3. Original File Size
  const originalSize = Number(buffer.readBigUInt64BE(offset));
  offset += 8;

  // 4. Filename
  const filenameLength = buffer.readUInt16BE(offset);
  offset += 2;
  const filename = buffer.subarray(offset, offset + filenameLength).toString('utf-8');
  offset += 256;

  // 5. Checksum
  const checksum = Buffer.alloc(32);
  buffer.subarray(offset, offset + 32).copy(checksum);
  offset += 32;

  return { magic, version, originalSize, filename, checksum };
}
