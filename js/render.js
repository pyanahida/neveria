'use strict';
// Coordinate system: the stage is ONE svg with viewBox="0 0 100 100" and
// preserveAspectRatio="none". Its pixel size always equals the #stage box,
// so the box is measured (ResizeObserver) and 1 user unit = 1% of the stage.
// y=0 is the top of the stage, y=100 the bottom; the judge line is JUDGE_LINE_Y.
// NOTE BEATS are the distance from the judge line to the TOP of the stage, so
// notes always spawn at the top edge, whatever the viewport aspect ratio is.
const VB_W = 100;
const VB_H = 100;
const JUDGE_LINE_Y = 88;           // judge line: 12% above the stage bottom
const LOOKAHEAD_BEATS = 4;         // beats visible between top and judge line
const NOTE_H = 1.6;                // tap height in user units
const COLORS = { rail: '#ffffff', tap: '#ffffff', hold: '#ffffff', block: '#ffd400', judge: '#ffffff' };
const SVG_NS = 'http://www.w3.org/2000/svg';

function makeSVG() {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${VB_W} ${VB_H}`);
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.classList.add('playfield');
  return svg;
}
function el(tag, attrs) {
  const n = document.createElementNS(SVG_NS, tag);
  for (const k in attrs) n.setAttribute(k, attrs[k]);
  return n;
}

class Renderer {
  constructor(root) {
    this.root = root;
    this.root.innerHTML = '';
    this.svg = makeSVG();
    this.root.appendChild(this.svg);
    this.railsG = el('g', {});
    this.notesG = el('g', {});
    this.fxG = el('g', {});
    this.svg.appendChild(this.railsG);
    this.svg.appendChild(this.notesG);
    this.svg.appendChild(this.fxG);
    this.judgeLine = el('line', {
      x1: 0, y1: JUDGE_LINE_Y, x2: VB_W, y2: JUDGE_LINE_Y,
      stroke: COLORS.judge, 'stroke-width': 0.4, 'stroke-dasharray': '1.2 0.8',
      'shape-rendering': 'crispEdges',
    });
    this.svg.appendChild(this.judgeLine);
    this.songText = el('text', { x: 2, y: 97, fill: '#ffffff', 'font-size': 2.2 });
    this.diffText = el('text', { x: 98, y: 97, fill: '#ffffff', 'font-size': 2.2, 'text-anchor': 'end' });
    this.svg.appendChild(this.songText);
    this.svg.appendChild(this.diffText);

    this.laneOrder = [];           // screen index -> logical lane id
    this.rects = new Map();        // logical lane id -> {x,w} in viewBox units
    this.notes = [];
    this.noteEls = [];
    this.laneEls = [];
    this.active = new Set();       // lanes currently touched (pointer id)
    this.onLanePress = null;
    this.onLaneRelease = null;

    this.svg.addEventListener('pointerdown', (e) => this._down(e));
    this.svg.addEventListener('pointerup', (e) => this._up(e));
    this.svg.addEventListener('pointercancel', (e) => this._up(e));
    this.svg.addEventListener('contextmenu', (e) => e.preventDefault());
    // keep the CSS pixel size in sync even when the browser has no layout yet
    this._ro = new ResizeObserver(() => this._syncSize());
    this._ro.observe(this.root);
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
  // ids: logical lane ids that are visible from now on; mode 'right' appends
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
    this.railsG.innerHTML = '';
    this.laneEls = [];
    this.rects.clear();
    const total = this.laneOrder.length;
    if (!total) return;
    const gapU = 0.8;
    const wU = (VB_W - gapU * (total - 1)) / total;
    this.laneOrder.forEach((id, i) => {
      const x = i * (wU + gapU);
      this.railsG.appendChild(el('rect', {
        x, y: 0, width: wU, height: VB_H,
        fill: 'transparent', stroke: COLORS.rail, 'stroke-width': 0.2, opacity: 0.45,
        'shape-rendering': 'crispEdges',
      }));
      this.rects.set(id, { x, w: wU, center: x + wU / 2 });
      // invisible, full-height hit area: a tap anywhere on the lane counts
      this.laneEls.push(el('rect', { x, y: 0, width: wU, height: VB_H, fill: 'transparent' }));
    });
  }

  _laneAt(px, py) {
    const r = this.svg.getBoundingClientRect();
    if (!r.width || !r.height) return 0;
    const x = ((px - r.left) / r.width) * VB_W;
    const y = ((py - r.top) / r.height) * VB_H;
    if (x < 0 || x > VB_W || y < 0 || y > VB_H) return 0;
    for (let i = 0; i < this.laneOrder.length; i++) {
      const rect = this.rects.get(this.laneOrder[i]);
      if (x >= rect.x && x <= rect.x + rect.w) return this.laneOrder[i];
    }
    return 0;
  }

  _down(e) {
    if (window.__neveria) window.__neveria.log.push(['down',e.pointerId,Math.round(e.clientX),Math.round(e.clientY),this._laneAt(e.clientX,e.clientY)]);
    e.preventDefault();
    if (this.active.has(e.pointerId)) return;
    const id = this._laneAt(e.clientX, e.clientY);
    if (!id) return;
    this.active.add(e.pointerId);
    try { this.svg.setPointerCapture(e.pointerId); } catch (_) {}
    this._flash(id, true);
    if (this.onLanePress) this.onLanePress(id);
  }

  _up(e) {
    if (!this.active.has(e.pointerId)) return;
    this.active.delete(e.pointerId);
    if (this._held) this._flash(this._held, false);
    if (this.onLaneRelease) this.onLaneRelease(this._upLane !== undefined ? this._upLane : undefined);
  }

  _flash(id, on) {
    const rect = this.rects.get(id);
    if (!rect) return;
    let hl = this._hl;
    if (!hl) {
      hl = el('rect', { y: 0, height: VB_H, fill: '#ffffff', opacity: 0, 'pointer-events': 'none' });
      this.fxG.appendChild(hl);
      this._hl = hl;
    }
    if (on) {
      hl.setAttribute('x', rect.x);
      hl.setAttribute('width', rect.w);
      hl.setAttribute('opacity', 0.12);
      this._held = id;
    } else {
      hl.setAttribute('opacity', 0);
      this._held = null;
    }
  }

  // ---- notes -------------------------------------------------------------
  build(notes, laneIds) {
    this.notes = notes;
    this.laneOrder = laneIds.slice();
    this._layoutLanes();
    this._layoutNotes();
  }

  _layoutNotes() {
    this.notesG.innerHTML = '';
    this.noteEls = this.notes.map((n) => {
      const g = el('g', { opacity: 0, 'pointer-events': 'none' });
      const rect = this.rects.get(n.lane);
      if (!rect) return g;
      let shape;
      if (n.kind === 'hold') {
        shape = el('rect', { x: rect.x, width: rect.w, fill: COLORS.hold, opacity: 0.85, rx: 0.3 });
      } else if (n.kind === 'block') {
        shape = el('rect', { x: rect.x, width: rect.w, fill: COLORS.block, opacity: 0.6, rx: 0.3 });
      } else {
        shape = el('rect', { x: rect.x, width: rect.w, height: NOTE_H, fill: COLORS.tap, rx: 0.3 });
      }
      g.appendChild(shape);
      this.notesG.appendChild(g);
      return g;
    });
  }

  remove(note) {
    const g = this.noteEls[note.id];
    if (g) g.setAttribute('opacity', 0);
  }

  // beat -> y in viewBox units; cursorBeat is the beat currently on the line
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
      const rect = this.rects.get(n.lane);
      if (!rect) { g.setAttribute('opacity', 0); continue; }
      const shape = g.childNodes[0];
      if (n.kind === 'tap') {
        const y = this.yOf(n.time, cursorBeat);
        if (y < -NOTE_H || y > VB_H) { g.setAttribute('opacity', 0); continue; }
        g.setAttribute('opacity', 1);
        shape.setAttribute('y', y - NOTE_H / 2);
        continue;
      }
      // hold / block: body from head (later) to tail (earlier)
      const yHead = this.yOf(n.endTime, cursorBeat);
      const yTail = this.yOf(n.time, cursorBeat);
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
    this.root.innerHTML = '';
  }
}
export { Renderer, JUDGE_LINE_Y, VB_W, VB_H };
