/**
 * Define Gemini structured output JSON schemas for acoustic analysis,
 * mastering plans, and EQ bands using shared DSP_LIMITS bounds.
 */

import { Type } from "@google/genai";
import { DSP_LIMITS } from "../types";

export const EQ_BAND_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    hz: {
      type: Type.INTEGER,
      minimum: DSP_LIMITS.eqHz.min,
      maximum: DSP_LIMITS.eqHz.max,
      description: `Center or cutoff frequency in Hz (${DSP_LIMITS.eqHz.min}-${DSP_LIMITS.eqHz.max} Hz).`,
    },
    gain: {
      type: Type.NUMBER,
      minimum: DSP_LIMITS.eqGainDb.min,
      maximum: DSP_LIMITS.eqGainDb.max,
      description: `Gain in dB (${DSP_LIMITS.eqGainDb.min} to +${DSP_LIMITS.eqGainDb.max} dB; typically between -10 and +10 dB).`,
    },
  },
  required: ["hz", "gain"],
};

export const MASTERING_PLAN_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    gainDb: {
      type: Type.NUMBER,
      minimum: DSP_LIMITS.gainDb.min,
      maximum: DSP_LIMITS.gainDb.max,
      description: `Overall level makeup gain (${DSP_LIMITS.gainDb.min} to +${DSP_LIMITS.gainDb.max} dB, e.g. +3 or -1 dB). Default is 0.`,
    },
    highpassHz: {
      type: Type.INTEGER,
      minimum: DSP_LIMITS.highpassHz.min,
      maximum: DSP_LIMITS.highpassHz.max,
      description: `Low-cut high-pass filter frequency in Hz (${DSP_LIMITS.highpassHz.min}-${DSP_LIMITS.highpassHz.max} Hz; suggested 20-150 Hz). Set to 0 if no mud is present.`,
    },
    lowpassHz: {
      type: Type.INTEGER,
      minimum: DSP_LIMITS.lowpassHz.min,
      maximum: DSP_LIMITS.lowpassHz.max,
      description: `High-cut low-pass filter frequency in Hz to clear hiss (${DSP_LIMITS.lowpassHz.min}-${DSP_LIMITS.lowpassHz.max} Hz). Set to 20000 to bypass.`,
    },
    eq: {
      type: Type.OBJECT,
      description: "3-band parametric/shelving equalizer settings.",
      properties: {
        bass: {
          ...EQ_BAND_SCHEMA,
          description: "Bass peaking/shelving EQ (typically 80-100Hz).",
        },
        mid: {
          ...EQ_BAND_SCHEMA,
          description: "Midrange peaking EQ (typically 800-2000Hz).",
        },
        treble: {
          ...EQ_BAND_SCHEMA,
          description: "Treble peaking/shelving EQ (typically 8000-12000Hz).",
        },
      },
      required: ["bass", "mid", "treble"],
    },
    compressorThreshold: {
      type: Type.NUMBER,
      minimum: DSP_LIMITS.compressorThresholdDb.min,
      maximum: DSP_LIMITS.compressorThresholdDb.max,
      description: `Compression threshold in dBFS (${DSP_LIMITS.compressorThresholdDb.min} to ${DSP_LIMITS.compressorThresholdDb.max} dBFS, e.g. -15 to -35). Default is -20.`,
    },
    compressorRatio: {
      type: Type.NUMBER,
      minimum: DSP_LIMITS.compressorRatio.min,
      maximum: DSP_LIMITS.compressorRatio.max,
      description: `Compression ratio (${DSP_LIMITS.compressorRatio.min.toFixed(1)} to ${DSP_LIMITS.compressorRatio.max.toFixed(1)}, e.g. 1.5 to 4.0). Set to 1.0 to skip compressing.`,
    },
    planDescription: {
      type: Type.STRING,
      description:
        "An encouraging engineer description of exactly how this mastering plan polishes the sound.",
    },
  },
  required: [
    "gainDb",
    "highpassHz",
    "lowpassHz",
    "eq",
    "compressorThreshold",
    "compressorRatio",
    "planDescription",
  ],
};

export const ANALYZE_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    score: {
      type: Type.INTEGER,
      minimum: DSP_LIMITS.score.min,
      maximum: DSP_LIMITS.score.max,
      description: `Audio Quality Score from ${DSP_LIMITS.score.min} (very poor) to ${DSP_LIMITS.score.max} (professional studio level).`,
    },
    critique: {
      type: Type.OBJECT,
      properties: {
        hiss: { type: Type.STRING, description: "Analysis of high frequency noise/hiss." },
        hum: {
          type: Type.STRING,
          description: "Analysis of low frequency rumbling or humming.",
        },
        clipping: {
          type: Type.STRING,
          description: "Analysis of clipping, distortion, or oversaturation levels.",
        },
        dynamicRange: {
          type: Type.STRING,
          description: "Analysis of dynamics, consistency, and volume variance.",
        },
        generalComments: {
          type: Type.STRING,
          description: "General summary comments about raw recording context and gear.",
        },
      },
      required: ["hiss", "hum", "clipping", "dynamicRange", "generalComments"],
    },
    masteringPlan: MASTERING_PLAN_SCHEMA,
    reportMarkdown: {
      type: Type.STRING,
      description: "Comprehensive client report explaining technical findings.",
    },
  },
  required: ["score", "critique", "masteringPlan", "reportMarkdown"],
};

export const REFINE_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    masteringPlan: MASTERING_PLAN_SCHEMA,
  },
  required: ["masteringPlan"],
};
