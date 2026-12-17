// ============================================================================
// 输入层（底层换实现）：一根手指一条独立事件链
// ----------------------------------------------------------------------------
// 旧实现的问题：
//   * touchstart/move 挂 svg 又挂 document，再用 timeStamp 去重 —— 同一帧两根
//     手指共用 timeStamp，第二根被当重复事件丢掉；
//   * 浏览器在 tap 约 300ms 后补发的 mouse/pointer 兼容事件会再次 press/release
//     同一条轨，把手指正握着的 hold 顶掉；
//   * 长按触发文本选中 / iOS 放大镜菜单，指针被抢走 -> hold 断连。
//
// 新实现：
//   1. 只信 touch 事件，按 touch.identifier 区分手指；每根手指的 start/move/end
//      都挂在同一条链上，绝不存在"第二根手指被去重丢掉"的路径。
//   2. 补发的鼠标事件（mouseEvent 标志 / 无对应手指）一律丢弃，不进判定。
//   3. 有手指按下期间拦截 contextmenu/selectstart/dragstart/gesturestart 并
//      清空选区；没有手指时不拦，页面其它地方的长按菜单照常可用。
//   4. 只做"触点 -> 轨道号"的几何换算（用 svg 自身盒子，不信任子 rect），
//      判定一律交给 HoldJudge，输入层不碰任何音符状态。
// ============================================================================

const VB_W = 100;
const VB_H = 100;

export class LaneInput {
  /**
   * @param {HTMLElement} root  #stage（position:relative，铺满屏幕）
   * @param {SVGSVGElement} svg 铺满 root 的 playfield svg（viewBox 0 0 100 100, preserveAspectRatio=none）
   * @param {(fingerId:string, lane:number, type:'down'|'up'|'cancel')=>void} emit
   */
  constructor(root, svg, emit) {
    this.root = root;
    this.svg = svg;
    this.emit = emit;
    this.lanes = [];            // [{id, x, w}] 逻辑轨 -> 区间，由 setLanes 更新
    this.touches = new Set();   // 当前按着的手指标识
    this.enabled = false;

    this._onStart = (e) => this._start(e);
    this._onMove = (e) => this._move(e);
    this._onEnd = (e) => this._end(e);
    this._onCancel = (e) => this._end(e, true);

    // 每根手指一条链：pointerdown 起，同一 pointerId 的 move/up 全在 window 上收。
    // 手指滑出 svg、滑到 HUD 上都能正常抬起。
    svg.addEventListener('touchstart', this._onStart, { passive: false, capture: true });
    window.addEventListener('touchmove', this._onMove, { passive: false, capture: true });
    window.addEventListener('touchend', this._onEnd, { passive: false, capture: true });
    window.addEventListener('touchcancel', this._onCancel, { passive: false, capture: true });

    // 长按 -> 选中文本 / iOS 放大镜菜单 / 拖拽，都会把触点抢走导致 hold 断连
    this._block = (e) => {
      if (!this.touches.size) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.type === 'selectstart' && e.target && e.target.blur) e.target.blur();
      return false;
    };
    for (const t of ['contextmenu', 'selectstart', 'dragstart', 'gesturestart',
      'gesturechange', 'gestureend', 'dblclick', 'auxclick']) {
      svg.addEventListener(t, this._block, { passive: false, capture: true });
      document.addEventListener(t, this._block, { passive: false, capture: true });
    }
    this._clearSel = () => {
      if (!this.touches.size) return;
      const s = document.getSelection();
      if (s && s.type !== 'None') s.removeAllRanges();
    };
    document.addEventListener('selectionchange', this._clearSel);

    svg.style.setProperty('touch-action', 'none');
    svg.style.setProperty('user-select', 'none');
    svg.style.setProperty('-webkit-user-select', 'none');
    svg.style.setProperty('-webkit-touch-callout', 'none');
    svg.style.setProperty('-webkit-user-drag', 'none');
    document.documentElement.style.setProperty('-webkit-user-select', 'none');
    document.documentElement.style.setProperty('-webkit-touch-callout', 'none');
  }

  // 逻辑轨区间（viewBox 单位）。Renderer 布局后调用。
  setLanes(list) {
    this.lanes = list.map((l) => ({ id: l.id, x: l.x, w: l.w }));
  }

  enable(v) { this.enabled = v; if (!v) this.touches.clear(); }

  // client 坐标 -> 逻辑轨号（null = 不在任何轨上）。
  // 不能用 0 当哨兵：addl 推出的新轨编号正是 0（再往左是 -1），0 是合法轨号。
  // 只用 svg 自己的盒子换算，不用子元素的 getBoundingClientRect：在
  // preserveAspectRatio=none 的 svg 里，Chrome/Safari 给每个子元素报的都是
  // 整个 svg 的盒子，会让所有触点都落到第 1 轨。
  laneAt(px, py) {
    const box = this.svg.getBoundingClientRect();
    const bw = box.width || 1;
    const bh = box.height || 1;
    // 舞台本身可能不是满屏（例如浏览器顶部工具条把可视高度压掉一截），
    // 而 svg 是 100%x100% 铺满舞台的，所以必须按 svg 自身盒子换算。
    const x = ((px - box.left) / bw) * VB_W;
    const y = ((py - box.top) / bh) * VB_H;
    if (x < 0 || x > VB_W || y < 0 || y > VB_H) return null;
    for (const l of this.lanes) if (x >= l.x && x <= l.x + l.w) return l.id;
    return null;
  }

  _start(e) {
    if (!this.enabled) return;
    e.preventDefault();
    e.stopPropagation();
    for (const t of e.changedTouches) {
      const id = 'f' + t.identifier;
      if (this.touches.has(id)) continue;          // 同一根手指重复上报：忽略
      const lane = this.laneAt(t.clientX, t.clientY);
      if (lane === null) continue;                 // 点在设计区外：不产生任何判定
      this.touches.add(id);
      this.emit(id, lane, 'down');
    }
  }

  _move(e) {
    if (!this.touches.size) return;
    e.preventDefault();
    e.stopPropagation();
    // 手指在轨间滑动不改变归属：hold 仍属于按下时的那条轨（README：点轨道任意
    // 位置即可判定，松手按原轨结算）。这里只负责阻止页面滚动/缩放。
  }

  _end(e, cancel) {
    if (!this.touches.size) return;
    e.preventDefault();
    e.stopPropagation();
    for (const t of e.changedTouches) {
      const id = 'f' + t.identifier;
      if (!this.touches.has(id)) continue;
      this.touches.delete(id);
      this.emit(id, null, cancel ? 'cancel' : 'up'); // lane 由判定侧按手指查表，这里不给
    }
  }

  // 切歌 / 页面隐藏：把所有还在按的手指当作抬起，避免状态残留
  flushCancel() {
    for (const id of [...this.touches]) {
      this.touches.delete(id);
      this.emit(id, null, 'cancel');
    }
  }

  destroy() {
    svg_remove(window, 'touchmove', this._onMove, true);
    svg_remove(window, 'touchend', this._onEnd, true);
    svg_remove(window, 'touchcancel', this._onCancel, true);
    this.touches.clear();
  }
}

function svg_remove(target, type, fn, capture) {
  target.removeEventListener(type, fn, { capture });
}
