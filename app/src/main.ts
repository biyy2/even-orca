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
import { buildCode, parseCode, resolveBase } from './pairing';
import { applyPage, deviceLang, setLang, t as tr } from './i18n';
import { clipBytes, tailBytes, tailRows } from './text';

// 画面 576x288。上に見出し(テキスト)、下に本文(リスト or テキスト)の2段構成で統一する。
const HEAD = { containerID: 1, containerName: 'head', xPosition: 0, yPosition: 0, width: 576, height: 36 };
const BODY = { containerID: 2, containerName: 'body', xPosition: 0, yPosition: 40, width: 576, height: 248 };
const LIST_ITEM_BYTES = 63;
const LIST_MAX = 20;
const TEXT_BYTES = 999;
// 本文欄に収まるのは約8行。最新行を見せるため末尾だけ送る
const BODY_ROWS = 8;
const POLL_MS = 3000;

type Screen =
  | { kind: 'list'; title: string; items: string[]; onPick: (i: number) => void; onBack?: () => void; onLong?: (i: number) => void }
  | { kind: 'text'; title: string; text: string; tail?: boolean; onClick?: () => void; onBack?: () => void; onLong?: () => void };

let bridge: EvenAppBridge;
let current: Screen | null = null;
let started = false;
let poll: ReturnType<typeof setInterval> | undefined;

// スレッドは最新行(末尾)、それ以外は先頭から見せる
function bodyText(s: { text: string; tail?: boolean }) {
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
      items: [tr('newSession'), tr('usage'), tr('manage'), ...threads.map((t) => `${MARK[t.state]}${t.title} [${t.agent}${t.kind === 'chat' ? ' chat' : ''}]`)],
      onPick: (i) => {
        if (i === 0) return newSession();
        if (i === 1) return usage();
        if (i === 2) return manage();
        const t = threads[i - 3];
        if (t) thread(t);
      },
      // Long-press on a session row opens its action menu (index is best-effort; "Manage sessions" is the fallback)
      onLong: (i) => {
        const t = threads[i - 3];
        if (t) actionMenu(t, home);
      },
    });
  }, home);
}

function thread(t: Thread, note = '') {
  return guard(t.title, async () => {
    const { text } = await api.thread(t.handle);
    // 音声が使えるなら、クリック1回で録音開始(ティキタカ会話)。使えない/設定で定型メニューを選んだ時は返信メニュー
    const voice = opts.menu ? false : (await api.capabilities().catch(() => ({ voice: false }))).voice;
    // 録音・文字起こし・送信はすべてこの画面の中で行う。スレッド本文は消さず、見出しだけを切り替える
    let phase: 'idle' | 'rec' | 'busy' | 'confirm' = 'idle';
    let status = '';
    let server = text;
    let draft = '';
    let pending: { line: string; key: string; at: number }[] = [];
    let note_ = note;
    let seq = 0; // 取り消し・再録音のたびに進める。古い文字起こし結果を捨てるため
    const norm = (x: string) => x.replace(/\s+/g, '');
    const title = () => (status ? status : `${clipBytes(t.title, 40)}${note_ ? `  ${note_}` : ''}`);
    const body = () => [server, ...pending.map((p) => p.line), ...(draft ? [`▶ ${draft}`] : [])].join('\n');
    const render = () => {
      if (current === scr) updateText(title(), body());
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
      tail: true,
      onClick: () => {
        if (!voice) return void replies(t);
        if (phase === 'idle') return void startRec();
        if (phase === 'rec') return void stopRec(true);
        if (phase === 'confirm') return void send(draft);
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

// 設定(スマホ画面): confirm=送信前に確認画面を挟む / menu=クリックで定型返信メニューを出す(どちらも既定はオフ)
const opts = { confirm: false, menu: false };

let recording: Uint8Array[] | null = null;
const MAX_REC_SEC = 60;

async function record(t: Thread, back: () => void = () => void thread(t)) {
  recording = [];
  const t0 = Date.now();
  const stop = async (send: boolean) => {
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
        if (opts.menu) return void (await show({ kind: 'text', title: tr('voiceTitle'), text: tr('notHeard'), onClick: back, onBack: back }));
        return void thread(t, tr('notHeard'));
      }
      const send = async () => {
        const err = await api.say(t.handle, text.trim()).then(
          () => '',
          (e: Error) => tr('failed', clipBytes(e.message, 40)),
        );
        thread(t, err);
      };
      if (!opts.confirm) return send();
      await show({ kind: 'text', title: tr('confirmSend'), text, onClick: send, onBack: back });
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
    await show({ kind: 'text', title: tr('voiceTitle'), text: tr('micFailed'), onClick: back, onBack: back });
  }
}

// ---- Session management: long-press (or "Manage sessions") -> action menu -> confirmation ----
// Orca's CLI can close terminals but has no delete/close/archive for chats. "Delete" therefore hides a
// session from the G2 list (reversible in the phone settings); terminals can additionally be really closed.

function manage() {
  return guard(tr('manage'), async () => {
    const all = await api.allThreads();
    if (!all.length) return show({ kind: 'text', title: tr('manage'), text: tr('manageEmpty'), onClick: home, onBack: home });
    const active = all.filter((t) => !t.hidden);
    const hid = all.filter((t) => t.hidden);
    // The list holds at most LIST_MAX rows: keep room for the "restore all" row and the hidden sessions (up to 8)
    const room = LIST_MAX - (hid.length ? 1 : 0) - Math.min(hid.length, 8);
    const shown = active.slice(0, Math.max(room, 1));
    const rows: { label: string; pick: () => void }[] = [
      ...(hid.length ? [{ label: tr('restoreAllRow', hid.length), pick: () => restoreAll(hid.length) }] : []),
      ...shown.map((t) => ({ label: `${MARK[t.state]}${t.title} [${t.agent}]`, pick: () => actionMenu(t, manage) })),
      ...hid.map((t) => ({ label: `${tr('hiddenTag')} ${t.title}${t.agent ? ` [${t.agent}]` : ''}`, pick: () => hiddenMenu(t) })),
    ];
    await show({
      kind: 'list',
      title: tr('manageTitle'),
      items: rows.map((r) => r.label),
      onPick: (i) => rows[i]?.pick(),
      onBack: home,
    });
  }, home);
}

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

// Hidden session: restore it to the list (non-destructive, no confirmation needed)
function hiddenMenu(t: Thread) {
  return show({
    kind: 'list',
    title: tr('restoreTitle', clipBytes(t.title, 30)),
    items: [tr('actRestore'), tr('cancel')],
    onPick: (i) => {
      if (i !== 0) return manage();
      return guard(tr('manage'), async () => {
        await api.unhide(t.handle);
        await show({ kind: 'text', title: tr('manage'), text: tr('restoredDone'), onClick: manage, onBack: manage });
      }, manage);
    },
    onBack: manage,
  });
}

function restoreAll(n: number) {
  return guard(tr('manage'), async () => {
    await api.unhideAll();
    await show({ kind: 'text', title: tr('manage'), text: `${tr('unhideDone')} (${n})`, onClick: manage, onBack: manage });
  }, manage);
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

function usage() {
  return guard(tr('usageTitle'), async () => {
    const u = await api.usage();
    // rateLimits には設定フラグ等も混ざるので provider を持つ項目だけ使う
    const all = Object.entries(u).filter(([, v]) => v && typeof v === 'object' && 'provider' in v);
    const ok = all.filter(([, v]) => v.status === 'ok');
    const ng = all.filter(([, v]) => v.status !== 'ok').map(([name]) => name);
    const lines = ok.map(([name, v]) => {
      const s = v.session ? `5h ${v.session.usedPercent}% (${v.session.resetDescription})` : '';
      const w = v.weekly ? `${tr('weekly')} ${v.weekly.usedPercent}% (${v.weekly.resetDescription})` : '';
      return `${name}\n  ${[s, w].filter(Boolean).join(' / ') || tr('noInfo')}`;
    });
    if (ng.length) lines.push(tr('unavailable', ng.join(', ')));
    await show({ kind: 'text', title: tr('usageTitle'), text: lines.join('\n'), onBack: home, onClick: home });
  }, home);
}

// 新規セッション: 作業場所 → エージェント → モデル → 最初の指示 → 確認
function newSession() {
  return guard(tr('newTitle'), async () => {
    const ws = await api.workspaces();
    if (!ws.length) return show({ kind: 'text', title: tr('newTitle'), text: tr('noWorkspaces'), onClick: home, onBack: home });
    await show({
      kind: 'list',
      title: tr('step1'),
      items: ws.map((w) => w.name),
      onPick: (i) => ws[i] && pickAgent(ws[i]),
      onBack: home,
    });
  }, home);
}

function pickAgent(w: Workspace) {
  return guard(tr('newTitle'), async () => {
    // The bridge only returns CLIs that are really installed on this PC
    const ps = await api.providers();
    if (!ps.length) return show({ kind: 'text', title: tr('newTitle'), text: tr('noAgents'), onClick: newSession, onBack: newSession });
    await show({
      kind: 'list',
      title: tr('step2', w.name),
      items: ps.map((p) => `${p.ok ? '○' : '×'} ${p.id}${p.note ? `  ${p.note}` : ''}`),
      onPick: (i) => ps[i]?.ok && pickModel(w, ps[i]),
      onBack: newSession,
    });
  }, newSession);
}

function pickModel(w: Workspace, p: Provider) {
  if (p.models.length === 1) return pickPrompt(w, p, p.models[0]);
  return show({
    kind: 'list',
    title: tr('step3', p.id),
    items: p.models.map((x) => (x === 'default' ? tr('modelDefault') : x)),
    onPick: (i) => p.models[i] && pickPrompt(w, p, p.models[i]),
    onBack: () => pickAgent(w),
  });
}

// With a single model the model step is skipped, so "back" from the prompt step must skip it too (otherwise it loops)
const backToModel = (w: Workspace, p: Provider) => () => (p.models.length === 1 ? pickAgent(w) : pickModel(w, p));

function pickPrompt(w: Workspace, p: Provider, model: string) {
  return guard(tr('newTitle'), async () => {
    const prompts = await api.prompts();
    await show({
      kind: 'list',
      title: tr('step4'),
      items: prompts,
      onPick: (i) => prompts[i] !== undefined && confirm(w, p, model, i, prompts[i]),
      onBack: backToModel(w, p),
    });
  }, backToModel(w, p));
}

function confirm(w: Workspace, p: Provider, model: string, prompt: number, label: string) {
  return show({
    kind: 'list',
    title: `${w.name} / ${p.id} ${model} / ${label}`,
    items: [tr('launch'), tr('cancel')],
    onPick: async (i) => {
      if (i !== 0) return home();
      await show({ kind: 'text', title: tr('launching'), text: tr('waitingAgent') });
      await guard(tr('newTitle'), async () => {
        const r = await api.startSession({ workspaceId: w.id, agent: p.id, model, prompt });
        const text = r.sent || !prompt ? tr('launched') : tr('launchedNotSent', r.reason ?? '');
        await show({ kind: 'text', title: tr('newTitle'), text, onClick: home, onBack: home });
      }, home);
    },
    onBack: () => pickPrompt(w, p, model),
  });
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
  // CLICK_EVENT(0) は既定値のため JSON から省かれて届くことがある
  const type = ev.eventType ?? OsEventTypeList.CLICK_EVENT;
  if (type === OsEventTypeList.DOUBLE_CLICK_EVENT) {
    if (s.onBack) s.onBack();
    else bridge.shutDownPageContainer(1);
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
function rowButton(label: string, disabled: boolean, onClick: () => void) {
  const b = document.createElement('button');
  b.type = 'button';
  b.textContent = label;
  b.disabled = disabled;
  b.style.cssText = 'margin:0;padding:6px 10px;font-size:13px;background:#555';
  b.addEventListener('click', onClick);
  return b;
}

function sessionRow(title: string, buttons: HTMLElement[]) {
  const row = document.createElement('div');
  row.style.cssText = 'display:flex;gap:6px;align-items:center;padding:4px 0';
  const name = document.createElement('span');
  name.textContent = title;
  name.style.cssText = 'flex:1;min-width:0;word-break:break-all;font-size:13px';
  row.append(name, ...buttons);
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
            sessionRow(`${i + 1}. ${x.title} [${x.agent}]`, [
              rowButton(`↑ ${tr('btnUp')}`, i === 0, () => act(() => api.move(x.handle, 'up'))),
              rowButton(`↓ ${tr('btnDown')}`, i === active.length - 1, () => act(() => api.move(x.handle, 'down'))),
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

async function connect() {
  const code = await bridge.getLocalStorage('code');
  const pairing = parseCode(code);
  $('code').value = code;
  const t0 = Date.now();
  setDemo(code === 'demo');
  if (code === 'demo') {
    diag(tr('diagOk', 0, tr('viaDemo'), '-', 3));
    void refreshHidden();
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
    void refreshHidden();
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

async function main() {
  bridge = await waitForEvenAppBridge();
  // 開発用URLからも接続コードだけを読み込む(トークンを含むので、ブラウザ履歴に残る URL での受け渡しは開発時だけにする)
  const q = new URLSearchParams(location.search);
  // evenhub qr は QR 内の & を &amp; にするため "amp;code" でも受ける
  const dev = q.get('code') ?? q.get('amp;code');
  if (dev != null) await bridge.setLocalStorage('code', dev);
  useDeviceLang();
  $('conn').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    // 接続コード欄が空なら、接続先 URL + トークンの手入力から接続コードを作る
    let code = $('code').value.trim();
    if (!code && ($('url').value.trim() || $('token').value.trim())) code = buildCode($('url').value, $('token').value) ?? '';
    if (!code && ($('url').value.trim() || $('token').value.trim())) return diag(tr('badCode'));
    if (code && code !== 'demo' && !parseCode(code)) return diag(tr('badCode'));
    await bridge.setLocalStorage('code', code);
    await connect();
  });
  $('demo').addEventListener('click', async () => {
    await bridge.setLocalStorage('code', 'demo');
    await connect();
  });
  // 音声の動作設定(既定: 1クリックで録音 → そのまま送信)
  opts.confirm = (await bridge.getLocalStorage('optConfirm')) === '1';
  opts.menu = (await bridge.getLocalStorage('optMenu')) === '1';
  $('optConfirm').checked = opts.confirm;
  $('optMenu').checked = opts.menu;
  for (const k of ['Confirm', 'Menu'] as const) {
    $(`opt${k}`).addEventListener('change', async () => {
      const on = $(`opt${k}`).checked;
      opts[k === 'Confirm' ? 'confirm' : 'menu'] = on;
      await bridge.setLocalStorage(`opt${k}`, on ? '1' : '0');
    });
  }
  $('unhide').addEventListener('click', async () => {
    try {
      await api.unhideAll();
      await refreshHidden();
      diag(tr('unhideDone'));
    } catch (e) {
      diag(tr('error', (e as Error).message));
    }
  });
  bridge.onEvenHubEvent(onEvent);
  await connect();
}

main();
