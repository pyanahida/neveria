// ============================================================================
// 长条判定核心（底层换实现）：锁存式 hold 状态机 + 几何命中
// ----------------------------------------------------------------------------
// 旧实现为什么总出 bug（真机实测反馈汇总）：
//   1) 判定分散在 touch 回调、鼠标兼容事件、document 兜底三处，浏览器补发的
//      鼠标事件 / 重复派发会把"已经按住的 hold"再 press 一次或提前 release，
//      -> "打了几个 tap 后剩下的 tap 全打不到"、"3 轨断掉"。
//   2) hold 归属用 pointerId + lane 两张表交叉维护，多指时互相顶替。
//   3) 每帧 step() 里再按 songNow() 复判一次，音画时钟一偏就误 miss。
//
// 新实现只有三条规则：
//   A. 所有输入统一成 {fingerId, lane, type} 进一个队列，一帧只在本文件里
//      按顺序处理；浏览器补发的鼠标事件被同源屏蔽层直接丢掉，根本进不来。
//   B. 每根手指有且只有一个槽位 slot{finger, lane, note}；按下时若该手指已
//      持有 hold，先按"提前松手"结算旧的（README），再接新的。别的手指永远
//      碰不到这个槽位。
//   C. hold 只在两种情况下结束：持有它的那根手指真的抬起（判尾部），或它整条
//      已经划过判定线且没有任何手指握着（漏接/中途丢失）。帧循环不会因为它
//      "晚"而判 miss —— 晚松手永远按真实 touchend 结算。
// 判定时间统一取"画面时钟"（与音符渲染同一个 beat），不再混用两套时钟。
// ============================================================================

export const W_PERFECT = 25;
export const W_GOOD = 70;

export function judgeDelta(ms) {
  const a = Math.abs(ms);
  if (a <= W_PERFECT) return 'perfect';
  if (a <= W_GOOD) return 'good';
  return 'miss';
}

export function worseOf(a, b) {
  const rank = { perfect: 3, good: 2, miss: 1 };
  return rank[b] < rank[a] ? b : a;
}

const RANK = { perfect: 3, good: 2, miss: 1 };

// beat -> 该 beat 此刻的毫秒误差（正数 = 音符还没到线）
function beatErrMs(noteBeat, cursorBeat, msPerBeat) {
  return (noteBeat - cursorBeat) * msPerBeat;
}

export class HoldJudge {
  /**
   * @param {object}   deps
   * @param {Array}    deps.notes      解析后的音符（会就地写 state/head/finished）
   * @param {() => number} deps.nowMs  画面时钟：当前判定线上的毫秒（= 音乐位置 + offset）
   * @param {() => number} deps.msPerBeat 当前 60/bpm
   * @param {(lane:number, kind:string)=>void} deps.onFx  命中特效
   * @param {(note:object, result:string)=>void} deps.onFinish 结算一个音符
   * @param {(lane:number)=>boolean} deps.isBlocked 该轨当前是否黄条
   * @param {(lane:number)=>void} deps.onBreakBlock 点黄条断连
   */
  constructor(deps) {
    this.d = deps;
    this.notes = deps.notes;
    this.byId = new Map(deps.notes.map((n) => [n.id, n]));
    this.slots = new Map();   // fingerId -> { finger, lane, note }
    this.laneOwner = new Map(); // lane -> fingerId（只用于问"这条轨还有没有手指"）
    this.queue = [];
    this.missLinger = new Map(); // note.id -> 何时把 miss 的长条彻底收掉
  }

  // ---- 输入：只入队，不判定（保证一帧内顺序确定） ----
  push(fingerId, lane, type) {
    this.queue.push({ fingerId, lane, type });
  }

  laneBusy(lane) {
    return this.laneOwner.has(lane);
  }

  // 某条轨此刻是否有手指按着（含别的手指）
  isDown(lane) {
    for (const s of this.slots.values()) if (s.lane === lane) return true;
    return false;
  }

  // ---- 每帧调用一次，cursorBeat = 当前判定线上的 beat ----
  update(cursorBeat) {
    const msPerBeat = this.d.msPerBeat();
    for (const ev of this.queue) this._handle(ev, cursorBeat, msPerBeat);
    this.queue.length = 0;
    this._sweep(cursorBeat, msPerBeat);
  }

  // ---------------- 输入处理 ----------------
  _handle(ev, cursorBeat, msPerBeat) {
    const { fingerId, lane, type } = ev;
    const slot = this.slots.get(fingerId);

    if (type === 'up' || type === 'cancel') {
      if (!slot) return;
      this.slots.delete(fingerId);
      if (this.laneOwner.get(slot.lane) === fingerId) this.laneOwner.delete(slot.lane);
      const n = slot.note;
      if (!n || n.finished) return;
      if (n.kind !== 'hold') return;               // tap 早已结算
      // 提前松手 = miss（README）；尾部窗口内松手 = 取头尾较差者
      // README 只规定"提前松手 = miss"：没松手就一直算握着，松手即按尾部当前
      // 时刻判（晚松不降级），不再用固定窗口卡晚松手。
      const late = this._err(n.endBeat, cursorBeat, msPerBeat) < -W_GOOD;
      this._finish(n, late ? worseOf(n.head,'good') : worseOf(n.head, judgeDelta(this._err(n.endBeat, cursorBeat, msPerBeat))), cursorBeat, msPerBeat);
      return;
    }

    // ---- 按下 ----
    // 0 与 -1 都是 addl 推出的合法轨号，只能用 null 表示"不在轨上"
    if (lane === null || lane === undefined) return;
    if (this.d.isBlocked && this.d.isBlocked(lane) && this.d.onBreakBlock) this.d.onBreakBlock(lane);

    // 这根手指已经握着一条 hold：先把旧的按"提前松手"结算（README：同一手指
    // 只能持有一条），再用它接新的。其它手指的槽位绝不被触碰。
    if (slot && slot.note && !slot.note.finished && slot.note.kind === 'hold') {
      this.slots.delete(fingerId);
      if (this.laneOwner.get(slot.lane) === fingerId) this.laneOwner.delete(slot.lane);
      this._finish(slot.note, 'miss', cursorBeat, msPerBeat);
    }

    const note = this._pick(lane, cursorBeat, msPerBeat);
    if (note && note.kind === 'hold') {
      note.state = 'holding';
      note.head = judgeDelta(this._err(note.beat, cursorBeat, msPerBeat));
      this.slots.set(fingerId, { finger: fingerId, lane, note });
      this.laneOwner.set(lane, fingerId);
      if (note.head === 'miss') {
        // 头部超窗：整条按一次 miss，且绝不能被这根手指自己的抬手再结算一次
        this.slots.delete(fingerId);
        if (this.laneOwner.get(lane) === fingerId) this.laneOwner.delete(lane);
        this._finish(note, 'miss', cursorBeat, msPerBeat);
      } else {
        this.d.onFx && this.d.onFx(lane, note.head);
        this.d.onHoldFxStart && this.d.onHoldFxStart(note, note.head);
        this.d.onJudge && this.d.onJudge(note.head);
      }
      return;
    }
    if (note && note.kind === 'tap') {
      const r = judgeDelta(this._err(note.beat, cursorBeat, msPerBeat));
      this.d.onFx && this.d.onFx(lane, r);
      this._finish(note, r, cursorBeat, msPerBeat);
      this.slots.set(fingerId, { finger: fingerId, lane, note: null }); // 只记"手指在这条轨"
      this.laneOwner.set(lane, fingerId);
    } else {
      this.slots.set(fingerId, { finger: fingerId, lane, note: null });
      this.laneOwner.set(lane, fingerId);
    }
  }

  // 这条轨上离判定线最近、且还在窗口内的可击音符
  _pick(lane, cursorBeat, msPerBeat) {
    let best = null;
    let bestAbs = Infinity;
    for (const n of this.notes) {
      if (n.state !== 'idle' || n.finished || n.lane !== lane) continue;
      if (n.kind !== 'tap' && n.kind !== 'hold') continue;
      const err = this._err(n.beat, cursorBeat, msPerBeat);
      const abs = Math.abs(err);
      if (abs <= W_GOOD && abs < bestAbs) { bestAbs = abs; best = n; }
    }
    return best;
  }

  _err(noteBeat, cursorBeat, msPerBeat) {
    return beatErrMs(noteBeat, cursorBeat, msPerBeat);
  }

  _finish(note, result, cursorBeat, msPerBeat) {
    if (note.finished) return;
    if (note.kind === 'hold') this.d.onHoldFxStop && this.d.onHoldFxStop(note);
    note.finished = true;
    note.state = result === 'miss' ? 'miss' : 'done';
    if (result === 'miss' && note.kind === 'hold') {
      // README：miss 的长条不删除，半透明留到它的尾巴划过判定线
      note.keep = true;
      const tailBeat = note.state === 'miss' ? note.endBeat : note.endBeat;
      this.missLinger.set(note.id, tailBeat);
    }
    this.d.onFinish && this.d.onFinish(note, result);
  }

  // ---------------- 每帧扫描（只在"真的没人管了"时才 miss） ----------------
  _sweep(cursorBeat, msPerBeat) {
    for (const n of this.notes) {
      if (n.finished) continue;
      if (n.kind === 'tap') {
        if (this._err(n.beat, cursorBeat, msPerBeat) < -W_GOOD) this._finish(n, 'miss', cursorBeat, msPerBeat);
        continue;
      }
      if (n.kind !== 'hold') continue;

      if (n.state === 'idle') {
        // 头部已经整个划过去还没人按 -> miss（头部出屏即可判，不必等尾巴）
        if (this._err(n.beat, cursorBeat, msPerBeat) < -W_GOOD) this._finish(n, 'miss', cursorBeat, msPerBeat);
        continue;
      }
      // holding：只要还有手指握着就绝不 miss，哪怕尾巴早就过了线（晚松手按
      // 真实 touchend 结算）。只有"没有任何手指持有它"才说明触点丢了。
      if (n.state === 'holding') {
        // 只要还有手指握着（=手指确实还按在屏幕上），哪怕尾巴早就过线也等真实
        // touchend，晚松手按真实抬手时刻结算。只有 ownership 丢了（touchcancel、
        // 页面切后台）才在尾巴过线后判 miss。
        if (this._ownerOf(n) !== null) continue;
        if (this._err(n.endBeat, cursorBeat, msPerBeat) < -W_GOOD) this._finish(n, 'miss', cursorBeat, msPerBeat);
      }
    }
    // miss 的长条：尾巴划过判定线后收掉
    for (const [id, tailBeat] of this.missLinger) {
      const n = this.byId.get(id);
      if (!n) { this.missLinger.delete(id); continue; }
      if (this._err(tailBeat, cursorBeat, msPerBeat) < 0) {
        this.missLinger.delete(id);
        n.keep = false;
        this.d.onLingerEnd && this.d.onLingerEnd(n);
      }
    }
  }

  _ownerOf(note) {
    for (const s of this.slots.values()) if (s.note === note) return s.finger;
    return null;
  }

  // 页面隐藏 / 切歌：手上所有 hold 按漏接处理，避免回来后状态错乱
  releaseAll(cursorBeat, msPerBeat) {
    for (const [finger, s] of [...this.slots]) {
      this.slots.delete(finger);
      if (this.laneOwner.get(s.lane) === finger) this.laneOwner.delete(s.lane);
      if (s.note && !s.note.finished) this._finish(s.note, 'miss', cursorBeat, msPerBeat);
    }
  }

  reset() {
    if (this.d.onHoldFxStop) for (const s of this.slots.values()) if (s.note) this.d.onHoldFxStop(s.note);
    this.slots.clear();
    this.laneOwner.clear();
    this.queue.length = 0;
    this.missLinger.clear();
  }
}
