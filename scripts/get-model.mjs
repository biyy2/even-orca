// Downloads the whisper model for voice replies (large-v3-turbo q5_0, about 550 MB) from the official source (optional).
import { createWriteStream, mkdirSync, renameSync } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { dirname } from 'node:path';
import { DEFAULT_MODEL as MODEL } from '../bridge/whisper.mjs';

const URL_ = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q5_0.bin';
mkdirSync(dirname(MODEL), { recursive: true });
console.log(`downloading → ${MODEL}`);
const res = await fetch(URL_);
if (!res.ok || !res.body) {
  console.error(`download failed: HTTP ${res.status}`);
  process.exit(1);
}
await pipeline(Readable.fromWeb(res.body), createWriteStream(MODEL + '.part'));
renameSync(MODEL + '.part', MODEL);
console.log(`saved: ${MODEL}`);
