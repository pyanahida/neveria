// Neveria entry module (ES Module, no globals).
// Flow: home (title only) -> start -> song list (chart/table.json) -> pick a song -> play.

import { isDesktop, showFatal } from './device.js';
import { parseChart } from './chart.js';
import { readZip } from './zip.js';
import { AudioPlayer } from './audio.js';
import { Score, judgeDelta, worseOf } from './score.js';
import { Renderer } from './render.js';

const LOOKAHEAD_MS = 900;
const MISS_AFTER_MS = 70;

const screens = {
  home: document.getElementById('home'),
  select: document.getElementById('select'),
  game: document.getElementById('game'),
  result: document.getElementById('result'),
};

function show(name) {
  Object.entries(screens).forEach(([k, el]) => el.classList.toggle('hidden', k !== name));
}

if (isDesktop()) {
  showFatal('desktop is not supported\nNeveria can only be played on mobile devices or tablets.');
  document.querySelectorAll('#app button').forEach((b) => {
    b.addEventListener('click', () => showFatal('desktop is not supported'));
  });
} else {
  boot();
}

function boot() {
  document.getElementById('home').addEventListener('click', () => {
    show('select');
    loadSongList();
  });
  document.getElementById('btn-back').addEventListener('click', () => show('home'));
  document.getElementById('btn-result-back').addEventListener('click', () => {
    stopGame();
    show('select');
  });
}

async function loadSongList() {
  const listEl = document.getElementById('song-list');
  const msg = document.getElementById('select-msg');
  listEl.innerHTML = '';
  msg.textContent = 'loading…';
  try {
    const res = await fetch('./chart/table.json', { cache: 'no-cache' });
    if (!res.ok) throw new Error('table.json not found');
    const table = await res.json();
    const entries = Object.entries(table);
    if (!entries.length) throw new Error('no songs in table.json');
    for (const [display, zipName] of entries) {
      const li = document.createElement('li');
      li.textContent = display;
      li.addEventListener('click', () => startSong(String(zipName)));
      listEl.appendChild(li);
    }
    msg.textContent = '';
  } catch (err) {
    msg.textContent = 'failed to load song list: ' + err.message;
  }
}

let game = null;

async function startSong(zipName) {
  stopGame();
  const msg = document.getElementById('select-msg');
  msg.textContent = 'loading ' + zipName + '…';
  try {
    const res = await fetch(`./chart/${encodeURIComponent(zipName)}.zip`, { cache: 'no-cache' });
    if (!res.ok) throw new Error(`${zipName}.zip not found`);
    const files = await readZip(await res.arrayBuffer());
    const chartFile = files['chart.txt'] || files['Chart.txt'];
    const musicFile = files['music.mp3'] || files['music.MP3'];
    if (!chartFile) throw new Error('chart.txt missing inside the package');
    if (!musicFile) throw new Error('music.mp3 missing inside the package');

    const text = await chartFile.text();
    const musicBytes = await musicFile.bytes();
    const chart = parseChart(text);

    const player = new AudioPlayer();
    await player.load(musicBytes.buffer.slice(musicBytes.byteOffset, musicBytes.byteOffset + musicBytes.byteLength));

    show('game');
    msg.textContent = '';
    game = createGame(chart, player);
    player.play();
    game.loop(0);
  } catch (err) {
    msg.textContent = 'failed to start: ' + err.message;
  }
}

function stopGame() {
  if (game && game.player) game.player.stop();
  if (game && game.raf) cancelAnimationFrame(game.raf);
  game = null;
}

async function loadDiffText(files) {
  const hit = files.find(f => /diff\.txt$/i.test(f.name));
  if (!hit) return '';
  try { return (await hit.async('string')).trim(); } catch (_) { return ''; }
}

function createGame(chart, player) {
  const stage = document.getElementById('stage');
  const renderer = new Renderer(stage);
  renderer.build(chart.notes, chart.initialLanes);
  renderer.setMeta(state.songName || '', state.diffName || '');

  const score = new Score(chart.totalObjects);
  const notes = chart.notes.map((n, i) => ({ ...n, id: i, state: 'idle', head: null }));
  const laneEvents = chart.laneEvents.map((e, i) => ({ ...e, id: i, done: false }));
  let laneMap = Array.from({ length: chart.initialLanes }, (_, i) => i + 1);
  let holdState = new Map(); // lane -> note
  let blocks = new Map(); // lane -> count of active blocks
  const hud = {
    score: document.getElementById('hud-score'),
    combo: document.getElementById('hud-combo'),
    judge: document.getElementById('hud-judge'),
  };

  function setJudge(text, cls) {
    hud.judge.textContent = text || '';
    hud.judge.className = cls || '';
  }

  function onPress(lane) {
    const logical = laneMap[lane - 1];
    if (blocks.get(logical) > 0) {
      score.breakCombo();
      setJudge('miss', 'miss');
      return;
    }
    const now = player.positionMs() - chart.offset;
    // hold head?
    const cand = notes
      .filter((n) => n.state === 'idle' && n.kind === 'hold' && n.lane === logical && Math.abs(n.time - now) <= MISS_AFTER_MS)
      .sort((a, b) => Math.abs(a.time - now) - Math.abs(b.time - now))[0];
    if (cand) {
      const r = judgeDelta(cand.time - now);
      cand.state = 'holding';
      cand.head = r;
      holdState.set(logical, cand);
      if (r === 'miss') finishNote(cand, 'miss');
      else renderer.remove(cand);
      return;
    }
    const tap = notes
      .filter((n) => n.state === 'idle' && n.kind === 'tap' && n.lane === logical && Math.abs(n.time - now) <= MISS_AFTER_MS)
      .sort((a, b) => Math.abs(a.time - now) - Math.abs(b.time - now))[0];
    if (tap) {
      const r = judgeDelta(tap.time - now);
      finishNote(tap, r);
      return;
    }
  }

  function onRelease(lane) {
    const logical = laneMap[lane - 1];
    const hold = holdState.get(logical);
    if (!hold) return;
    holdState.delete(logical);
    if (hold.state === 'miss') return;
    const now = player.positionMs() - chart.offset;
    if (now < hold.endTime - MISS_AFTER_MS) {
      // released before the ending window -> auto miss
      finishNote(hold, 'miss');
      return;
    }
    const tail = judgeDelta(hold.endTime - now);
    finishNote(hold, worseOf(hold.head, tail));
  }

  renderer.onLanePress = onPress;
  renderer.onLaneRelease = onRelease;

  function finishNote(note, result) {
    note.state = result === 'miss' ? 'miss' : 'done';
    renderer.remove(note);
    score.add(result);
    setJudge(result, result);
  }

  const g = {
    player,
    raf: 0,
    finished: false,
    loop() {
      if (g.finished) return;
      const now = player.positionMs() - chart.offset;

      for (const ev of laneEvents) {
        if (!ev.done && ev.atMs <= now) {
          ev.done = true;
          laneMap = renderer.addLanes(ev.ids, ev.mode);
        }
      }

      for (const n of notes) {
        if (n.state === 'idle') {
          if (now - n.time > MISS_AFTER_MS) finishNote(n, 'miss');
        } else if (n.state === 'holding') {
          if (now > n.endTime + MISS_AFTER_MS) finishNote(n, 'miss');
          if (now > n.endTime + MISS_AFTER_MS) finishNote(n, 'miss'); // no release at the end
        }
        if (n.kind === 'block') {
          const active = now >= n.time && now <= n.endTime;
          const was = n.active || false;
          n.active = active;
          if (!active && was) finishNote(n, 'done');
        }
      }

      renderer.frame(chart.cursorBeat ? chart.cursorBeat(now) : 0, 0);
      hud.score.textContent = Math.floor(score.final).toLocaleString('en-US');
      hud.combo.textContent = score.combo > 1 ? score.combo + ' combo' : '';

      // the run ends only when the music is over; misses never end it
      if (player.ended()) {
        g.finished = true;
        player.stop();
        showResult();
        return;
      }
      g.raf = requestAnimationFrame(g.loop.bind(g));
    },
  };

  function showResult() {
    document.getElementById('result-body').innerHTML = `
      <div>score ${Math.floor(score.final).toLocaleString('en-US')}</div>
      <div>perfect ${score.perfect} / good ${score.good} / miss ${score.miss}</div>
      <div>max combo ${score.maxcombo} / ${score.total}</div>`;
    show('result');
  }

  return g;
}
