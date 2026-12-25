// 3색 땅따먹기 모드: 팀 배정, 폰 → 표시 화면 좌표 중계, 표시 화면 → 폰 상태 중계, QR
import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createServer } from 'node:http';
import { Server } from 'socket.io';
import { io as connect } from 'socket.io-client';
import { attachTurf, pickTeam } from '../server/turf.js';

test('pickTeam: 사람이 가장 적은 팀을 고른다', () => {
  assert.equal(pickTeam([2, 0, 1]), 1);
  assert.equal(pickTeam([1, 1, 0]), 2);
  assert.equal(pickTeam([0, 0, 0], () => 0), 0);
  assert.equal(pickTeam([0, 0, 0], () => 0.99), 2);
});

function start() {
  const app = express();
  const http = createServer(app);
  const io = new Server(http);
  const publicUrl = () => 'https://example.test';
  attachTurf({ io, app, publicUrl });
  return new Promise((resolve) => http.listen(0, () => {
    const url = `http://localhost:${http.address().port}`;
    resolve({ url, close: () => new Promise((r) => { io.close(); http.close(() => r()); }) });
  }));
}
const once = (s, ev) => new Promise((r) => s.once(ev, r));

test('폰이 들어오면 팀이 고르게 배정되고, 좌표와 상태가 중계된다', async () => {
  const srv = await start();
  const sockets = [];
  try {
    const display = connect(`${srv.url}/turf`, { auth: { role: 'display' }, transports: ['websocket'] });
    sockets.push(display);
    await once(display, 'roster');

    const teams = [];
    for (let i = 0; i < 6; i++) {
      const pad = connect(`${srv.url}/turf`, { auth: { role: 'pad', id: `phone-test-${i}` }, transports: ['websocket'] });
      sockets.push(pad);
      teams.push((await once(pad, 'you')).team);
    }
    assert.deepEqual([0, 1, 2].map((t) => teams.filter((x) => x === t).length), [2, 2, 2]);

    // 같은 id로 다시 들어오면 같은 팀
    const again = connect(`${srv.url}/turf`, { auth: { role: 'pad', id: 'phone-test-0' }, transports: ['websocket'] });
    sockets.push(again);
    assert.equal((await once(again, 'you')).team, teams[0]);

    // 폰 좌표 → 표시 화면 (0~1로 자르고 id·팀을 붙임)
    const got = once(display, 'p');
    sockets[1].emit('p', { x: 1.7, y: 0.25, d: true });
    const p = await got;
    assert.deepEqual(p, { id: 'phone-test-0', team: teams[0], x: 1, y: 0.25, d: true });

    // 표시 화면 상태 → 모든 폰
    const st = once(sockets[2], 'state');
    display.emit('state', { phase: 'play', left: 12.4, scores: [10.04, 20, 30, 5], winner: -1 });
    assert.deepEqual(await st, { phase: 'play', left: 12, scores: [10, 20, 30, 5], winner: -1 });
  } finally {
    sockets.forEach((s) => s.close());
    await srv.close();
  }
});

test('참여 QR은 폰 조종 화면 주소를 담는다', async () => {
  const srv = await start();
  try {
    const res = await fetch(`${srv.url}/turf/qr.svg`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /svg/);
    const j = await (await fetch(`${srv.url}/turf/join-url`)).json();
    assert.equal(j.url, 'https://example.test/games/turf/pad');
  } finally {
    await srv.close();
  }
});
