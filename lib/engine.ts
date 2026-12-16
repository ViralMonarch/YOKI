// Web Audio engine: every stem is decoded and started on the same AudioContext
// clock, so vocals + instrumental stay sample-locked (no <audio> drift).
import type { Stem } from "./db";

export class Engine {
  ctx: AudioContext;
  private vocals: AudioBuffer[] = [];
  private inst: AudioBuffer[] = [];
  private sources: AudioBufferSourceNode[] = [];
  private vocalGain: GainNode;
  private instGain: GainNode;
  private master: GainNode;
  private startedAt = 0; // ctx.currentTime when playback (re)started
  private offset = 0; // song position at startedAt
  playing = false;
  duration = 0;
  onEnded?: () => void;

  constructor() {
    this.ctx = new AudioContext();
    this.master = this.ctx.createGain();
    this.master.connect(this.ctx.destination);
    this.vocalGain = this.ctx.createGain();
    this.instGain = this.ctx.createGain();
    this.vocalGain.connect(this.master);
    this.instGain.connect(this.master);
    this.vocalGain.gain.value = 0;
  }

  // ---- key change (pitch shift without tempo change) ----
  private shifter: AudioWorkletNode | null = null;
  private semitones = 0;

  private async ensureShifter() {
    if (this.shifter) return this.shifter;
    await this.ctx.audioWorklet.addModule("/pitch-worklet.js");
    this.shifter = new AudioWorkletNode(this.ctx, "pitch-shift", {
      numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2],
      channelCount: 2, channelCountMode: "explicit",
    });
    this.shifter.connect(this.ctx.destination);
    return this.shifter;
  }

  /** Shift key by whole semitones (−6…+6). 0 bypasses the shifter entirely for perfect quality. */
  async setPitch(semitones: number) {
    this.semitones = semitones;
    if (semitones === 0) {
      this.master.disconnect();
      this.master.connect(this.ctx.destination);
      return;
    }
    const node = await this.ensureShifter();
    if (this.semitones !== semitones) return; // changed again while loading
    node.port.postMessage({ ratio: Math.pow(2, semitones / 12) });
    this.master.disconnect();
    this.master.connect(node);
  }

  async load(stems: Stem[]) {
    this.stop();
    const decoded = await Promise.all(
      stems.map(async (s) => ({ kind: s.kind, buf: await this.ctx.decodeAudioData(await s.blob.arrayBuffer()) }))
    );
    this.vocals = decoded.filter((d) => d.kind === "vocals").map((d) => d.buf);
    this.inst = decoded.filter((d) => d.kind === "instrumental").map((d) => d.buf);
    this.duration = Math.max(0, ...decoded.map((d) => d.buf.duration));
    this.offset = 0;
  }

  get currentTime() {
    if (!this.playing) return this.offset;
    return Math.min(this.duration, this.offset + (this.ctx.currentTime - this.startedAt));
  }

  private startSources(at: number) {
    const when = this.ctx.currentTime + 0.03;
    const mk = (buf: AudioBuffer, dest: AudioNode) => {
      const src = this.ctx.createBufferSource();
      src.buffer = buf;
      src.connect(dest);
      src.start(when, Math.min(at, buf.duration));
      return src;
    };
    this.sources = [...this.inst.map((b) => mk(b, this.instGain)), ...this.vocals.map((b) => mk(b, this.vocalGain))];
    const longest = this.sources.reduce((a, b) => (b.buffer!.duration > a.buffer!.duration ? b : a), this.sources[0]);
    if (longest) {
      longest.onended = () => {
        if (this.playing && this.currentTime >= this.duration - 0.05) {
          this.playing = false;
          this.offset = 0;
          this.sources = [];
          this.onEnded?.();
        }
      };
    }
    this.startedAt = when;
    this.offset = at;
  }

  private stopSources() {
    for (const s of this.sources) {
      s.onended = null;
      try { s.stop(); } catch {}
      s.disconnect();
    }
    this.sources = [];
  }

  async play() {
    if (this.playing || !this.duration) return;
    if (this.ctx.state === "suspended") await this.ctx.resume();
    if (this.offset >= this.duration) this.offset = 0;
    this.startSources(this.offset);
    this.playing = true;
  }

  pause() {
    if (!this.playing) return;
    this.offset = this.currentTime;
    this.stopSources();
    this.playing = false;
  }

  stop() {
    this.stopSources();
    this.playing = false;
    this.offset = 0;
  }

  seek(t: number) {
    t = Math.max(0, Math.min(this.duration, t));
    if (this.playing) {
      this.stopSources();
      this.startSources(t);
    } else this.offset = t;
  }

  /** 0..1 guide-vocal level (Apple Music style slider). */
  setVocalLevel(v: number) {
    this.vocalGain.gain.setTargetAtTime(v, this.ctx.currentTime, 0.05);
  }
  setVolume(v: number) {
    this.master.gain.setTargetAtTime(v, this.ctx.currentTime, 0.05);
  }
  get hasVocals() {
    return this.vocals.length > 0;
  }

  dispose() {
    this.stop();
    this.ctx.close();
  }
}
