// Neveria entry module (ES Module, no globals).
// Flow: home (title only) -> start -> song list (chart/table.json) -> pick a song -> play.

import { isDesktop, showFatal } from './device.js';
import { parseChart, beatAtMs } from './chart.js';
import { readZip, pickFile } from './zip.js';
import { AudioPlayer } from './audio.js';
import { Score, judgeDelta, worseOf } from './score.js';
import { Renderer } from './render.js';

const MISS_AFTER_MS = 70;   // |error| > 70 ms is a miss (see README)
const AUDIO_HANG_MS = 120;  // Web Audio keeps rendering a little past the buffer end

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
      li.addEventListener('click', () => startSong(String(zipName), String(display)));
      listEl.appendChild(li);
    }
    msg.textContent = '';
  } catch (err) {
    msg.textContent = 'failed to load song list: ' + err.message;
  }
}

let game = null;

function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

async function startSong(zipName, songLabel) {
  stopGame();
  const msg = document.getElementById('select-msg');
  msg.textContent = 'loading ' + zipName + '…';
  try {
    const res = await fetch(`./chart/${encodeURIComponent(zipName)}.zip`, { cache: 'no-cache' });
    if (!res.ok) throw new Error(`${zipName}.zip not found`);
    const files = await readZip(await res.arrayBuffer());
    const base = `./chart/${zipName.includes('/') ? zipName.slice(0, zipName.lastIndexOf('/') + 1) : ''}`;

    const chartEntry = pickFile(files, 'chart.txt');
    if (!chartEntry) throw new Error('chart.txt missing inside the package');

    // music.txt names the audio file (no .mp3 suffix). README: that mp3 lives
    // under chart/, next to the package - NOT inside the zip.
    let musicName = 'music.mp3';
    const nameEntry = pickFile(files, 'music.txt');
    if (nameEntry) musicName = (await nameEntry.text()).trim();
    let musicRes = await fetch(base + encodeURIComponent(musicName) + '.mp3', { cache: 'no-cache' });
    if (!musicRes.ok) musicRes = await fetch(base + encodeURIComponent(musicName), { cache: 'no-cache' });
    if (!musicRes.ok) {
      // fallback: an old-style package that really ships the audio inside the zip
      const inside = pickFile(files, musicName) || pickFile(files, musicName + '.mp3') || pickFile(files, 'music.mp3');
      if (!inside) throw new Error(`music file not found: chart/${musicName}.mp3`);
      musicRes = new Response(await inside.bytes());
    }

    let diffName = '';
    const diffEntry = pickFile(files, 'diff.txt');
    if (diffEntry) diffName = (await diffEntry.text()).trim();

    const chart = parseChart(await chartEntry.text());
    const musicBytes = new Uint8Array(await musicRes.arrayBuffer());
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


function stopGame() {
  if (game) {
    game.dispose();
    game = null;
  }
}

function createGame(chart, player, metaSong, metaDiff) {
  const stage = document.getElementById('stage');
  const renderer = new Renderer(stage);
  // notes keep parser order; `id` indexes the rendered elements
  const notes = chart.notes.map((n, i) => ({ ...n, id: i, state: 'idle', head: null }));
  renderer.build(notes, chart.initialLanes);
  renderer.setMeta(metaSong, metaDiff);

  const score = new Score(chart.totalObjects);
  const laneEvents = chart.laneEvents.map((e, i) => ({ ...e, id: i, done: false }));
  const holdByLane = new Map();     // logical lane -> note latched by the finger that pressed it
  const holdByPointer = new Map();  // pointerId -> note (each finger owns its own hold)
  const blockCount = new Map();     // logical lane -> overlapping active blocks
  const blocksBroken = new Set();   // blocks that already broke the combo
  const pointerLane = new Map();    // pointerId -> lane that finger went down on
  const holdingLane = new Set();    // lanes that currently have a finger down
  const releaseAt = new Map();      // note.id -> ms when its tail window closed (miss linger)
  const hud = {
    score: document.getElementById('hud-score'),
    combo: document.getElementById('hud-combo'),
    judge: document.getElementById('hud-judge'),
  };

  // README: a missed hold is NOT deleted - it stays on the lane, dimmed, until
  // its tail reaches the judge line (i.e. until the hold would have ended).
  const heldDown = (lane) => holdingLane.has(lane) ||
    [...holdByLane.values()].some((n) => n.releaseLane === lane && n.state === 'holding');

  let raf = 0;
  let finished = false;

  function setJudge(text, cls) {
    hud.judge.textContent = text || '';
    hud.judge.className = cls || '';
  }

  // README: offset(x) is how far the chart runs ahead of the music, so a note's
  // song time is compared against music time + offset.
  const songNow = () => player.positionMs() + chart.offset;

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

  function finish(note, result) {
    if (note.finished) return;
    note.finished = true;
    note.state = result === 'miss' ? 'miss' : 'done';
    note.finishAt = songNow();
    if (note.kind === 'hold') {
      for (const [pid, n] of holdByPointer) if (n === note) holdByPointer.delete(pid);
      if (note.releaseLane && holdByLane.get(note.releaseLane) === note) holdByLane.delete(note.releaseLane);
      if (result === 'miss') {
        // keep rendering it (dimmed) until the tail passes the judge line
        note.keep = true;
        releaseAt.set(note.id, Math.max(note.endTime, note.finishAt));
      }
    }
    renderer.remove(note);
    score.add(result);
    setJudge(result, result);
  }

  function onPress(lane, pointerId) {
    if (!lane || finished) return;
    const logical = lane;
    holdingLane.add(logical);
    if (pointerLane.has(pointerId)) return;   // already registered for this finger
    pointerLane.set(pointerId, logical);
    if ((blockCount.get(logical) || 0) > 0) {
      // README: tapping a lane showing a yellow bar auto-breaks the combo;
      // the bar itself is still judged when it ends.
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
    // README: tapping anywhere on a lane triggers that lane. A finger already
    // held down on this lane stays with its hold, so another finger (or a
    // re-tap) can never steal or duplicate it.
    const latched = holdByLane.get(logical);
    if (latched && latched.state === 'holding') {
      // this finger (or another) is already holding this lane's hold: ignore
      holdByPointer.set(pointerId, latched);
      return;
    }
    // a hold head inside the window starts the hold
    const cand = nearest(logical, 'hold', now);
    if (cand) {
      cand.state = 'holding';
      cand.head = judgeDelta(cand.time - now);
      cand.releaseLane = logical;
      cand.pointerId = pointerId;
      holdByLane.set(logical, cand);
      holdByPointer.set(pointerId, cand);
      if (cand.head === 'miss') {
        // head outside the window: the whole hold is one miss, settled right now.
        // It must NOT be cleared on this same finger's pointerup.
        holdByPointer.delete(pointerId);
        if (holdByLane.get(logical) === cand) holdByLane.delete(logical);
        finish(cand, 'miss');
      } else {
        renderer.hitFx(logical, cand.head);   // head accepted -> burst on the line
        setJudge('hold', cand.head);
      }
      return;
    }
    const tap = nearest(logical, 'tap', now);
    if (tap) {
      const r = judgeDelta(tap.time - now);
      renderer.hitFx(logical, r);      // burst sits on the judge line, not on the finger
      finish(tap, r);
    }
  }

  function onRelease(lane, pointerId) {
    const logical = lane;
    pointerLane.delete(pointerId);
    // another finger may still be holding this lane down
    const stillDown = [...pointerLane.values()].some((l) => l === logical);
    if (logical && !stillDown) holdingLane.delete(logical);
    // ONLY the finger that started this hold may release it. Falling back to
    // holdByLane let a second finger's liftoff settle (and miss) the first
    // finger's hold - that was the "only one finger works" bug.
    const hold = holdByPointer.get(pointerId) || null;
    holdByPointer.delete(pointerId);
    if (!hold || hold.state === 'miss' || hold.finished) return;
    if (hold.releaseLane && holdByLane.get(hold.releaseLane) === hold) holdByLane.delete(hold.releaseLane);
    // released before the tail window -> miss (README: releasing early is a miss)
    if (songNow() < hold.endTime - MISS_AFTER_MS) {
      finish(hold, 'miss');
      return;
    }
    finish(hold, worseOf(hold.head, judgeDelta(hold.endTime - songNow())));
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

  function frame() {
    if (finished) return;
    const now = songNow();
    updateLaneEvents(now);

    for (const n of notes) {
      if (n.finished || n.kind === 'block') continue;
      if (n.state === 'idle' && now - n.time > MISS_AFTER_MS) {
        finish(n, 'miss');                            // never tapped in time
      } else if (n.state === 'holding' && now - n.endTime > MISS_AFTER_MS) {
        // the tail window is over and the finger never lifted: the game waits for
        // the real pointerup (a finger lifted late must still count as a release),
        // so only miss once the hold has visibly run past its end on screen.
        if (heldDown(n.releaseLane) && now - n.endTime > Math.max(250, (n.endBeat - n.beat) * 250)) finish(n, 'miss');
      }
    }
    // a missed hold stays dimmed on its lane until its tail passes the line
    for (const n of notes) {
      if (n.keep && now >= (releaseAt.get(n.id) ?? n.finishAt)) {
        n.keep = false;
        releaseAt.delete(n.id);
        renderer.remove(n);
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
    finished = true;
    pointerLane.clear();
    holdByPointer.clear();
    releaseAt.clear();
    cancelAnimationFrame(raf);
    player.stop();
    renderer.destroy();
  }

  return { start() { raf = requestAnimationFrame(frame); }, dispose };
}
