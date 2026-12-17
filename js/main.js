// Neveria entry module (ES Module, no globals).
// Flow: home (title only) -> start -> song list (chart/table.json) -> pick a song -> play.

import { isDesktop, showFatal } from './device.js';
import { parseChart, beatAtMs, beatToMs } from './chart.js';
import { readZip, pickFile } from './zip.js';
import { AudioPlayer } from './audio.js';
import { Score } from './score.js';
import { Renderer } from './render.js';
import { HoldJudge } from './judge_core.js';
import { LaneInput } from './input.js';
import { CoverLayer } from './cover.js';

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

// music.txt == single 0x00 byte: no audio, the run is timed by the system clock.
class SilentPlayer {
  constructor() { this.started = false; this.durationMs = 0; this._t0 = 0; this._paused = 0; }
  async load() {}
  async play() { this._t0 = performance.now(); this.started = true; }
  positionMs() { return performance.now() - this._t0 - this._paused; }
  dispose() { this.started = false; }
}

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
    let silent = false;
    let musicName = 'music';
    const nameEntry = pickFile(files, 'music.txt');
    if (nameEntry) {
      const bytes = await nameEntry.bytes();
      // music.txt whose only byte is 0x00 => a song without music.
      silent = bytes.length === 1 && bytes[0] === 0x00;
      if (!silent) musicName = new TextDecoder().decode(bytes).trim();
    }
    let musicRes = null;
    if (!silent) {
      musicRes = await fetch(base + encodeURIComponent(musicName) + '.mp3', { cache: 'no-cache' });
      if (!musicRes.ok) musicRes = await fetch(base + encodeURIComponent(musicName), { cache: 'no-cache' });
    }
    if (!silent && !musicRes.ok) {
      // fallback: an old-style package that really ships the audio inside the zip
      const inside = pickFile(files, musicName) || pickFile(files, musicName + '.mp3') || pickFile(files, 'music.mp3');
      if (!inside) throw new Error(`music file not found: chart/${musicName}.mp3`);
      musicRes = new Response(await inside.bytes());
    }

    let diffName = '';
    const diffEntry = pickFile(files, 'diff.txt');
    if (diffEntry) diffName = (await diffEntry.text()).trim();

    const chart = parseChart(await chartEntry.text());
    let player;
    if (silent) {
      player = new SilentPlayer();
    } else if (!silent) {
      const musicBytes = new Uint8Array(await musicRes.arrayBuffer());
      player = new AudioPlayer();
      await player.load(musicBytes.buffer.slice(musicBytes.byteOffset, musicBytes.byteOffset + musicBytes.byteLength));
    }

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
  // 静音曲没有音频缓冲，durationMs=0 会让 endRun 在 120ms 后立刻结算，
  // 中途的 addr/addl、cover 等事件根本没机会触发。用谱面最后一个事件当曲长。
  if (player instanceof SilentPlayer) {
    let last = 0;
    for (const n of notes) last = Math.max(last, n.endTime || n.time);
    for (const e of laneEvents) last = Math.max(last, e.atMs);
    for (const o of (chart.coverOps || [])) if (o.atMs != null) last = Math.max(last, o.atMs);
    player.durationMs = last + 1500;
  }
  const covers = new CoverLayer(renderer.svg, (b) => beatToMs(b, chart.bpmChanges));
  let coverOps = (chart.coverOps || []).slice().sort((a, b) => (a.atMs - b.atMs));
  for (const op of coverOps) {
    if (!op.pre) break;
    if (op.kind === 'create') covers.create(op.c);
  }
  coverOps = coverOps.filter((op) => !op.pre);
  const blockCount = new Map();     // logical lane -> overlapping active blocks
  const blocksBroken = new Set();   // blocks that already broke the combo
  const hud = {
    score: document.getElementById('hud-score'),
    combo: document.getElementById('hud-combo'),
    judge: document.getElementById('hud-judge'),
  };

  let raf = 0;
  let finished = false;
  let msPerBeat = 60000 / (chart.bpmChanges && chart.bpmChanges.length ? chart.bpmChanges[0].bpm : 120);

  function setJudge(text, cls) {
    hud.judge.textContent = text || '';
    hud.judge.className = cls || '';
  }

  // ---- 画面时钟：判定与音符渲染共用同一个 beat -> 音画偏移不可能再产生 ----
  // songMs 是音乐位置；offset 是谱面声明的音乐领先量；drift 留作音画校准余量。
  let driftMs = 0;
  const songMs = () => player.positionMs() + chart.offset + driftMs;

  // ---- 判定核心 ----
  const judge = new HoldJudge({
    notes,
    nowMs: songMs,
    msPerBeat: () => msPerBeat,
    isBlocked: (lane) => (blockCount.get(lane) || 0) > 0,
    onBreakBlock: (lane) => {
      score.breakCombo();
      for (const n of notes) {
        if (n.kind === 'block' && n.lane === lane && n.active && !blocksBroken.has(n.id)) {
          blocksBroken.add(n.id);
          break;
        }
      }
      setJudge('miss', 'miss');
    },
    onFx: (lane, kind) => renderer.hitFx(lane, kind),
    onHoldFxStart: (note, kind) => renderer.holdFxStart(note, kind),
    onHoldFxStop: (note) => renderer.holdFxStop(note),
    onJudge: (kind) => setJudge(kind, kind),
    onFinish: (note, result) => {
      renderer.remove(note);
      score.add(result);
      setJudge(result, result);
    },
    onLingerEnd: (note) => renderer.remove(note),
  });

  // ---- 输入：每根手指独立链，只往判定核心里塞事件 ----
  const input = new LaneInput(stage, renderer.svg, (fingerId, lane, type) => {
    if (type === 'down') renderer.fingerDown(fingerId, lane);
    else renderer.fingerUp(fingerId);
    judge.push(fingerId, lane, type);
  });
  input.setLanes(renderer.laneRects());

  function updateLaneEvents(now) {
    while (laneEvents.length && laneEvents[0].atMs <= now) {
      const ev = laneEvents.shift();
      renderer.addLanes(ev.ids, ev.mode);
      input.setLanes(renderer.laneRects());
    }
  }

  function updateCovers(now) {
    while (coverOps.length && coverOps[0].atMs !== null && coverOps[0].atMs <= now) {
      const op = coverOps.shift();
      if (op.kind === 'create') covers.create(op.c);
      else if (op.kind === 'movec') covers.movec(op.c.name, op.c.start, op.c.end, op.c.dx, op.c.dy);
      else if (op.kind === 'turnc') covers.turnc(op.c.name, op.c.start, op.c.end, op.c.deg, op.c.dir, op.c.place);
      else if (op.kind === 'delc') covers.delc(op.name);
    }
    covers.update(now);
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
        score.add('perfect');       // the bar itself is one object
        n.finished = true;
      }
    }
  }

  function frame() {
    if (finished) return;
    try {
      step();
    } catch (err) {
      // 单个音符出错绝不能再把整条渲染循环带走（旧版一报错画面就冻住）
      console.error('frame error', err);
    }
    raf = requestAnimationFrame(frame);
  }

  function step() {
    const now = songMs();
    const cb = beatAtMs(Math.max(now, 0), chart.bpmChanges);
    msPerBeat = msPerBeatFor(cb);
    if(window.__PROBE)window.__PROBE({cb:+cb.toFixed(2),notes:notes.filter(n=>!n.finished).map(n=>n.kind+n.lane+String(n.beat)),slots:[...judge.slots.entries()].map(([k,v])=>k+"->L"+v.lane)});
    judge.update(cb);
    updateLaneEvents(now);
    updateCovers(now);
    updateBlocks(now);

    renderer.frame(cb);
    hud.score.textContent = Math.floor(score.final).toLocaleString('en-US');
    hud.combo.textContent = score.combo > 1 ? score.combo + ' combo' : '';

    // the run ends when the music is over; misses never end it early
    if (player.started && now >= player.durationMs + AUDIO_HANG_MS) endRun();
  }

  // 当前 beat 所处的 bpm 区间 -> 每拍毫秒（支持谱面中途变速）
  function msPerBeatFor(beat) {
    const c = chart.bpmChanges;
    let bpm = c[c.length - 1].bpm;
    for (let i = 0; i < c.length; i++) if (c[i].beat <= beat) bpm = c[i].bpm;
    return 60000 / bpm;
  }

  function endRun() {
    if (finished) return;
    finished = true;
    cancelAnimationFrame(raf);
    input.enable(false);
    for (const n of notes) if (!n.finished && n.kind !== 'block') { n.finished = true; score.add('miss'); }
    player.stop();
    document.getElementById('result-body').innerHTML = `
      <div>score ${Math.floor(score.final).toLocaleString('en-US')}</div>
      <div>perfect ${score.perfect} / good ${score.good} / miss ${score.miss}</div>
      <div>max combo ${score.maxcombo} / ${score.total}</div>
      ${metaDiff ? `<div>diff ${escapeHtml(metaDiff)}</div>` : ''}`;
    show('result');
  }

  // 切到后台时浏览器会削弱/暂停 rAF 与音频，回来后音画位置会跳。这里把所有
  // 还按着的手指当抬起处理，宁可多判一次也不要留下"永远握着"的 hold。
  const onHide = () => {
    if (document.hidden) { input.flushCancel(); judge.reset(); }
  };
  document.addEventListener('visibilitychange', onHide);

  function dispose() {
    finished = true;
    document.removeEventListener('visibilitychange', onHide);
    covers.clear();
    input.destroy();
    judge.reset();
    cancelAnimationFrame(raf);
    player.stop();
    renderer.destroy();
  }

  return { start() { input.enable(true); raf = requestAnimationFrame(frame); }, dispose };
}
