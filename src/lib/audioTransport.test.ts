import { describe, expect, it, vi } from "vitest";
import { createMonoRenderedBuffer } from "../test/webAudioStubs";
import {
  DIAGNOSTIC_SAMPLE_RATE,
  MAX_DIAGNOSTIC_DURATION_SEC,
  MAX_INLINE_AUDIO_BYTES,
  prepareDiagnosticAudioPayload,
} from "./audioTransport";

describe("audioTransport", () => {
  describe("prepareDiagnosticAudioPayload", () => {
    it.each([
      {
        label: "small file with explicit MIME",
        size: 1024,
        mime: "audio/mpeg",
        fallback: "audio/wav",
        expectedMime: "audio/mpeg",
      },
      {
        label: "exact MAX_INLINE_AUDIO_BYTES boundary (14 MB)",
        size: MAX_INLINE_AUDIO_BYTES,
        mime: "audio/wav",
        fallback: "audio/wav",
        expectedMime: "audio/wav",
      },
      {
        label: "empty Blob MIME falling back to caller fallbackMimeType",
        size: 512,
        mime: "",
        fallback: "audio/flac",
        expectedMime: "audio/flac",
      },
    ])(
      "passes <=14 MB file through untouched ($label)",
      async ({ size, mime, fallback, expectedMime }) => {
        const blob = new Blob([new Uint8Array(16)], { type: mime });
        Object.defineProperty(blob, "size", { value: size });
        const buf = createMonoRenderedBuffer(48000, 48000, 0.25);

        const prepared = await prepareDiagnosticAudioPayload(blob, buf, fallback);
        expect(prepared.downsampled).toBe(false);
        expect(prepared.blob).toBe(blob);
        expect(prepared.mimeType).toBe(expectedMime);
        expect(prepared.originalSizeBytes).toBe(size);
        expect(prepared.payloadSizeBytes).toBe(size);
        expect(prepared.sampleRateHz).toBe(48000);
        expect(prepared.truncatedDurationSec).toBeNull();
      },
    );

    it.each([
      {
        label: "MAX_INLINE_AUDIO_BYTES + 1 byte, normal 10s duration",
        size: MAX_INLINE_AUDIO_BYTES + 1,
        duration: 10,
        expectedStartDuration: 10,
        expectedTruncated: null,
      },
      {
        label: "exact MAX_DIAGNOSTIC_DURATION_SEC boundary (420s)",
        size: MAX_INLINE_AUDIO_BYTES + 5000,
        duration: MAX_DIAGNOSTIC_DURATION_SEC,
        expectedStartDuration: MAX_DIAGNOSTIC_DURATION_SEC,
        expectedTruncated: null,
      },
      {
        label: "above MAX_DIAGNOSTIC_DURATION_SEC (600s -> capped at 420s)",
        size: 56_686_000,
        duration: 600,
        expectedStartDuration: MAX_DIAGNOSTIC_DURATION_SEC,
        expectedTruncated: MAX_DIAGNOSTIC_DURATION_SEC,
      },
      {
        label: "zero-duration buffer clamps OfflineAudioContext length to >=1 frame",
        size: MAX_INLINE_AUDIO_BYTES + 10,
        duration: 0,
        expectedStartDuration: 0,
        expectedTruncated: null,
      },
    ])(
      "anti-alias resamples oversized file to 16 kHz mono WAV ($label)",
      async ({ size, duration, expectedStartDuration, expectedTruncated }) => {
        const startSpy = vi.fn();
        let capturedChannels = 0;
        let capturedLength = 0;
        let capturedRate = 0;
        const origOffline = window.OfflineAudioContext;

        class MockOfflineAudioContext {
          readonly destination = {};
          constructor(channels: number, length: number, sampleRate: number) {
            capturedChannels = channels;
            capturedLength = length;
            capturedRate = sampleRate;
          }
          createBufferSource() {
            return {
              buffer: null as AudioBuffer | null,
              connect: vi.fn(),
              start: startSpy,
            };
          }
          async startRendering(): Promise<AudioBuffer> {
            return createMonoRenderedBuffer(Math.min(capturedLength, 1600), capturedRate, 0.2);
          }
        }

        window.OfflineAudioContext =
          MockOfflineAudioContext as unknown as typeof OfflineAudioContext;
        try {
          const hugeBlob = new Blob([new Uint8Array(16)], { type: "audio/wav" });
          Object.defineProperty(hugeBlob, "size", { value: size });
          const sourceBuf = {
            numberOfChannels: 2,
            length: Math.round(48000 * duration),
            sampleRate: 48000,
            duration,
          } as AudioBuffer;

          const prepared = await prepareDiagnosticAudioPayload(hugeBlob, sourceBuf);
          expect(capturedChannels).toBe(1);
          expect(capturedLength).toBeGreaterThanOrEqual(1);
          expect(capturedRate).toBe(DIAGNOSTIC_SAMPLE_RATE);
          expect(prepared.downsampled).toBe(true);
          expect(prepared.mimeType).toBe("audio/wav");
          expect(prepared.sampleRateHz).toBe(DIAGNOSTIC_SAMPLE_RATE);
          expect(prepared.originalSizeBytes).toBe(size);
          expect(prepared.truncatedDurationSec).toBe(expectedTruncated);
          expect(startSpy).toHaveBeenCalledWith(0, 0, expectedStartDuration);
        } finally {
          window.OfflineAudioContext = origOffline;
        }
      },
    );

    it("throws a descriptive error when OfflineAudioContext is unavailable in browser", async () => {
      const origOffline = window.OfflineAudioContext;
      const winWithWebkit = window as unknown as {
        OfflineAudioContext?: typeof OfflineAudioContext;
        webkitOfflineAudioContext?: typeof OfflineAudioContext;
      };
      const origWebkit = winWithWebkit.webkitOfflineAudioContext;
      winWithWebkit.OfflineAudioContext = undefined;
      winWithWebkit.webkitOfflineAudioContext = undefined;

      try {
        const hugeBlob = new Blob([new Uint8Array(16)], { type: "audio/wav" });
        Object.defineProperty(hugeBlob, "size", { value: MAX_INLINE_AUDIO_BYTES + 1 });
        const buf = createMonoRenderedBuffer(48000, 48000, 0.25);

        await expect(prepareDiagnosticAudioPayload(hugeBlob, buf)).rejects.toThrow(
          "OfflineAudioContext is not supported by this browser.",
        );
      } finally {
        window.OfflineAudioContext = origOffline;
        winWithWebkit.webkitOfflineAudioContext = origWebkit;
      }
    });
  });
});
