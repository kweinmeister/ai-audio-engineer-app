import { describe, expect, it } from "vitest";
import {
  type AnalyzableAudioBuffer,
  analyzeAudioBuffer,
  CLIPPING_AMPLITUDE_THRESHOLD,
  CLIPPING_SAMPLE_TOLERANCE,
  DEFAULT_NOISE_FLOOR_DB,
  FALLBACK_FREQUENCY_PEAKS,
  SILENCE_DB,
} from "./audioAnalysis";

/** Build a single channel buffer stub that satisfies the analyzer's contract. */
function makeBuffer(samples: ArrayLike<number>, sampleRate = 48000): AnalyzableAudioBuffer {
  const data = Float32Array.from(samples);
  return {
    duration: data.length / sampleRate,
    sampleRate,
    getChannelData: (channel: number) => {
      if (channel !== 0) {
        throw new RangeError(`Expected only channel 0 to be inspected, got ${channel}`);
      }
      return data;
    },
  };
}

/** Generate a sine wave of the given frequency, amplitude, and duration. */
function makeSine(frequencyHz: number, amplitude: number, seconds: number, sampleRate = 48000) {
  const length = Math.floor(sampleRate * seconds);
  return Float32Array.from(
    { length },
    (_, i) => Math.sin((2 * Math.PI * frequencyHz * i) / sampleRate) * amplitude,
  );
}

describe("analyzeAudioBuffer", () => {
  it("measures peak and RMS levels of a steady tone", () => {
    const buffer = makeBuffer(makeSine(1000, 0.5, 1));

    const features = analyzeAudioBuffer(buffer, "tone.wav", 2048, "audio/wav");

    // A 0.5 amplitude sine peaks at -6.02 dBFS and has an RMS of -9.03 dBFS.
    expect(features.maxVolumeDb).toBeCloseTo(-6.02, 1);
    expect(features.avgVolumeDb).toBeCloseTo(-9.03, 1);
    expect(features.avgVolumeDb).toBeLessThanOrEqual(features.maxVolumeDb);
    expect(features.clippingDetected).toBe(false);
    expect(features.duration).toBeCloseTo(1, 5);
    expect(features.sampleRate).toBe(48000);
  });

  it("estimates accurate fundamental pitch from rising zero-crossings without octave halving", () => {
    const a440 = analyzeAudioBuffer(
      makeBuffer(makeSine(440, 0.5, 1, 44100), 44100),
      "a440.wav",
      1,
      "audio/wav",
    );
    // Rising zero-crossings for 440 Hz over 1 s = 439..440 Hz (not octave-halved 219 Hz)
    expect(a440.frequencyPeaks).toEqual([219, 439, 658, 1317]);

    const low = analyzeAudioBuffer(makeBuffer(makeSine(500, 0.5, 1)), "low.wav", 1, "audio/wav");
    const high = analyzeAudioBuffer(makeBuffer(makeSine(4000, 0.5, 1)), "high.wav", 1, "audio/wav");

    for (const peaks of [low.frequencyPeaks, high.frequencyPeaks]) {
      expect(peaks.length).toBeGreaterThan(0);
      expect([...peaks].sort((a, b) => a - b)).toEqual(peaks);
      expect(peaks.every((f) => f > 30 && f < 18000)).toBe(true);
    }
    expect(Math.max(...high.frequencyPeaks)).toBeGreaterThan(Math.max(...low.frequencyPeaks));

    // Ultrasonic signal clamps avgFrequencyHz to 12000 Hz and filters >= 18000 Hz bands
    const ultra = analyzeAudioBuffer(
      makeBuffer(makeSine(15000, 0.5, 0.5, 48000), 48000),
      "u.wav",
      1,
      "audio/wav",
    );
    expect(ultra.frequencyPeaks).toEqual([6000, 12000]);
  });

  it("reports silence rather than negative infinity for an all-zero buffer and isolates FALLBACK_FREQUENCY_PEAKS", () => {
    const features = analyzeAudioBuffer(
      makeBuffer(new Float32Array(48000)),
      "s.wav",
      1,
      "audio/wav",
    );

    expect(features.maxVolumeDb).toBe(SILENCE_DB);
    expect(features.avgVolumeDb).toBe(SILENCE_DB);
    expect(features.estimatedNoiseFloorDb).toBe(DEFAULT_NOISE_FLOOR_DB);
    expect(features.frequencyPeaks).toEqual(FALLBACK_FREQUENCY_PEAKS);

    features.frequencyPeaks[0] = -1;
    expect(FALLBACK_FREQUENCY_PEAKS[0]).toBe(120);
  });

  it("handles an empty buffer without producing NaN", () => {
    const features = analyzeAudioBuffer(makeBuffer([], 48000), "empty.wav", 0, "audio/wav");

    expect(features.maxVolumeDb).toBe(SILENCE_DB);
    expect(features.avgVolumeDb).toBe(SILENCE_DB);
    expect(features.estimatedNoiseFloorDb).toBe(DEFAULT_NOISE_FLOOR_DB);
    expect(features.frequencyPeaks).toEqual(FALLBACK_FREQUENCY_PEAKS);
    expect(features.duration).toBe(0);
  });

  it("tolerates up to 10 clipped samples, flags >= 11 on either rail, and ignores sub-threshold peaks", () => {
    const withinTolerance = new Float32Array(1000).fill(0.1);
    withinTolerance.fill(1.0, 0, CLIPPING_SAMPLE_TOLERANCE);

    const overTolerance = new Float32Array(1000).fill(0.1);
    overTolerance.fill(-CLIPPING_AMPLITUDE_THRESHOLD, 0, CLIPPING_SAMPLE_TOLERANCE + 1);

    const justBelowThreshold = new Float32Array(1000).fill(0.9799);

    expect(
      analyzeAudioBuffer(makeBuffer(withinTolerance), "a.wav", 1, "audio/wav").clippingDetected,
    ).toBe(false);
    expect(
      analyzeAudioBuffer(makeBuffer(overTolerance), "b.wav", 1, "audio/wav").clippingDetected,
    ).toBe(true);
    expect(
      analyzeAudioBuffer(makeBuffer(justBelowThreshold), "c.wav", 1, "audio/wav").clippingDetected,
    ).toBe(false);

    // Exact IEEE-754 Float64 ±0.98 stub also counts as clipped (>= 0.98)
    const exactFloat64Stub: AnalyzableAudioBuffer = {
      duration: 20 / 48000,
      sampleRate: 48000,
      getChannelData: () =>
        new Float64Array(20).fill(
          CLIPPING_AMPLITUDE_THRESHOLD,
        ) as unknown as Float32Array<ArrayBuffer>,
    };
    expect(analyzeAudioBuffer(exactFloat64Stub, "d.wav", 1, "audio/wav").clippingDetected).toBe(
      true,
    );
  });

  it("estimates the noise floor across all complete 100 ms windows, including exact-end, studio-quiet, and full-scale segments", () => {
    const sampleRate = 1000; // segmentSize = 100 samples
    // 200 ms buffer where only the final 100 ms window (indices 100..199) is quiet (-60 dBFS = 0.001)
    const twoWindowQuietTail = new Float32Array(200);
    twoWindowQuietTail.fill(0.5, 0, 100);
    twoWindowQuietTail.fill(0.001, 100, 200);
    const tailFeatures = analyzeAudioBuffer(
      makeBuffer(twoWindowQuietTail, sampleRate),
      "tail.wav",
      1,
      "audio/wav",
    );
    expect(tailFeatures.estimatedNoiseFloorDb).toBeCloseTo(-60, 1);

    // Exact 100 ms single-window buffer with studio-quiet -86 dBFS noise floor (5e-5 amplitude)
    const studioQuiet100ms = new Float32Array(100).fill(5e-5);
    expect(
      analyzeAudioBuffer(makeBuffer(studioQuiet100ms, sampleRate), "studio.wav", 1, "audio/wav")
        .estimatedNoiseFloorDb,
    ).toBeCloseTo(20 * Math.log10(5e-5), 1);

    // Full-scale constant 0 dBFS signal reports 0 dBFS noise floor rather than -90 dBFS silence fallback
    const fullScale = new Float32Array(200).fill(1.0);
    expect(
      analyzeAudioBuffer(makeBuffer(fullScale, sampleRate), "loud.wav", 1, "audio/wav")
        .estimatedNoiseFloorDb,
    ).toBeCloseTo(0, 4);

    // Sub-100ms clip falls back to DEFAULT_NOISE_FLOOR_DB (-90)
    const sub100ms = new Float32Array(50).fill(0.25);
    expect(
      analyzeAudioBuffer(makeBuffer(sub100ms, sampleRate), "short.wav", 1, "audio/wav")
        .estimatedNoiseFloorDb,
    ).toBe(DEFAULT_NOISE_FLOOR_DB);
  });

  it("passes through file metadata and falls back to audio/wav for an unknown type", () => {
    const buffer = makeBuffer(makeSine(440, 0.2, 0.1));

    const named = analyzeAudioBuffer(buffer, "take-1.mp3", 12345, "audio/mpeg");
    expect(named).toMatchObject({
      fileName: "take-1.mp3",
      fileSize: 12345,
      mimeType: "audio/mpeg",
    });

    expect(analyzeAudioBuffer(buffer, "take-2", 1, "").mimeType).toBe("audio/wav");
  });
});
