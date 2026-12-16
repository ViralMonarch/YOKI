// Real-time pitch shifter (phase vocoder) as an AudioWorklet.
// Changes key without changing tempo. Based on the classic Bernsee smbPitchShift
// algorithm, with a table-driven FFT. Stereo, one shifter per channel.

const N = 4096; // FFT size (frequency resolution, good for bass)
const OSAMP = 4; // overlap factor (8 sounded no better in tests but doubled CPU)
const STEP = N / OSAMP;
const HALF = N / 2;
const LATENCY = N - STEP;
const TWO_PI = Math.PI * 2;

// --- FFT tables (shared) ---
const LOG2N = Math.log2(N);
const REV = new Uint32Array(N);
for (let i = 0; i < N; i++) {
  let r = 0;
  for (let b = 0; b < LOG2N; b++) r |= ((i >> b) & 1) << (LOG2N - 1 - b);
  REV[i] = r;
}
const COS = new Float64Array(HALF);
const SIN = new Float64Array(HALF);
for (let i = 0; i < HALF; i++) { COS[i] = Math.cos((TWO_PI * i) / N); SIN[i] = Math.sin((TWO_PI * i) / N); }
const WINDOW = new Float64Array(N);
for (let k = 0; k < N; k++) WINDOW[k] = 0.5 - 0.5 * Math.cos((TWO_PI * k) / N);

// In-place radix-2 FFT. sign = -1 forward, +1 inverse (unscaled).
function fft(re, im, sign) {
  for (let i = 0; i < N; i++) {
    const j = REV[i];
    if (i < j) {
      let t = re[i]; re[i] = re[j]; re[j] = t;
      t = im[i]; im[i] = im[j]; im[j] = t;
    }
  }
  for (let size = 2; size <= N; size <<= 1) {
    const half = size >> 1;
    const step = N / size;
    for (let start = 0; start < N; start += size) {
      for (let k = 0; k < half; k++) {
        const wr = COS[k * step];
        const wi = sign * SIN[k * step];
        const a = start + k;
        const b = a + half;
        const tr = re[b] * wr - im[b] * wi;
        const ti = re[b] * wi + im[b] * wr;
        re[b] = re[a] - tr; im[b] = im[a] - ti;
        re[a] += tr; im[a] += ti;
      }
    }
  }
}

class Shifter {
  constructor(sr) {
    this.sr = sr;
    this.inFIFO = new Float64Array(N);
    this.outFIFO = new Float64Array(N);
    this.accum = new Float64Array(2 * N);
    this.re = new Float64Array(N);
    this.im = new Float64Array(N);
    this.lastPhase = new Float64Array(HALF + 1);
    this.sumPhase = new Float64Array(HALF + 1);
    this.anaMagn = new Float64Array(HALF + 1);
    this.anaFreq = new Float64Array(HALF + 1);
    this.synMagn = new Float64Array(HALF + 1);
    this.synFreq = new Float64Array(HALF + 1);
    this.rover = LATENCY;
  }

  process(input, output, ratio) {
    const freqPerBin = this.sr / N;
    const expct = (TWO_PI * STEP) / N;
    const { inFIFO, outFIFO, accum, re, im, lastPhase, sumPhase, anaMagn, anaFreq, synMagn, synFreq } = this;

    for (let i = 0; i < input.length; i++) {
      inFIFO[this.rover] = input[i];
      output[i] = outFIFO[this.rover - LATENCY];
      this.rover++;
      if (this.rover < N) continue;
      this.rover = LATENCY;

      // analysis
      for (let k = 0; k < N; k++) { re[k] = inFIFO[k] * WINDOW[k]; im[k] = 0; }
      fft(re, im, -1);
      for (let k = 0; k <= HALF; k++) {
        const magn = 2 * Math.sqrt(re[k] * re[k] + im[k] * im[k]);
        const phase = Math.atan2(im[k], re[k]);
        let tmp = phase - lastPhase[k];
        lastPhase[k] = phase;
        tmp -= k * expct;
        let qpd = Math.trunc(tmp / Math.PI);
        if (qpd >= 0) qpd += qpd & 1; else qpd -= qpd & 1;
        tmp -= Math.PI * qpd;
        tmp = (OSAMP * tmp) / TWO_PI;
        anaMagn[k] = magn;
        anaFreq[k] = k * freqPerBin + tmp * freqPerBin;
      }

      // shift
      synMagn.fill(0);
      synFreq.fill(0);
      for (let k = 0; k <= HALF; k++) {
        const idx = Math.floor(k * ratio);
        if (idx <= HALF) {
          synMagn[idx] += anaMagn[k];
          synFreq[idx] = anaFreq[k] * ratio;
        }
      }

      // synthesis
      for (let k = 0; k <= HALF; k++) {
        let tmp = synFreq[k] - k * freqPerBin;
        tmp /= freqPerBin;
        tmp = (TWO_PI * tmp) / OSAMP;
        tmp += k * expct;
        sumPhase[k] += tmp;
        re[k] = synMagn[k] * Math.cos(sumPhase[k]);
        im[k] = synMagn[k] * Math.sin(sumPhase[k]);
      }
      for (let k = HALF + 1; k < N; k++) { re[k] = 0; im[k] = 0; }
      fft(re, im, 1);

      const scale = (2 / (HALF * OSAMP)) * 0.9; // 0.9: measured loudness match with the unshifted song
      for (let k = 0; k < N; k++) accum[k] += WINDOW[k] * re[k] * scale;
      for (let k = 0; k < STEP; k++) outFIFO[k] = accum[k];
      accum.copyWithin(0, STEP, STEP + N);
      accum.fill(0, N);
      inFIFO.copyWithin(0, STEP, N);
    }
  }
}

class PitchShiftProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ratio = 1;
    this.shifters = [new Shifter(sampleRate), new Shifter(sampleRate)];
    this.port.onmessage = (e) => {
      if (typeof e.data?.ratio === "number") this.ratio = e.data.ratio;
    };
  }

  process(inputs, outputs) {
    const input = inputs[0];
    const output = outputs[0];
    if (!input || !input.length) return true;
    for (let ch = 0; ch < output.length; ch++) {
      const src = input[ch] || input[0];
      this.shifters[ch].process(src, output[ch], this.ratio);
    }
    return true;
  }
}

registerProcessor("pitch-shift", PitchShiftProcessor);
