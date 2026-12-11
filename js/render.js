// SVG rendering + whole-lane touch/pointer input.
// Tapping anywhere on a lane triggers its judging; the hit area is the full lane.

const JUDGE_LINE_BOTTOM_VH = 5;   // judge line sits 5vh above the bottom edge
const NOTE_SPEED = 0.42; // fraction of stage height travelled per second

export class Renderer {
  constructor(stageEl) {
    this.stage = stageEl;
    this.svg = null;
    this.laneEls = [];
    this.laneCount = 0;
    this.judgeY = 0;
    this.height = 0;
    this.onLanePress = null;
    this.onLaneRelease = null;
    this._active = new Map();
    this._bindInput();
  }

  build(laneCount) {
    this.laneCount = laneCount;
    this.stage.innerHTML = '';
    this.laneEls = [];

    this.svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    this.svg.setAttribute('width', '100%');
    this.svg.setAttribute('height', '100%');
    this.svg.style.position = 'absolute';
    this.svg.style.inset = '0';
    this.stage.appendChild(this.svg);

    const w = 100 / laneCount;
    for (let i = 0; i < laneCount; i++) {
      const lane = document.createElement('div');
      lane.className = 'lane';
      lane.style.flex = '1 1 0';
      lane.dataset.lane = String(i + 1);
      this.stage.appendChild(lane);
      this.laneEls.push(lane);

      const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
      g.dataset.lane = String(i + 1);
      this.svg.appendChild(g);
    }
    this._measure();
  }

  _measure() {
    const r = this.stage.getBoundingClientRect();
    this.height = r.height;
    this.judgeY = r.height - (innerHeight * JUDGE_LINE_BOTTOM_VH) / 100;
    let html = '';
    for (let i = 0; i < this.laneCount; i++) {
      const x = (100 / this.laneCount) * (i + 0.5);
      html += `<line class="judge-line" x1="${x}%" y1="${this.judgeY}" x2="${x}%" y2="${this.judgeY}"/>`;
    }
    let svg = '';
    for (let i = 0; i < this.laneCount; i++) {
      const x = (100 / this.laneCount) * i;
      svg += `<line x1="${x}%" y1="0" x2="${x}%" y2="100%" stroke="#888" stroke-width="1"/>`;
    }
    const xLast = 100;
    svg += `<line x1="${xLast}%" y1="0" x2="${xLast}%" y2="100%" stroke="#888" stroke-width="1"/>`;
    this.svg.innerHTML = svg;
    let host = this.stage.querySelector('.judge-layer');
    if (!host) {
      host = document.createElement('div');
      host.className = 'judge-layer';
      host.style.cssText = 'position:absolute;inset:0;pointer-events:none;z-index:5';
      this.stage.appendChild(host);
    }
    host.innerHTML = html;
  }

  addLanes(ids, mode) {
    // rebuild with the new lane count, keeping existing notes in place
    const next = mode === 'left' ? [...ids, ...Array.from({ length: this.laneCount }, (_, i) => i + 1)] : [...Array.from({ length: this.laneCount }, (_, i) => i + 1), ...ids];
    this.build(next.length);
    return next;
  }

  _laneFromTarget(t) {
    const laneEl = t.closest ? t.closest('.lane') : null;
    if (laneEl && this.stage.contains(laneEl)) return Number(laneEl.dataset.lane);
    const rect = this.stage.getBoundingClientRect();
    const idx = Math.floor(((t.clientX - rect.left) / rect.width) * this.laneCount);
    return idx >= 0 && idx < this.laneCount ? idx + 1 : 0;
  }

  _bindInput() {
    const down = (e) => {
      if (!this.onLanePress) return;
      for (const t of e.changedTouches || [e]) {
        const lane = this._laneFromTarget(t);
        if (!lane) continue;
        const id = t.identifier !== undefined ? t.identifier : 'mouse';
        if (this._active.has(id)) continue;
        this._active.set(id, lane);
        this.onLanePress(lane, t.clientY);
      }
    };
    const up = (e) => {
      if (!this.onLaneRelease) return;
      for (const t of e.changedTouches || [e]) {
        const id = t.identifier !== undefined ? t.identifier : 'mouse';
        const lane = this._active.get(id);
        if (!lane) continue;
        this._active.delete(id);
        this.onLaneRelease(lane, t.clientY);
      }
    };

    this.stage.addEventListener('touchstart', (e) => { e.preventDefault(); down(e); }, { passive: false });
    this.stage.addEventListener('touchmove', (e) => e.preventDefault(), { passive: false });
    this.stage.addEventListener('touchend', up);
    this.stage.addEventListener('touchcancel', up);
    this.stage.addEventListener('mousedown', down);
    window.addEventListener('mouseup', up);
  }

  // note: { kind, lane, time, endTime?, state }  progress = (time - now)/window
  draw(note, now, lookaheadMs) {
    const g = this.svg && this.svg.querySelector(`g[data-lane="${note.lane}"]`);
    if (!g) return;
    const yOf = (t) => this.judgeY - ((t - now) / lookaheadMs) * this.judgeY;
    void NOTE_SPEED;
    const headY = yOf(note.time);
    if (note.kind === 'tap') {
      this._rect(g, note, headY, 14);
    } else {
      const tailY = yOf(note.endTime);
      this._rect(g, note, tailY, Math.max(2, headY - tailY));
    }
  }

  _rect(g, note, y, h) {
    const cls = note.kind === 'block' ? 'note block' : note.kind === 'hold' ? 'note hold' : 'note tap';
    const fill = note.kind === 'block' ? '#ffd400' : '#fff';
    const key = note.id;
    let el = g.querySelector(`[data-id="${key}"]`);
    if (!el) {
      el = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
      el.setAttribute('class', cls);
      el.setAttribute('data-id', key);
      el.setAttribute('x', '6%');
      el.setAttribute('width', '88%');
      el.setAttribute('rx', '3');
      g.appendChild(el);
    }
    el.setAttribute('y', y - h / 2);
    el.setAttribute('height', Math.max(2, h));
    el.setAttribute('fill', fill);
  }

  remove(note) {
    const g = this.svg && this.svg.querySelector(`g[data-lane="${note.lane}"]`);
    const el = g && g.querySelector(`[data-id="${note.id}"]`);
    if (el) el.remove();
  }

  clearNotes() {
    if (!this.svg) return;
    this.svg.querySelectorAll('.note').forEach((n) => n.remove());
  }
}
