// デモモード: 中継サーバなしで全画面を試せる架空データ(審査・ストア画像用)。実在の名前や会話は入れない
import type { Lang } from './i18n';

type Thread = { handle: string; title: string; agent: string; state: 'idle' | 'busy' | 'unknown'; kind: 'chat' | 'terminal' };

// Demo mode keeps hidden sessions in memory only (reset on reload)
const demoHidden = new Map<string, string>();
// ...and so does the custom order (list of handles)
let demoOrder: string[] = [];
// Sessions created through + New Session (handle -> first prompt), also in memory only
const demoSessions = new Map<string, string>();
// Workspaces and projects of the demo (workspaces created from the phone page are added here, in memory only)
const demoWorkspaces = [
  { id: 'demo-ws-1', name: 'my-app' },
  { id: 'demo-ws-2', name: 'website' },
];
const demoRepos = [{ id: 'demo-repo-1', name: 'my-app', path: '/demo/my-app', kind: 'git' }];

const content = {
  ja: {
    threads: [
      ['demo-1', '認証ミドルウェアの整理', 'claude', 'idle'],
      ['demo-2', 'CIの不安定なテストを修正', 'codex', 'busy'],
      ['demo-3', 'リリースノートの下書き', 'claude', 'idle'],
    ],
    texts: {
      'demo-1':
        'セッション検証を1か所にまとめました。\n- 期限切れトークンは401を返す\n- 管理画面のルートにも同じ検証を適用\n\nテストは42件すべて通過しています。この内容でコミットしてよいですか？\n1. はい\n2. いいえ、差分を見せて',
      'demo-2': 'タイムアウトの原因を調べています。\n並列実行時に同じポートを使っていたため、テストごとに空きポートを使うよう変更中です。',
      'demo-3': 'v2.3.0 のリリースノートを下書きしました。\n- 新機能: CSV 書き出し\n- 修正: 日付の表示ずれ\n\n公開前に文面を確認してください。',
    },
    replies: ['1 (はい)', '2 (はい・今後は確認なし)', '3 (いいえ)', '続けて', 'OK、進めて', '状況を3行で'],
    prompts: ['指示なしで起動', 'テストを回して報告', '変更点を要約'],
    heard: 'いいですね、その方針で進めてください',
    week: '週',
  },
  en: {
    threads: [
      ['demo-1', 'Refactor auth middleware', 'claude', 'idle'],
      ['demo-2', 'Fix flaky CI test', 'codex', 'busy'],
      ['demo-3', 'Draft release notes', 'claude', 'idle'],
    ],
    texts: {
      'demo-1':
        'Session validation now lives in one place.\n- Expired tokens return 401\n- Admin routes use the same check\n\nAll 42 tests pass. Shall I commit this?\n1. Yes\n2. No, show me the diff',
      'demo-2': 'Looking into the timeouts.\nParallel tests shared one port, so each test now picks a free port.',
      'demo-3': 'Drafted release notes for v2.3.0.\n- New: CSV export\n- Fixed: date display offset\n\nPlease review the wording before publishing.',
    },
    replies: ['1 (Yes)', "2 (Yes, don't ask again)", '3 (No)', 'Continue', 'OK, go ahead', 'Status in 3 lines'],
    prompts: ['Start without a prompt', 'Run tests and report', 'Summarize changes'],
    heard: 'Looks good, go ahead with that plan',
    week: 'week',
  },
  ko: {
    threads: [
      ['demo-1', '인증 미들웨어 정리', 'claude', 'idle'],
      ['demo-2', '불안정한 CI 테스트 수정', 'codex', 'busy'],
      ['demo-3', '릴리스 노트 초안', 'claude', 'idle'],
    ],
    texts: {
      'demo-1':
        '세션 검증을 한 곳으로 모았습니다.\n- 만료된 토큰은 401 반환\n- 관리자 경로에도 같은 검증 적용\n\n테스트 42건이 모두 통과했습니다. 이 내용으로 커밋할까요?\n1. 예\n2. 아니요, diff를 보여줘',
      'demo-2': '타임아웃 원인을 조사하고 있습니다.\n병렬 실행 시 같은 포트를 사용해서, 테스트마다 빈 포트를 쓰도록 변경 중입니다.',
      'demo-3': 'v2.3.0 릴리스 노트 초안을 작성했습니다.\n- 신규: CSV 내보내기\n- 수정: 날짜 표시 어긋남\n\n공개 전에 문구를 확인해 주세요.',
    },
    replies: ['1 (예)', '2 (예, 다시 묻지 않음)', '3 (아니요)', '계속해줘', 'OK, 진행해줘', '현재 상황을 3줄로'],
    prompts: ['지시 없이 시작', '테스트 실행 후 보고', '변경 사항 요약'],
    heard: '좋아요, 그 방침으로 진행해 주세요',
    week: '주',
  },
  zh: {
    threads: [
      ['demo-1', '整理认证中间件', 'claude', 'idle'],
      ['demo-2', '修复不稳定的 CI 测试', 'codex', 'busy'],
      ['demo-3', '起草发布说明', 'claude', 'idle'],
    ],
    texts: {
      'demo-1':
        '会话校验已集中到一处。\n- 过期令牌返回 401\n- 管理后台路由使用同样的校验\n\n42 个测试全部通过。要以此内容提交吗?\n1. 是\n2. 否,先给我看 diff',
      'demo-2': '正在排查超时原因。\n并行测试共用了同一个端口,现在改为每个测试使用空闲端口。',
      'demo-3': '已起草 v2.3.0 的发布说明。\n- 新增: CSV 导出\n- 修复: 日期显示偏移\n\n发布前请确认措辞。',
    },
    replies: ['1(是)', '2(是,以后不再询问)', '3(否)', '继续', '好的,请继续', '用3行说明现状'],
    prompts: ['不带指令启动', '运行测试并汇报', '总结更改'],
    heard: '看起来不错,就按这个方案继续',
    week: '周',
  },
  es: {
    threads: [
      ['demo-1', 'Refactorizar el middleware de autenticación', 'claude', 'idle'],
      ['demo-2', 'Arreglar una prueba inestable de CI', 'codex', 'busy'],
      ['demo-3', 'Redactar las notas de la versión', 'claude', 'idle'],
    ],
    texts: {
      'demo-1':
        'La validación de sesión ahora está en un solo lugar.\n- Los tokens caducados devuelven 401\n- Las rutas de administración usan la misma comprobación\n\nPasan las 42 pruebas. ¿Hago el commit?\n1. Sí\n2. No, muéstrame el diff',
      'demo-2': 'Investigando los tiempos de espera.\nLas pruebas en paralelo compartían un puerto; ahora cada prueba usa uno libre.',
      'demo-3': 'He redactado las notas de la versión v2.3.0.\n- Nuevo: exportación a CSV\n- Corregido: desfase en la fecha\n\nRevisa el texto antes de publicarlo.',
    },
    replies: ['1 (Sí)', '2 (Sí, no preguntar de nuevo)', '3 (No)', 'Continúa', 'OK, adelante', 'Estado en 3 líneas'],
    prompts: ['Iniciar sin instrucción', 'Ejecutar pruebas e informar', 'Resumir cambios'],
    heard: 'Se ve bien, adelante con ese plan',
    week: 'sem.',
  },
  fr: {
    threads: [
      ['demo-1', 'Refactoriser le middleware d\'authentification', 'claude', 'idle'],
      ['demo-2', 'Corriger un test CI instable', 'codex', 'busy'],
      ['demo-3', 'Rédiger les notes de version', 'claude', 'idle'],
    ],
    texts: {
      'demo-1':
        'La validation de session est désormais centralisée.\n- Les jetons expirés renvoient 401\n- Les routes d\'administration utilisent la même vérification\n\nLes 42 tests passent. Je fais le commit ?\n1. Oui\n2. Non, montre-moi le diff',
      'demo-2': 'J\'analyse les délais d\'attente dépassés.\nLes tests parallèles partageaient un port ; chaque test prend maintenant un port libre.',
      'demo-3': 'Notes de version de la v2.3.0 rédigées.\n- Nouveau : export CSV\n- Corrigé : décalage de l\'affichage des dates\n\nRelisez le texte avant publication.',
    },
    replies: ['1 (Oui)', '2 (Oui, ne plus demander)', '3 (Non)', 'Continue', 'OK, vas-y', 'État en 3 lignes'],
    prompts: ['Démarrer sans consigne', 'Lancer les tests et rapporter', 'Résumer les changements'],
    heard: 'Ça me va, vas-y avec ce plan',
    week: 'sem.',
  },
  de: {
    threads: [
      ['demo-1', 'Auth-Middleware aufräumen', 'claude', 'idle'],
      ['demo-2', 'Instabilen CI-Test beheben', 'codex', 'busy'],
      ['demo-3', 'Release Notes entwerfen', 'claude', 'idle'],
    ],
    texts: {
      'demo-1':
        'Die Sitzungsprüfung liegt jetzt an einer Stelle.\n- Abgelaufene Tokens liefern 401\n- Admin-Routen nutzen dieselbe Prüfung\n\nAlle 42 Tests bestehen. Soll ich committen?\n1. Ja\n2. Nein, zeig mir den Diff',
      'demo-2': 'Ich untersuche die Timeouts.\nParallele Tests teilten sich einen Port; jetzt nutzt jeder Test einen freien Port.',
      'demo-3': 'Release Notes für v2.3.0 entworfen.\n- Neu: CSV-Export\n- Behoben: Versatz bei der Datumsanzeige\n\nBitte prüfe den Wortlaut vor der Veröffentlichung.',
    },
    replies: ['1 (Ja)', '2 (Ja, nicht mehr fragen)', '3 (Nein)', 'Weiter', 'OK, mach weiter', 'Stand in 3 Zeilen'],
    prompts: ['Ohne Anweisung starten', 'Tests ausführen und berichten', 'Änderungen zusammenfassen'],
    heard: 'Sieht gut aus, mach mit diesem Plan weiter',
    week: 'Woche',
  },
} as const;

export function demoCall(lang: Lang, method: string, path: string, body: unknown): unknown {
  const c = content[lang];
  // APIパスとクエリだけが必要。ホスト名を持つ仮URLは作らない。
  const queryStart = path.indexOf('?');
  const pathname = queryStart === -1 ? path : path.slice(0, queryStart);
  const searchParams = new URLSearchParams(queryStart === -1 ? '' : path.slice(queryStart + 1));
  const b = (body ?? {}) as Record<string, unknown>;
  switch (`${method} ${pathname}`) {
    case 'GET /healthz':
      return { ok: true };
    case 'GET /api/threads': {
      const all = c.threads.map(([handle, title, agent, state], i) => ({ handle, title, agent, state, kind: i === 1 ? 'terminal' : 'chat' }) as Thread);
      const rank = (h: string) => (demoOrder.includes(h) ? demoOrder.indexOf(h) : demoOrder.length);
      const active = all.filter((t) => !demoHidden.has(t.handle)).sort((x, y) => rank(x.handle) - rank(y.handle));
      return searchParams.get('includeHidden') === '1'
        ? [...active.map((t) => ({ ...t, hidden: false })), ...all.filter((t) => demoHidden.has(t.handle)).map((t) => ({ ...t, hidden: true }))]
        : active;
    }
    case 'POST /api/move': {
      const hs: string[] = c.threads.map(([h]) => h as string).filter((h) => !demoHidden.has(h));
      const rank = (h: string) => (demoOrder.includes(h) ? demoOrder.indexOf(h) : demoOrder.length);
      hs.sort((x, y) => rank(x) - rank(y));
      const i = hs.indexOf(String(b.handle));
      const j = b.direction === 'up' ? i - 1 : i + 1;
      if (i >= 0 && j >= 0 && j < hs.length) [hs[i], hs[j]] = [hs[j], hs[i]];
      demoOrder = hs;
      return { position: hs.indexOf(String(b.handle)) + 1, total: hs.length };
    }
    case 'GET /api/hidden':
      return [...demoHidden].map(([handle, title]) => ({ handle, title, at: 0 }));
    case 'POST /api/hide':
      demoHidden.set(String(b.handle), String(b.title ?? ''));
      return { hidden: demoHidden.size };
    case 'POST /api/unhide':
      demoHidden.delete(String(b.handle));
      return { hidden: demoHidden.size };
    case 'POST /api/unhide-all':
      demoHidden.clear();
      return { hidden: 0 };
    case 'POST /api/close':
      return { closed: true };
    case 'GET /api/thread':
    {
      const h = searchParams.get('handle') ?? '';
      if (demoSessions.has(h)) return { text: demoSessions.get(h) ? `> ${demoSessions.get(h)}` : '' };
      return { text: c.texts[h as keyof typeof c.texts] ?? '' };
    }
    case 'GET /api/replies':
      return c.replies;
    case 'POST /api/reply':
      return { sent: c.replies[Number(b.index)] ?? '' };
    case 'POST /api/transcribe':
      return { text: c.heard };
    case 'POST /api/say':
      return { sent: String(b.text ?? '') };
    case 'GET /api/capabilities':
      return { voice: true, voiceReason: null };
    case 'GET /api/providers':
      return [
        { id: 'claude', models: ['default', 'opus', 'sonnet', 'haiku'], ok: true, note: `5h 12% ${c.week} 30%` },
        { id: 'codex', models: ['default'], ok: true, note: `${c.week} 55%` },
        { id: 'antigravity', models: ['default', 'gemini-2.5-pro', 'gemini-2.5-flash', 'gemini-3.5-flash'], ok: true, note: '' },
        { id: 'gemini', models: ['default', 'gemini-2.5-pro', 'gemini-2.5-flash'], ok: true, note: '' },
        { id: 'cursor', models: ['default'], ok: true, note: '' },
      ];
    case 'GET /api/workspaces':
      return demoWorkspaces;
    case 'GET /api/repos':
      return demoRepos;
    case 'POST /api/workspaces/create': {
      if (b.mode === 'worktree') {
        if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(String(b.name ?? ''))) throw new Error('bad workspace name');
        const repo = demoRepos.find((r) => r.id === b.repoId);
        if (!repo) throw new Error('unknown repo');
        const ws = { id: `demo-ws-${demoWorkspaces.length + 1}`, name: `${repo.name}:${b.name}` };
        demoWorkspaces.push(ws);
        return { id: ws.id, workspace: ws };
      }
      if (b.mode === 'folder') {
        const p = String(b.path ?? '');
        if (!p.startsWith('/') && !/^[A-Za-z]:[\\/]/.test(p)) throw new Error('path must be absolute');
        const ws = { id: `demo-ws-${demoWorkspaces.length + 1}`, name: p.split(/[\\/]/).filter(Boolean).pop() ?? p };
        demoWorkspaces.push(ws);
        return { id: ws.id, workspace: ws, existing: false };
      }
      throw new Error('bad request');
    }
    case 'GET /api/prompts':
      return c.prompts;
    case 'POST /api/session':
    {
      // Same contract as the bridge: first prompt = free text (promptText), at most 2000 chars; empty = start without one
      if (b.promptText != null && (typeof b.promptText !== 'string' || b.promptText.length > 2000)) throw new Error('bad session request: promptText');
      const text = String(b.promptText ?? '').replace(/\s+/g, ' ').trim();
      const handle = `demo-new-${demoSessions.size + 1}`;
      demoSessions.set(handle, text);
      return { handle, sent: !!text };
    }
    default:
      throw new Error(`demo: ${method} ${pathname}`);
  }
}
