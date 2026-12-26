// G2 のマイク音声(PCM 16kHz mono s16le)を whisper.cpp で文字にする。すべてこの PC 内で完結し外部に送らない。
// whisper-cli もモデルも任意。無ければ音声機能だけが「使えない」と返り、ブリッジ自体は普通に動く。
import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir, homedir, cpus } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { which, isWin, dirOf } from './platform.mjs';

const run = promisify(execFile);
const here = dirOf(import.meta.url);
const ROOT = resolve(here, '..');

// 各自の環境設定(git 管理外)。{ "whisper": { "bin": "...", "model": "...", "language": "auto", "threads": 8 } }
// 相対パスはリポジトリのルートからの位置として扱う
function localWhisper() {
  try {
    const w = JSON.parse(readFileSync(join(here, 'config.local.json'), 'utf8')).whisper;
    return w && typeof w === 'object' ? w : {};
  } catch {
    return {};
  }
}
const abs = (p) => (p ? resolve(ROOT, p) : '');

// モデルの探索候補。tools/whisper/models(get-model・手動配置)→ 従来のキャッシュ → VoiceInk(macOS)
// 日本語・韓国語は multilingual モデルが必要(*.en は不可)。精度と速度のバランスから small 系を優先する
const MODEL_NAMES = ['ggml-small-q5_1.bin', 'ggml-small.bin', 'ggml-large-v3-turbo-q5_0.bin', 'ggml-base.bin'];
const MODEL_DIRS = [
  join(ROOT, 'tools', 'whisper', 'models'),
  join(homedir(), '.cache', 'even-orca'),
  join(homedir(), 'Library/Application Support/com.prakashjoshipax.VoiceInk/WhisperModels'),
];
export const DEFAULT_MODEL = join(homedir(), '.cache', 'even-orca', 'ggml-large-v3-turbo-q5_0.bin');

// モデルの場所: WHISPER_MODEL > config.local.json > 探索。呼び出しごとに評価する(後からファイルを置いても反映される)
export function modelPath() {
  const set = process.env.WHISPER_MODEL || abs(localWhisper().model);
  if (set) return set;
  for (const d of MODEL_DIRS) for (const n of MODEL_NAMES) if (existsSync(join(d, n))) return join(d, n);
  return DEFAULT_MODEL;
}

// whisper.cpp の実行ファイル: WHISPER_BIN > config.local.json > tools/whisper/bin > PATH(whisper-cli / whisper-cpp)
export function whisperBin() {
  const set = process.env.WHISPER_BIN || abs(localWhisper().bin);
  if (set) return existsSync(set) ? set : null;
  const names = isWin ? ['whisper-cli.exe', 'whisper-cli', 'whisper-cpp.exe'] : ['whisper-cli', 'whisper-cpp'];
  for (const n of names) {
    const p = join(ROOT, 'tools', 'whisper', 'bin', n);
    if (existsSync(p)) return p;
  }
  for (const n of names) {
    const p = which(n);
    if (p) return p;
  }
  return null;
}

// 音声機能が使えるか。reason は noBinary / noModel(使えるときは null)
export function voiceStatus() {
  if (!whisperBin()) return { ok: false, reason: 'noBinary' };
  if (!existsSync(modelPath())) return { ok: false, reason: 'noModel' };
  return { ok: true, reason: null };
}

export class VoiceUnavailable extends Error {
  constructor(reason) {
    super(`voice unavailable: ${reason}`);
    this.reason = reason;
  }
}

function wav(pcm) {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0);
  h.writeUInt32LE(36 + pcm.length, 4);
  h.write('WAVEfmt ', 8);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20); // PCM
  h.writeUInt16LE(1, 22); // mono
  h.writeUInt32LE(16000, 24);
  h.writeUInt32LE(32000, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write('data', 36);
  h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

// lang: アプリの言語(ja / en / ko)。stt 設定(config.json の stt: { ja: 'ja', ko: 'ko', ... })か環境変数 WHISPER_LANG で上書きできる。
// 'auto' を指定すると whisper が自動判定する
export async function transcribe(pcm, lang = 'en', sttMap = {}) {
  const st = voiceStatus();
  if (!st.ok) throw new VoiceUnavailable(st.reason);
  // 言語: WHISPER_LANG > config.local.json の whisper.language > stt マップ > 'auto'
  const local = localWhisper();
  const language = process.env.WHISPER_LANG || local.language || sttMap[lang] || sttMap.default || 'auto';
  const threads = String(Math.max(1, Math.min(Number(local.threads) || 8, cpus().length)));
  const dir = await mkdtemp(join(tmpdir(), 'eho-'));
  try {
    const file = join(dir, 'in.wav');
    await writeFile(file, wav(pcm));
    const { stdout } = await run(whisperBin(), ['-m', modelPath(), '-l', language, '-t', threads, '-nt', '-np', '-f', file], {
      timeout: 60_000,
      windowsHide: true,
    });
    return stdout.trim();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
