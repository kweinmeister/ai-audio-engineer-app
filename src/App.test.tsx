import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import { installWebAudioBrowserSeams } from "./test/webAudioStubs";
import type { AnalyzeResponse } from "./types";

const MOCK_ANALYZE_RESPONSE: AnalyzeResponse = {
  score: 84,
  model: "gemini-4-hydrogen",
  critique: {
    hiss: "Minimal high-frequency hiss at -86.9 dBFS.",
    hum: "No 50/60 Hz hum detected.",
    clipping: "Clean peaks at -5.3 dBFS.",
    dynamicRange: "Consistent spoken-word delivery.",
    generalComments: "Well-captured narration with mild 1.2 kHz room boxiness.",
  },
  masteringPlan: {
    gainDb: 4.5,
    highpassHz: 80,
    lowpassHz: 19500,
    eq: {
      bass: { hz: 100, gain: 1.0 },
      mid: { hz: 1200, gain: -1.5 },
      treble: { hz: 10000, gain: 1.5 },
    },
    compressorThreshold: -22,
    compressorRatio: 2.5,
    planDescription: "Gentle 80 Hz low-cut, subtle 1.2 kHz room cut, and 2.5:1 leveling.",
  },
  reportMarkdown: "### Mastering Summary\n- Applied 80 Hz high-pass filter.",
};

describe("App end-to-end seam integration", () => {
  let restoreWebAudio: (() => void) | null = null;

  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
    vi.stubGlobal(
      "requestAnimationFrame",
      vi.fn(() => 1),
    );
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    HTMLCanvasElement.prototype.getContext = vi.fn().mockReturnValue({
      clearRect: vi.fn(),
      fillRect: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      stroke: vi.fn(),
      createLinearGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
    }) as unknown as typeof HTMLCanvasElement.prototype.getContext;
    restoreWebAudio = installWebAudioBrowserSeams().restore;
  });

  afterEach(() => {
    restoreWebAudio?.();
    restoreWebAudio = null;
    vi.restoreAllMocks();
  });

  it("shows live downsampled upload status while pending, then renders critique, score, and DSP plan", async () => {
    let resolveAnalyze!: (value: Response) => void;
    const analyzePromise = new Promise<Response>((res) => {
      resolveAnalyze = res;
    });

    const mockFetch = vi.mocked(fetch);
    mockFetch.mockImplementation((input) => {
      if (input === "/api/config") {
        return Promise.resolve({
          ok: true,
          json: async () => ({ model: "gemini-4-hydrogen" }),
        } as Response);
      }
      if (input === "/api/analyze") {
        return analyzePromise;
      }
      throw new Error(`Unexpected fetch URL: ${String(input)}`);
    });

    const { container } = render(<App />);
    const fileInput = container.querySelector<HTMLInputElement>("#audio-file-input");
    if (!fileInput) throw new Error("Missing #audio-file-input");

    const largeWav = new File([new Uint8Array(64)], "narration_take.wav", { type: "audio/wav" });
    Object.defineProperty(largeWav, "size", { value: 56_686_000 });

    fireEvent.change(fileInput, { target: { files: [largeWav] } });

    expect(await screen.findByTestId("transport-downsample-notice")).toHaveTextContent(
      /54\.06 MB/i,
    );
    expect(screen.getByTestId("analysis-in-progress-panel")).toHaveTextContent(
      /ANALYZING ACOUSTIC PROFILE WITH GEMINI-4-HYDROGEN/i,
    );
    expect(screen.queryByText(/NO ANALYTICAL DATA FOUND/i)).not.toBeInTheDocument();

    resolveAnalyze({
      ok: true,
      json: async () => MOCK_ANALYZE_RESPONSE,
    } as Response);

    expect(await screen.findByText("84/100")).toBeInTheDocument();
    expect(
      screen.getByText(/Well-captured narration with mild 1\.2 kHz room boxiness/i),
    ).toBeInTheDocument();
    expect(screen.getByTestId("gemini-model-badge")).toHaveTextContent(
      "Gemini AI Model: gemini-4-hydrogen",
    );
    expect(screen.getByText(/Gentle 80 Hz low-cut, subtle 1\.2 kHz room cut/i)).toBeInTheDocument();
  });

  it("surfaces backend errors and recovers via Retry Analysis without re-uploading file", async () => {
    const mockFetch = vi.mocked(fetch);
    let analyzeAttempts = 0;
    mockFetch.mockImplementation((input) => {
      if (input === "/api/config") {
        return Promise.resolve({
          ok: true,
          json: async () => ({ model: "gemini-4-hydrogen" }),
        } as Response);
      }
      if (input === "/api/analyze") {
        analyzeAttempts += 1;
        if (analyzeAttempts === 1) {
          return Promise.resolve({
            ok: false,
            status: 503,
            json: async () => {
              throw new SyntaxError("Service Unavailable");
            },
          } as unknown as Response);
        }
        return Promise.resolve({
          ok: true,
          json: async () => MOCK_ANALYZE_RESPONSE,
        } as Response);
      }
      throw new Error(`Unexpected fetch URL: ${String(input)}`);
    });

    const { container } = render(<App />);
    const fileInput = container.querySelector<HTMLInputElement>("#audio-file-input");
    if (!fileInput) throw new Error("Missing #audio-file-input");

    const wavFile = new File([new Uint8Array(64)], "vocal.wav", { type: "audio/wav" });

    fireEvent.change(fileInput, { target: { files: [wavFile] } });

    const errorBanner = await screen.findByTestId("analysis-error-banner");
    expect(errorBanner).toHaveTextContent("Analysis server error (HTTP 503).");
    expect(screen.getByText(/AI DIAGNOSTIC REQUEST FAILED/i)).toBeInTheDocument();
    expect(analyzeAttempts).toBe(1);

    fireEvent.click(screen.getByRole("button", { name: /^Retry Analysis$/i }));

    expect(await screen.findByText("84/100")).toBeInTheDocument();
    expect(screen.queryByTestId("analysis-error-banner")).not.toBeInTheDocument();
    expect(analyzeAttempts).toBe(2);

    fireEvent.click(screen.getByRole("button", { name: /Reset Deck/i }));
    expect(await screen.findByText(/STEP 1: IMPORT AUDIO SOURCE/i)).toBeInTheDocument();
  });

  it("aborts in-flight /api/analyze on Reset Deck and ignores stale late responses", async () => {
    let resolveStaleAnalyze!: (value: Response) => void;
    let capturedSignal: AbortSignal | undefined;
    const stalePromise = new Promise<Response>((res) => {
      resolveStaleAnalyze = res;
    });

    const mockFetch = vi.mocked(fetch);
    mockFetch.mockImplementation((input, init) => {
      if (input === "/api/config") {
        return Promise.resolve({
          ok: true,
          json: async () => ({ model: "gemini-4-hydrogen" }),
        } as Response);
      }
      if (input === "/api/analyze") {
        capturedSignal = init?.signal ?? undefined;
        return stalePromise;
      }
      throw new Error(`Unexpected fetch URL: ${String(input)}`);
    });

    const { container } = render(<App />);
    const fileInput = container.querySelector<HTMLInputElement>("#audio-file-input");
    if (!fileInput) throw new Error("Missing #audio-file-input");

    const wavFile = new File([new Uint8Array(64)], "stale.wav", { type: "audio/wav" });
    fireEvent.change(fileInput, { target: { files: [wavFile] } });

    expect(await screen.findByTestId("analysis-in-progress-panel")).toBeInTheDocument();
    expect(capturedSignal?.aborted).toBe(false);

    // Act: Reset deck while /api/analyze is still in flight
    fireEvent.click(screen.getByRole("button", { name: /Reset Deck/i }));
    expect(capturedSignal?.aborted).toBe(true);
    expect(await screen.findByText(/STEP 1: IMPORT AUDIO SOURCE/i)).toBeInTheDocument();

    // Late resolution from the cancelled request must not repopulate score or critique
    await act(async () => {
      resolveStaleAnalyze({
        ok: true,
        json: async () => MOCK_ANALYZE_RESPONSE,
      } as Response);
      await Promise.resolve();
    });

    expect(screen.queryByText("84/100")).not.toBeInTheDocument();
    expect(screen.queryByTestId("analysis-error-banner")).not.toBeInTheDocument();
  });
});
