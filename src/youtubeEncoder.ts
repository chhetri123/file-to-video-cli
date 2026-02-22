import * as fs from 'fs';
import * as path from 'path';
import { spawn } from 'child_process';
import ffmpegPath from 'ffmpeg-static';
import cliProgress from 'cli-progress';
import { serializeHeader, HEADER_SIZE } from './header.js';

export const YT_FRAME_WIDTH = 1280;
export const YT_FRAME_HEIGHT = 720;
export const YT_BLOCK_SIZE = 8; // 8x8 pixels per bit
export const YT_FPS = 30;

// Number of bits we can fit in one frame
export const BITS_PER_FRAME = (YT_FRAME_WIDTH / YT_BLOCK_SIZE) * (YT_FRAME_HEIGHT / YT_BLOCK_SIZE); // 160 * 90 = 14,400 bits
// TMR: Triple Modular Redundancy (each bit is repeated 3 times) for error correction
export const REDUNDANCY_LEVEL = 3; 

export async function encodeFileToYouTubeVideo(inputPath: string, outputPath: string): Promise<void> {
  if (!ffmpegPath) {
    throw new Error('ffmpeg-static path not found');
  }

  console.log(`Reading file: ${inputPath}...`);
  const fileData = await fs.promises.readFile(inputPath);
  const originalSize = fileData.length;
  const filename = path.basename(inputPath);

  console.log(`Generating header...`);
  const header = serializeHeader(originalSize, filename, fileData);

  // Payload is header + file data
  const payloadBuffer = Buffer.concat([header, fileData]);
  
  // Total bits needed with redundancy
  const totalBitsOriginal = payloadBuffer.length * 8;
  const totalBitsRedundant = totalBitsOriginal * REDUNDANCY_LEVEL;
  
  // How many frames?
  const totalFrames = Math.ceil(totalBitsRedundant / BITS_PER_FRAME);
  
  console.log(`Original payload size: ${payloadBuffer.length} bytes`);
  console.log(`TMR Error Correction applied (x${REDUNDANCY_LEVEL} size). Total bits: ${totalBitsRedundant}`);
  console.log(`Frames to generate: ${totalFrames} (resolution: ${YT_FRAME_WIDTH}x${YT_FRAME_HEIGHT} with ${YT_BLOCK_SIZE}x${YT_BLOCK_SIZE} blocks)`);

  const progressBar = new cliProgress.SingleBar({
    format: 'Encoding YT [{bar}] {percentage}% | ETA: {eta}s | {value}/{total} frames',
  }, cliProgress.Presets.shades_classic);
  progressBar.start(totalFrames, 0);

  return new Promise((resolve, reject) => {
    const ffmpegProcess = spawn(ffmpegPath as unknown as string, [
      '-y',
      '-f', 'rawvideo',
      '-pix_fmt', 'rgb24',
      '-s', `${YT_FRAME_WIDTH}x${YT_FRAME_HEIGHT}`,
      '-r', `${YT_FPS}`,
      '-i', 'pipe:0',
      '-c:v', 'libx264',
      '-preset', 'fast',
      '-crf', '18', // High quality but mathematically lossy
      '-pix_fmt', 'yuv420p', // Standard YouTube pixel format
      outputPath
    ]);

    ffmpegProcess.stderr.on('data', () => {}); // FFmpeg logs

    ffmpegProcess.on('close', (code) => {
      progressBar.stop();
      if (code === 0) {
        console.log(`\n✅ Successfully encoded to ${outputPath}`);
        resolve();
      } else {
        reject(new Error(`FFmpeg exited with error code ${code}`));
      }
    });

    ffmpegProcess.on('error', (err) => {
      progressBar.stop();
      reject(err);
    });

    // Write frames asynchronously to prevent blocking the event loop entirely
    let currentBitIndex = 0; // index in the redundant stream
    let currentFrame = 0;

    // A pre-allocated buffer for a single frame (1280 * 720 * 3 bytes)
    const frameBuffer = Buffer.alloc(YT_FRAME_WIDTH * YT_FRAME_HEIGHT * 3);
    const BLACK = Buffer.from([0, 0, 0]);
    const WHITE = Buffer.from([255, 255, 255]);

    const BLOCKS_X = YT_FRAME_WIDTH / YT_BLOCK_SIZE;
    const BLOCKS_Y = YT_FRAME_HEIGHT / YT_BLOCK_SIZE;

    function getBitWithTMR(index: number): number {
      // With TMR=3, bits are stored as: B0, B0, B0, B1, B1, B1...
      if (index >= totalBitsRedundant) return 0; // padding bits
      const originalBitIndex = Math.floor(index / REDUNDANCY_LEVEL);
      const byteIndex = Math.floor(originalBitIndex / 8);
      const bitInByte = 7 - (originalBitIndex % 8); // Read MSB first
      const byte = payloadBuffer[byteIndex];
      return (byte! >> bitInByte) & 1;
    }

    function generateFrameAndWrite() {
      let ok = true;

      while (currentFrame < totalFrames && ok) {
        // Build one frame
        for (let by = 0; by < BLOCKS_Y; by++) {
          for (let bx = 0; bx < BLOCKS_X; bx++) {
            const bit = getBitWithTMR(currentBitIndex++);
            const color = bit === 1 ? WHITE : BLACK;

            // Fill the 8x8 block
            const startX = bx * YT_BLOCK_SIZE;
            const startY = by * YT_BLOCK_SIZE;

            for (let py = 0; py < YT_BLOCK_SIZE; py++) {
              for (let px = 0; px < YT_BLOCK_SIZE; px++) {
                const pixelOffset = ((startY + py) * YT_FRAME_WIDTH + (startX + px)) * 3;
                color.copy(frameBuffer, pixelOffset);
              }
            }
          }
        }

        ok = ffmpegProcess.stdin.write(frameBuffer);
        currentFrame++;
        progressBar.update(currentFrame);
      }

      if (currentFrame < totalFrames) {
        ffmpegProcess.stdin.once('drain', generateFrameAndWrite);
      } else {
        ffmpegProcess.stdin.end();
      }
    }

    generateFrameAndWrite();
  });
}
