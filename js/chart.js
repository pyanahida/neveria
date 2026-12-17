// Chart parsing: offset / bpm / exbpm / tap / hold / block / addr / addl
//                cover / movec / turnc / delc

const RE = {
  offset: /^offset\(\s*(-?\d+(?:\.\d+)?)\s*\)$/,
  bpm: /^bpm\(\s*(\d+(?:\.\d+)?)\s*\)$/,
  exbpm: /^exbpm\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*\)$/,
  tap: /^tap\(\s*(-?\d+)\s*,\s*(-?\d+(?:\.\d+)?)\s*\)$/,
  hold: /^hold\(\s*(-?\d+)\s*,\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*\)$/,
  block: /^block\(\s*(-?\d+)\s*,\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*\)$/,
  addr: /^addr\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(\d+)\s*\)$/,
  addl: /^addl\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(\d+)\s*\)$/,
  cover: /^cover\(/,
  movec: /^movec\(\s*"((?:[^"\\]|\\.)*)"\s*,\s*(.*?)\s*\)$/,
  turnc: /^turnc\(\s*"((?:[^"\\]|\\.)*)"\s*,\s*(.*?)\s*\)$/,
  delc: /^delc\(/,
};


export function beatToMs(beat, bpmChanges) {
  // bpmChanges: sorted [{ beat, bpm }]; first entry is the initial bpm at beat 0
  let ms = 0;
  let prevBeat = 0;
  let bpm = bpmChanges[0] ? bpmChanges[0].bpm : 120;
  for (const c of bpmChanges) {
    if (c.beat >= beat) break;
    ms += (c.beat - prevBeat) * (60000 / bpm);
    prevBeat = c.beat;
    bpm = c.bpm;
  }
  ms += (beat - prevBeat) * (60000 / bpm);
  return ms;
}

// ms (song time) -> beat, honouring mid-song exbpm changes
export function beatAtMs(ms, bpmChanges) {
  const c = bpmChanges;
  let beat = 0, t = 0;
  for (let i = 0; i < c.length - 1; i++) {
    const nextT = t + (c[i].beat - beat) * (60000 / c[i].bpm);
    if (nextT >= ms) return beat + (ms - t) / (60000 / c[i].bpm);
    t = nextT; beat = c[i].beat;
  }
  return beat + (ms - t) / (60000 / c[c.length - 1].bpm);
}
import { parseName } from './cover.js';

export function parseChart(text) {
  const lines = text.split(/\r?\n/);
  let offset = null;
  let bpmChanges = [];
  const raw = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].replace(/\/\/.*$/, '').trim();
    if (!line) continue;

    let m;
    if ((m = line.match(RE.offset))) {
      if (i !== 0) throw new Error('offset(x) must be the first line of the chart');
      offset = parseFloat(m[1]);
      continue;
    }
    if (i === 0) throw new Error('first line must be offset(x)');
    if ((m = line.match(RE.bpm))) {
      bpmChanges.push({ beat: 0, bpm: parseFloat(m[1]) });
      continue;
    }
    if ((m = line.match(RE.exbpm))) {
      bpmChanges.push({ beat: parseFloat(m[1]), bpm: parseFloat(m[2]) });
      continue;
    }
    if ((m = line.match(RE.tap))) {
      raw.push({ type: 'tap', rail: +m[1], beat: parseFloat(m[2]) });
      continue;
    }
    if ((m = line.match(RE.hold))) {
      raw.push({ type: 'hold', rail: +m[1], start: parseFloat(m[2]), end: parseFloat(m[3]) });
      continue;
    }
    if ((m = line.match(RE.block))) {
      raw.push({ type: 'block', rail: +m[1], start: parseFloat(m[2]), end: parseFloat(m[3]) });
      continue;
    }
    if ((m = line.match(RE.addr))) {
      raw.push({ type: 'addr', beat: parseFloat(m[1]), num: +m[2] });
      continue;
    }
    if ((m = line.match(RE.addl))) {
      raw.push({ type: 'addl', beat: parseFloat(m[1]), num: +m[2] });
      continue;
    }
    if ((m = line.match(RE.cover))) {
      // cover(beat, "name"... , x, y, width, height, turn=0)
      // beat 可以是小数，但绝不能让名字里的逗号/数字被当成 beat（名字可能写在前面）
      const head = /^cover\(\s*(-?\d+(?:\.\d+)?)\s*,\s*"/.exec(line);
      if (!head) throw new Error('cannot parse line ' + (i + 1) + ': ' + line);
      const beat = parseFloat(head[1]);
      const { name, next } = parseName(line, head[0].length);
      const rest = line.slice(next).trim().replace(/^,\s*/, '');
      // 只允许"逗号分隔"的数字：名字里即使残留数字也不会被误吞
      const nums = rest.split(/\s*,\s*/).map((v) => parseFloat(v));
      if (nums.length < 4 || nums.length > 5 || nums.some((v) => !Number.isFinite(v))) nums.length = 0;
      if (!nums.length) throw new Error('cannot parse line ' + (i + 1) + ': ' + line);
      raw.push({ type: 'cover', beat, name, x: nums[0], y: nums[1],
        width: nums[2], height: nums[3], turn: nums[4] !== undefined ? nums[4] : 0 });
      continue;
    }
    if ((m = line.match(RE.movec))) {
      const nums = m[2].split(/\s*,\s*/).map((v) => parseFloat(v));
      if (nums.length !== 4 || nums.some((v) => !Number.isFinite(v))) throw new Error('cannot parse line ' + (i + 1) + ': ' + line);
      raw.push({ type: 'movec', name: m[1], start: nums[0], end: nums[1], dx: nums[2], dy: nums[3] });
      continue;
    }
    if ((m = line.match(RE.turnc))) {
      const parts = m[2].split(/\s*,\s*/);
      if (parts.length !== 5) throw new Error('cannot parse line ' + (i + 1) + ': ' + line);
      const start = parseFloat(parts[0]), end = parseFloat(parts[1]), deg = parseFloat(parts[2]);
      const dir = parseInt(parts[3], 10), place = parts[4];
      if (![start, end, deg].every(Number.isFinite) || (dir !== 1 && dir !== 0) || !/^[lcr][lcr]$/i.test(place))
        throw new Error('cannot parse line ' + (i + 1) + ': ' + line);
      // 方向必须存在 dir 字段：若也叫 type，会覆盖事件类型 'turnc'，这条指令
      // 就会掉进音符分支，报 "lane id not an integer: undefined"
      raw.push({ type: 'turnc', name: m[1], start, end, deg, dir, place: place.toLowerCase() });
      continue;
    }
    if ((m = line.match(RE.delc))) {
      // 表头写作 delc(name, beat)，但表格又只给了 name；两种写法都收
      const cm = /^delc\(\s*"((?:[^"\\]|\\.)*)"\s*(?:,\s*(-?\d+(?:\.\d+)?)\s*)?\)$/.exec(line);
      if (!cm) throw new Error('cannot parse line ' + (i + 1) + ': ' + line);
      const { name } = parseName(line, line.indexOf('"') + 1);
      raw.push({ type: 'delc', name, beat: cm[2] !== undefined ? parseFloat(cm[2]) : null });
      continue;
    }
    if (/^(tap|hold|block|addr|addl|exbpm|cover|movec|turnc|delc)\(/.test(line)) {
      throw new Error('cannot parse line ' + (i + 1) + ': ' + line + ' (rail ids start at 0?)');
    }
    throw new Error('cannot parse line ' + (i + 1) + ': ' + line);
  }

  if (offset === null) throw new Error('missing offset(x) on the first line');
  offset = parseFloat(String(offset));
  if (!Number.isFinite(offset)) throw new Error('bad offset(x)');
  if (!bpmChanges.length) throw new Error('missing bpm(x)');
  bpmChanges.sort((a, b) => a.beat - b.beat);

  const notes = [];
  // README (local): four tracks exist by default from beat 0, numbered 1..4.
  // addr/addl at beat<=0 extend that set; numbering continues automatically.
  const laneEvents = [];
  const coverOps = [];

  // default four lanes, ids 1,2,3,4 in display order
  const DEFAULT_LANES = 4;
  const initial = [];
  for (let k = 1; k <= DEFAULT_LANES; k++) initial.push(k);
  let nextId = DEFAULT_LANES + 1;   // next id handed out by addr
  let minId = 1;                    // smallest id so far, addl counts down from here
  let laneCount = initial.length;

  // addr/addl 在歌曲中途才把轨道加出来，但音符在解析时就要放到那些轨道上。
  // 先把"整首歌最终会出现的编号范围"算出来，否则中途 addr 产生的 rail 会在
  // 解析阶段被误判越界，整首谱面加载失败（屏幕当然也就不会扩展）。
  let allowMin = minId;
  let allowMax = nextId - 1;
  const ensureLane = (id) => {
    if (!Number.isInteger(id)) throw new Error('lane id not an integer: ' + id);
    if (id < allowMin || id > allowMax) throw new Error('lane id out of range: ' + id);
  };

  // addr/addl landing at beat<=0 just widen the opening layout
  for (const r of raw) {
    if ((r.type === 'addr' || r.type === 'addl') && r.beat <= 0 && !r.consumed) {
      r.consumed = true;
      if (r.type === 'addr') {
        const added = [];
        for (let k = 0; k < r.num; k++) { added.push(nextId); nextId++; }
        r.addedIds = added;
        laneCount += r.num;
      } else {
        const added = [];
        for (let k = 0; k < r.num; k++) { minId--; added.push(minId); }
        r.addedIds = added;
        laneCount += r.num;
      }
    }
  }
  // opening layout, left -> right, ids ascending
  for (const r of raw) {
    if (r.consumed && r.addedIds) {
      if (r.type === 'addl') initial.unshift(...r.addedIds);
      else initial.push(...r.addedIds);
    }
  }
  initial.sort((a, b) => a - b);

  // 统计剩余 addr/addl 会开出的编号范围（不改 nextId/minId，事件仍按拍递增）
  let futureNextId = nextId;
  let futureMinId = minId;
  for (const r of raw) {
    if (r.consumed) continue;
    if (r.type === 'addr') futureNextId += r.num;
    else if (r.type === 'addl') futureMinId -= r.num;
  }
  allowMin = futureMinId;
  allowMax = futureNextId - 1;

  for (const r of raw) {
    if (r.consumed) continue;
    if (r.type === 'cover' && r.beat <= 0) {
      // 创建时刻在开头：与初始轨道一起在开局就摆好
      coverOps.push({ kind: 'create', atMs: beatToMs(r.beat, bpmChanges), c: r, pre: true });
      continue;
    }
    if (r.type === 'cover') {
      coverOps.push({ kind: 'create', atMs: beatToMs(r.beat, bpmChanges), c: r });
      continue;
    }
    if (r.type === 'movec') {
      coverOps.push({ kind: 'movec', atMs: beatToMs(r.start, bpmChanges), c: r });
      continue;
    }
    if (r.type === 'turnc') {
      coverOps.push({ kind: 'turnc', atMs: beatToMs(r.start, bpmChanges), c: r });
      continue;
    }
    if (r.type === 'delc') {
      // delc(name, beat) 在 README 表格里没有 beat 列；为兼容带 beat 的写法，
      // 允许 delc("n") 与 delc("n", beat) 两种
      const at = r.beat !== null ? beatToMs(r.beat, bpmChanges) : null;
      coverOps.push({ kind: 'delc', atMs: at, name: r.name });
      continue;
    }
    if (r.type === 'addr' || r.type === 'addl') {
      const atMs = beatToMs(r.beat, bpmChanges);
      const added = [];
      if (r.type === 'addr') {
        // append on the right, ids keep counting up
        for (let k = 0; k < r.num; k++) { added.push(nextId++); laneCount++; }
      } else {
        // prepend on the left, ids count down (0, -1, -2 ...);
        // listed left -> right so the renderer keeps screen order
        for (let k = 0; k < r.num; k++) { minId--; laneCount++; }
        for (let k = 0; k < r.num; k++) added.push(minId + r.num - 1 - k);
      }
      r.addedIds = added;
      laneEvents.push({ atMs, mode: r.type === 'addr' ? 'right' : 'left', ids: added });
      continue;
    }
    if (r.type === 'cover' || r.type === 'movec' || r.type === 'turnc' || r.type === 'delc') continue;
    if (r.type === 'tap') {
      ensureLane(r.rail);
      notes.push({ kind: 'tap', lane: r.rail, beat: r.beat, time: beatToMs(r.beat, bpmChanges) });
      continue;
    }
    const head = r.start;
    const tail = r.end;
    ensureLane(r.rail);
    notes.push({
      kind: r.type,
      lane: r.rail,
      beat: head,
      endBeat: tail,
      time: beatToMs(head, bpmChanges),
      endTime: beatToMs(tail, bpmChanges),
    });
  }

  // a lane must exist before a note can be placed on it
  const available = new Set(initial);
  for (const r of raw) for (const id of r.addedIds || []) available.add(id);
  for (const n of notes) {
    if (!available.has(n.lane)) throw new Error('note on lane ' + n.lane + ' before that lane is added');
  }
  notes.sort((a, b) => a.time - b.time);
  laneEvents.sort((a, b) => a.atMs - b.atMs);

  return {
    offset,
    notes,
    laneEvents,
    coverOps,
    initialLanes: initial,
    bpmChanges,
    // blocks are objects too: one block counts as a single object
    totalObjects: notes.length,
  };
}
