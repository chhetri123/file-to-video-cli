import * as fs from 'fs';
import * as path from 'path';
import crypto from 'crypto';
import { spawn } from 'child_process';
import ffmpegPath from 'ffmpeg-static';
import { deserializeHeader, HEADER_SIZE, type FileHeader } from './header.js';

export async function decodeVideoToFile(inputPath: string, outputDir: string): Promise<string> {
  if (!ffmpegPath) {
    throw new Error('ffmpeg-static path not found');
  }

  // Ensure output directory exists
  if (!fs.existsSync(outputDir)) {
    fs.mkdirSync(outputDir, { recursive: true });
  }

  console.log(`Starting decoder FFmpeg on ${inputPath}...`);

  const ffmpegProcess = spawn(ffmpegPath as unknown as string, [
    '-i', inputPath,
    '-f', 'rawvideo',
    '-pix_fmt', 'rgb24',
    'pipe:1' // Stream raw frames to stdout
  ]);

  let headerParsed = false;
  let header: FileHeader | null = null;
  let totalDataExpected = Infinity;
  let totalDataReceived = 0;
  
  const chunks: Buffer[] = [];
  let resolved = false;

  return new Promise((resolve, reject) => {
    // Read frames linearly from ffmpeg stdout stream
    ffmpegProcess.stdout.on('data', (chunk: Buffer) => {
      if (resolved) return;

      chunks.push(chunk);
      totalDataReceived += chunk.length;

      // 1. Once we have enough bytes, attempt to parse the header
      if (!headerParsed && totalDataReceived >= HEADER_SIZE) {
        const fullBuffer = Buffer.concat(chunks);
        const headerBuffer = fullBuffer.subarray(0, HEADER_SIZE);

        try {
          header = deserializeHeader(headerBuffer);
          headerParsed = true;
          totalDataExpected = HEADER_SIZE + header.originalSize;
          
          console.log(`Header successfully parsed!`);
          console.log(`  |- Original file: ${header.filename}`);
          console.log(`  |- Original size: ${header.originalSize} bytes`);
        } catch (e: any) {
          resolved = true;
          ffmpegProcess.kill();
          reject(new Error(`Failed to parse header. Video corrupted or not a valid FVFB format. ${e.message}`));
          return;
        }
      }

      // 2. We keep accumulating bytes until we read all expected file data
      if (headerParsed && totalDataReceived >= totalDataExpected && !resolved) {
        resolved = true;
        
        const fullBuffer = Buffer.concat(chunks);
        // Exclude the header and potential trailing padding frame bytes
        const fileData = fullBuffer.subarray(HEADER_SIZE, HEADER_SIZE + header!.originalSize);
        
        console.log(`Verifying bit-perfect checksum...`);
        const actualChecksum = crypto.createHash('sha256').update(fileData).digest();
        if (!actualChecksum.equals(header!.checksum)) {
          ffmpegProcess.kill();
          reject(new Error('Checksum validation failed! The video may be corrupted or a lossy codec was used.'));
          return;
        }

        console.log('✅ Checksum valid! Writing perfectly reconstructed file to disk...');
        const outputPath = path.join(outputDir, header!.filename);
        fs.writeFileSync(outputPath, fileData);
        console.log(`Output: ${outputPath}`);
        
        // Terminate FFmpeg early so we don't have to decode padding bytes
        ffmpegProcess.kill();
        resolve(outputPath);
      }
    });

    ffmpegProcess.stderr.on('data', (data) => {
       // Log FFmpeg debug output if needed, but it is expected and frequent
       // In case of emergency we would capture stderr
    });

    ffmpegProcess.on('close', (code) => {
      if (resolved) return;
      if (!headerParsed) {
        reject(new Error('Decoding process closed before header could be parsed. Invalid or corrupted video format.'));
      } else if (totalDataReceived < totalDataExpected) {
        reject(new Error(`Decoding process closed prematurely. Expected ${totalDataExpected} bytes but only got ${totalDataReceived} bytes.`));
      }
    });

    ffmpegProcess.on('error', (err) => {
      if (resolved) return;
      reject(new Error(`FFmpeg process encountered an error: ${err.message}`));
    });

  });
}
