'use strict';
// Coordinate system: #stage holds ONE svg whose viewBox is "0 0 100 100" with
// preserveAspectRatio="none". Its width/height attributes are kept equal to the
// stage's CSS pixel size, so 1 user unit === 1% of the stage in both axes and the
// lanes never get stretched by the screen aspect ratio (the old bug: the svg was
// left unsized, the stage collapsed to 0 height and the judge line ended up at
// the top of the screen).
// y=0 is the top of the stage, y=100 the bottom; JUDGE_LINE_Y is the judge line.
// Notes are laid out in BEATS: the judge line sits at the current beat, the top
// edge of the stage is LOOKAHEAD_BEATS ahead, so a note always enters from the
// top edge no matter what the viewport looks like.
const VB_W = 100;
const VB_H = 100;
const JUDGE_LINE_Y = 88;           // 12% of the stage height above the bottom
const LOOKAHEAD_BEATS = 4;         // beats visible between the top and the line
const NOTE_H = 1.6;                // tap height in user units
const LANE_GAP = 0.8;              // gap between lanes in user units
const COLORS = { rail: '#ffffff', tap: '#ffffff', hold: '#ffffff', block: '#ffd400' };
const SVG_NS = 'http://www.w3.org/2000/svg';

function el(tag, attrs) {
  const n = document.createElementNS(SVG_NS, tag);
  for (const k in attrs) n.setAttribute(k, attrs[k]);
  return n;
}

class Renderer {
  constructor(root) {
    this.root = root;
    this.svg = el('svg', { viewBox: `0 0 ${VB_W} ${VB_H}`, preserveAspectRatio: 'none', class: 'playfield' });
    this.railsG = el('g', {});
    this.notesG = el('g', {});
    this.fxG = el('g', {});
    this.hitG = el('g', {});          // hit areas on top: a tap anywhere on a lane counts
    this.svg.appendChild(this.railsG);
    this.svg.appendChild(this.notesG);
    this.svg.appendChild(this.fxG);
    this.svg.appendChild(this.hitG);
    this.judgeLine = el('line', {
      x1: 0, y1: JUDGE_LINE_Y, x2: VB_W, y2: JUDGE_LINE_Y,
      stroke: '#ffffff', 'stroke-width': 0.35, 'stroke-dasharray': '1.2 0.8',
      'shape-rendering': 'crispEdges', 'pointer-events': 'none',
    });
    this.svg.appendChild(this.judgeLine);
    this.hl = el('rect', { y: 0, height: VB_H, fill: '#ffffff', opacity: 0, 'pointer-events': 'none' });
    this.fxG.appendChild(this.hl);
    this.songText = el('text', { x: 2, y: 96.5, fill: '#ffffff', 'font-size': 2.2, 'pointer-events': 'none' });
    this.diffText = el('text', { x: 98, y: 96.5, fill: '#ffffff', 'font-size': 2.2, 'text-anchor': 'end', 'pointer-events': 'none' });
    this.svg.appendChild(this.songText);
    this.svg.appendChild(this.diffText);
    root.appendChild(this.svg);

    this.laneOrder = [];               // screen order -> logical lane id
    this.rects = new Map();            // logical lane id -> {x, w, center}
    this.notes = [];
    this.noteEls = [];
    this.hitAreas = [];                // screen order -> {id, el}
    this.pointers = new Map();         // pointerId -> lane id being held
    this.pressLane = 0;                // lane currently flashed
    this.onLanePress = null;
    this.onLaneRelease = null;

    this.svg.addEventListener('pointerdown', (e) => this._down(e));
    this.svg.addEventListener('pointerup', (e) => this._up(e));
    this.svg.addEventListener('pointercancel', (e) => this._up(e));
    this.svg.addEventListener('lostpointercapture', (e) => this._up(e));
    this.svg.addEventListener('contextmenu', (e) => e.preventDefault());
    this._ro = new ResizeObserver(() => this._syncSize());
    this._ro.observe(root);
    this._syncSize();
  }

  _syncSize() {
    const r = this.root.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) {
      this.svg.setAttribute('width', r.width);
      this.svg.setAttribute('height', r.height);
    }
  }

  setMeta(songName, diffName) {
    this.songText.textContent = songName || '';
    this.diffText.textContent = diffName || '';
  }

  // ---- lanes -------------------------------------------------------------
  // ids are logical lane ids that become visible from now on. 'right' appends
  // them on the right edge, 'left' on the left edge (ids keep counting up).
  addLanes(ids, mode) {
    if (mode === 'left') this.laneOrder = [...ids, ...this.laneOrder];
    else this.laneOrder = [...this.laneOrder, ...ids];
    this._layoutLanes();
    this._layoutNotes();
    this._syncSize();
    return this.laneOrder.slice();
  }

  _layoutLanes() {
    this.railsG.textContent = '';
    this.hitG.textContent = '';
    this.hitAreas = [];
    this.rects.clear();
    const total = this.laneOrder.length;
    if (!total) return;
    const wU = (VB_W - LANE_GAP * (total - 1)) / total;
    this.laneOrder.forEach((id, i) => {
      const x = i * (wU + LANE_GAP);
      this.railsG.appendChild(el('rect', {
        x, y: 0, width: wU, height: VB_H,
        fill: 'transparent', stroke: COLORS.rail, 'stroke-width': 0.2, opacity: 0.45,
        'shape-rendering': 'crispEdges', 'pointer-events': 'none',
      }));
      this.rects.set(id, { x, w: wU, center: x + wU / 2 });
      const hit = el('rect', { x, y: 0, width: wU, height: VB_H, fill: 'transparent' });
      this.hitG.appendChild(hit);
      this.hitAreas.push({ id, el: hit });
    });
  }

  // logical lane under a client point (0 = outside every lane)
  _laneAt(px, py) {
    for (const h of this.hitAreas) {
      const b = h.el.getBoundingClientRect();
      if (px >= b.left && px <= b.right && py >= b.top && py <= b.bottom) return h.id;
    }
    return 0;
  }

  _down(e) {
    e.preventDefault();
    if (this.pointers.has(e.pointerId)) return;
    const id = this._laneAt(e.clientX, e.clientY);
    if (!id) return;
    this.pointers.set(e.pointerId, id);
    try { this.svg.setPointerCapture(e.pointerId); } catch (_) {}
    this._flash(id);
    if (this.onLanePress) this.onLanePress(id);
  }

  _up(e) {
    if (!this.pointers.has(e.pointerId)) return;
    const held = this.pointers.get(e.pointerId);
    this.pointers.delete(e.pointerId);
    try { this.svg.releasePointerCapture(e.pointerId); } catch (_) {}
    // the finger may have slid to another lane: that lane is the one released
    const now = this._laneAt(e.clientX, e.clientY);
    if (this.onLaneRelease) this.onLaneRelease(now || held);
    if (this.pressLane === held && !this.pointers.size) this._flash(0);
  }

  _flash(id) {
    this.pressLane = id;
    const rect = this.rects.get(id);
    if (!rect) { this.hl.setAttribute('opacity', 0); return; }
    this.hl.setAttribute('x', rect.x);
    this.hl.setAttribute('width', rect.w);
    this.hl.setAttribute('opacity', id ? 0.12 : 0);
  }

  // ---- notes -------------------------------------------------------------
  build(notes, laneIds) {
    this.notes = notes;
    this.laneOrder = laneIds.slice();
    this._layoutLanes();
    this._layoutNotes();
  }

  _layoutNotes() {
    this.notesG.textContent = '';
    this.noteEls = this.notes.map((n) => {
      const g = el('g', { opacity: 0, 'pointer-events': 'none' });
      const rect = this.rects.get(n.lane);
      if (rect) {
        let shape;
        if (n.kind === 'hold') {
          shape = el('rect', { x: rect.x, width: rect.w, fill: COLORS.hold, opacity: 0.85, rx: 0.3 });
        } else if (n.kind === 'block') {
          shape = el('rect', { x: rect.x, width: rect.w, fill: COLORS.block, opacity: 0.6, rx: 0.3 });
        } else {
          shape = el('rect', { x: rect.x, width: rect.w, height: NOTE_H, fill: COLORS.tap, rx: 0.3 });
        }
        g.appendChild(shape);
      }
      this.notesG.appendChild(g);
      return g;
    });
  }

  remove(note) {
    const g = this.noteEls[note.id];
    if (g) g.setAttribute('opacity', 0);
  }

  // beat -> y in user units; cursorBeat is the beat currently on the line
  yOf(beat, cursorBeat) {
    return JUDGE_LINE_Y - ((beat - cursorBeat) / LOOKAHEAD_BEATS) * JUDGE_LINE_Y;
  }

  frame(cursorBeat) {
    if (!this.noteEls.length) return;
    this._syncSize();
    for (let i = 0; i < this.notes.length; i++) {
      const n = this.notes[i];
      const g = this.noteEls[i];
      if (!g || !g.childNodes.length) continue;
      if (n.state === 'done' || n.state === 'miss') { g.setAttribute('opacity', 0); continue; }
      const shape = g.childNodes[0];
      if (n.kind === 'tap') {
        const y = this.yOf(n.beat, cursorBeat);
        if (y < -NOTE_H || y > VB_H) { g.setAttribute('opacity', 0); continue; }
        g.setAttribute('opacity', 1);
        shape.setAttribute('y', y - NOTE_H / 2);
        continue;
      }
      // hold / block: body runs from the head (later beat) to the tail
      const yHead = this.yOf(n.endBeat, cursorBeat);
      const yTail = this.yOf(n.beat, cursorBeat);
      const top = Math.min(yHead, yTail);
      const bottom = Math.max(yHead, yTail);
      if (bottom < -2 || top > VB_H + 2) { g.setAttribute('opacity', 0); continue; }
      g.setAttribute('opacity', 1);
      shape.setAttribute('y', top);
      shape.setAttribute('height', Math.max(bottom - top, NOTE_H));
      if (n.kind === 'hold' && n.state === 'holding') shape.setAttribute('opacity', 0.4);
    }
  }

  destroy() {
    if (this._ro) this._ro.disconnect();
    if (this.svg.parentNode) this.svg.parentNode.removeChild(this.svg);
  }
}
export { Renderer, JUDGE_LINE_Y, VB_W, VB_H };
