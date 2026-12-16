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
  private shifter: AudioNode & { port: { postMessage(m: unknown): void } } | null = null;
  private semitones = 0;

  /**
   * Phones opening Yoki over Wi-Fi (http://192.168…) aren't a "secure context", so browsers hide AudioWorklet.
   * Fall back to running the same pitch-worklet.js code on a ScriptProcessorNode.
   */
  private async fallbackShifter() {
    const src = await (await fetch("/pitch-worklet.js")).text();
    let Proc: any;
    const port: any = { onmessage: null, postMessage() {} };
    class Base { port = port; }
    new Function("AudioWorkletProcessor", "registerProcessor", "sampleRate", src)(
      Base, (_: string, cls: any) => { Proc = cls; }, this.ctx.sampleRate,
    );
    const proc = new Proc();
    const node = this.ctx.createScriptProcessor(4096, 2, 2) as ScriptProcessorNode & { port: { postMessage(m: unknown): void } };
    node.port = { postMessage: (data: unknown) => port.onmessage?.({ data }) };
    node.onaudioprocess = (e) => {
      const ib = e.inputBuffer, ob = e.outputBuffer;
      const ins = [ib.getChannelData(0), ib.getChannelData(ib.numberOfChannels > 1 ? 1 : 0)];
      proc.process([ins], [[ob.getChannelData(0), ob.getChannelData(1)]]);
    };
    return node;
  }

  private async ensureShifter() {
    if (this.shifter) return this.shifter;
    if (!this.ctx.audioWorklet) {
      this.shifter = await this.fallbackShifter();
      this.shifter.connect(this.ctx.destination);
      return this.shifter;
    }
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

  private unlocked = false;

  /**
   * Phones: (1) iPhones mute Web Audio when the ring/silent switch is on, unless the page asks for
   * "playback" audio; (2) audio must be started from a tap. Called synchronously inside the tap.
   */
  private unlockForPhones() {
    if (this.unlocked) return;
    this.unlocked = true;
    const nav = navigator as Navigator & { audioSession?: { type: string } };
    try { if (nav.audioSession) nav.audioSession.type = "playback"; } catch {}
    // Older iPhones: playing a silent <audio> once switches the page into "media playback" mode.
    try {
      const a = new Audio(URL.createObjectURL(silentWav()));
      a.setAttribute("playsinline", "");
      a.play().catch(() => {});
    } catch {}
    // A one-sample buffer started in the tap wakes the AudioContext on every browser.
    try {
      const b = this.ctx.createBuffer(1, 1, this.ctx.sampleRate);
      const s = this.ctx.createBufferSource();
      s.buffer = b; s.connect(this.ctx.destination); s.start(0);
    } catch {}
  }

  async play() {
    if (this.playing || !this.duration) return;
    this.unlockForPhones();
    if (this.ctx.state !== "running") await this.ctx.resume();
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

/** A valid 0.1s silent mono WAV (used to switch phones into media-playback mode). */
function silentWav(): Blob {
  const rate = 8000, n = 800, buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
  const str = (o: number, s: string) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); str(8, "WAVE");
  str(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, "data"); v.setUint32(40, n * 2, true);
  return new Blob([buf], { type: "audio/wav" });
}
