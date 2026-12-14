/**
 * The microphone stream, cut into frames for the pitch detector. Pure; no
 * I/O: the app writes whatever chunks its audio API delivers and asks for the
 * latest frame whenever it wants a reading.
 *
 * Rumble (handling noise, wind, traffic, the phone on a table) is removed
 * here, on the stream, by a 2nd-order Butterworth high-pass whose state runs
 * on from chunk to chunk. Filtering the stream once, rather than each frame,
 * matters because frames overlap: a filter restarted per frame starts with a
 * transient that biases low pitches by 10-20 cents, and state carried from
 * one frame to the next would belong to the wrong samples.
 */

import { frameSizeFor } from "./detector";

export interface MicFramesOptions {
  /** Samples per frame. Default `frameSizeFor(sampleRate)`, about 45 ms. */
  frameSize?: number;
  /** High-pass corner, below the lowest sung pitch. Default 50 Hz. */
  highPassHz?: number;
}

export class MicFrames {
  readonly sampleRate: number;
  readonly frameSize: number;

  private readonly ring: Float32Array;
  private readonly out: Float32Array;
  private written = 0;
  // Biquad coefficients (normalised by a0) and state, direct form I.
  private readonly b0: number;
  private readonly b1: number;
  private readonly b2: number;
  private readonly a1: number;
  private readonly a2: number;
  private x1 = 0;
  private x2 = 0;
  private y1 = 0;
  private y2 = 0;

  constructor(sampleRate: number, options: MicFramesOptions = {}) {
    this.sampleRate = sampleRate;
    this.frameSize = options.frameSize ?? frameSizeFor(sampleRate);
    this.ring = new Float32Array(this.frameSize);
    this.out = new Float32Array(this.frameSize);
    // Audio EQ Cookbook (R. Bristow-Johnson) high-pass, Q = 1/sqrt(2).
    const w = (2 * Math.PI * (options.highPassHz ?? 50)) / sampleRate;
    const alpha = Math.sin(w) / Math.SQRT2;
    const cos = Math.cos(w);
    const a0 = 1 + alpha;
    this.b0 = (1 + cos) / 2 / a0;
    this.b1 = -(1 + cos) / a0;
    this.b2 = (1 + cos) / 2 / a0;
    this.a1 = (-2 * cos) / a0;
    this.a2 = (1 - alpha) / a0;
  }

  /** Append the next chunk of mono PCM, in capture order. */
  write(chunk: Float32Array): void {
    const { ring, frameSize, b0, b1, b2, a1, a2 } = this;
    let { x1, x2, y1, y2 } = this;
    let at = this.written % frameSize;
    for (let i = 0; i < chunk.length; i++) {
      const x0 = chunk[i]!;
      const y0 = b0 * x0 + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
      x2 = x1;
      x1 = x0;
      y2 = y1;
      y1 = y0;
      ring[at] = y0;
      if (++at === frameSize) at = 0;
    }
    this.x1 = x1;
    this.x2 = x2;
    this.y1 = y1;
    this.y2 = y2;
    this.written += chunk.length;
  }

  /**
   * The latest `frameSize` filtered samples, oldest first, or null until that
   * many have been written. The array is reused by the next call.
   */
  frame(): Float32Array | null {
    const { ring, out, frameSize } = this;
    if (this.written < frameSize) return null;
    const start = this.written % frameSize;
    out.set(ring.subarray(start), 0);
    out.set(ring.subarray(0, start), frameSize - start);
    return out;
  }

  /** Forget the stream, e.g. when capture restarts. */
  reset(): void {
    this.written = 0;
    this.x1 = this.x2 = this.y1 = this.y2 = 0;
  }
}
