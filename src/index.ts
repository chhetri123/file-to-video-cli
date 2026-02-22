#!/usr/bin/env node
import { Command } from 'commander';
import { encodeFileToVideo as encodeLossless } from './encoder.js';
import { decodeVideoToFile as decodeLossless } from './decoder.js';
import { encodeFileToYouTubeVideo } from './youtubeEncoder.js';
import { decodeYouTubeVideoToFile } from './youtubeDecoder.js';

const program = new Command();

program
  .name('f2v')
  .description('Encode any file to a video and decode it back (supports Lossless and YouTube-safe modes).')
  .version('1.1.0');

program
  .command('encode')
  .description('Encode a file into a video')
  .requiredOption('-i, --input <path>', 'Input file path to encode')
  .requiredOption('-o, --output <path>', 'Output video path (.mkv, .mp4)')
  .option('-m, --mode <type>', 'Encoding mode: "lossless" or "youtube"', 'youtube')
  .action(async (options) => {
    try {
      if (options.mode === 'lossless') {
        console.log('--- ENCODING IN LOSSLESS MODE ---');
        await encodeLossless(options.input, options.output);
      } else if (options.mode === 'youtube') {
        console.log('--- ENCODING IN YOUTUBE MODE ---');
        await encodeFileToYouTubeVideo(options.input, options.output);
      } else {
        throw new Error(`Unknown mode: ${options.mode}`);
      }
    } catch (err: any) {
      console.error('\n❌ Error during encoding:', err.message);
      process.exit(1);
    }
  });

program
  .command('decode')
  .description('Decode a video back into the original file')
  .requiredOption('-i, --input <path>', 'Input video path to decode')
  .requiredOption('-o, --output <path>', 'Output directory where the file will be constructed')
  .option('-m, --mode <type>', 'Decoding mode: "lossless" or "youtube"', 'youtube')
  .action(async (options) => {
    try {
      if (options.mode === 'lossless') {
        console.log('--- DECODING IN LOSSLESS MODE ---');
        await decodeLossless(options.input, options.output);
      } else if (options.mode === 'youtube') {
        console.log('--- DECODING IN YOUTUBE MODE ---');
        await decodeYouTubeVideoToFile(options.input, options.output);
      } else {
        throw new Error(`Unknown mode: ${options.mode}`);
      }
    } catch (err: any) {
      console.error('\n❌ Error during decoding:', err.message);
      process.exit(1);
    }
  });

program.parse(process.argv);
