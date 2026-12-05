import path from "node:path";
import { GoogleGenAI, type Part } from "@google/genai";
import dotenv from "dotenv";
import express, { type Request, type Response } from "express";
import { getErrorMessage } from "./src/lib/errors";
import { ANALYZE_RESPONSE_SCHEMA, REFINE_RESPONSE_SCHEMA } from "./src/lib/geminiSchema";
import {
  AnalyzeRequestSchema,
  AnalyzeResponseSchema,
  DEFAULT_GEMINI_MODEL,
  RefineRequestSchema,
  RefineResponseSchema,
} from "./src/types";

dotenv.config();

export interface GeminiModelsBoundary {
  generateContent(params: {
    model: string;
    contents: Part[] | string;
    config?: {
      responseMimeType?: string;
      responseSchema?: unknown;
    };
  }): Promise<{ text?: string }>;
}

/**
 * Parse a valid TCP port (1..65535) from an environment string, defaulting to 3000.
 */
export function parseServerPort(rawPort?: string): number {
  const trimmed = rawPort?.trim() ?? "";
  if (!/^\d+$/.test(trimmed)) {
    return 3000;
  }
  const parsed = Number(trimmed);
  return Number.isInteger(parsed) && parsed >= 1 && parsed <= 65535 ? parsed : 3000;
}

/**
 * Normalize an API key environment variable, treating empty or whitespace-only values as unset.
 */
export function resolveApiKey(rawKey?: string): string | undefined {
  const trimmed = rawKey?.trim();
  return trimmed ? trimmed : undefined;
}

/**
 * Build the Express application with JSON body limits and /api/* routes.
 */
export function createApiApp(deps: {
  models: GeminiModelsBoundary;
  modelName: string;
}): express.Express {
  const { models, modelName } = deps;
  const app = express();

  // Set limits large enough for base64 sound payloads
  app.use(express.json({ limit: "50mb" }));
  app.use(express.urlencoded({ limit: "50mb", extended: true }));

  // API Config route: Expose dynamic server runtime configuration
  app.get("/api/config", (_req: Request, res: Response) => {
    res.json({ model: modelName });
  });

  // API Analyze route
  app.post("/api/analyze", async (req: Request, res: Response) => {
    try {
      const parsedRequest = AnalyzeRequestSchema.safeParse(req.body);
      if (!parsedRequest.success) {
        return res.status(400).json({
          error: "Invalid audio analysis request payload.",
          details: parsedRequest.error.flatten(),
        });
      }

      const { features, base64Audio, mimeType, previewDownsampled } = parsedRequest.data;
      console.log(
        `Analyzing audio file: ${features.fileName} (${features.fileSize} bytes${previewDownsampled ? ", 16kHz mono transport preview" : ""})`,
      );

      // Assemble content parts
      const parts: Part[] = [];

      // If we got raw audio as base64, include it so Gemini can naturally review / hear sound problems
      if (base64Audio && mimeType) {
        parts.push({
          inlineData: {
            mimeType: mimeType,
            data: base64Audio,
          },
        });
      }

      const transportNote = previewDownsampled
        ? `\nNote: The attached audio preview was anti-alias resampled to 16 kHz mono for network transport, while the statistical measurements above were extracted from the full-resolution ${features.sampleRate} Hz master buffer. Rely on the full-resolution measurements above when judging ultrasonic/high-treble extension, low-pass filtering, and 10 kHz treble EQ.\n`
        : "";

      // Add detailed analytical instruction
      parts.push({
        text: `You are an expert Audio Mastering and Mixing Engineer operating a professional acoustic diagnostic suite.
Analyze this recording and return an accurate critique and correctional mastering plan.

Here are the audio statistical measurements analyzed from the reader engine:
- Filename: ${features.fileName}
- Duration: ${features.duration.toFixed(2)} seconds
- Sample Rate: ${features.sampleRate} Hz
- Peak Amplitude (Volume): ${features.maxVolumeDb.toFixed(2)} dBFS
- Average Loudness (Volume): ${features.avgVolumeDb.toFixed(2)} dBFS
- Extracted Noise Floor: ${features.estimatedNoiseFloorDb.toFixed(2)} dBFS
- Digital Clipping Detected: ${features.clippingDetected ? "YES" : "NO"}
- Sensed Frequency Peak Bands: ${features.frequencyPeaks.join(", ")} Hz
${transportNote}
TARGET INDUSTRY STANDARDS:
- Streaming Platforms: Target ~ -14 LUFS with -1.0 dBFS True Peak ceiling.
- Podcasts and Spoken Word (AES TD1004): Target -16 LUFS (stereo) / -19 LUFS (mono), highpass low-cut at 60-100 Hz.
- Broadcast Delivery (EBU R128): Target -23 LUFS.
- Mastering EQ: Prioritize gentle, broad musical moves (typically ±1 to ±4 dB; up to ±8 dB for corrective recovery).
- Dynamics: Prioritize transparent leveling (ratio 1.5:1 to 3:1, threshold -15 to -30 dBFS).

TASK:
1. Provide a professional assessment score (0-100) reflecting recording quality (background noise, mic proximity, frequency balance).
2. Critique key acoustic items: high-frequency noise (hiss), low-frequency resonance/sub hum (hum), saturation (clipping), volume stability (dynamic range), and raw room comments.
3. Design a targeted corrective Mastering Plan containing precise Web Audio API DSP parameters to clean, boost, and polish this audio.
4. Provide a beautifully written Markdown Report summarizing findings and explains how the mastering chain solves the issues. Format with markdown headings (###), bullet points (- ), and numbered lists (1. ). Write in natural, professional sentence case (do NOT write in ALL CAPS or emit literal escaped sequences like \\N).`,
      });

      const result = await models.generateContent({
        model: modelName,
        contents: parts,
        config: {
          responseMimeType: "application/json",
          responseSchema: ANALYZE_RESPONSE_SCHEMA,
        },
      });

      if (!result.text) {
        throw new Error("No diagnostic response generated from Gemini API.");
      }

      const cleanJson = JSON.parse(result.text.trim());
      const validatedResponse = AnalyzeResponseSchema.parse({
        ...cleanJson,
        model: modelName,
      });
      res.json(validatedResponse);
    } catch (error) {
      console.error("Gemini audio analysis error:", error);
      res.status(500).json({
        error: getErrorMessage(error, "Failed to process audio analysis via Gemini."),
      });
    }
  });

  // API Refine route
  app.post("/api/refine", async (req: Request, res: Response) => {
    try {
      const parsedRequest = RefineRequestSchema.safeParse(req.body);
      if (!parsedRequest.success) {
        return res.status(400).json({
          error: "Invalid mastering refinement request payload.",
          details: parsedRequest.error.flatten(),
        });
      }

      const { currentPlan, userFeedback, critique } = parsedRequest.data;
      console.log(`Refining mastering plan based on feedback: "${userFeedback}"`);

      const prompt = `You are an expert Audio Mastering and Mixing Engineer.
We want to adjust our current Web Audio API DSP mastering plan parameters according to custom user instructions.

Current Mastering Parameters:
- Volume Makeup Gain: ${currentPlan.gainDb} dB
- High-Pass Filter (Low Cut): ${currentPlan.highpassHz} Hz
- Low-Pass Filter (High Cut): ${currentPlan.lowpassHz} Hz
- Bass EQ: ${currentPlan.eq.bass.hz} Hz, Gain: ${currentPlan.eq.bass.gain} dB
- Midrange EQ: ${currentPlan.eq.mid.hz} Hz, Gain: ${currentPlan.eq.mid.gain} dB
- Treble EQ: ${currentPlan.eq.treble.hz} Hz, Gain: ${currentPlan.eq.treble.gain} dB
- Compressor Threshold: ${currentPlan.compressorThreshold} dB, Ratio: ${currentPlan.compressorRatio}
- Current explanation: ${currentPlan.planDescription}

${critique ? `Initial acoustic findings:\n- Hiss: ${critique.hiss}\n- Hum: ${critique.hum}\n- Dynamic Range: ${critique.dynamicRange}` : ""}

User Adjustment Instructions:
"${userFeedback}"

TASK:
Recalculate the parameters to perfectly accommodate the user's feedback.
- If they ask for "more warm/bassy", boost the eq.bass.gain and/or lower the lowpassHz slightly.
- If they ask for "cleaner", check hum/hiss and adjust filters.
- If they ask for "louder", boost gainDb or compress more.
- Set appropriate dB limits (EQ gains between -10dB and +10dB, gainDb between -12dB and +12dB).
- Return the updated mastering plan parameters along with a refined explanation summarizing these changes.`;

      const result = await models.generateContent({
        model: modelName,
        contents: prompt,
        config: {
          responseMimeType: "application/json",
          responseSchema: REFINE_RESPONSE_SCHEMA,
        },
      });

      if (!result.text) {
        throw new Error("No refinement response generated from Gemini API.");
      }

      const cleanJson = JSON.parse(result.text.trim());
      const validatedResponse = RefineResponseSchema.parse(cleanJson);
      res.json(validatedResponse);
    } catch (error) {
      console.error("Gemini refinement error:", error);
      res.status(500).json({
        error: getErrorMessage(error, "Failed to refine mastering plan via Gemini."),
      });
    }
  });

  return app;
}

async function startServer() {
  const ai = new GoogleGenAI({
    apiKey: resolveApiKey(process.env.GEMINI_API_KEY),
    httpOptions: {
      headers: {
        "User-Agent": "aistudio-build",
      },
    },
  });
  const modelName = process.env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL;
  const app = createApiApp({ models: ai.models, modelName });
  const PORT = parseServerPort(process.env.PORT);
  const HOST =
    process.env.HOST || (process.env.NODE_ENV === "production" ? "0.0.0.0" : "127.0.0.1");

  // Client-Side setup (express static in production, vite in development)
  if (process.env.NODE_ENV !== "production") {
    console.log("Setting up Vite dev server middleware...");
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    console.log("Serving production static built assets...");
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("{*splat}", (_req: Request, res: Response) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  app.listen(PORT, HOST, () => {
    console.log(`Server listening at http://${HOST}:${PORT}`);
  });
}

if (!process.env.VITEST) {
  startServer();
}
