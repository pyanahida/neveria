// Chart parsing: offset / bpm / exbpm / tap / hold / block / addr / addl

const RE = {
  offset: /^offset\(\s*(-?\d+(?:\.\d+)?)\s*\)$/,
  bpm: /^bpm\(\s*(\d+(?:\.\d+)?)\s*\)$/,
  exbpm: /^exbpm\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*\)$/,
  tap: /^tap\(\s*(-?\d+)\s*,\s*(-?\d+(?:\.\d+)?)\s*\)$/,
  hold: /^hold\(\s*(-?\d+)\s*,\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*\)$/,
  block: /^block\(\s*(-?\d+)\s*,\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*\)$/,
  addr: /^addr\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(\d+)\s*\)$/,
  addl: /^addl\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(\d+)\s*\)$/,
};

function beatToMs(beat, bpmChanges) {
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
    if (/^(tap|hold|block|addr|addl|exbpm)\(/.test(line)) {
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

  // default four lanes, ids 1,2,3,4 in display order
  const DEFAULT_LANES = 4;
  const initial = [];
  for (let k = 1; k <= DEFAULT_LANES; k++) initial.push(k);
  let nextId = DEFAULT_LANES + 1;   // next id handed out by addr
  let minId = 1;                    // smallest id so far, addl counts down from here
  let laneCount = initial.length;

  const ensureLane = (id) => {
    if (!Number.isInteger(id)) throw new Error('lane id not an integer: ' + id);
    if (id < minId || id > nextId - 1) throw new Error('lane id out of range: ' + id);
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

  for (const r of raw) {
    if (r.consumed) continue;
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
    initialLanes: initial,
    bpmChanges,
    // blocks are objects too: one block counts as a single object
    totalObjects: notes.length,
  };
}
