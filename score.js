// Judgement windows (ms, absolute time error) and scoring.

export const W_PERFECT = 25;
export const W_GOOD = 70;

export function judgeDelta(ms) {
  const a = Math.abs(ms);
  if (a <= W_PERFECT) return 'perfect';
  if (a <= W_GOOD) return 'good';
  return 'miss';
}

// worseOf: hold result = the worse of (head judgement, tail judgement)
export function worseOf(a, b) {
  const rank = { perfect: 3, good: 2, miss: 1 };
  return (rank[b] < rank[a] ? b : a);
}

export class Score {
  constructor(totalObjects) {
    this.total = totalObjects || 0;
    this.perfect = 0;
    this.good = 0;
    this.miss = 0;
    this.combo = 0;
    this.maxcombo = 0;
  }

  add(result) {
    if (result === 'perfect') this.perfect++;
    else if (result === 'good') this.good++;
    else this.miss++;
    if (result === 'miss') this.combo = 0;
    else {
      this.combo++;
      if (this.combo > this.maxcombo) this.maxcombo = this.combo;
    }
  }

  breakCombo() {
    this.combo = 0;
  }

  get a() {
    return this.total > 0 ? 1e7 / this.total : 0;
  }

  get b() {
    return this.perfect * this.a + this.good * this.a * 0.8;
  }

  get c() {
    return this.total > 0 ? this.maxcombo / this.total : 0;
  }

  get final() {
    return 0.9 * this.b + 0.1 * this.c * 1e7;
  }
}
