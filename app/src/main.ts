import {
  AudioInputSource,
  CreateStartUpPageContainer,
  ListContainerProperty,
  ListItemContainerProperty,
  OsEventTypeList,
  RebuildPageContainer,
  TextContainerProperty,
  TextContainerUpgrade,
  waitForEvenAppBridge,
  type EvenAppBridge,
  type EvenHubEvent,
} from '@evenrealities/even_hub_sdk';
import { api, currentBase, setApiLang, setConnection, setDemo, type Provider, type Thread, type Workspace } from './api';
import { buildCode, extractPairParam, parseCode, resolveBase } from './pairing';
import { applyPage, deviceLang, setLang, t as tr } from './i18n';
import { initQrScan } from './qr-scan';
import { anchorOffset, clipBytes, scrollWindow, tailBytes, tailRows, wrapRows } from './text';

// 画面 576x288。上に見出し(テキスト)、下に本文(リスト or テキスト)の2段構成で統一する。
const HEAD = { containerID: 1, containerName: 'head', xPosition: 0, yPosition: 0, width: 576, height: 36 };
const BODY = { containerID: 2, containerName: 'body', xPosition: 0, yPosition: 40, width: 576, height: 248 };
const LIST_ITEM_BYTES = 63;
const LIST_MAX = 20;
const TEXT_BYTES = 999;
// 本文欄に収まるのは約8行。最新行を見せるため末尾だけ送る
const BODY_ROWS = 8;
// スレッドの一度のスクロール量(表示行)
const SCROLL_STEP = 6;
const POLL_MS = 3000;

type Screen =
  | { kind: 'list'; title: string; items: string[]; onPick: (i: number) => void; onBack?: () => void; onLong?: (i: number) => void }
  | {
      kind: 'text';
      title: string;
      text: string;
      tail?: boolean;
      // スレッド画面: 全文を持ち、scroll.offset(下から何行さかのぼるか。0 = 最新)の位置の窓だけを表示する
      scroll?: { offset: number };
      onScroll?: (dir: 1 | -1) => void; // 1 = 古い方へ、-1 = 新しい方へ
      onClick?: () => void;
      onBack?: () => void;
      onLong?: () => void;
    };

let bridge: EvenAppBridge;
let current: Screen | null = null;
let started = false;
let poll: ReturnType<typeof setInterval> | undefined;

// スレッドはスクロール窓(既定は最新行)、それ以外は先頭から見せる
function bodyText(s: { text: string; tail?: boolean; scroll?: { offset: number } }) {
  if (s.scroll) {
    const w = scrollWindow(wrapRows(s.text), s.scroll.offset, BODY_ROWS, TEXT_BYTES);
    s.scroll.offset = w.offset;
    return w.text;
  }
  return s.tail ? tailBytes(tailRows(s.text, BODY_ROWS), TEXT_BYTES) : clipBytes(s.text, TEXT_BYTES);
}

async function show(s: Screen) {
  clearInterval(poll);
  current = s;
  const head = new TextContainerProperty({ ...HEAD, content: clipBytes(s.title, TEXT_BYTES), isEventCapture: 0 });
  const page =
    s.kind === 'list'
      ? {
          containerTotalNum: 2,
          textObject: [head],
          listObject: [
            new ListContainerProperty({
              ...BODY,
              isEventCapture: 1,
              itemContainer: new ListItemContainerProperty({
                itemCount: Math.min(s.items.length, LIST_MAX),
                itemName: s.items.slice(0, LIST_MAX).map((t) => clipBytes(t, LIST_ITEM_BYTES)),
              }),
            }),
          ],
        }
      : {
          containerTotalNum: 2,
          textObject: [head, new TextContainerProperty({ ...BODY, content: bodyText(s), isEventCapture: 1 })],
        };
  if (!started) {
    await bridge.createStartUpPageContainer(new CreateStartUpPageContainer(page));
    started = true;
  } else {
    await bridge.rebuildPageContainer(new RebuildPageContainer(page));
  }
}

function updateText(title: string, text: string) {
  if (current?.kind !== 'text') return;
  current.title = title;
  current.text = text;
  const { containerID: hid, containerName: hname } = HEAD;
  const { containerID: bid, containerName: bname } = BODY;
  bridge.textContainerUpgrade(new TextContainerUpgrade({ containerID: hid, containerName: hname, content: clipBytes(title, TEXT_BYTES) }));
  bridge.textContainerUpgrade(new TextContainerUpgrade({ containerID: bid, containerName: bname, content: bodyText(current) }));
}

async function guard(title: string, f: () => Promise<void>, back: () => void) {
  try {
    await f();
  } catch (e) {
    await show({ kind: 'text', title, text: tr('error', (e as Error).message), onBack: back, onClick: back });
  }
}

// ---- 画面 ----

const MARK = { idle: '● ', busy: '◌ ', unknown: '  ' } as const;

function home() {
  return guard('Orca', async () => {
    const threads = await api.threads();
    await show({
      kind: 'list',
      title: tr('homeTitle', threads.filter((t) => t.state === 'idle').length, threads.length),
      items: [tr('newSession'), ...threads.map((t) => `${MARK[t.state]}${t.title} [${t.agent}${t.kind === 'chat' ? ' chat' : ''}]`)],
      onPick: (i) => {
        if (i === 0) return newSession();
        const t = threads[i - 1];
        if (t) thread(t);
      },
      // Long-press on a session row opens its action menu (row 0 is "+ New session": nothing). Ordering and
      // restoring hidden sessions live on the phone page.
      onLong: (i) => {
        const t = threads[i - 1];
        if (t) actionMenu(t, home);
      },
    });
  }, home);
}

// banner: a fixed first line (e.g. why the first prompt of a new session was not delivered)
function thread(t: Thread, note = '', banner = '') {
  return guard(t.title, async () => {
    const { text } = await api.thread(t.handle);
    // 音声が使えるなら、クリック1回で録音開始(ティキタカ会話)。PC側で音声が使えない時だけ返信メニュー
    const voice = (await api.capabilities().catch(() => ({ voice: false }))).voice;
    // 録音・文字起こし・送信はすべてこの画面の中で行う。スレッド本文は消さず、見出しだけを切り替える
    let phase: 'idle' | 'rec' | 'busy' | 'confirm' = 'idle';
    let status = '';
    let server = text;
    let draft = '';
    let pending: { line: string; key: string; at: number }[] = [];
    let note_ = note;
    let seq = 0; // 取り消し・再録音のたびに進める。古い文字起こし結果を捨てるため
    let quiet = 0; // 確認画面に入った直後の古い/重複クリックで即送信しないための猶予
    const norm = (x: string) => x.replace(/\s+/g, '');
    const scroll = { offset: 0 }; // 下から何行さかのぼっているか(0 = 最新)。スレッドを開くたびに 0
    // 上にスクロールしている間は「↑ 上にある行数/全体の行数 Lines」を見出しに足す(状態表示はそのまま残す)
    const mark = () => (scroll.offset > 0 ? ` ↑${scroll.offset}/${shownRows.length} Lines` : '');
    const title = () => (status ? status : `${clipBytes(t.title, 40)}${note_ ? `  ${note_}` : ''}`) + mark();
    const body = () => [...(banner ? [banner] : []), server, ...pending.map((p) => p.line), ...(draft ? [`▶ ${draft}`] : [])].join('\n');
    let shownRows: string[] = []; // 今の本文の表示行(スクロール位置の基準)
    const refresh = () => {
      const w = scrollWindow(shownRows, scroll.offset, BODY_ROWS, TEXT_BYTES);
      scroll.offset = w.offset;
      updateText(title(), shownRows.join('\n'));
    };
    // 本文が変わった時: 上を読んでいれば同じ内容が動かないよう位置を補正し、最下部(0)なら最新に張り付く
    const render = () => {
      if (current !== scr) return;
      const rows = wrapRows(body());
      scroll.offset = anchorOffset(shownRows, rows, scroll.offset);
      shownRows = rows;
      refresh();
    };
    const setStatus = (st: string) => {
      status = st;
      render();
    };
    const idle = (n = '') => {
      seq++;
      phase = 'idle';
      status = '';
      draft = '';
      note_ = n;
      render();
    };
    const sync = (r: string) => {
      const flat = norm(r);
      pending = pending.filter((p) => !flat.includes(p.key) && Date.now() - p.at < 20000);
      server = r;
    };
    const send = async (msg: string) => {
      phase = 'busy';
      draft = '';
      scroll.offset = 0; // 送ったら最新へ戻る
      setStatus(tr('stSend'));
      const r = await api.say(t.handle, msg).then(
        () => null,
        (e: Error) => e,
      );
      if (r) return idle(tr('failed', clipBytes(r.message, 40)));
      // 送った内容をすぐスレッドに足して見せる(以降のポーリングでエージェントの返答が続く)
      pending.push({ line: `▶ ${msg}`, key: norm(msg).slice(0, 24), at: Date.now() });
      const fresh = await api.thread(t.handle).catch(() => null);
      if (fresh) sync(fresh.text);
      idle();
    };
    const finish = async (chunks: Uint8Array[]) => {
      phase = 'busy';
      const my = ++seq;
      setStatus(tr('stTrans'));
      const pcm = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
      let off = 0;
      for (const c of chunks) {
        pcm.set(c, off);
        off += c.length;
      }
      let heard = '';
      try {
        heard = (await api.transcribe(pcm)).text.trim();
      } catch (e) {
        if (my === seq) idle(tr('failed', clipBytes((e as Error).message, 40)));
        return;
      }
      if (my !== seq) return; // 変換中にダブルクリックされた = 送らない
      if (!heard) return idle(tr('notHeard'));
      if (!opts.confirm) return send(heard);
      phase = 'confirm';
      draft = heard;
      quiet = Date.now() + STALE_CLICK_MS;
      setStatus(tr('stConfirm'));
    };
    const stopRec = async (sendIt: boolean) => {
      if (phase !== 'rec') return;
      clearInterval(tick);
      const chunks = recording ?? [];
      recording = null;
      await bridge.audioControl(false).catch(() => false);
      if (!sendIt) return idle();
      await finish(chunks);
    };
    let tick: ReturnType<typeof setInterval> | undefined;
    const startRec = async () => {
      seq++;
      phase = 'rec';
      recording = [];
      const t0 = Date.now();
      setStatus(tr('stRec', 0));
      tick = setInterval(() => {
        const sec = Math.floor((Date.now() - t0) / 1000);
        if (sec >= MAX_REC_SEC) return void stopRec(true);
        setStatus(tr('stRec', sec));
      }, 1000);
      const ok = await bridge.audioControl(true, AudioInputSource.Glasses).catch(() => false);
      if (!ok && phase === 'rec') {
        clearInterval(tick);
        recording = null;
        idle(tr('micFailed'));
      }
    };
    const leave = () => {
      clearInterval(tick);
      if (phase === 'rec') {
        recording = null;
        void bridge.audioControl(false).catch(() => false);
      }
      seq++;
      phase = 'idle'; // 変換中の結果は送らない
      void home();
    };
    const scr: Screen = {
      kind: 'text',
      title: title(),
      text: body(),
      scroll,
      onScroll: (dir) => {
        scroll.offset += dir * SCROLL_STEP;
        refresh();
      },
      onClick: () => {
        if (!voice) return void replies(t);
        if (phase === 'idle') return void startRec();
        if (phase === 'rec') return void stopRec(true);
        if (phase === 'confirm') return Date.now() < quiet ? undefined : void send(draft);
      },
      onBack: () => {
        if (phase === 'rec') return void stopRec(false);
        if (phase === 'confirm') return idle();
        if (phase === 'busy') return idle(); // 変換中の取り消し(送信中は送信自体は止められない)
        leave();
      },
      onLong: () => {
        if (phase === 'idle') void actionMenu(t, () => thread(t));
      },
    };
    shownRows = wrapRows(scr.text);
    await show(scr);
    poll = setInterval(async () => {
      const r = await api.thread(t.handle).catch(() => null);
      if (r && current === scr && r.text !== server) {
        sync(r.text);
        render();
      } else if (r) {
        sync(r.text);
      }
    }, POLL_MS);
  }, home);
}

function replies(t: Thread) {
  return guard(t.title, async () => {
    const labels = await api.replies();
    // whisper-cli / モデルが無い PC では音声の項目を出さない(他の機能はそのまま使える)
    const voice = (await api.capabilities().catch(() => ({ voice: true }))).voice;
    const off = voice ? 1 : 0;
    await show({
      kind: 'list',
      title: tr('replyTitle', t.title),
      items: voice ? [tr('voice'), ...labels] : labels,
      onPick: async (i) => {
        if (voice && i === 0) return record(t, () => replies(t));
        const err = await api.reply(t.handle, i - off).then(
          () => '',
          (e: Error) => tr('failed', clipBytes(e.message, 40)),
        );
        thread(t, err);
      },
      onBack: () => thread(t),
    });
  }, () => thread(t));
}

// ---- 音声入力: G2 マイク → PC の whisper.cpp → (既定)そのまま送信 ----

// 設定(スマホ画面): confirm=送信前に確認画面を挟む(既定はオフ)
const opts = { confirm: false };

let recording: Uint8Array[] | null = null;
const MAX_REC_SEC = 60;

async function record(t: Thread, back: () => void = () => void thread(t)) {
  recording = [];
  const t0 = Date.now();
  let stopped = false; // a duplicate click must not stop (and transcribe) twice
  const stop = async (send: boolean) => {
    if (stopped) return;
    stopped = true;
    clearInterval(tick);
    const chunks = recording ?? [];
    recording = null;
    await bridge.audioControl(false);
    if (!send) return back();
    const pcm = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
    let off = 0;
    for (const c of chunks) {
      pcm.set(c, off);
      off += c.length;
    }
    await show({ kind: 'text', title: tr('transcribing'), text: tr('processing', (pcm.length / 32000).toFixed(1)) });
    await guard(tr('voiceTitle'), async () => {
      const { text } = await api.transcribe(pcm);
      // 空の文字起こしは送らない。短く知らせてスレッドに戻る
      if (!text.trim()) {
        return void thread(t, tr('notHeard'));
      }
      let sending = false;
      const send = async () => {
        if (sending) return;
        sending = true;
        const err = await api.say(t.handle, text.trim()).then(
          () => '',
          (e: Error) => tr('failed', clipBytes(e.message, 40)),
        );
        thread(t, err);
      };
      if (!opts.confirm) return send();
      // Show what was recognized and send only on one more click. A stale/duplicate click right after this screen appears is ignored
      let quiet = Date.now() + STALE_CLICK_MS;
      await show({ kind: 'text', title: tr('confirmSend'), text, onClick: () => (Date.now() < quiet ? undefined : void send()), onBack: back });
      quiet = Date.now() + STALE_CLICK_MS;
    }, back);
  };
  await show({
    kind: 'text',
    title: tr('recording', 0),
    text: tr('recordingHint'),
    onClick: () => stop(true),
    onBack: () => stop(false),
  });
  const tick = setInterval(() => {
    const sec = Math.floor((Date.now() - t0) / 1000);
    if (sec >= MAX_REC_SEC) return void stop(true);
    updateText(tr('recording', sec), tr('recordingHint'));
  }, 1000);
  const ok = await bridge.audioControl(true, AudioInputSource.Glasses);
  if (!ok) {
    clearInterval(tick);
    recording = null;
    await show({ kind: 'text', title: tr('voiceTitle'), text: `${tr('micFailed')}\n\n${tr('backHint')}`, onBack: back });
  }
}

// ---- Session actions: long-press a session row -> action menu -> confirmation ----
// Orca's CLI can close terminals but has no delete/close/archive for chats. "Delete" therefore hides a
// session from the G2 list (reversible on the phone page); terminals can additionally be really closed.
// Ordering and restoring hidden sessions are on the phone page.

// Active session: move up / down (custom order), hide, close terminal. Shows the current position, and stays on
// this menu after a move so it can be repeated.
function actionMenu(t: Thread, back: () => void) {
  return guard(tr('manage'), async () => {
    const active = (await api.allThreads()).filter((x) => !x.hidden);
    const idx = active.findIndex((x) => x.handle === t.handle);
    const acts: ('up' | 'down' | 'hide' | 'close')[] = [
      ...(idx > 0 ? (['up'] as const) : []),
      ...(idx >= 0 && idx < active.length - 1 ? (['down'] as const) : []),
      'hide',
      ...(t.kind === 'terminal' ? (['close'] as const) : []),
    ];
    const label = { up: 'actUp', down: 'actDown', hide: 'actHide', close: 'actClose' } as const;
    await show({
      kind: 'list',
      title: idx >= 0 ? tr('actionPos', clipBytes(t.title, 30), idx + 1, active.length) : tr('actionTitle', t.title),
      items: [...acts.map((a) => tr(label[a])), tr('cancel')],
      onPick: (i) => {
        const act = acts[i];
        if (!act) return back();
        if (act === 'up' || act === 'down') {
          return guard(tr('manage'), async () => {
            await api.move(t.handle, act);
            await actionMenu(t, back);
          }, back);
        }
        return confirmAction(t, act, back, () => actionMenu(t, back));
      },
      onBack: back,
    });
  }, back);
}

// The safe answer (cancel) is the first row, so an accidental click never deletes anything
function confirmAction(t: Thread, act: 'hide' | 'close', back: () => void, prev: () => void) {
  const title = clipBytes(t.title, 24);
  return show({
    kind: 'list',
    title: tr(act === 'hide' ? 'qHide' : 'qClose'),
    items: [tr('keep'), tr(act === 'hide' ? 'yesHide' : 'yesClose', title)],
    onPick: (i) => {
      if (i !== 1) return prev();
      return guard(tr('manage'), async () => {
        if (act === 'hide') await api.hide(t.handle, t.title);
        else await api.closeTerminal(t.handle);
        await show({ kind: 'text', title: tr('manage'), text: tr(act === 'hide' ? 'hiddenDone' : 'closedDone'), onClick: back, onBack: back });
      }, back);
    },
    onBack: prev,
  });
}

// 新規セッション: 作業場所 → エージェント → モデル → 最初の指示(音声)。
// このフローでは「1クリックで戻る/抜ける」画面を作らない。戻るのはダブルクリックだけ
// (以前は完了/エラー画面の onClick が home で、話そうとして1回クリックすると抜けてしまっていた)。
// エラー・空の画面もダブルクリックでだけ戻る
async function guardNew(f: () => Promise<void>, back: () => void) {
  try {
    await f();
  } catch (e) {
    await show({ kind: 'text', title: tr('newTitle'), text: `${tr('error', (e as Error).message)}\n\n${tr('backHint')}`, onBack: back });
  }
}

// The default workspace chosen on the phone page (bridge local storage is shared with this G2 UI). '' = ask here.
// Any storage failure just means "no default": the picker is shown as before.
const DEFAULT_WS_KEY = 'defaultWorkspace';
async function savedDefaultWorkspace() {
  try {
    return String((await bridge.getLocalStorage(DEFAULT_WS_KEY)) ?? '').trim();
  } catch {
    return '';
  }
}

// `back` = where double-click on the agent step returns to: the workspace picker, or home when the picker was skipped
function newSession() {
  return guardNew(async () => {
    const ws = await api.workspaces();
    if (!ws.length) return show({ kind: 'text', title: tr('newTitle'), text: `${tr('noWorkspaces')}\n\n${tr('backHint')}`, onBack: home });
    const saved = await savedDefaultWorkspace();
    const def = saved ? ws.find((w) => w.id === saved) : undefined;
    // A default that no longer exists in Orca is ignored (the picker is shown)
    if (def) return pickAgent(def, home);
    await show({
      kind: 'list',
      title: tr('step1'),
      items: ws.map((w) => w.name),
      onPick: (i) => ws[i] && pickAgent(ws[i], newSession),
      onBack: home,
    });
  }, home);
}

function pickAgent(w: Workspace, back: () => void) {
  return guardNew(async () => {
    // The bridge only returns CLIs that are really installed on this PC
    const ps = await api.providers();
    if (!ps.length) return show({ kind: 'text', title: tr('newTitle'), text: `${tr('noAgents')}\n\n${tr('backHint')}`, onBack: back });
    await show({
      kind: 'list',
      title: tr('step2', w.name),
      items: ps.map((p) => `${p.ok ? '○' : '×'} ${p.id}${p.note ? `  ${p.note}` : ''}`),
      onPick: (i) => ps[i]?.ok && pickModel(w, ps[i], back),
      onBack: back,
    });
  }, back);
}

function pickModel(w: Workspace, p: Provider, back: () => void) {
  if (p.models.length === 1) return newPrompt(w, p, p.models[0], back);
  return show({
    kind: 'list',
    title: tr('step3', p.id),
    items: p.models.map((x) => (x === 'default' ? tr('modelDefault') : x)),
    onPick: (i) => p.models[i] && newPrompt(w, p, p.models[i], back),
    onBack: () => pickAgent(w, back),
  });
}

// With a single model the model step is skipped, so "back" from the prompt step must skip it too (otherwise it loops)
const backToModel = (w: Workspace, p: Provider, agentBack: () => void) => () => (p.models.length === 1 ? pickAgent(w, agentBack) : pickModel(w, p, agentBack));

// Clicks that arrive right after entering the voice step / starting the recording are leftovers of the click that
// selected the previous item (or a duplicate): ignore them so they cannot start/stop the recording
const STALE_CLICK_MS = 700;

// Step 4: speak the first instruction. No voice on this PC -> start right away without a prompt.
function newPrompt(w: Workspace, p: Provider, model: string, agentBack: () => void) {
  const back = backToModel(w, p, agentBack);
  return guardNew(async () => {
    const { voice } = await api.capabilities();
    if (!voice) {
      // no handlers except a no-op back: a double-click must not close the app while the session is being created
      await show({ kind: 'text', title: tr('launching'), text: tr('waitingAgent'), onBack: () => {} });
      const made = await createNew(w, p, model, '');
      return openNew(made.t, made.banner);
    }
    await newVoice(w, p, model, back);
  }, back);
}

async function createNew(w: Workspace, p: Provider, model: string, text: string) {
  const r = await api.startSession({ workspaceId: w.id, agent: p.id, model, promptText: text });
  // chat:<id> = an Orca chat (the user's Chat | CLI choice in Orca), term_... = a CLI terminal
  const t: Thread = { handle: r.handle, title: clipBytes(`${p.id} ${w.name}`, 40), agent: p.id, state: 'unknown', kind: r.handle.startsWith('chat:') ? 'chat' : 'terminal' };
  // The prompt could not be delivered (agent not ready / a dialog is open): say why, but still open the thread
  return { t, banner: r.sent || !text ? '' : tr('launchedNotSent', r.reason ?? '') };
}

// Open the new session's thread. If it cannot be read yet, say that it was launched (double-click: back to the list)
async function openNew(t: Thread, banner: string) {
  try {
    await api.thread(t.handle);
  } catch {
    return show({ kind: 'text', title: tr('newTitle'), text: `${tr('launched')}\n${banner}\n\n${tr('backHint')}`, onBack: home });
  }
  return thread(t, banner ? '!' : '', banner);
}

// One text screen that is updated in place: idle -> (click) rec -> (click) busy[transcribe] -> [confirm: click = send, double = discard] -> launch -> thread.
// Single click never leaves: idle/rec/busy/launch only start or stop things. Double-click: rec -> cancel to idle,
// busy -> cancel (nothing is sent), idle -> back to the model/agent step, launch -> ignored (the session is being created).
async function newVoice(w: Workspace, p: Provider, model: string, back: () => void) {
  let phase: 'idle' | 'rec' | 'busy' | 'confirm' | 'launch' = 'idle';
  let draft = ''; // recognized text waiting for a click to send (Confirm before sending)
  let seq = 0; // bumped on every cancel / restart so a stale transcription result is dropped
  let quiet = Date.now() + STALE_CLICK_MS;
  let tick: ReturnType<typeof setInterval> | undefined;
  const set = (title: string, text: string) => {
    if (current === scr) updateText(title, text);
  };
  const idle = (note = '') => {
    clearInterval(tick);
    seq++;
    phase = 'idle';
    draft = '';
    quiet = Date.now() + STALE_CLICK_MS;
    set(tr('step4'), `${note ? `${note}\n\n` : ''}${tr('newVoiceHint')}`);
  };
  const launch = async (text: string) => {
    phase = 'launch';
    set(tr('launching'), tr('waitingAgent'));
    let made: Awaited<ReturnType<typeof createNew>>;
    try {
      made = await createNew(w, p, model, text);
    } catch (e) {
      return idle(tr('failed', clipBytes((e as Error).message, 60)));
    }
    await openNew(made.t, made.banner);
  };
  const finish = async (chunks: Uint8Array[], my: number) => {
    const pcm = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
    let off = 0;
    for (const c of chunks) {
      pcm.set(c, off);
      off += c.length;
    }
    set(tr('transcribing'), tr('processing', (pcm.length / 32000).toFixed(1)));
    let heard = '';
    if (pcm.length) {
      try {
        heard = (await api.transcribe(pcm)).text.trim();
      } catch (e) {
        if (my === seq) idle(tr('failed', clipBytes((e as Error).message, 60)));
        return;
      }
    }
    if (my !== seq) return; // cancelled with a double-click while transcribing: start nothing
    if (!heard) return idle(tr('notHeard')); // stay here and let the user try again
    if (!opts.confirm) return launch(heard);
    // Show what was recognized; nothing is created until one more click. Double-click discards it and returns to the idle voice step
    phase = 'confirm';
    draft = heard;
    quiet = Date.now() + STALE_CLICK_MS;
    set(tr('confirmSend'), heard);
  };
  const stopRec = async (transcribeIt: boolean) => {
    if (phase !== 'rec') return;
    phase = 'busy'; // synchronously, so a second event cannot stop twice
    const my = ++seq; // a double-click while busy bumps seq again = cancelled
    clearInterval(tick);
    const chunks = recording ?? [];
    recording = null;
    await bridge.audioControl(false).catch(() => false);
    if (!transcribeIt) return idle();
    if (my !== seq) return;
    await finish(chunks, my);
  };
  const startRec = async () => {
    seq++;
    phase = 'rec';
    recording = [];
    quiet = Date.now() + STALE_CLICK_MS;
    const t0 = Date.now();
    set(tr('recording', 0), tr('recordingHint'));
    tick = setInterval(() => {
      const sec = Math.floor((Date.now() - t0) / 1000);
      if (sec >= MAX_REC_SEC) return void stopRec(true);
      set(tr('recording', sec), tr('recordingHint'));
    }, 1000);
    const ok = await bridge.audioControl(true, AudioInputSource.Glasses).catch(() => false);
    if (!ok && phase === 'rec') {
      recording = null;
      idle(tr('micFailed')); // stay in this step; only a double-click goes back
    } else if (ok && phase !== 'rec') {
      void bridge.audioControl(false).catch(() => false); // cancelled while the mic was starting
    }
  };
  const scr: Screen = {
    kind: 'text',
    title: tr('step4'),
    text: tr('newVoiceHint'),
    onClick: () => {
      if (Date.now() < quiet) return;
      if (phase === 'idle') return void startRec();
      if (phase === 'rec') return void stopRec(true);
      if (phase === 'confirm') return void launch(draft);
    },
    onBack: () => {
      if (phase === 'rec') return void stopRec(false);
      if (phase === 'busy' || phase === 'confirm') return idle();
      if (phase === 'launch') return;
      clearInterval(tick);
      seq++;
      back();
    },
  };
  await show(scr);
  quiet = Date.now() + STALE_CLICK_MS;
}

// ---- 入力 ----

// A long-press can also produce a click (or a click on release) on some firmware; ignore clicks right after it
let quietUntil = 0;

function onEvent(e: EvenHubEvent) {
  if (e.audioEvent) {
    recording?.push(e.audioEvent.audioPcm);
    return;
  }
  const s = current;
  if (!s) return;
  const ev = e.listEvent ?? e.textEvent ?? e.sysEvent;
  if (!ev) return;
  // CLICK_EVENT(0) は既定値のため JSON から省かれて届くことがある。文字列("DOUBLE_CLICK_EVENT" など)で届いても同じ型に直す
  const type = ev.eventType == null ? OsEventTypeList.CLICK_EVENT : OsEventTypeList.fromJson(ev.eventType);
  if (type === OsEventTypeList.DOUBLE_CLICK_EVENT) {
    if (s.onBack) s.onBack();
    else bridge.shutDownPageContainer(1);
    return;
  }
  // G2 のテンプル操作: TOP = 上端に達した(古い方へ)、BOTTOM = 下端に達した(新しい方へ)。クリックとしては扱わない
  if (type === OsEventTypeList.SCROLL_TOP_EVENT || type === OsEventTypeList.SCROLL_BOTTOM_EVENT) {
    if (s.kind === 'text') s.onScroll?.(type === OsEventTypeList.SCROLL_TOP_EVENT ? 1 : -1);
    return;
  }
  if (type === OsEventTypeList.LONG_PRESS_EVENT) {
    quietUntil = Date.now() + 800;
    if (recording) return; // never interrupt a recording
    if (s.kind === 'list') s.onLong?.(e.listEvent?.currentSelectItemIndex ?? 0);
    else s.onLong?.();
    return;
  }
  if (type === OsEventTypeList.LONG_PRESS_RELEASE_EVENT) {
    quietUntil = Date.now() + 600;
    return;
  }
  if (type !== OsEventTypeList.CLICK_EVENT) return;
  if (Date.now() < quietUntil) return;
  if (s.kind === 'list') {
    // 先頭項目(0)も既定値として省かれうる
    if (e.listEvent) s.onPick(e.listEvent.currentSelectItemIndex ?? 0);
  } else {
    s.onClick?.();
  }
}

// ---- 接続設定(スマホ側の画面) ----

const $ = (id: string) => document.getElementById(id) as HTMLInputElement;

function diag(line: string) {
  $('diag').textContent = line;
}

// Phone settings: session order (Up/Down) and hidden sessions (Restore). Built with DOM nodes (titles are untrusted text).
// Compact on purpose: a row holds up / down / hide / delete next to the title on a phone. `hint` = tooltip / accessible name for icon-only buttons.
function rowButton(label: string, disabled: boolean, onClick: () => void, opts: { hint?: string; bg?: string } = {}) {
  const b = document.createElement('button');
  b.type = 'button';
  b.textContent = label;
  b.disabled = disabled;
  if (opts.hint) {
    b.title = opts.hint;
    b.setAttribute('aria-label', opts.hint);
  }
  b.style.cssText = `margin:0;padding:5px 8px;font-size:12px;line-height:1.2;background:${opts.bg ?? '#555'}`;
  b.addEventListener('click', onClick);
  return b;
}

function sessionRow(title: string, buttons: HTMLElement[]) {
  const row = document.createElement('div');
  row.style.cssText = 'display:flex;flex-wrap:wrap;gap:4px 6px;align-items:center;padding:4px 0';
  const name = document.createElement('span');
  name.textContent = title;
  name.style.cssText = 'flex:1 1 150px;min-width:0;word-break:break-all;font-size:13px';
  const box = document.createElement('span');
  box.style.cssText = 'display:flex;gap:4px;flex:none';
  box.append(...buttons);
  row.append(name, box);
  return row;
}

async function refreshHidden() {
  const order = $('orderList');
  const hiddenList = $('hiddenList');
  try {
    const all = await api.allThreads();
    const active = all.filter((x) => !x.hidden);
    const hid = all.filter((x) => x.hidden);
    const act = async (f: () => Promise<unknown>) => {
      try {
        await f();
        await refreshHidden();
      } catch (e) {
        diag(tr('error', (e as Error).message));
      }
    };
    order.replaceChildren(
      ...(active.length
        ? active.map((x, i) =>
            sessionRow(`${i + 1}. ${x.title} [${x.agent}${x.kind === 'chat' ? ' chat' : ''}]`, [
              rowButton('↑', i === 0, () => act(() => api.move(x.handle, 'up')), { hint: tr('btnUp') }),
              rowButton('↓', i === active.length - 1, () => act(() => api.move(x.handle, 'down')), { hint: tr('btnDown') }),
              // Hide = local only (every session). Delete = really closes the terminal and the agent in it: terminals only, after a confirmation
              rowButton(tr('btnHide'), false, () => act(() => api.hide(x.handle, x.title))),
              ...(x.kind === 'terminal'
                ? [
                    rowButton(
                      tr('btnDelete'),
                      false,
                      () => {
                        if (!window.confirm(tr('confirmDelete', x.title))) return;
                        void act(() => api.closeTerminal(x.handle));
                      },
                      { bg: '#a33' },
                    ),
                  ]
                : []),
            ]),
          )
        : [sessionRow(tr('orderNone'), [])]),
    );
    hiddenList.replaceChildren(
      ...(hid.length
        ? [
            sessionRow(tr('hiddenCount', hid.length), []),
            ...hid.map((x) => sessionRow(x.title || x.handle, [rowButton(tr('btnRestore'), false, () => act(() => api.unhide(x.handle)))])),
          ]
        : [sessionRow(tr('hiddenNone'), [])]),
    );
  } catch {
    order.textContent = '-';
    hiddenList.textContent = '-';
  }
}

// ---- Default workspace (used by "+ New session" on G2) and workspace creation ----

const option = (value: string, text: string) => {
  const o = document.createElement('option');
  o.value = value;
  o.textContent = text;
  return o;
};

const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/; // same rule as the bridge

// Fill the dropdown from the bridge. The saved default is selected if it still exists, otherwise "Ask on G2".
// `prefer` = a workspace to select and save as the new default (e.g. the one that was just created).
async function refreshWorkspaces(prefer?: string | null) {
  const sel = $('defaultWorkspace');
  try {
    const ws = await api.workspaces();
    const saved = String((await bridge.getLocalStorage('defaultWorkspace').catch(() => '')) ?? '');
    let want = prefer && ws.some((w) => w.id === prefer) ? prefer : saved;
    if (want === prefer && prefer !== saved) await bridge.setLocalStorage('defaultWorkspace', prefer);
    sel.replaceChildren(option('', tr('askOnG2')), ...ws.map((w) => option(w.id, w.name)));
    if (!ws.some((w) => w.id === want)) want = ''; // a default that no longer exists shows "Ask on G2"
    sel.value = want;
  } catch {
    /* keep whatever the dropdown shows; the bridge may be offline */
  }
}

async function refreshRepos() {
  const sel = $('wsRepo');
  try {
    // Worktrees can only be created in git projects (a plain-folder project has none)
    const repos = (await api.repos()).filter((r) => r.kind === 'git');
    sel.replaceChildren(...(repos.length ? repos.map((r) => option(r.id, r.name)) : [option('', tr('wsNoRepos'))]));
    $('wsCreate').disabled = !repos.length;
  } catch {
    /* offline */
  }
}

function wsMessage(text: string, bad = false) {
  const el = $('wsMsg');
  el.textContent = text;
  el.style.color = bad ? '#f88' : '#8d8';
}

// Run a create request with the button disabled; errors are shown inline
async function wsRun(button: string, f: () => Promise<void>) {
  const b = $(button);
  b.disabled = true;
  wsMessage(tr('wsCreating'));
  try {
    await f();
  } catch (e) {
    wsMessage((e as Error).message, true);
  } finally {
    b.disabled = false;
  }
}

function initWorkspaceControls() {
  $('defaultWorkspace').addEventListener('change', async () => {
    await bridge.setLocalStorage('defaultWorkspace', $('defaultWorkspace').value);
  });
  $('wsCreate').addEventListener('click', () => {
    const repoId = $('wsRepo').value;
    const name = $('wsName').value.trim();
    if (!repoId) return wsMessage(tr('wsNoRepos'), true);
    if (!NAME_RE.test(name) || name.includes('..') || /\.$|\.lock$/i.test(name)) return wsMessage(tr('wsBadName'), true);
    return wsRun('wsCreate', async () => {
      const r = await api.createWorktree(repoId, name);
      $('wsName').value = '';
      await refreshWorkspaces(r.id);
      wsMessage(tr('wsCreated', r.workspace?.name ?? name));
    });
  });
  $('wsAdd').addEventListener('click', () => {
    const path = $('wsPath').value.trim();
    // absolute: C:\..., \\server\..., or /...
    if (!/^([A-Za-z]:[\\/]|\\\\|\/)/.test(path)) return wsMessage(tr('wsPathBad'), true);
    return wsRun('wsAdd', async () => {
      const r = await api.addFolder(path, $('wsKind').value === 'git' ? 'git' : 'folder');
      $('wsPath').value = '';
      await refreshRepos();
      await refreshWorkspaces(r.id);
      wsMessage(r.id ? tr('wsAdded', r.workspace?.name ?? path) : tr('wsAddedNoList'), !r.id);
    });
  });
}

function refreshPhone() {
  void refreshHidden();
  void refreshWorkspaces();
  void refreshRepos();
}

// 接続コードを保存して、そのコードで再接続する(フォームの「保存して接続」と QR 読み取りの両方が使う)
async function saveAndConnect(code: string) {
  await bridge.setLocalStorage('code', code);
  await connect();
}

async function connect() {
  const code = await bridge.getLocalStorage('code');
  const pairing = parseCode(code);
  $('code').value = code;
  const t0 = Date.now();
  setDemo(code === 'demo');
  if (code === 'demo') {
    diag(tr('diagOk', 0, tr('viaDemo'), '-', 3));
    refreshPhone();
    return home();
  }
  if (!pairing) {
    diag(tr('notPairedDiag'));
    return show({ kind: 'text', title: 'Even Orca', text: tr('notPaired') });
  }
  try {
    const base = await resolveBase(pairing);
    if (!base) throw new Error(tr('noBridge'));
    setConnection({ token: pairing.token, base, resolve: () => resolveBase(pairing) });
    await api.health();
    const threads = await api.threads();
    diag(tr('diagOk', Date.now() - t0, tr('viaCode'), currentBase(), threads.length));
    refreshPhone();
  } catch (e) {
    diag(tr('diagNg', (e as Error).message, tr('viaCode'), currentBase()));
    return show({
      kind: 'text',
      title: tr('offlineTitle'),
      text: tr('offline', (e as Error).message),
      onClick: () => connect(),
    });
  }
  await home();
}

// The UI language always follows the OS / device language (no manual picker, nothing is stored or migrated)
function useDeviceLang() {
  const l = deviceLang();
  setLang(l);
  setApiLang(l); // sent to the bridge as ?lang= so G2 menus, replies and bridge messages use the same language
  applyPage();
}

// QR 自動ペアリング: terminal の `npm run qr` の QR(<bridge>/#pair=<code>)を Even アプリで読むと、接続コードが #pair= で渡される。
// 有効なら保存して設定欄を埋め、トークンが履歴に残らないよう直ちにアドレスバーから消す(無効でも消す)。保存済みの接続はそのまま使う。
async function autoPair() {
  const p = extractPairParam(location.hash ?? '', location.search ?? '');
  if (!p.found) return;
  try {
    history.replaceState(null, '', location.pathname + p.search);
  } catch {
    /* 履歴を書き換えられない環境でもペアリング自体は続ける */
  }
  const pairing = p.value ? parseCode(p.value) : null;
  if (!p.value || !pairing || !p.value.trim().startsWith('eho2.')) return;
  await bridge.setLocalStorage('code', p.value.trim());
  $('code').value = p.value.trim();
  $('url').value = pairing.bases[0];
  $('token').value = pairing.token;
}

async function main() {
  bridge = await waitForEvenAppBridge();
  // 開発用URLからも接続コードだけを読み込む(トークンを含むので、ブラウザ履歴に残る URL での受け渡しは開発時だけにする)
  const q = new URLSearchParams(location.search);
  // evenhub qr は QR 内の & を &amp; にするため "amp;code" でも受ける
  const dev = q.get('code') ?? q.get('amp;code');
  if (dev != null) await bridge.setLocalStorage('code', dev);
  await autoPair();
  useDeviceLang();
  $('conn').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    // 接続コード欄が空なら、接続先 URL + トークンの手入力から接続コードを作る
    let code = $('code').value.trim();
    if (!code && ($('url').value.trim() || $('token').value.trim())) code = buildCode($('url').value, $('token').value) ?? '';
    if (!code && ($('url').value.trim() || $('token').value.trim())) return diag(tr('badCode'));
    if (code && code !== 'demo' && !parseCode(code)) return diag(tr('badCode'));
    await saveAndConnect(code);
  });
  $('demo').addEventListener('click', async () => {
    await bridge.setLocalStorage('code', 'demo');
    await connect();
  });
  // QR で読んだ接続コード: 欄に入れて、フォーム送信と同じ「保存して再接続」を行う
  initQrScan({
    bridge,
    diag,
    onPaired: async (code) => {
      $('code').value = code;
      const p = parseCode(code);
      if (p) {
        $('url').value = p.bases[0];
        $('token').value = p.token;
      }
      diag(tr('qrPaired'));
      await saveAndConnect(code);
    },
  });
  // 音声の動作設定(既定: 1クリックで録音 → そのまま送信)
  opts.confirm = (await bridge.getLocalStorage('optConfirm')) === '1';
  $('optConfirm').checked = opts.confirm;
  $('optConfirm').addEventListener('change', async () => {
    const on = $('optConfirm').checked;
    opts.confirm = on;
    await bridge.setLocalStorage('optConfirm', on ? '1' : '0');
  });
  $('unhide').addEventListener('click', async () => {
    try {
      await api.unhideAll();
      await refreshHidden();
      diag(tr('unhideDone'));
    } catch (e) {
      diag(tr('error', (e as Error).message));
    }
  });
  initWorkspaceControls();
  bridge.onEvenHubEvent(onEvent);
  await connect();
}

main();
