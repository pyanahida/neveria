// Neveria entry module (ES Module, no globals).
// Flow: home (title only) -> start -> song list (chart/table.json) -> pick a song -> play.

import { isDesktop, showFatal } from './device.js';
import { parseChart, beatAtMs } from './chart.js';
import { AudioPlayer } from './audio.js';
import { readZip, pickFile } from './zip.js';
import { Score, judgeDelta, worseOf } from './score.js';
import { Renderer } from './render.js';

const MISS_AFTER_MS = 70;   // |error| > 70 ms is a miss (see README)
const AUDIO_HANG_MS = 120;  // grace period: Web Audio keeps rendering a little past the buffer end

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
    // README: table.json maps a display name to a package name (no .zip suffix)
    const res = await fetch('./chart/table.json', { cache: 'no-cache' });
    if (!res.ok) throw new Error('table.json not found');
    const table = await res.json();
    const entries = Object.entries(table);
    if (!entries.length) throw new Error('no songs in table.json');
    for (const [display, pkg] of entries) {
      const li = document.createElement('li');
      li.textContent = display;
      li.addEventListener('click', () => startSong(String(pkg), String(display)));
      listEl.appendChild(li);
    }
    msg.textContent = '';
  } catch (err) {
    msg.textContent = 'failed to load song list: ' + err.message;
  }
}

// README: the package is chart/<pkg>.zip (chart.txt + diff.txt + music.txt).
async function startSong(pkg, songLabel) {
  stopGame();
  const msg = document.getElementById('select-msg');
  msg.textContent = 'loading ' + pkg + '…';
  try {
    const res = await fetch('./chart/' + encodeURIComponent(pkg) + '.zip', { cache: 'no-cache' });
    if (!res.ok) throw new Error(pkg + '.zip not found under chart/');
    const files = await readZip(await res.arrayBuffer());

    const chartFile = pickFile(files, 'chart.txt');
    if (!chartFile) throw new Error('chart.txt missing inside ' + pkg + '.zip');

    // README: music.txt holds the music file name, without the .mp3 suffix.
    // That mp3 is NOT inside the zip, it sits under chart/ next to the package.
    let musicBase = 'music';
    const musicTxt = pickFile(files, 'music.txt');
    if (musicTxt) musicBase = (await musicTxt.text()).trim();
    if (!musicBase) throw new Error('music.txt is empty in ' + pkg + '.zip');
    const musicUrl = './chart/' + encodeURIComponent(musicBase.replace(/\.mp3$/i, '')) + '.mp3';
    const mres = await fetch(musicUrl, { cache: 'no-cache' });
    if (!mres.ok) throw new Error(musicBase + '.mp3 not found under chart/');
    const musicBytes = new Uint8Array(await mres.arrayBuffer());

    // README: diff.txt holds the difficulty label (optional)
    let diffName = '';
    const diffFile = pickFile(files, 'diff.txt');
    if (diffFile) diffName = (await diffFile.text()).trim();

    const chart = parseChart(await chartFile.text());
    const player = new AudioPlayer();
    await player.load(musicBytes.buffer.slice(musicBytes.byteOffset, musicBytes.byteOffset + musicBytes.byteLength));

    show('game');
    msg.textContent = '';
    game = createGame(chart, player, songLabel || '', diffName);
    await player.play();
    game.start();
  } catch (err) {
    msg.textContent = 'failed to start: ' + err.message;
  }
}

let game = null;

function stopGame() {
  if (game) {
    game.dispose();
    game = null;
  }
}

function createGame(chart, player, metaSong, metaDiff) {
  const stage = document.getElementById('stage');
  const renderer = new Renderer(stage);
  // notes keep the order they were parsed in; `id` indexes the rendered elements
  const notes = chart.notes.map((n, i) => ({ ...n, id: i, state: 'idle', head: null }));
  renderer.build(notes, chart.initialLanes);
  renderer.setMeta(metaSong, metaDiff);

  const score = new Score(chart.totalObjects);
  const laneEvents = chart.laneEvents.map((e, i) => ({ ...e, id: i, done: false }));
  const holdState = new Map();      // logical lane -> note being held
  const blockCount = new Map();     // logical lane -> overlapping active blocks
  const blocksBroken = new Set();   // blocks that already broke the combo
  const holdingLane = new Set();    // lanes whose finger is down
  const hud = {
    score: document.getElementById('hud-score'),
    combo: document.getElementById('hud-combo'),
    judge: document.getElementById('hud-judge'),
  };

  let raf = 0;
  let finished = false;
  let lastNow = 0;

  function setJudge(text, cls) {
    hud.judge.textContent = text || '';
    hud.judge.className = cls || '';
  }

  // README: offset(x) is how far the chart runs ahead of the music, so the
  // song time of a note is compared against music time + offset.
  const songNow = () => player.positionMs() + chart.offset;

  function onPress(lane) {
    if (!lane || finished) return;
    const logical = lane;
    holdingLane.add(logical);
    if ((blockCount.get(logical) || 0) > 0) {
      // README: tapping a lane that shows a yellow bar auto-breaks the combo.
      // The bar itself is still judged normally when it ends.
      score.breakCombo();
      for (const n of notes) {
        if (n.kind === 'block' && n.lane === logical && n.active && !blocksBroken.has(n.id)) {
          blocksBroken.add(n.id);
          break;
        }
      }
      setJudge('miss', 'miss');
      return;
    }
    const now = songNow();
    // a hold head inside the window (70 ms) starts the hold
    const cand = nearest(logical, 'hold', now);
    if (cand) {
      cand.state = 'holding';
      cand.head = judgeDelta(cand.time - now);
      cand.releaseLane = logical;
      holdState.set(logical, cand);
      if (cand.head === 'miss') {
        finish(cand, 'miss');              // head outside 70 ms -> the whole hold is a miss
      } else {
        setJudge('hold', 'perfect');
      }
      return;
    }
    const tap = nearest(logical, 'tap', now);
    if (tap) finish(tap, judgeDelta(tap.time - now));
  }

  function nearest(logical, kind, now) {
    let best = null;
    let bestErr = Infinity;
    for (const n of notes) {
      if (n.state !== 'idle' || n.kind !== kind || n.lane !== logical) continue;
      const err = Math.abs(n.time - now);
      if (err <= MISS_AFTER_MS && err < bestErr) { bestErr = err; best = n; }
    }
    return best;
  }

  function onRelease(lane) {
    const logical = lane;
    if (logical) holdingLane.delete(logical);
    const hold = logical ? holdState.get(logical) : null;
    if (!hold || hold.state === 'miss') return;
    holdState.delete(logical);
    // released before the tail window -> miss (README: releasing early is a miss)
    if (hold.finished) return;
    if (songNow() < hold.endTime - MISS_AFTER_MS) {
      finish(hold, 'miss');
      return;
    }
    const tail = judgeDelta(hold.endTime - songNow());
    finish(hold, worseOf(hold.head, tail));
  }

  function finish(note, result) {
    if (note.finished) return;
    note.finished = true;
    note.state = result === 'miss' ? 'miss' : 'done';
    if (note.kind === 'hold' && note.releaseLane) holdState.delete(note.releaseLane);
    renderer.remove(note);
    score.add(result);
    setJudge(result, result);
  }

  renderer.onLanePress = onPress;
  renderer.onLaneRelease = onRelease;

  function updateLaneEvents(now) {
    while (laneEvents.length && laneEvents[0].atMs <= now) {
      const ev = laneEvents.shift();
      renderer.addLanes(ev.ids, ev.mode);
    }
  }

  function updateBlocks(now) {
    for (const n of notes) {
      if (n.kind !== 'block' || n.finished) continue;
      const active = now >= n.time && now <= n.endTime;
      if (active && !n.active) {
        n.active = true;
        blockCount.set(n.lane, (blockCount.get(n.lane) || 0) + 1);
      } else if (!active && n.active) {
        n.active = false;
        blockCount.set(n.lane, Math.max((blockCount.get(n.lane) || 1) - 1, 0));
        blocksBroken.delete(n.id);
        finish(n, 'perfect');       // the bar itself is one object
      }
    }
  }

  // a lane added mid-song may still have a hold running on it
  function repairHoldLanes() {
    for (const [lane, hold] of holdState) {
      if (hold.finished || renderer.rects.has(lane)) continue;
      const target = holdState.size === 1 ? [...renderer.rects.keys()][0] : undefined;
      if (target !== undefined && !holdState.has(target)) {
        holdState.delete(lane);
        hold.releaseLane = target;
        holdState.set(target, hold);
      }
    }
  }

  function frame() {
    if (finished) return;
    const now = songNow();
    lastNow = now;
    updateLaneEvents(now);
    repairHoldLanes();

    for (const n of notes) {
      if (n.finished) continue;
      if (n.kind === 'block') continue;
      if (n.state === 'idle' && now - n.time > MISS_AFTER_MS) {
        finish(n, 'miss');                           // never tapped in time
      } else if (n.state === 'holding' && now - n.endTime > MISS_AFTER_MS) {
        // the tail window is over. Still holding (never released) -> miss,
        // otherwise onRelease has already judged it.
        if (holdingLane.has(n.releaseLane)) finish(n, 'miss');
      }
    }
    updateBlocks(now);

    renderer.frame(beatAtMs(now, chart.bpmChanges));
    hud.score.textContent = Math.floor(score.final).toLocaleString('en-US');
    hud.combo.textContent = score.combo > 1 ? score.combo + ' combo' : '';

    // the run ends when the music is over; misses never end it early
    if (player.started && now >= player.durationMs + AUDIO_HANG_MS) {
      endRun();
      return;
    }
    raf = requestAnimationFrame(frame);
  }

  function endRun() {
    if (finished) return;
    finished = true;
    cancelAnimationFrame(raf);
    // whatever is still on the field counts as a miss
    for (const n of notes) if (!n.finished && n.kind !== 'block') finish(n, 'miss');
    player.stop();
    document.getElementById('result-body').innerHTML = `
      <div>score ${Math.floor(score.final).toLocaleString('en-US')}</div>
      <div>perfect ${score.perfect} / good ${score.good} / miss ${score.miss}</div>
      <div>max combo ${score.maxcombo} / ${score.total}</div>
      ${metaDiff ? `<div>diff ${escapeHtml(metaDiff)}</div>` : ''}`;
    show('result');
  }

  function dispose() {
    cancelAnimationFrame(raf);
    finished = true;
    player.stop();
    renderer.destroy();
  }

  return { start() { raf = requestAnimationFrame(frame); }, dispose, get finished() { return finished; } };
}
