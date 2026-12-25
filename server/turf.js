// 3색 땅따먹기(3色じんとり) 게임 모드: 폰(터치 패드) → 서버(팀 배정·중계) → 표시 화면(칠하기·점수)
// 기존 그림 모드와 섞이지 않도록 Socket.io 네임스페이스 '/turf' 하나만 씁니다.
import QRCode from 'qrcode';

export const TEAM_COUNT = 3;
const KEEP_TEAM_MS = 2 * 60 * 1000; // 연결이 끊겨도 이 시간 안에 돌아오면 같은 팀
const MAX_PADS = 60;

/** 사람이 가장 적은 팀 번호 (같으면 그중 무작위) */
export function pickTeam(counts, rand = Math.random) {
  const min = Math.min(...counts);
  const low = counts.map((c, i) => (c === min ? i : -1)).filter((i) => i >= 0);
  return low[Math.floor(rand() * low.length)];
}

const clamp01 = (v) => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : null);

export function attachTurf({ io, app, publicUrl }) {
  const ns = io.of('/turf');
  /** id → { team, sockets:Set, leftAt } */
  const players = new Map();

  const counts = () => {
    const c = new Array(TEAM_COUNT).fill(0);
    for (const p of players.values()) if (p.sockets.size) c[p.team]++;
    return c;
  };
  const roster = () => ({
    counts: counts(),
    players: [...players].filter(([, p]) => p.sockets.size).map(([id, p]) => ({ id, team: p.team })),
  });
  const sendRoster = () => ns.to('display').emit('roster', roster());

  // 오래 떠난 사람은 자리를 비움
  const sweep = setInterval(() => {
    const now = Date.now();
    for (const [id, p] of players) if (!p.sockets.size && now - p.leftAt > KEEP_TEAM_MS) players.delete(id);
  }, 30_000);
  sweep.unref?.();

  let lastState = null;

  ns.on('connection', (socket) => {
    const auth = socket.handshake.auth || {};

    if (auth.role === 'display') {
      socket.join('display');
      socket.emit('roster', roster());
      // 표시 화면이 진행 상황(단계·남은 시간·점수)을 알리면 모든 폰에 전달
      socket.on('state', (s) => {
        if (!s || typeof s !== 'object') return;
        lastState = {
          phase: ['setup', 'count', 'play', 'end'].includes(s.phase) ? s.phase : 'setup',
          left: Number.isFinite(s.left) ? Math.max(0, Math.round(s.left)) : 0,
          scores: Array.isArray(s.scores) ? s.scores.slice(0, 4).map((v) => (Number.isFinite(v) ? Math.round(v * 10) / 10 : 0)) : [0, 0, 0, 0],
          winner: Number.isInteger(s.winner) && s.winner >= -1 && s.winner < TEAM_COUNT ? s.winner : -1,
        };
        ns.to('pad').volatile.emit('state', lastState);
      });
      return;
    }

    // ── 폰 ──
    const id = typeof auth.id === 'string' && /^[A-Za-z0-9_-]{8,40}$/.test(auth.id) ? auth.id : socket.id;
    let p = players.get(id);
    if (!p) {
      if (players.size >= MAX_PADS) {
        socket.emit('full');
        socket.disconnect(true);
        return;
      }
      p = { team: pickTeam(counts()), sockets: new Set(), leftAt: 0 };
      players.set(id, p);
    }
    p.sockets.add(socket.id);
    socket.join('pad');
    socket.emit('you', { team: p.team });
    if (lastState) socket.emit('state', lastState);
    sendRoster();

    // 좌표는 그림 영역 기준 0~1, d = 누르고 있는지
    socket.on('p', (m) => {
      if (!m || typeof m !== 'object') return;
      const x = clamp01(m.x), y = clamp01(m.y);
      if (x === null || y === null) return;
      ns.to('display').volatile.emit('p', { id, team: p.team, x, y, d: !!m.d });
    });

    socket.on('disconnect', () => {
      p.sockets.delete(socket.id);
      if (!p.sockets.size) {
        p.leftAt = Date.now();
        ns.to('display').emit('p', { id, team: p.team, x: 0, y: 0, d: false, gone: true });
      }
      sendRoster();
    });
  });

  // 표시 화면에 띄울 참여 QR: 폰 조종 화면 주소
  app.get('/turf/qr.svg', async (req, res) => {
    const svg = await QRCode.toString(publicUrl(req) + '/games/turf/pad', { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
    res.type('image/svg+xml').set('Cache-Control', 'no-store').send(svg);
  });
  app.get('/turf/join-url', (req, res) => res.json({ url: publicUrl(req) + '/games/turf/pad' }));

  return { ns, players, roster };
}
