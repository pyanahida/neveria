// Audio playback wrapper: position is read relative to the AudioContext clock.

export class AudioPlayer {
  constructor() {
    this.ctx = null;
    this.source = null;
    this.buffer = null;
    this.startedAt = 0;
    this._offset = 0;
  }

  async load(arrayBuffer) {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) throw new Error('Web Audio API unavailable');
    if (!this.ctx) this.ctx = new Ctx();
    this.buffer = await this.ctx.decodeAudioData(arrayBuffer.slice(0));
  }

  async play() {
    if (this.ctx.state === 'suspended') await this.ctx.resume();
    if (this.source) {
      try { this.source.stop(); } catch (_) {}
      this.source.disconnect();
    }
    this.source = this.ctx.createBufferSource();
    this.source.buffer = this.buffer;
    this.source.connect(this.ctx.destination);
    this.startedAt = this.ctx.currentTime;
    this._offset = 0;
    this.source.start(0);
  }

  // ms since play() was called; negative before the music actually starts
  positionMs() {
    if (!this.ctx || !this.buffer) return 0;
    return (this.ctx.currentTime - this.startedAt + this._offset) * 1000;
  }

  // true once the buffer has played to the end (or was never started)
  ended() {
    if (!this.ctx || !this.buffer) return false;
    if (!this.source) return true;
    return this.positionMs() >= this.buffer.duration * 1000;
  }

  stop() {
    if (this.source) {
      try { this.source.stop(); } catch (_) {}
      this.source.disconnect();
      this.source = null;
    }
  }
}
