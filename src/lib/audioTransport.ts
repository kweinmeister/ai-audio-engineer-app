/**
 * Client-side transport preparation for cloud AI audio analysis.
 *
 * Keeps small audio files untouched while anti-alias resampling oversized files
 * (> 14 MB) to a 16 kHz 16-bit mono WAV preview via OfflineAudioContext so uploads
 * stay safely within Cloud Run and Gemini inline payload limits.
 */

import type { DiagnosticTransportMeta } from "../types";
import { encodeWav } from "./audioExport";

/** Maximum raw audio file size (14 MB -> ~18.7 MB base64) sent untouched inline to /api/analyze. */
export const MAX_INLINE_AUDIO_BYTES = 14 * 1024 * 1024;

/** Target mono sample rate matching Gemini's 16 kHz internal audio tokenizer. */
export const DIAGNOSTIC_SAMPLE_RATE = 16000;

/** Cap diagnostic preview at 7 minutes (~12.8 MB raw / ~17.1 MB base64 at 16 kHz 16-bit mono). */
export const MAX_DIAGNOSTIC_DURATION_SEC = 420;

export interface PreparedDiagnosticAudio extends DiagnosticTransportMeta {
  blob: Blob;
  mimeType: string;
}

/**
 * Prepare an audio payload safe for cloud HTTP transport to Gemini.
 * Files at or below MAX_INLINE_AUDIO_BYTES are sent untouched; larger files are
 * anti-alias resampled via OfflineAudioContext to 16 kHz 16-bit mono WAV.
 */
export async function prepareDiagnosticAudioPayload(
  file: Blob,
  decodedBuffer: AudioBuffer,
  fallbackMimeType = "audio/wav",
): Promise<PreparedDiagnosticAudio> {
  const effectiveMimeType = file.type || fallbackMimeType || "audio/wav";
  if (file.size <= MAX_INLINE_AUDIO_BYTES) {
    return {
      blob: file,
      mimeType: effectiveMimeType,
      downsampled: false,
      originalSizeBytes: file.size,
      payloadSizeBytes: file.size,
      sampleRateHz: decodedBuffer.sampleRate,
      truncatedDurationSec: null,
    };
  }

  const OfflineCtxClass =
    window.OfflineAudioContext ||
    (window as unknown as { webkitOfflineAudioContext: typeof OfflineAudioContext })
      .webkitOfflineAudioContext;

  if (!OfflineCtxClass) {
    throw new Error("OfflineAudioContext is not supported by this browser.");
  }

  const targetDurationSec = Math.min(decodedBuffer.duration, MAX_DIAGNOSTIC_DURATION_SEC);
  const truncatedDurationSec =
    decodedBuffer.duration > MAX_DIAGNOSTIC_DURATION_SEC ? MAX_DIAGNOSTIC_DURATION_SEC : null;
  const targetFrames = Math.max(1, Math.round(targetDurationSec * DIAGNOSTIC_SAMPLE_RATE));

  const offlineCtx = new OfflineCtxClass(1, targetFrames, DIAGNOSTIC_SAMPLE_RATE);
  const source = offlineCtx.createBufferSource();
  source.buffer = decodedBuffer;
  source.connect(offlineCtx.destination);
  source.start(0, 0, targetDurationSec);

  const renderedMono = await offlineCtx.startRendering();
  const wavBlob = encodeWav(renderedMono, { bitDepth: 16, dither: true });

  return {
    blob: wavBlob,
    mimeType: "audio/wav",
    downsampled: true,
    originalSizeBytes: file.size,
    payloadSizeBytes: wavBlob.size,
    sampleRateHz: DIAGNOSTIC_SAMPLE_RATE,
    truncatedDurationSec,
  };
}

/**
 * Encode a Blob or File as a raw base64 string (without data-URL prefix).
 */
export function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const resultString = reader.result as string;
      const base64Index = resultString.indexOf(",") + 1;
      resolve(resultString.substring(base64Index));
    };
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}
