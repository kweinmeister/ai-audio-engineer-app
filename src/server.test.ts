// @vitest-environment node
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { Part } from "@google/genai";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApiApp, type GeminiModelsBoundary, parseServerPort, resolveApiKey } from "../server";
import {
  AnalyzeResponseSchema,
  type AudioFeatures,
  DEFAULT_GEMINI_MODEL,
  DEFAULT_MASTERING_PLAN,
  RefineResponseSchema,
} from "./types";

const VALID_FEATURES: AudioFeatures = {
  duration: 295.23,
  sampleRate: 48000,
  maxVolumeDb: -5.3,
  avgVolumeDb: -22.8,
  estimatedNoiseFloorDb: -86.9,
  clippingDetected: false,
  frequencyPeaks: [970, 1941, 2911, 5823],
  fileName: "voice-norm-eev3-50p-bg-m-music-m.wav",
  fileSize: 56_686_000,
  mimeType: "audio/wav",
};

const VALID_MODEL_ANALYSIS = {
  score: 84,
  critique: {
    hiss: "Minimal tape hiss.",
    hum: "No 50/60 Hz hum.",
    clipping: "Clean peaks.",
    dynamicRange: "Steady spoken-word delivery.",
    generalComments: "Clean narration.",
  },
  masteringPlan: DEFAULT_MASTERING_PLAN,
  reportMarkdown: "### Summary\n- Clean capture.",
};

async function startEphemeralTestServer(
  models: GeminiModelsBoundary,
  modelName = DEFAULT_GEMINI_MODEL,
) {
  const app = createApiApp({ models, modelName });
  const server = await new Promise<Server>((resolve) => {
    // Bind strictly to loopback 127.0.0.1 ephemeral port per secure testing rules
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

describe("server HTTP seam & conformance", () => {
  let cleanupServer: (() => Promise<void>) | null = null;

  afterEach(async () => {
    if (cleanupServer) {
      await cleanupServer();
      cleanupServer = null;
    }
    vi.restoreAllMocks();
  });

  describe("parseServerPort", () => {
    it.each([
      { raw: undefined, expected: 3000, label: "undefined" },
      { raw: "", expected: 3000, label: "empty string" },
      { raw: "   ", expected: 3000, label: "whitespace" },
      { raw: "abc", expected: 3000, label: "non-numeric" },
      { raw: "8080abc", expected: 3000, label: "trailing letters" },
      { raw: "3.14", expected: 3000, label: "decimal float" },
      { raw: "0", expected: 3000, label: "zero below min port" },
      { raw: "-8080", expected: 3000, label: "negative integer" },
      { raw: "65536", expected: 3000, label: "above max TCP port 65535" },
      { raw: "1", expected: 1, label: "min valid port 1" },
      { raw: "8080", expected: 8080, label: "Cloud Run default 8080" },
      { raw: " 65535 ", expected: 65535, label: "max valid port 65535 with whitespace" },
    ])("parses $label ($raw) -> $expected", ({ raw, expected }) => {
      expect(parseServerPort(raw)).toBe(expected);
    });
  });

  describe("resolveApiKey", () => {
    it.each([
      { raw: undefined, expected: undefined, label: "undefined" },
      { raw: "", expected: undefined, label: "empty string" },
      { raw: "   \t\n ", expected: undefined, label: "whitespace-only string" },
      { raw: "  secret-key-123  ", expected: "secret-key-123", label: "trimmed non-empty key" },
    ])("normalizes $label", ({ raw, expected }) => {
      expect(resolveApiKey(raw)).toBe(expected);
    });
  });

  describe("GET /api/config", () => {
    it("returns the configured Gemini model identifier", async () => {
      const generateContent = vi.fn();
      const srv = await startEphemeralTestServer({ generateContent }, "gemini-4-hydrogen");
      cleanupServer = srv.close;

      const res = await fetch(`${srv.baseUrl}/api/config`);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ model: "gemini-4-hydrogen" });
      expect(generateContent).not.toHaveBeenCalled();
    });
  });

  describe("POST /api/analyze", () => {
    it.each([
      { previewDownsampled: false, expectsNote: false },
      { previewDownsampled: true, expectsNote: true },
    ])(
      "validates request, forwards inline audio (previewDownsampled=$previewDownsampled), and returns schema-conformant JSON",
      async ({ previewDownsampled, expectsNote }) => {
        const generateContent = vi.fn().mockResolvedValue({
          text: JSON.stringify(VALID_MODEL_ANALYSIS),
        });
        const srv = await startEphemeralTestServer({ generateContent }, "gemini-4-hydrogen");
        cleanupServer = srv.close;

        const res = await fetch(`${srv.baseUrl}/api/analyze`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            features: VALID_FEATURES,
            base64Audio: "UklGRg==",
            mimeType: "audio/wav",
            previewDownsampled,
          }),
        });

        expect(res.status).toBe(200);
        const body = await res.json();
        expect(AnalyzeResponseSchema.safeParse(body).success).toBe(true);
        expect(body.model).toBe("gemini-4-hydrogen");

        const callArg = generateContent.mock.calls[0]?.[0];
        expect(callArg?.model).toBe("gemini-4-hydrogen");
        const parts = callArg?.contents as Part[];
        expect(parts).toHaveLength(2);
        expect(parts[0]).toEqual({
          inlineData: { mimeType: "audio/wav", data: "UklGRg==" },
        });
        const promptText = parts[1]?.text ?? "";
        if (expectsNote) {
          expect(promptText).toContain("anti-alias resampled to 16 kHz mono");
          expect(promptText).toContain("full-resolution 48000 Hz master buffer");
        } else {
          expect(promptText).not.toContain("anti-alias resampled to 16 kHz mono");
        }
      },
    );

    it("returns 400 when request payload violates AnalyzeRequestSchema", async () => {
      const generateContent = vi.fn();
      const srv = await startEphemeralTestServer({ generateContent });
      cleanupServer = srv.close;

      const res = await fetch(`${srv.baseUrl}/api/analyze`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ features: { duration: -5 } }),
      });

      expect(res.status).toBe(400);
      const errJson = await res.json();
      expect(errJson.error).toBe("Invalid audio analysis request payload.");
      expect(generateContent).not.toHaveBeenCalled();
    });

    it.each([
      {
        label: "empty text from Gemini",
        modelResult: { text: "" },
        expectedErrorSubstring: "No diagnostic response generated from Gemini API.",
      },
      {
        label: "out-of-bounds DSP score (150 > 100) rejected by server Zod conformance check",
        modelResult: { text: JSON.stringify({ ...VALID_MODEL_ANALYSIS, score: 150 }) },
        expectedErrorSubstring: "",
      },
    ])("returns 500 when $label", async ({ modelResult, expectedErrorSubstring }) => {
      const generateContent = vi.fn().mockResolvedValue(modelResult);
      const srv = await startEphemeralTestServer({ generateContent });
      cleanupServer = srv.close;

      const res = await fetch(`${srv.baseUrl}/api/analyze`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ features: VALID_FEATURES }),
      });

      expect(res.status).toBe(500);
      const errJson = await res.json();
      expect(typeof errJson.error).toBe("string");
      if (expectedErrorSubstring) {
        expect(errJson.error).toContain(expectedErrorSubstring);
      }
    });
  });

  describe("POST /api/refine", () => {
    it("validates refinement request, includes optional critique context, and returns schema-conformant plan", async () => {
      const updatedPlan = { ...DEFAULT_MASTERING_PLAN, gainDb: 3.0, highpassHz: 75 };
      const generateContent = vi.fn().mockResolvedValue({
        text: JSON.stringify({ masteringPlan: updatedPlan }),
      });
      const srv = await startEphemeralTestServer({ generateContent }, "gemini-4-hydrogen");
      cleanupServer = srv.close;

      const res = await fetch(`${srv.baseUrl}/api/refine`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          currentPlan: DEFAULT_MASTERING_PLAN,
          userFeedback: "Make spoken voice louder and cleaner",
          critique: VALID_MODEL_ANALYSIS.critique,
        }),
      });

      expect(res.status).toBe(200);
      const body = await res.json();
      expect(RefineResponseSchema.safeParse(body).success).toBe(true);
      expect(body.masteringPlan.gainDb).toBe(3.0);

      const sentPrompt = generateContent.mock.calls[0]?.[0]?.contents as string;
      expect(sentPrompt).toContain("Make spoken voice louder and cleaner");
      expect(sentPrompt).toContain("Initial acoustic findings:");
    });

    it("returns 400 on empty userFeedback and 500 on out-of-bounds Gemini DSP output", async () => {
      const generateContent = vi.fn().mockResolvedValue({
        text: JSON.stringify({
          masteringPlan: { ...DEFAULT_MASTERING_PLAN, gainDb: 99 },
        }),
      });
      const srv = await startEphemeralTestServer({ generateContent });
      cleanupServer = srv.close;

      const badReq = await fetch(`${srv.baseUrl}/api/refine`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ currentPlan: DEFAULT_MASTERING_PLAN, userFeedback: "" }),
      });
      expect(badReq.status).toBe(400);
      expect(generateContent).not.toHaveBeenCalled();

      const badModelOutput = await fetch(`${srv.baseUrl}/api/refine`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          currentPlan: DEFAULT_MASTERING_PLAN,
          userFeedback: "Boost volume to +99 dB",
        }),
      });
      expect(badModelOutput.status).toBe(500);
    });
  });
});
