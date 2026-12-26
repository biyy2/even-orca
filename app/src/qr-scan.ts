// QR で接続コードを読み取る(ペアリング用)。Even アプリの SDK(captureImageFromCamera / pickImageFromAlbum)で撮影・選択した画像から読む。
// SDK が使えない時は <input type="file"> に切り替える。読めた接続コードは onPaired(main.ts の「保存して再接続」)に渡す。
// WebView ではブラウザのカメラ API が使えないため、カメラのライブ走査は行わない。
//
// 純粋な関数(extractPairingCode / decodeImageData / assetToDataUrl)は DOM を使わない。node テスト(test/qr-scan.test.mjs)から直接 import する。
import jsQR from 'jsqr';
import { extractPairParam, parseCode } from './pairing';
import { t } from './i18n';

// ---- 純粋な部分 ----

// SDK の AppImageAsset と同じ形(すべて任意)。base64 は画像の中身(data: で始まる場合もある)
export type QrImageAsset = { path?: string; name?: string; mimeType?: string; size?: number; base64?: string };
// main.ts が渡す Even アプリのブリッジ(SDK の EvenAppBridge のうち使う 2 つ)
export type QrBridge = {
  captureImageFromCamera?: () => Promise<QrImageAsset | null>;
  pickImageFromAlbum?: () => Promise<QrImageAsset | null>;
};

// QR の中身から接続コードを取り出す。受け付ける形: "http(s)://…/#pair=eho2.…", "http(s)://…/?pair=eho2.…"(amp;pair・URL エンコードも可), 生の "eho2.…"
// 取り出せても parseCode で検証し、通らなければ null(Tailscale 以外の接続先や壊れたコードはここで落ちる)
export function extractPairingCode(text: string): string | null {
  const s = String(text ?? '').trim();
  if (!s) return null;
  let candidate: string | null;
  if (/^https?:\/\//i.test(s)) {
    let u: URL;
    try {
      u = new URL(s);
    } catch {
      return null;
    }
    candidate = extractPairParam(u.hash, u.search).value;
  } else {
    candidate = s;
  }
  const code = (candidate ?? '').trim();
  if (!code.startsWith('eho2.')) return null;
  return parseCode(code) ? code : null;
}

// RGBA のピクセル列から QR を1つ読む。読めなければ null。白黒反転した QR にも対応するため dontInvert の後に attemptBoth も試す
export function decodeImageData(data: Uint8ClampedArray, width: number, height: number): string | null {
  for (const inversionAttempts of ['dontInvert', 'attemptBoth'] as const) {
    const hit = jsQR(data, width, height, { inversionAttempts });
    if (hit?.data) return hit.data;
  }
  return null;
}

// SDK の画像(base64)を <img> に入れられる data: URL にする。base64 が空なら null。
// 空白・改行は取り除く。data: で始まっていればそのまま返す。mimeType が無ければ image/jpeg とみなす
export function assetToDataUrl(asset: QrImageAsset | null | undefined): string | null {
  const raw = (asset?.base64 ?? '').trim();
  if (!raw) return null;
  if (raw.startsWith('data:')) return raw;
  const b64 = raw.replace(/\s+/g, '');
  if (!b64) return null;
  return `data:${asset?.mimeType || 'image/jpeg'};base64,${b64}`;
}

// ---- ブラウザ側(Even アプリの撮影・選択、写真の読み取り) ----

type Opts = {
  bridge?: QrBridge | null;
  onPaired: (code: string) => Promise<void>;
  diag?: (line: string) => void;
};
type BarcodeDetectorLike = { detect(source: CanvasImageSource): Promise<{ rawValue: string }[]> };
type BarcodeDetectorCtor = new (o: { formats: string[] }) => BarcodeDetectorLike;
type NativeMethod = 'captureImageFromCamera' | 'pickImageFromAlbum';

// SDK が「未対応」を伝えるエラーの文言(これに当たれば、ファイル入力にフォールバックする)
const UNSUPPORTED_RE = /unsupported|not implemented|not found|unknown method|no such method/i;

let cfg: Opts | null = null;
let busy = false; // 撮影・読み取りの途中は、ボタンの連打を無視する
let canvas: HTMLCanvasElement | null = null;

const $e = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const setStatus = (msg: string) => {
  $e('qrStatus').textContent = msg;
};
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const tick = () => new Promise<void>((r) => setTimeout(r, 0)); // 各パスの間に UI へ制御を戻す

// 画像の一部(sx,sy,sw,sh)を w x h に描き、ピクセルを取り出す
function draw(src: CanvasImageSource, sx: number, sy: number, sw: number, sh: number, w: number, h: number): ImageData | null {
  canvas ??= document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(src, sx, sy, sw, sh, 0, 0, w, h);
  return ctx.getImageData(0, 0, w, h);
}

// グレースケール化して明るさを伸ばす(最小..最大 → 0..255)。binarize なら中央値 128 で白黒に二値化する
function grayscale(px: ImageData, binarize: boolean): ImageData {
  const d = px.data;
  const n = d.length / 4;
  const lum = new Float32Array(n);
  let min = 255;
  let max = 0;
  for (let i = 0, j = 0; i < n; i++, j += 4) {
    const l = (d[j] * 299 + d[j + 1] * 587 + d[j + 2] * 114) / 1000;
    lum[i] = l;
    if (l < min) min = l;
    if (l > max) max = l;
  }
  const span = max - min || 1;
  for (let i = 0, j = 0; i < n; i++, j += 4) {
    let v = ((lum[i] - min) * 255) / span;
    if (binarize) v = v >= 128 ? 255 : 0;
    d[j] = d[j + 1] = d[j + 2] = v;
    d[j + 3] = 255;
  }
  return px;
}

// jsQR に順番に試す画像を作る(遅延生成: 読めた時点で止められるように generator にする)
// a. 全体を幅 1600 → 1000 → 640 に縮める(小さい画像は原寸のまま)
// b. 中央 60% の正方形を 1000 → 640 に拡大・縮小する(PC 画面を写した写真で、周りの机や背景を避ける)
// c. 中央 60% を 640 にして、明るさを伸ばしたグレースケール → 白黒二値化(モアレや暗いテーマでのコントラスト不足に対応)
function* jsqrPasses(img: HTMLImageElement): Generator<ImageData> {
  const W = img.naturalWidth;
  const H = img.naturalHeight;
  if (!W || !H) return;
  let lastW = 0;
  for (const target of [1600, 1000, 640]) {
    const k = Math.min(1, target / W);
    const w = Math.max(1, Math.round(W * k));
    if (w === lastW) continue;
    lastW = w;
    const px = draw(img, 0, 0, W, H, w, Math.max(1, Math.round(H * k)));
    if (px) yield px;
  }
  const side = Math.max(1, Math.round(Math.min(W, H) * 0.6));
  const sx = Math.round((W - side) / 2);
  const sy = Math.round((H - side) / 2);
  for (const size of [1000, 640]) {
    const px = draw(img, sx, sy, side, side, size, size);
    if (px) yield px;
  }
  const gray = draw(img, sx, sy, side, side, 640, 640);
  if (gray) yield grayscale(gray, false);
  const bin = draw(img, sx, sy, side, side, 640, 640);
  if (bin) yield grayscale(bin, true);
}

// 画像から接続コードを探す。読めた QR の中身を最初に見つけたものを raw として覚えておく(接続コードではないが QR は読めた、の判定用)
async function findPairing(img: HTMLImageElement): Promise<{ code: string | null; raw: string | null }> {
  let raw: string | null = null;
  // 段階1: BarcodeDetector(あれば)
  const Ctor = (window as unknown as { BarcodeDetector?: BarcodeDetectorCtor }).BarcodeDetector;
  if (Ctor) {
    try {
      const detector = new Ctor({ formats: ['qr_code'] });
      for (const hit of await detector.detect(img)) {
        const code = extractPairingCode(hit.rawValue);
        if (code) return { code, raw };
        raw ??= hit.rawValue;
      }
    } catch {
      /* 使えない・失敗した時は jsQR へ */
    }
  }
  // 段階2: jsQR を複数の画像で試す
  for (const px of jsqrPasses(img)) {
    const text = decodeImageData(px.data, px.width, px.height);
    if (text != null) {
      const code = extractPairingCode(text);
      if (code) return { code, raw };
      raw ??= text;
    }
    await tick();
  }
  return { code: null, raw };
}

// 読み込んだ画像から接続コードを探し、見つかったら onPaired に渡す。結果は #qrStatus に出す
async function decodeImg(img: HTMLImageElement) {
  setStatus(t('qrDecoding'));
  const { code, raw } = await findPairing(img);
  if (code) {
    try {
      await cfg?.onPaired(code);
      setStatus(t('qrPaired'));
    } catch (e) {
      setStatus(errText(e));
    }
    return;
  }
  if (raw != null) return setStatus(t('qrNotPairing'));
  setStatus(t('qrNoQrSized', img.naturalWidth, img.naturalHeight));
}

// SDK の画像を読み込んで decodeImg へ。base64 が無い・読めない時は qrPhotoFailed
async function decodeAsset(asset: QrImageAsset) {
  const url = assetToDataUrl(asset);
  if (!url) return setStatus(t('qrPhotoFailed'));
  let img: HTMLImageElement;
  try {
    img = await loadImageFrom(url);
  } catch {
    return setStatus(t('qrPhotoFailed'));
  }
  await decodeImg(img);
}

function loadImageFrom(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('image'));
    img.src = src;
  });
}

// ファイル入力で選んだ画像を読み込む(object URL は読み込み後に解放する)
function loadFile(file: Blob): Promise<HTMLImageElement> {
  const url = URL.createObjectURL(file);
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('image'));
    };
    img.src = url;
  });
}

// SDK のメソッドを呼ぶ。戻り値: 画像 / null(ユーザーがキャンセル) / 'fallback'(未対応 → ファイル入力を使う)。その他のエラーは投げる
async function askNative(method: NativeMethod): Promise<QrImageAsset | null | 'fallback'> {
  const bridge = cfg?.bridge;
  const fn = bridge?.[method];
  if (!bridge || typeof fn !== 'function') return 'fallback';
  try {
    return (await fn.call(bridge)) ?? null;
  } catch (e) {
    if (UNSUPPORTED_RE.test(errText(e))) return 'fallback';
    throw e;
  }
}

// 「カメラで読む」「写真から読む」の共通処理。inputId は SDK が使えない時に開くファイル入力
async function onNative(method: NativeMethod, inputId: 'qrFile' | 'qrAlbumFile') {
  if (busy) return;
  busy = true;
  let asset: QrImageAsset | null | 'fallback';
  try {
    asset = await askNative(method);
  } catch (e) {
    busy = false;
    const msg = t('qrCaptureFailed', errText(e));
    setStatus(msg);
    cfg?.diag?.(msg);
    return;
  }
  if (asset === 'fallback') {
    busy = false;
    $e(inputId).click();
    return;
  }
  if (!asset) {
    busy = false; // キャンセル: 状態を消して終わり
    setStatus('');
    return;
  }
  try {
    await decodeAsset(asset);
  } finally {
    busy = false;
  }
}

// ファイル入力で画像が選ばれた時(カメラ・アルバムのどちらのフォールバックでも同じ)
async function onFileChosen(input: HTMLInputElement) {
  const file = input.files?.[0];
  input.value = ''; // 同じ写真を続けて選べるように
  if (!file || busy) return;
  busy = true;
  try {
    let img: HTMLImageElement;
    try {
      img = await loadFile(file);
    } catch {
      return setStatus(t('qrPhotoFailed'));
    }
    await decodeImg(img);
  } finally {
    busy = false;
  }
}

// 画面の初期化(main.ts から一度だけ呼ぶ)。bridge は Even アプリの SDK、onPaired は接続コードを保存して再接続する関数
export function initQrScan(opts: Opts) {
  cfg = opts;
  $e('qrScan').addEventListener('click', () => {
    void onNative('captureImageFromCamera', 'qrFile');
  });
  $e('qrPhoto').addEventListener('click', () => {
    void onNative('pickImageFromAlbum', 'qrAlbumFile');
  });
  $e<HTMLInputElement>('qrFile').addEventListener('change', () => {
    void onFileChosen($e<HTMLInputElement>('qrFile'));
  });
  $e<HTMLInputElement>('qrAlbumFile').addEventListener('change', () => {
    void onFileChosen($e<HTMLInputElement>('qrAlbumFile'));
  });
}
