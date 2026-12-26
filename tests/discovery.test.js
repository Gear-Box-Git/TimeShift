import assert from 'node:assert/strict';
import { createSocket } from 'node:dgram';
import test from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { matchUrl } from '../src/client/multiplayer.js';
import { announceMatch, broadcastAddress, findMatches } from '../server/discovery.js';

async function until(check, what, ms = 6000) {
  for (const end = performance.now() + ms; !check();) {
    assert.ok(performance.now() < end, `timed out: ${what}`);
    await sleep(20);
  }
}
const targets = () => ['127.0.0.1'];

test('a match is found, kept up to date, and forgotten once it closes', async (t) => {
  let people = 1;
  const host = await announceMatch({ port: 0, describe: () => ({ name: 'Ann', port: 4242, people, seats: 2 }) });
  let games = null;
  const search = findMatches({ port: host.port, targets, onChange: (list) => { games = list; } });
  t.after(() => search.stop());
  await until(() => games?.length === 1, 'the match');
  const { id, latencyMs, ...game } = games[0];
  assert.deepEqual(game, { name: 'Ann', address: '127.0.0.1', port: 4242, people: 1, seats: 2, compatible: true });
  assert.ok(latencyMs < 500);
  people = 2;
  await until(() => games[0].people === 2, 'the update');
  host.close();
  await until(() => games.length === 0, 'the match to go');
});

test('rubbish and other versions do no harm', async (t) => {
  const liar = createSocket('udp4');
  const answers = [
    () => 'nonsense', () => 'null', () => '{"game":"time-shift"}',
    (ask) => JSON.stringify({ game: 'time-shift', answer: ask, id: 'a', v: 3, name: 'x', port: 99999, people: 1, seats: 2 }),
    (ask) => JSON.stringify({ game: 'time-shift', answer: ask, id: 'b', v: 3, name: 'x', port: '80', people: 1, seats: 2 }),
    (ask) => 'x'.repeat(5000) + ask,
    (ask) => JSON.stringify({ game: 'time-shift', answer: ask, id: 'c', v: 1, name: 'Old\u202e<b>'.padEnd(80, '!'), port: 80, people: 1, seats: 2 }),
  ];
  liar.on('message', (data, from) => {
    const { ask } = JSON.parse(data);
    for (const answer of answers) liar.send(answer(ask), from.port, from.address);
  });
  await new Promise((resolve) => { liar.bind(0, '127.0.0.1', resolve); });
  let games = null;
  const search = findMatches({ port: liar.address().port, targets, onChange: (list) => { games = list; } });
  t.after(() => {
    search.stop();
    liar.close();
  });
  await until(() => games?.length > 0, 'the old version');
  await sleep(200);
  assert.equal(games.length, 1);
  assert.equal(games[0].compatible, false);
  assert.match(games[0].name, /^Old <b>!{9}$/);
});

test('a host ignores what is not a question', async (t) => {
  const host = await announceMatch({ port: 0, describe: () => ({}) });
  const socket = createSocket('udp4');
  t.after(() => {
    host.close();
    socket.close();
  });
  let answers = 0;
  socket.on('message', () => { answers++; });
  for (const text of ['', '{', '[]', '{"game":"time-shift","ask":"1"}', '{"game":"other","ask":1}']) socket.send(text, host.port, '127.0.0.1');
  socket.send('{"game":"time-shift","ask":1}', host.port, '127.0.0.1');
  await until(() => answers > 0, 'an answer');
  await sleep(100);
  assert.equal(answers, 1);
});

test('broadcast addresses and typed-in addresses', () => {
  assert.equal(broadcastAddress('192.168.1.7', '255.255.255.0'), '192.168.1.255');
  assert.equal(broadcastAddress('10.20.30.40', '255.255.240.0'), '10.20.31.255');
  assert.equal(matchUrl(' 192.168.1.5 '), 'ws://192.168.1.5:47600/ws');
  assert.equal(matchUrl('ann-pc:3000'), 'ws://ann-pc:3000/ws');
  for (const wrong of ['', 'http://x', '1.2.3.4:0', '1.2.3.4:70000', 'a b', 'x/y']) assert.equal(matchUrl(wrong), null, wrong);
});
