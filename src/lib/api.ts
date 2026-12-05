/**
 * Provide client networking functions for communicating with backend Gemini audio analysis
 * and mastering refinement endpoints, validated with Zod schemas.
 */

import type { z } from "zod";
import {
  type AnalyzeRequest,
  type AnalyzeResponse,
  AnalyzeResponseSchema,
  type AppConfig,
  AppConfigSchema,
  type AudioCritique,
  DEFAULT_GEMINI_MODEL,
  type MasteringPlan,
  type RefineResponse,
  RefineResponseSchema,
} from "../types";
import { getErrorMessage } from "./errors";

const ANALYZE_TIMEOUT_MS = 90_000;
const REFINE_TIMEOUT_MS = 60_000;

function isTimeoutOrAbortError(error: unknown): boolean {
  return (
    error instanceof DOMException && (error.name === "TimeoutError" || error.name === "AbortError")
  );
}

async function postJson<T>(
  url: string,
  payload: unknown,
  schema: z.ZodType<T>,
  options: {
    timeoutMs: number;
    errorLabel: string;
    externalSignal?: AbortSignal;
  },
): Promise<T> {
  const { timeoutMs, errorLabel, externalSignal } = options;
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const signal = externalSignal ? AbortSignal.any([timeoutSignal, externalSignal]) : timeoutSignal;

  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal,
      body: JSON.stringify(payload),
    });

    if (!response.ok) {
      let errorMessage = response.status
        ? `${errorLabel} server error (HTTP ${response.status}).`
        : `${errorLabel} server error.`;
      try {
        const errData = await response.json();
        if (errData?.error) {
          errorMessage = errData.error;
        }
      } catch (_jsonErr) {
        // Fall back to default message if JSON parsing fails
      }
      throw new Error(errorMessage);
    }

    const rawJson = await response.json();
    return schema.parse(rawJson);
  } catch (error) {
    if (externalSignal?.aborted) {
      throw error;
    }
    if (isTimeoutOrAbortError(error)) {
      const timeoutSeconds = Math.round(timeoutMs / 1000);
      throw new Error(
        `${errorLabel} request timed out after ${timeoutSeconds} seconds. Please retry.`,
      );
    }
    throw new Error(getErrorMessage(error, `${errorLabel} server error.`));
  }
}

/**
 * Fetch server runtime configuration including the active Gemini model identifier.
 */
export async function fetchAppConfig(): Promise<AppConfig> {
  try {
    const response = await fetch("/api/config");
    if (!response.ok) {
      return { model: DEFAULT_GEMINI_MODEL };
    }
    const rawJson = await response.json();
    return AppConfigSchema.parse(rawJson);
  } catch {
    return { model: DEFAULT_GEMINI_MODEL };
  }
}

/**
 * Send audio feature statistics and optional audio data to the backend analysis route.
 */
export async function analyzeAudio(
  request: AnalyzeRequest,
  signal?: AbortSignal,
): Promise<AnalyzeResponse> {
  const body: AnalyzeRequest = {
    features: request.features,
    base64Audio: request.base64Audio,
    mimeType: request.mimeType,
    ...(request.previewDownsampled ? { previewDownsampled: true } : {}),
  };

  return postJson("/api/analyze", body, AnalyzeResponseSchema, {
    timeoutMs: ANALYZE_TIMEOUT_MS,
    errorLabel: "Analysis",
    externalSignal: signal,
  });
}

/**
 * Send current mastering settings and natural-language user instructions to refine parameters.
 */
export async function refineMasteringPlan(
  currentPlan: MasteringPlan,
  userFeedback: string,
  critique?: AudioCritique | null,
): Promise<RefineResponse> {
  return postJson(
    "/api/refine",
    {
      currentPlan,
      userFeedback,
      critique: critique ?? undefined,
    },
    RefineResponseSchema,
    {
      timeoutMs: REFINE_TIMEOUT_MS,
      errorLabel: "Refinement",
    },
  );
}
