// Chart parsing: offset / bpm / exbpm / tap / hold / block / addr / addl

const RE = {
  offset: /^offset\(\s*(-?\d+(?:\.\d+)?)\s*\)$/,
  bpm: /^bpm\(\s*(\d+(?:\.\d+)?)\s*\)$/,
  exbpm: /^exbpm\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*\)$/,
  tap: /^tap\(\s*(\d+)\s*,\s*(-?\d+(?:\.\d+)?)\s*\)$/,
  hold: /^hold\(\s*(\d+)\s*,\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*\)$/,
  block: /^block\(\s*(\d+)\s*,\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*\)$/,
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

export function ms2beat(ms, bpm0){ return (ms/60000)*(bpm0||120); }
function parseChart(text) {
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
    throw new Error('cannot parse line ' + (i + 1) + ': ' + line);
  }

  if (offset === null) throw new Error('missing offset(x) on the first line');
  if (!bpmChanges.length) throw new Error('missing bpm(x)');
  bpmChanges.sort((a, b) => a.beat - b.beat);

  const notes = [];
  let laneCount = 4;
  let nextId = 5;
  const laneEvents = [];

  const ensureLane = (id) => {
    if (id < 1 || id > laneCount) throw new Error('lane id out of range: ' + id);
  };

  for (const r of raw) {
    if (r.type === 'addr' || r.type === 'addl') {
      const atMs = beatToMs(r.beat, bpmChanges);
      const added = [];
      for (let k = 0; k < r.num; k++) {
        added.push(nextId++);
        laneCount++;
      }
      laneEvents.push({ atMs, mode: r.type === 'addr' ? 'right' : 'left', ids: added });
      continue;
    }
    if (r.type === 'tap') {
      ensureLane(r.rail);
      notes.push({ kind: 'tap', lane: r.rail, time: beatToMs(r.beat, bpmChanges) });
      continue;
    }
    const head = r.type === 'hold' ? r.start : r.start;
    const tail = r.end;
    ensureLane(r.rail);
    notes.push({
      kind: r.type,
      lane: r.rail,
      time: beatToMs(head, bpmChanges),
      endTime: beatToMs(tail, bpmChanges),
    });
  }

  notes.sort((a, b) => a.time - b.time);
  laneEvents.sort((a, b) => a.atMs - b.atMs);

  return {
    offset,
    notes,
    laneEvents,
    initialLanes: 4,
    totalObjects: notes.filter((n) => n.kind === 'tap' || n.kind === 'hold').length,
  };
}
