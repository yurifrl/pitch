/**
 * Live monophonic pitch detection for the singer's microphone: the McLeod
 * Pitch Method (McLeod & Wyvill, "A smarter way to find pitch", 2005).
 * Pure; no I/O, no platform APIs.
 *
 * Why McLeod over YIN: its normalised square difference function (NSDF) is
 * bounded to -1..1, so the height of the chosen peak is a ready-made clarity
 * (voicing confidence) that one threshold turns into "voiced or not"; and its
 * key-maximum rule (take the first peak within `k` of the highest) picks the
 * fundamental over its subharmonics and over a strong 2nd harmonic without
 * YIN's extra absolute-threshold tuning. It also needs only about two periods
 * in the window, which keeps 70 Hz readable in a 45 ms frame.
 *
 * Speed: the autocorrelation inside the NSDF is computed with an FFT
 * (O(N log N)) instead of the direct O(N * lags) sum, into buffers allocated
 * once per frame size and sample rate and reused, so a call allocates nothing.
 */

import { centsOff, hzToMidi } from "../chart/pitch";

/** Target length of an analysis frame. */
export const FRAME_SECONDS = 0.045;
/** Lowest pitch reported unless the options say otherwise. */
export const DEFAULT_MIN_HZ = 70;
/** Default silence gate, RMS: about -50 dBFS. Never calibrated below this. */
export const DEFAULT_MIN_RMS = 0.003;
/** Calibration: the gate sits this many times above the measured bleed (6 dB). */
export const NOISE_MARGIN = 2;
/** Calibration measures the bleed at this quantile of frame levels, so one click does not raise the gate. */
const NOISE_QUANTILE = 0.95;

/**
 * Samples per analysis frame at `sampleRate`: about 45 ms, and never fewer
 * than two periods of `minHz` (plus the two samples the peak interpolation
 * needs). Not rounded to a power of two: the FFT pads on its own. The app
 * sizes its capture buffer with this (`MicFrames` does by default), so a
 * Bluetooth headset at 8 or 16 kHz gets a 45 ms window too, not the
 * 128-256 ms a fixed 2048 samples would be.
 */
export function frameSizeFor(sampleRate: number, minHz = DEFAULT_MIN_HZ): number {
  return Math.max(Math.round(FRAME_SECONDS * sampleRate), Math.ceil((2 * sampleRate) / minHz) + 2);
}

/** One pitch reading. */
export interface PitchReading {
  hz: number;
  /** Fractional MIDI note. */
  midi: number;
  /** Distance from the nearest semitone, -50..50. */
  cents: number;
  /** Height of the chosen NSDF peak, 0..1: how periodic the frame is. */
  clarity: number;
}

export interface DetectorOptions {
  /** Lowest pitch reported. Default 70 Hz. */
  minHz?: number;
  /** Highest pitch reported. Default 1100 Hz. */
  maxHz?: number;
  /** Below this clarity a frame is unvoiced. Default 0.8. */
  clarityThreshold?: number;
  /** Key-maximum rule: the first peak at least `k` x the highest wins. Default 0.9. */
  k?: number;
  /**
   * Silence gate: below this RMS level a frame is silence. Default
   * `DEFAULT_MIN_RMS`; `calibrateNoiseFloor` sets it from the song's bleed.
   */
  minRms?: number;
}

export class PitchDetector {
  readonly minHz: number;
  readonly maxHz: number;
  readonly clarityThreshold: number;
  readonly k: number;
  /** The silence gate, RMS. Settable; see `calibrateNoiseFloor`. */
  minRms: number;

  private frameSize = 0;
  private fftSize = 0;
  private re = new Float64Array(0);
  private im = new Float64Array(0);
  private cos = new Float64Array(0);
  private sin = new Float64Array(0);
  private bitReverse = new Uint32Array(0);
  /** The frame less its mean. */
  private x = new Float64Array(0);
  private nsdf = new Float64Array(0);
  private peaks = new Int32Array(0);
  private readonly result: PitchReading = { hz: 0, midi: 0, cents: 0, clarity: 0 };

  constructor(options: DetectorOptions = {}) {
    this.minHz = options.minHz ?? DEFAULT_MIN_HZ;
    this.maxHz = options.maxHz ?? 1100;
    this.clarityThreshold = options.clarityThreshold ?? 0.8;
    this.k = options.k ?? 0.9;
    this.minRms = options.minRms ?? DEFAULT_MIN_RMS;
  }

  /**
   * Set the silence gate from frames of the microphone taken while the song
   * plays in the headphones and the singer is silent (the headphone check):
   * `margin` times the bleed level, measured as the 95th percentile of the
   * frames' RMS (mean removed, as `detect` measures it), and never under
   * `DEFAULT_MIN_RMS`. Returns the new gate. With no frames the gate is left
   * as it is.
   */
  calibrateNoiseFloor(frames: Iterable<Float32Array>, margin = NOISE_MARGIN): number {
    const levels: number[] = [];
    for (const frame of frames) {
      if (frame.length === 0) continue;
      this.allocateFrame(frame.length);
      levels.push(Math.sqrt(this.removeDc(frame) / frame.length));
    }
    if (levels.length === 0) return this.minRms;
    levels.sort((a, b) => a - b);
    const bleed = levels[Math.min(levels.length - 1, Math.floor(NOISE_QUANTILE * levels.length))]!;
    this.minRms = Math.max(DEFAULT_MIN_RMS, margin * bleed);
    return this.minRms;
  }

  /**
   * The pitch of one frame of mono PCM, or null when it is silent, unvoiced or
   * outside `minHz..maxHz`.
   *
   * The returned object is owned by the detector and overwritten by the next
   * call: copy its fields if you keep them. That is what keeps a call free of
   * allocations.
   */
  detect(frame: Float32Array, sampleRate: number): PitchReading | null {
    const size = frame.length;
    const maxLag = Math.min(size - 2, Math.ceil(sampleRate / this.minHz) + 1);
    if (maxLag < 4) return null;
    this.allocate(size, maxLag);

    const energy = this.removeDc(frame);
    if (energy === 0 || Math.sqrt(energy / size) < this.minRms) return null;

    const x = this.x;
    this.autocorrelate();
    const nsdf = this.nsdf;
    const re = this.re;

    // n(t) = 2 r(t) / m(t), with m(t) = sum of x[j]^2 + x[j+t]^2 over the
    // overlap, kept as a running total.
    let m = 2 * energy;
    for (let t = 0; t <= maxLag + 1; t++) {
      if (t > 0) m -= x[t - 1]! * x[t - 1]! + x[size - t]! * x[size - t]!;
      nsdf[t] = m > 0 ? (2 * re[t]!) / m : 0;
    }

    // Key maxima: the highest point of each positive lobe after the first
    // negative-going zero crossing.
    const peaks = this.peaks;
    let count = 0;
    let t = 1;
    while (t <= maxLag && nsdf[t]! > 0) t++;
    let best = -1;
    let highest = 0;
    for (; t <= maxLag; t++) {
      if (nsdf[t]! > 0 && nsdf[t - 1]! <= 0) best = -1; // a lobe opens
      if (nsdf[t]! > 0 && (best < 0 || nsdf[t]! > nsdf[best]!)) best = t;
      const closes = nsdf[t + 1]! <= 0 || t === maxLag;
      if (best >= 0 && closes && nsdf[t]! > 0) {
        // Peaks above maxHz still count here, so a too-high tone is refused
        // below rather than read at its subharmonic.
        if (best < maxLag) {
          peaks[count++] = best;
          if (nsdf[best]! > highest) highest = nsdf[best]!;
        }
        best = -1;
      }
    }
    if (count === 0 || highest < this.clarityThreshold) return null;

    const threshold = this.k * highest;
    let lag = peaks[0]!;
    for (let i = 0; i < count; i++) {
      if (nsdf[peaks[i]!]! >= threshold) {
        lag = peaks[i]!;
        break;
      }
    }

    // Parabolic interpolation through the peak and its neighbours.
    const a = nsdf[lag - 1]!;
    const b = nsdf[lag]!;
    const c = nsdf[lag + 1]!;
    const curve = a - 2 * b + c;
    const shift = curve !== 0 ? (0.5 * (a - c)) / curve : 0;
    const clarity = Math.min(1, b - 0.25 * (a - c) * shift);
    if (clarity < this.clarityThreshold) return null;

    const hz = sampleRate / (lag + shift);
    if (hz < this.minHz || hz > this.maxHz) return null;
    const midi = hzToMidi(hz)!;
    const result = this.result;
    result.hz = hz;
    result.midi = midi;
    result.cents = centsOff(midi);
    result.clarity = clarity;
    return result;
  }

  /**
   * Size every buffer for frames of `size` samples read up to `maxLag`. Does
   * nothing while both stay the same, so it runs once per frame size and
   * sample rate.
   *
   * The FFT only has to be long enough that the circular autocorrelation does
   * not wrap onto the lags read, `size + maxLag + 2`, rather than twice the
   * frame: that keeps a 45 ms frame at 48 kHz in a 4096-point FFT.
   */
  private allocate(size: number, maxLag: number): void {
    this.allocateFrame(size);
    let fftSize = 1;
    while (fftSize < size + maxLag + 2) fftSize <<= 1;
    if (fftSize === this.fftSize) return;
    this.fftSize = fftSize;
    this.re = new Float64Array(fftSize);
    this.im = new Float64Array(fftSize);
    this.cos = new Float64Array(fftSize / 2);
    this.sin = new Float64Array(fftSize / 2);
    for (let i = 0; i < fftSize / 2; i++) {
      this.cos[i] = Math.cos((2 * Math.PI * i) / fftSize);
      this.sin[i] = -Math.sin((2 * Math.PI * i) / fftSize);
    }
    const bits = Math.log2(fftSize);
    this.bitReverse = new Uint32Array(fftSize);
    for (let i = 0; i < fftSize; i++) {
      let reversed = 0;
      for (let b = 0; b < bits; b++) reversed |= ((i >>> b) & 1) << (bits - 1 - b);
      this.bitReverse[i] = reversed;
    }
  }

  /** Size the per-frame buffers for frames of `size` samples. */
  private allocateFrame(size: number): void {
    if (size === this.frameSize) return;
    this.frameSize = size;
    this.x = new Float64Array(size);
    this.nsdf = new Float64Array(size + 2);
    this.peaks = new Int32Array(size);
  }

  /**
   * Copy `frame` into `x` less its mean, and return the energy of the result.
   * A DC offset (cheap microphones, some Bluetooth headsets) would otherwise
   * lift the whole NSDF and hide its peaks; subtracting a constant leaves the
   * periodicity untouched. Rumble below the lowest sung pitch is a stream
   * property and is filtered on the stream, before framing: see `MicFrames`.
   */
  private removeDc(frame: Float32Array): number {
    const x = this.x;
    const n = frame.length;
    let sum = 0;
    for (let i = 0; i < n; i++) sum += frame[i]!;
    const mean = sum / n;
    let energy = 0;
    for (let i = 0; i < n; i++) {
      const v = frame[i]! - mean;
      x[i] = v;
      energy += v * v;
    }
    return energy;
  }

  /**
   * Linear autocorrelation of `x` into `re[0..size)`: zero-pad to twice
   * the length, FFT, take the power spectrum, FFT again. The power spectrum
   * is real and even, so the second forward FFT equals the inverse up to 1/N.
   */
  private autocorrelate(): void {
    const { re, im, fftSize, x, frameSize } = this;
    re.set(x);
    re.fill(0, frameSize);
    im.fill(0);
    this.fft();
    for (let i = 0; i < fftSize; i++) {
      re[i] = re[i]! * re[i]! + im[i]! * im[i]!;
      im[i] = 0;
    }
    this.fft();
    const scale = 1 / fftSize;
    for (let i = 0; i < frameSize; i++) re[i] = re[i]! * scale;
  }

  /** In-place iterative radix-2 FFT of `re` + i `im`. */
  private fft(): void {
    const { re, im, cos, sin, bitReverse, fftSize: n } = this;
    for (let i = 0; i < n; i++) {
      const j = bitReverse[i]!;
      if (j > i) {
        const tr = re[i]!;
        re[i] = re[j]!;
        re[j] = tr;
        const ti = im[i]!;
        im[i] = im[j]!;
        im[j] = ti;
      }
    }
    for (let half = 1; half < n; half <<= 1) {
      const step = n / (2 * half);
      for (let start = 0; start < n; start += 2 * half) {
        for (let k = 0; k < half; k++) {
          const wr = cos[k * step]!;
          const wi = sin[k * step]!;
          const p = start + k;
          const q = p + half;
          const xr = re[q]! * wr - im[q]! * wi;
          const xi = re[q]! * wi + im[q]! * wr;
          re[q] = re[p]! - xr;
          im[q] = im[p]! - xi;
          re[p] = re[p]! + xr;
          im[p] = im[p]! + xi;
        }
      }
    }
  }
}
