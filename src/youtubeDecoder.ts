import * as fs from 'fs';
import * as path from 'path';
import crypto from 'crypto';
import { spawn } from 'child_process';
import ffmpegPath from 'ffmpeg-static';
import cliProgress from 'cli-progress';
import { deserializeHeader, HEADER_SIZE, type FileHeader } from './header.js';
import { YT_FRAME_WIDTH, YT_FRAME_HEIGHT, YT_BLOCK_SIZE, REDUNDANCY_LEVEL } from './youtubeEncoder.js';

export async function decodeYouTubeVideoToFile(inputPath: string, outputDir: string): Promise<string> {
  if (!ffmpegPath) {
    throw new Error('ffmpeg-static path not found');
  }

  if (!fs.existsSync(outputDir)) {
    fs.mkdirSync(outputDir, { recursive: true });
  }

  console.log(`Starting YouTube-safe decoder FFmpeg on ${inputPath}...`);

  const ffmpegProcess = spawn(ffmpegPath as unknown as string, [
    '-i', inputPath,
    '-f', 'image2pipe', // output as raw RGB frames
    '-pix_fmt', 'rgb24',
    '-vcodec', 'rawvideo',
    'pipe:1'
  ]);

  let headerParsed = false;
  let header: FileHeader | null = null;
  
  const BYTES_PER_FRAME = YT_FRAME_WIDTH * YT_FRAME_HEIGHT * 3;
  let frameBuffer = Buffer.alloc(0);
  
  const BLOCKS_X = YT_FRAME_WIDTH / YT_BLOCK_SIZE;
  const BLOCKS_Y = YT_FRAME_HEIGHT / YT_BLOCK_SIZE;

  let resolved = false;

  // Processing state
  let tmrAccumulator: number[] = [];
  let byteAccumulator = 0;
  let bitsInByte = 0;
  let totalDecodedBytes = 0;
  const byteChunks: Buffer[] = [];

  const progressBar = new cliProgress.SingleBar({
    format: 'Decoding YT [{bar}] {percentage}% | ETA: {eta}s | {value}/{total} bytes',
  }, cliProgress.Presets.shades_classic);

  return new Promise((resolve, reject) => {
    ffmpegProcess.stdout.on('data', (chunk: Buffer) => {
      if (resolved) return;

      frameBuffer = Buffer.concat([frameBuffer, chunk]);

      while (frameBuffer.length >= BYTES_PER_FRAME && !resolved) {
        // Extract 1 full frame
        const currentFrameBytes = frameBuffer.subarray(0, BYTES_PER_FRAME);
        frameBuffer = frameBuffer.subarray(BYTES_PER_FRAME);

        // Map blocks to bits
        let frameBits: number[] = [];
        for (let by = 0; by < BLOCKS_Y; by++) {
          for (let bx = 0; bx < BLOCKS_X; bx++) {
            const cx = bx * YT_BLOCK_SIZE + Math.floor(YT_BLOCK_SIZE / 2);
            const cy = by * YT_BLOCK_SIZE + Math.floor(YT_BLOCK_SIZE / 2);
            
            const pixelOffset = (cy * YT_FRAME_WIDTH + cx) * 3;
            const r = currentFrameBytes[pixelOffset];
            const g = currentFrameBytes[pixelOffset + 1];
            const b = currentFrameBytes[pixelOffset + 2];
            
            const luminance = 0.299 * r! + 0.587 * g! + 0.114 * b!;
            frameBits.push(luminance > 128 ? 1 : 0);
          }
        }

        // Reconstruct bytes incrementally with TMR Error Correction
        let frameDecodedBytes: number[] = [];
        for (let bit of frameBits) {
          tmrAccumulator.push(bit);
          if (tmrAccumulator.length === REDUNDANCY_LEVEL) {
            let sum = 0;
            for (let t of tmrAccumulator) sum += t;
            let resolvedBit = sum >= Math.ceil(REDUNDANCY_LEVEL / 2) ? 1 : 0;
            
            byteAccumulator = (byteAccumulator << 1) | resolvedBit;
            bitsInByte++;
            
            if (bitsInByte === 8) {
              frameDecodedBytes.push(byteAccumulator);
              byteAccumulator = 0;
              bitsInByte = 0;
              totalDecodedBytes++;
            }
            tmrAccumulator = [];
          }
        }

        if (frameDecodedBytes.length > 0) {
          byteChunks.push(Buffer.from(frameDecodedBytes));
        }

        // Try to parse header initially
        if (!headerParsed && totalDecodedBytes >= HEADER_SIZE) {
           const fullBuffer = Buffer.concat(byteChunks);
           try {
             header = deserializeHeader(fullBuffer.subarray(0, HEADER_SIZE));
             headerParsed = true;
             console.log(`Header successfully recovered via TMR error-correction!`);
             console.log(`  |- Original file: ${header.filename}`);
             console.log(`  |- Original size: ${header.originalSize} bytes`);
             progressBar.start(header.originalSize, 0);
           } catch (e: any) {
             // If corruption occurs in the header, wait until next frame to try a new offset if advanced error logic exists
             // Here we just silently wait if it threw, though it assumes perfect alignment at start
           }
        }

        // Update progress and check completion
        if (headerParsed && header) {
          const currentDataBytes = totalDecodedBytes - HEADER_SIZE;
          if (currentDataBytes <= header.originalSize) {
            progressBar.update(currentDataBytes);
          }

          if (currentDataBytes >= header.originalSize) {
            resolved = true;
            progressBar.stop();
            const fullBuffer = Buffer.concat(byteChunks);
            const fileData = fullBuffer.subarray(HEADER_SIZE, HEADER_SIZE + header.originalSize);
            
            console.log(`\nVerifying bit-perfect checksum...`);
            const actualChecksum = crypto.createHash('sha256').update(fileData).digest();
            if (!actualChecksum.equals(header.checksum)) {
              ffmpegProcess.kill();
              reject(new Error('Checksum validation failed! The video corruption exceeded TMR capacity.'));
              return;
            }

            console.log('✅ Checksum valid! TMR Error correction perfectly rebuilt the file.');
            const outputPath = path.join(outputDir, header.filename);
            fs.writeFileSync(outputPath, fileData);
            console.log(`Output: ${outputPath}\n`);
            
            ffmpegProcess.kill();
            resolve(outputPath);
          }
        }
      }
    });

    ffmpegProcess.stderr.on('data', () => {}); // Ignore FFmpeg metadata logs

    ffmpegProcess.on('close', (code) => {
      if (resolved) return;
      if (!resolved) {
        if (headerParsed) progressBar.stop();
        reject(new Error(`Decoding failed: End of stream reached without completing checksum.`));
      }
    });

    ffmpegProcess.on('error', (err) => {
      if (resolved) return;
      if (headerParsed) progressBar.stop();
      reject(new Error(`FFmpeg error: ${err.message}`));
    });

  });
}
