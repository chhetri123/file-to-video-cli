import * as fs from 'fs';
import * as path from 'path';
import { spawn } from 'child_process';
import ffmpegPath from 'ffmpeg-static';
import cliProgress from 'cli-progress';
import { serializeHeader, HEADER_SIZE } from './header.js';

export const FRAME_WIDTH = 1280;
export const FRAME_HEIGHT = 720;
export const BYTES_PER_PIXEL = 3; // RGB24
export const FRAME_SIZE = FRAME_WIDTH * FRAME_HEIGHT * BYTES_PER_PIXEL; // 2,764,800 bytes
export const FPS = 30;

export async function encodeFileToVideo(inputPath: string, outputPath: string): Promise<void> {
  if (!ffmpegPath) {
    throw new Error('ffmpeg-static path not found');
  }

  console.log(`Reading file: ${inputPath}...`);
  const fileData = await fs.promises.readFile(inputPath);
  const originalSize = fileData.length;
  const filename = path.basename(inputPath);

  console.log(`Generating header...`);
  const header = serializeHeader(originalSize, filename, fileData);

  const payloadSize = header.length + fileData.length;
  
  // Calculate padding to complete the final frame exactly
  const paddingNeeded = (FRAME_SIZE - (payloadSize % FRAME_SIZE)) % FRAME_SIZE;
  const totalSize = payloadSize + paddingNeeded;

  console.log(`Original file size: ${originalSize} bytes`);
  console.log(`Total payload (with header & padding): ${totalSize} bytes`);
  
  const totalFrames = totalSize / FRAME_SIZE;
  console.log(`Frames to generate: ${totalFrames} (resolution: ${FRAME_WIDTH}x${FRAME_HEIGHT})`);

  // Combine header, file data, and padding into a single buffer
  console.log(`Constructing buffer in memory...`);
  const combinedBuffer = Buffer.alloc(totalSize);
  header.copy(combinedBuffer, 0);
  fileData.copy(combinedBuffer, HEADER_SIZE);
  // Optional zero-padding bytes are already 0 because of Buffer.alloc

  console.log(`Starting FFmpeg...`);
  const progressBar = new cliProgress.SingleBar({
    format: 'Encoding [{bar}] {percentage}% | ETA: {eta}s | {value}/{total} frames',
  }, cliProgress.Presets.shades_classic);
  progressBar.start(totalFrames, 0);

  return new Promise((resolve, reject) => {
    const ffmpegProcess = spawn(ffmpegPath as unknown as string, [
      '-y', // Overwrite output path
      '-f', 'rawvideo', // Output raw binary frames
      '-pix_fmt', 'rgb24', // Use exactly 3 bytes per pixel
      '-s', `${FRAME_WIDTH}x${FRAME_HEIGHT}`, // Frame resolution
      '-r', `${FPS}`, // Frame rate
      '-i', 'pipe:0', // Pipe input from stdin
      '-c:v', 'ffv1', // FFV1 Lossless codec
      '-level', '3', // Appropriate level for FFV1
      outputPath // Output MKV file
    ]);

    ffmpegProcess.stderr.on('data', (data) => {
      // FFmpeg prints logs to stderr even if successful, mostly ignore unless process fails
    });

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
      console.error(`\n❌ Failed to start FFmpeg process: ${err.message}`);
      reject(err);
    });

    // Write chunks of frames safely to handle backpressure
    let offset = 0;
    let frameCount = 0;

    function writeNextChunk() {
      let ok = true;
      while (offset < totalSize && ok) {
        // Write exactly 1 frame at a time to track progress easily
        const chunk = combinedBuffer.subarray(offset, Math.min(offset + FRAME_SIZE, totalSize));
        ok = ffmpegProcess.stdin.write(chunk);
        
        offset += chunk.length;
        frameCount++;
        progressBar.update(frameCount);
      }

      if (offset < totalSize) {
        // Wait for stdin to drain before pushing more frames
        ffmpegProcess.stdin.once('drain', writeNextChunk);
      } else {
        // All frames written, finish input stream
        ffmpegProcess.stdin.end();
      }
    }

    // Start pushing frames to FFmpeg
    writeNextChunk();
  });
}
