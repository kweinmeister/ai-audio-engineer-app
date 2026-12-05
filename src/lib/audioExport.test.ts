import { describe, expect, it, vi } from "vitest";
import {
  encodeWav,
  estimateWavSizeBytes,
  formatWavSizeEstimate,
  normalizeAudioBufferPeaks,
} from "./audioExport";

function createBufferFromChannels(channels: Float32Array[], sampleRate = 44100): AudioBuffer {
  const length = channels[0]?.length ?? 0;
  return {
    numberOfChannels: channels.length,
    length,
    sampleRate,
    duration: length / sampleRate,
    getChannelData: (ch: number) => {
      const target = channels[ch];
      if (!target) throw new RangeError(`Invalid channel index ${ch}`);
      return target;
    },
    copyFromChannel: () => {},
    copyToChannel: () => {},
  } as unknown as AudioBuffer;
}

/**
 * Mock AudioBuffer for unit testing in Node/Vitest environment.
 */
function createMockAudioBuffer(
  channels: number,
  length: number,
  sampleRate: number,
  fillValue = 0.5,
): AudioBuffer {
  const channelData = Array.from({ length: channels }, () => {
    const data = new Float32Array(length);
    data.fill(fillValue);
    return data;
  });
  return createBufferFromChannels(channelData, sampleRate);
}

function readInt24LE(view: DataView, offset: number): number {
  const b0 = view.getUint8(offset);
  const b1 = view.getUint8(offset + 1);
  const b2 = view.getUint8(offset + 2);
  const unsigned = b0 | (b1 << 8) | (b2 << 16);
  return (unsigned & 0x800000) !== 0 ? unsigned - 0x1000000 : unsigned;
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("audioExport", () => {
  describe("estimateWavSizeBytes & formatWavSizeEstimate", () => {
    it("calculates correct byte size for 16-bit and 24-bit audio", () => {
      const bytes16 = estimateWavSizeBytes(10, 44100, 2, 16);
      expect(bytes16).toBe(1764044);

      const bytes24 = estimateWavSizeBytes(10, 44100, 2, 24);
      expect(bytes24).toBe(2646044);
    });

    it("matches encodeWav byte size across AudioBuffer.duration float drift and odd 24-bit mono frames", () => {
      // (15 / 44100) * 44100 === 14.999999999999998 in IEEE-754 float
      for (const frames of [0, 1, 3, 5, 15, 29, 57, 100]) {
        for (const channels of [1, 2]) {
          for (const bitDepth of [16, 24] as const) {
            const buf = createMockAudioBuffer(channels, frames, 44100, 0.25);
            const expectedSize = encodeWav(buf, { bitDepth, dither: false }).size;
            expect(estimateWavSizeBytes(buf.duration, 44100, channels, bitDepth)).toBe(
              expectedSize,
            );
          }
        }
      }
    });

    it("rounds fractional frame durations at the half-frame boundary and clamps negative durations", () => {
      expect(estimateWavSizeBytes(10.49 / 44100, 44100, 2, 16)).toBe(44 + 10 * 4);
      expect(estimateWavSizeBytes(10.51 / 44100, 44100, 2, 16)).toBe(44 + 11 * 4);
      expect(estimateWavSizeBytes(-1, 44100, 2, 16)).toBe(44);
      expect(estimateWavSizeBytes(-0.2 / 44100, 44100, 2, 16)).toBe(44);
    });

    it("formats readable file size string", () => {
      const formatted = formatWavSizeEstimate(10, 44100, 2, 16);
      expect(formatted).toBe("1.68 MB");
      expect(formatWavSizeEstimate(-5, 44100, 2, 16)).toBe("44 Bytes");
    });
  });

  describe("encodeWav", () => {
    it("encodes 16-bit stereo WAV with correct RIFF headers", async () => {
      const mockBuffer = createMockAudioBuffer(2, 1000, 44100, 0.25);
      const blob = encodeWav(mockBuffer, { bitDepth: 16, dither: false });

      expect(blob.type).toBe("audio/wav");
      const arrayBuffer = await blob.arrayBuffer();
      const view = new DataView(arrayBuffer);

      expect(
        String.fromCharCode(view.getUint8(0), view.getUint8(1), view.getUint8(2), view.getUint8(3)),
      ).toBe("RIFF");
      expect(view.getUint32(4, true)).toBe(arrayBuffer.byteLength - 8);
      expect(
        String.fromCharCode(
          view.getUint8(8),
          view.getUint8(9),
          view.getUint8(10),
          view.getUint8(11),
        ),
      ).toBe("WAVE");
      expect(
        String.fromCharCode(
          view.getUint8(12),
          view.getUint8(13),
          view.getUint8(14),
          view.getUint8(15),
        ),
      ).toBe("fmt ");

      expect(view.getUint16(20, true)).toBe(1);
      expect(view.getUint16(22, true)).toBe(2);
      expect(view.getUint32(24, true)).toBe(44100);
      expect(view.getUint32(28, true)).toBe(176400);
      expect(view.getUint16(32, true)).toBe(4);
      expect(view.getUint16(34, true)).toBe(16);

      expect(
        String.fromCharCode(
          view.getUint8(36),
          view.getUint8(37),
          view.getUint8(38),
          view.getUint8(39),
        ),
      ).toBe("data");
      expect(view.getUint32(40, true)).toBe(1000 * 2 * 2);
    });

    it("encodes 24-bit mono WAV with correct RIFF headers and appends a 0x00 pad byte on odd dataSize", async () => {
      const evenBuffer = createMockAudioBuffer(1, 500, 48000, -0.5);
      const evenView = new DataView(await encodeWav(evenBuffer, { bitDepth: 24 }).arrayBuffer());
      expect(evenView.getUint16(20, true)).toBe(1);
      expect(evenView.getUint16(22, true)).toBe(1);
      expect(evenView.getUint32(24, true)).toBe(48000);
      expect(evenView.getUint32(28, true)).toBe(144000);
      expect(evenView.getUint16(32, true)).toBe(3);
      expect(evenView.getUint16(34, true)).toBe(24);
      expect(evenView.getUint32(40, true)).toBe(1500);
      expect(evenView.byteLength).toBe(44 + 1500);

      // Odd frame count (5 * 3 = 15 bytes): RIFF 1.0 requires a trailing 0x00 word-alignment pad byte
      const oddBuffer = createMockAudioBuffer(1, 5, 48000, -0.25);
      const oddAb = await encodeWav(oddBuffer).arrayBuffer(); // omitted options default to 24-bit
      const oddView = new DataView(oddAb);
      expect(oddAb.byteLength).toBe(44 + 15 + 1);
      expect(oddView.getUint32(4, true)).toBe(oddAb.byteLength - 8); // 52 (even)
      expect(oddView.getUint32(40, true)).toBe(15); // unpadded payload size
      expect(oddView.getUint8(44 + 15)).toBe(0x00); // zero pad byte without negative sign bleed
      expect(readInt24LE(oddView, 44 + 4 * 3)).toBe(-2097152);

      // Empty 0-frame buffer
      const emptyAb = await encodeWav(createMockAudioBuffer(2, 0, 44100)).arrayBuffer();
      expect(emptyAb.byteLength).toBe(44);
    });

    it("uses symmetric two's-complement linear PCM quantization, interleaves stereo, and clamps overs", async () => {
      const left = new Float32Array([-1.5, -1.0, -0.75, 0.0, 0.75, 1.0, 1.5]);
      const right = new Float32Array([1.5, 1.0, 0.5, 0.0, -0.5, -1.0, -1.5]);
      const stereo = createBufferFromChannels([left, right]);

      const view16 = new DataView(
        await encodeWav(stereo, { bitDepth: 16, dither: false }).arrayBuffer(),
      );
      const expectedLeft16 = [-32768, -32768, -24576, 0, 24576, 32767, 32767];
      const expectedRight16 = [32767, 32767, 16384, 0, -16384, -32768, -32768];
      for (let i = 0; i < left.length; i++) {
        expect(view16.getInt16(44 + i * 4, true)).toBe(expectedLeft16[i]);
        expect(view16.getInt16(44 + i * 4 + 2, true)).toBe(expectedRight16[i]);
      }

      const view24 = new DataView(
        await encodeWav(stereo, { bitDepth: 24, dither: true }).arrayBuffer(),
      );
      const expectedLeft24 = [-8388608, -8388608, -6291456, 0, 6291456, 8388607, 8388607];
      for (let i = 0; i < left.length; i++) {
        expect(readInt24LE(view24, 44 + i * 6)).toBe(expectedLeft24[i]);
      }
    });

    it("applies unbiased, channel-independent 16-bit TPDF dither within ±1 LSB without rail wraparound", async () => {
      const rng = mulberry32(20261204);
      const randomSpy = vi.spyOn(Math, "random").mockImplementation(rng);
      try {
        // 1. Full-scale rails (+1.0, -1.0, ±1.5) stay within ±1 step of undithered rails (never wrapping +32768 -> -32768)
        const rails = new Float32Array([-1.5, -1.0, 1.0, 1.5]);
        const railBuf = createBufferFromChannels([rails]);
        const railView = new DataView(
          await encodeWav(railBuf, { bitDepth: 16, dither: true }).arrayBuffer(),
        );
        expect(railView.getInt16(44 + 0, true)).toBeGreaterThanOrEqual(-32768);
        expect(railView.getInt16(44 + 0, true)).toBeLessThanOrEqual(-32767);
        expect(railView.getInt16(44 + 2, true)).toBeGreaterThanOrEqual(-32768);
        expect(railView.getInt16(44 + 2, true)).toBeLessThanOrEqual(-32767);
        expect(railView.getInt16(44 + 4, true)).toBeGreaterThanOrEqual(32766);
        expect(railView.getInt16(44 + 4, true)).toBeLessThanOrEqual(32767);
        expect(railView.getInt16(44 + 6, true)).toBeGreaterThanOrEqual(32766);
        expect(railView.getInt16(44 + 6, true)).toBeLessThanOrEqual(32767);

        // 2. Stereo zero-level TPDF has ~0.25 LSB² variance and uncorrelated L/R channels (default dither on 16-bit)
        const zerosL = new Float32Array(512);
        const zerosR = new Float32Array(512);
        const stereoZeroView = new DataView(
          await encodeWav(createBufferFromChannels([zerosL, zerosR]), {
            bitDepth: 16,
          }).arrayBuffer(),
        );
        const decodedL: number[] = [];
        const decodedR: number[] = [];
        for (let i = 0; i < 512; i++) {
          decodedL.push(stereoZeroView.getInt16(44 + i * 4, true));
          decodedR.push(stereoZeroView.getInt16(44 + i * 4 + 2, true));
        }
        expect(decodedL.some((v, i) => v !== decodedR[i])).toBe(true);
        const varianceL = decodedL.reduce((acc, v) => acc + v * v, 0) / decodedL.length;
        expect(varianceL).toBeGreaterThan(0.16);
        expect(varianceL).toBeLessThan(0.36);

        // 3. Sub-LSB (+0.375 LSB) stationary signal preserves fractional mean (proving dither precedes rounding)
        const subLsb = new Float32Array(512).fill(0.375 / 32768);
        const subView = new DataView(
          await encodeWav(createBufferFromChannels([subLsb]), {
            bitDepth: 16,
            dither: true,
          }).arrayBuffer(),
        );
        let sum = 0;
        for (let i = 0; i < 512; i++) sum += subView.getInt16(44 + i * 2, true);
        expect(Math.abs(sum / 512 - 0.375)).toBeLessThan(0.12);
      } finally {
        randomSpy.mockRestore();
      }
    });
  });

  describe("normalizeAudioBufferPeaks", () => {
    it("scales samples uniformly across channels, handles negative-only and quiet peaks, and preserves silence", () => {
      const left = new Float32Array([0.1, -0.2]);
      const right = new Float32Array([-0.8, 0.4]);
      const stereo = createBufferFromChannels([left, right]);
      normalizeAudioBufferPeaks(stereo, -1.0);

      const expectedCeiling = 10 ** (-1.0 / 20);
      const scale = expectedCeiling / 0.8;
      expect(right[0]).toBeCloseTo(-expectedCeiling, 5);
      expect(right[1]).toBeCloseTo(0.4 * scale, 5);
      expect(left[0]).toBeCloseTo(0.1 * scale, 5);
      expect(left[1]).toBeCloseTo(-0.2 * scale, 5);

      // Quiet -100 dBFS (1e-5) signal scales up cleanly
      const quiet = createBufferFromChannels([new Float32Array([1e-5, -5e-6])]);
      normalizeAudioBufferPeaks(quiet, -0.1);
      expect(quiet.getChannelData(0)[0]).toBeCloseTo(10 ** (-0.1 / 20), 5);

      // Silent and empty buffers remain untouched
      const silent = createMockAudioBuffer(2, 32, 44100, 0.0);
      normalizeAudioBufferPeaks(silent, -1.0);
      expect(Array.from(silent.getChannelData(0)).every((x) => x === 0)).toBe(true);

      const empty = createMockAudioBuffer(1, 0, 44100, 0.0);
      expect(() => normalizeAudioBufferPeaks(empty, -1.0)).not.toThrow();

      // Stray NaN sample or non-finite target ceiling does not corrupt finite samples
      const withNan = createBufferFromChannels([new Float32Array([0.5, Number.NaN])]);
      normalizeAudioBufferPeaks(withNan, -1.0);
      expect(withNan.getChannelData(0)[0]).toBeCloseTo(expectedCeiling, 5);

      const nonFiniteCeiling = createBufferFromChannels([new Float32Array([0.5, -0.25])]);
      normalizeAudioBufferPeaks(nonFiniteCeiling, Number.NaN);
      expect(nonFiniteCeiling.getChannelData(0)[0]).toBe(0.5);
    });
  });
});
