import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { createMonoRenderedBuffer, installWebAudioBrowserSeams } from "../test/webAudioStubs";
import AudioAnalyzerDeck from "./AudioAnalyzerDeck";

/** Stub the parts of AudioBuffer the deck reads when rendering its summary. */
function stubAudioBuffer(overrides: Partial<AudioBuffer> = {}): AudioBuffer {
  return {
    numberOfChannels: 2,
    length: 48000,
    sampleRate: 48000,
    duration: 1,
    ...overrides,
  } as AudioBuffer;
}

describe("AudioAnalyzerDeck", () => {
  it("offers upload and microphone capture when no audio is loaded", () => {
    render(<AudioAnalyzerDeck onAnalysisComplete={vi.fn()} audioBuffer={null} onClear={vi.fn()} />);

    expect(screen.getByText(/STEP 1: IMPORT AUDIO SOURCE/i)).toBeInTheDocument();
    expect(screen.getByText(/Drag & drop your file here/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /OPEN ACOUSTIC MIC/i })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Reset Tape/i })).not.toBeInTheDocument();
  });

  it("summarizes a decoded buffer and clears it on request", () => {
    const onClear = vi.fn();
    render(
      <AudioAnalyzerDeck
        onAnalysisComplete={vi.fn()}
        audioBuffer={stubAudioBuffer({ numberOfChannels: 1, length: 96000, sampleRate: 44100 })}
        onClear={onClear}
      />,
    );

    expect(screen.getByText(/ACTIVE AUDIO SOURCE/i)).toBeInTheDocument();
    expect(screen.getByText(/Raw Audio Deck Ready/i)).toBeInTheDocument();
    expect(screen.getByText(/1 Channel \/ 96k Samples \/ 44100 Hz/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Reset Tape/i }));
    expect(onClear).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("transport-downsample-notice")).not.toBeInTheDocument();
  });

  it("displays a clear transport optimization notice when an oversized file was downsampled", () => {
    render(
      <AudioAnalyzerDeck
        onAnalysisComplete={vi.fn()}
        audioBuffer={stubAudioBuffer({ numberOfChannels: 2, length: 14171040, sampleRate: 48000 })}
        transportMeta={{
          downsampled: true,
          originalSizeBytes: 56_686_000,
          payloadSizeBytes: 9_447_404,
          sampleRateHz: 16000,
          truncatedDurationSec: null,
        }}
      />,
    );

    const notice = screen.getByTestId("transport-downsample-notice");
    expect(notice).toBeInTheDocument();
    expect(notice).toHaveTextContent(/Large file optimized for AI transport/i);
    expect(notice).toHaveTextContent(/9\.01 MB/i);
    expect(notice).toHaveTextContent(/16 kHz mono WAV/i);
    expect(notice).toHaveTextContent(/54\.06 MB/i);
    expect(notice).toHaveTextContent(/48000 Hz stereo audio is preserved locally/i);
    expect(notice).not.toHaveTextContent(/Sampled the first/i);
  });

  it("includes truncated duration detail in notice when track exceeded 7-minute preview cap", () => {
    render(
      <AudioAnalyzerDeck
        onAnalysisComplete={vi.fn()}
        audioBuffer={stubAudioBuffer({
          numberOfChannels: 1,
          length: 48000 * 600,
          sampleRate: 48000,
        })}
        transportMeta={{
          downsampled: true,
          originalSizeBytes: 60_000_000,
          payloadSizeBytes: 13_440_044,
          sampleRateHz: 16000,
          truncatedDurationSec: 420,
        }}
      />,
    );

    const notice = screen.getByTestId("transport-downsample-notice");
    expect(notice).toHaveTextContent(/Sampled the first 7:00 for AI listening/i);
    expect(notice).toHaveTextContent(/48000 Hz mono audio is preserved locally/i);
  });

  it("shows live resampling status while downsampling an oversized WAV and forwards DecodedAudioIntake", async () => {
    let resolveRender!: (buf: AudioBuffer) => void;
    const renderPromise = new Promise<AudioBuffer>((res) => {
      resolveRender = res;
    });

    const seams = installWebAudioBrowserSeams({
      offline: {
        onStartRendering: () => renderPromise,
      },
    });

    try {
      const onAnalysisComplete = vi.fn();
      const { container } = render(
        <AudioAnalyzerDeck onAnalysisComplete={onAnalysisComplete} audioBuffer={null} />,
      );
      const input = container.querySelector<HTMLInputElement>("#audio-file-input");
      if (!input) throw new Error("file input missing");

      const bigWav = new File([new Uint8Array(64)], "studio_take.wav", { type: "audio/wav" });
      Object.defineProperty(bigWav, "size", { value: 20 * 1024 * 1024 });

      fireEvent.change(input, { target: { files: [bigWav] } });

      // Assert live decode-stage resampling status while OfflineAudioContext.startRendering() is pending
      expect(
        await screen.findByText(
          /Downsampling 20 MB master to a 16 kHz mono preview for cloud AI transport/i,
        ),
      ).toBeInTheDocument();

      resolveRender(createMonoRenderedBuffer(1600, 16000, 0.2));

      await waitFor(() => {
        expect(onAnalysisComplete).toHaveBeenCalledTimes(1);
      });

      const [intake] = onAnalysisComplete.mock.calls[0] ?? [];
      expect(intake.request.features.fileName).toBe("studio_take.wav");
      expect(intake.request.features.sampleRate).toBe(48000);
      expect(intake.request.previewDownsampled).toBe(true);
      expect(intake.request.mimeType).toBe("audio/wav");
      expect(typeof intake.request.base64Audio).toBe("string");
      expect(intake.request.base64Audio.length).toBeGreaterThan(20);
      expect(intake.audioBuffer).toBe(seams.decodedBuffer);
      expect(intake.transportMeta).toEqual({
        downsampled: true,
        originalSizeBytes: 20 * 1024 * 1024,
        payloadSizeBytes: 44 + 1600 * 2,
        sampleRateHz: 16000,
        truncatedDurationSec: null,
      });
    } finally {
      seams.restore();
    }
  });

  it("resets loadingDetail on microphone stop so small recordings do not show stale downsampling text", async () => {
    let decodeResolve!: (buf: AudioBuffer) => void;
    const pendingDecode = new Promise<AudioBuffer>((res) => {
      decodeResolve = res;
    });
    const seams = installWebAudioBrowserSeams();
    const stopTrackMock = vi.fn();
    const mockStream = {
      getTracks: () => [{ stop: stopTrackMock } as unknown as MediaStreamTrack],
    } as unknown as MediaStream;

    Object.defineProperty(navigator, "mediaDevices", {
      value: { getUserMedia: vi.fn().mockResolvedValue(mockStream) },
      configurable: true,
      writable: true,
    });

    let recorderInstance: {
      onstop: (() => Promise<void>) | null;
      ondataavailable: ((e: { data: Blob }) => void) | null;
    } | null = null;
    class StubMediaRecorder {
      state = "recording";
      mimeType = "audio/webm";
      ondataavailable: ((e: { data: Blob }) => void) | null = null;
      onstop: (() => Promise<void>) | null = null;
      static isTypeSupported = vi.fn().mockReturnValue(true);
      constructor() {
        recorderInstance = this;
      }
      start = vi.fn();
      stop = vi.fn(() => {
        this.state = "inactive";
        this.ondataavailable?.({ data: new Blob([new Uint8Array(32)], { type: "audio/webm" }) });
        void this.onstop?.();
      });
    }
    window.MediaRecorder = StubMediaRecorder as unknown as typeof MediaRecorder;

    try {
      const onAnalysisComplete = vi.fn();
      const { container } = render(
        <AudioAnalyzerDeck onAnalysisComplete={onAnalysisComplete} audioBuffer={null} />,
      );
      const input = container.querySelector<HTMLInputElement>("#audio-file-input");
      if (!input) throw new Error("file input missing");

      // Step 1: Upload a >14 MB file so loadingDetail transitions to "Downsampling ..."
      const bigWav = new File([new Uint8Array(64)], "big.wav", { type: "audio/wav" });
      Object.defineProperty(bigWav, "size", { value: 20 * 1024 * 1024 });
      fireEvent.change(input, { target: { files: [bigWav] } });
      await waitFor(() => {
        expect(onAnalysisComplete).toHaveBeenCalledTimes(1);
      });

      // Step 2: Pause decodeAudioData on the subsequent small mic clip to inspect loadingDetail
      class PendingDecodeAudioContext {
        decodeAudioData = vi.fn().mockReturnValue(pendingDecode);
        close = vi.fn().mockResolvedValue(undefined);
      }
      window.AudioContext = PendingDecodeAudioContext as unknown as typeof AudioContext;

      fireEvent.click(screen.getByRole("button", { name: /OPEN ACOUSTIC MIC/i }));
      const stopBtn = await screen.findByRole("button", { name: /STOP AND ANALYZE/i });
      fireEvent.click(stopBtn);

      expect(
        await screen.findByText(
          /Reading digital frames, calculating levels, finding clipping peaks/i,
        ),
      ).toBeInTheDocument();
      expect(screen.queryByText(/Downsampling/i)).not.toBeInTheDocument();
      expect(recorderInstance).not.toBeNull();

      decodeResolve(seams.decodedBuffer);
      await waitFor(() => {
        expect(onAnalysisComplete).toHaveBeenCalledTimes(2);
      });
    } finally {
      seams.restore();
    }
  });

  it("surfaces a decode error message when corrupt audio fails Web Audio decoding", async () => {
    const origAudioCtx = window.AudioContext;
    class FailingAudioContext {
      decodeAudioData = vi.fn().mockRejectedValue(new DOMException("EncodingError"));
      close = vi.fn().mockResolvedValue(undefined);
    }
    window.AudioContext = FailingAudioContext as unknown as typeof AudioContext;

    try {
      const onAnalysisComplete = vi.fn();
      const { container } = render(
        <AudioAnalyzerDeck onAnalysisComplete={onAnalysisComplete} audioBuffer={null} />,
      );
      const input = container.querySelector<HTMLInputElement>("#audio-file-input");
      if (!input) throw new Error("file input missing");

      const corruptWav = new File([new Uint8Array([0, 1, 2, 3])], "corrupt.wav", {
        type: "audio/wav",
      });
      fireEvent.change(input, { target: { files: [corruptWav] } });

      expect(await screen.findByText(/Could not decode audio data/i)).toBeInTheDocument();
      expect(onAnalysisComplete).not.toHaveBeenCalled();
    } finally {
      window.AudioContext = origAudioCtx;
    }
  });

  it("rejects a file that is not audio without calling back", async () => {
    const onAnalysisComplete = vi.fn();
    const { container } = render(
      <AudioAnalyzerDeck
        onAnalysisComplete={onAnalysisComplete}
        audioBuffer={null}
        onClear={vi.fn()}
      />,
    );

    const input = container.querySelector<HTMLInputElement>("#audio-file-input");
    if (!input) throw new Error("file input not rendered");

    const notAudio = new File(["definitely not audio"], "notes.txt", { type: "text/plain" });
    fireEvent.change(input, { target: { files: [notAudio] } });

    expect(await screen.findByText(/Invalid file type/i)).toBeInTheDocument();
    await waitFor(() => {
      expect(onAnalysisComplete).not.toHaveBeenCalled();
    });
  });

  it("does not render Reset Tape button when onClear is not provided", () => {
    render(<AudioAnalyzerDeck onAnalysisComplete={vi.fn()} audioBuffer={stubAudioBuffer()} />);
    expect(screen.queryByRole("button", { name: /Reset Tape/i })).not.toBeInTheDocument();
  });

  it("resets file input value to allow re-uploading the same file", async () => {
    const { container } = render(
      <AudioAnalyzerDeck onAnalysisComplete={vi.fn()} audioBuffer={null} />,
    );

    const input = container.querySelector<HTMLInputElement>("#audio-file-input");
    if (!input) throw new Error("file input not rendered");

    const notAudio = new File(["not audio"], "test.txt", { type: "text/plain" });
    Object.defineProperty(input, "value", {
      writable: true,
      value: "C:\\fakepath\\test.txt",
    });

    fireEvent.change(input, { target: { files: [notAudio] } });
    expect(input.value).toBe("");
  });

  it("cleans up microphone tracks when unmounting during active recording", async () => {
    const stopTrackMock = vi.fn();
    const mockTrack = { stop: stopTrackMock } as unknown as MediaStreamTrack;
    const mockStream = {
      getTracks: () => [mockTrack],
    } as unknown as MediaStream;

    Object.defineProperty(navigator, "mediaDevices", {
      value: {
        getUserMedia: vi.fn().mockResolvedValue(mockStream),
      },
      configurable: true,
      writable: true,
    });

    class MockMediaRecorder {
      state = "recording";
      start = vi.fn();
      stop = vi.fn();
      ondataavailable = null;
      onstop = null;
      static isTypeSupported = vi.fn().mockReturnValue(true);
    }
    window.MediaRecorder = MockMediaRecorder as unknown as typeof MediaRecorder;

    const { unmount } = render(
      <AudioAnalyzerDeck onAnalysisComplete={vi.fn()} audioBuffer={null} />,
    );

    const recordBtn = screen.getByRole("button", { name: /OPEN ACOUSTIC MIC/i });
    fireEvent.click(recordBtn);

    await waitFor(() => {
      expect(screen.getByText(/RECORDING RAW AUDIO/i)).toBeInTheDocument();
    });

    unmount();

    expect(stopTrackMock).toHaveBeenCalledTimes(1);
  });
});
