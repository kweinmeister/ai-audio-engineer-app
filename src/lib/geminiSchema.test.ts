import { type Schema, Type } from "@google/genai";
import { describe, expect, it } from "vitest";
import {
  AnalyzeResponseSchema,
  DEFAULT_MASTERING_PLAN,
  DSP_LIMITS,
  EqBandSchema,
  MasteringPlanSchema,
  RefineResponseSchema,
} from "../types";
import {
  ANALYZE_RESPONSE_SCHEMA,
  EQ_BAND_SCHEMA,
  MASTERING_PLAN_SCHEMA,
  REFINE_RESPONSE_SCHEMA,
} from "./geminiSchema";

function conformsToGenAiSchema(schema: Schema, value: unknown): boolean {
  switch (schema.type) {
    case Type.OBJECT: {
      if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
      const record = value as Record<string, unknown>;
      const props = schema.properties ?? {};
      for (const reqKey of schema.required ?? []) {
        if (!(reqKey in record) || record[reqKey] === undefined) return false;
      }
      for (const [k, propSchema] of Object.entries(props)) {
        if (k in record && record[k] !== undefined) {
          if (!conformsToGenAiSchema(propSchema, record[k])) return false;
        }
      }
      return true;
    }
    case Type.INTEGER: {
      if (typeof value !== "number" || !Number.isInteger(value)) return false;
      if (schema.minimum !== undefined && value < schema.minimum) return false;
      if (schema.maximum !== undefined && value > schema.maximum) return false;
      return true;
    }
    case Type.NUMBER: {
      if (typeof value !== "number" || !Number.isFinite(value)) return false;
      if (schema.minimum !== undefined && value < schema.minimum) return false;
      if (schema.maximum !== undefined && value > schema.maximum) return false;
      return true;
    }
    case Type.STRING:
      return typeof value === "string";
    default:
      return false;
  }
}

describe("geminiSchema", () => {
  it("defines all required mastering plan properties matching MasteringPlanSchema", () => {
    const requiredKeys = MASTERING_PLAN_SCHEMA.required;
    const planKeys = Object.keys(DEFAULT_MASTERING_PLAN);

    for (const key of planKeys) {
      expect(requiredKeys).toContain(key);
    }
  });

  it("requires all 3 EQ bands (bass, mid, treble) in the nested schema", () => {
    const eqProps = MASTERING_PLAN_SCHEMA.properties.eq;
    expect(eqProps.required).toEqual(["bass", "mid", "treble"]);
    expect(eqProps.properties.bass).toMatchObject(EQ_BAND_SCHEMA);
    expect(eqProps.properties.mid).toMatchObject(EQ_BAND_SCHEMA);
    expect(eqProps.properties.treble).toMatchObject(EQ_BAND_SCHEMA);
  });

  it("produces valid default data conforming to both Gemini and Zod schemas", () => {
    expect(conformsToGenAiSchema(MASTERING_PLAN_SCHEMA, DEFAULT_MASTERING_PLAN)).toBe(true);
    expect(MasteringPlanSchema.safeParse(DEFAULT_MASTERING_PLAN).success).toBe(true);
    expect(
      conformsToGenAiSchema(REFINE_RESPONSE_SCHEMA, { masteringPlan: DEFAULT_MASTERING_PLAN }),
    ).toBe(true);
    expect(RefineResponseSchema.safeParse({ masteringPlan: DEFAULT_MASTERING_PLAN }).success).toBe(
      true,
    );
  });

  it("enforces identical numeric min/max bounds and required fields between Gemini and Zod schemas", () => {
    const minBand = { hz: DSP_LIMITS.eqHz.min, gain: DSP_LIMITS.eqGainDb.min };
    const maxBand = { hz: DSP_LIMITS.eqHz.max, gain: DSP_LIMITS.eqGainDb.max };

    const minPlan = {
      gainDb: DSP_LIMITS.gainDb.min,
      highpassHz: DSP_LIMITS.highpassHz.min,
      lowpassHz: DSP_LIMITS.lowpassHz.min,
      eq: { bass: minBand, mid: minBand, treble: minBand },
      compressorThreshold: DSP_LIMITS.compressorThresholdDb.min,
      compressorRatio: DSP_LIMITS.compressorRatio.min,
      planDescription: "Min bounds.",
    };
    const maxPlan = {
      gainDb: DSP_LIMITS.gainDb.max,
      highpassHz: DSP_LIMITS.highpassHz.max,
      lowpassHz: DSP_LIMITS.lowpassHz.max,
      eq: { bass: maxBand, mid: maxBand, treble: maxBand },
      compressorThreshold: DSP_LIMITS.compressorThresholdDb.max,
      compressorRatio: DSP_LIMITS.compressorRatio.max,
      planDescription: "Max bounds.",
    };

    for (const valid of [minPlan, maxPlan]) {
      expect(conformsToGenAiSchema(MASTERING_PLAN_SCHEMA, valid)).toBe(true);
      expect(MasteringPlanSchema.safeParse(valid).success).toBe(true);
    }

    const invalidPlans: Array<Record<string, unknown>> = [
      { ...DEFAULT_MASTERING_PLAN, gainDb: DSP_LIMITS.gainDb.min - 0.1 },
      { ...DEFAULT_MASTERING_PLAN, gainDb: DSP_LIMITS.gainDb.max + 0.1 },
      { ...DEFAULT_MASTERING_PLAN, highpassHz: DSP_LIMITS.highpassHz.min - 1 },
      { ...DEFAULT_MASTERING_PLAN, highpassHz: DSP_LIMITS.highpassHz.max + 1 },
      { ...DEFAULT_MASTERING_PLAN, lowpassHz: 0 },
      { ...DEFAULT_MASTERING_PLAN, lowpassHz: DSP_LIMITS.lowpassHz.min - 1 },
      { ...DEFAULT_MASTERING_PLAN, lowpassHz: DSP_LIMITS.lowpassHz.max + 1 },
      {
        ...DEFAULT_MASTERING_PLAN,
        compressorThreshold: DSP_LIMITS.compressorThresholdDb.min - 0.1,
      },
      {
        ...DEFAULT_MASTERING_PLAN,
        compressorThreshold: DSP_LIMITS.compressorThresholdDb.max + 0.1,
      },
      { ...DEFAULT_MASTERING_PLAN, compressorRatio: DSP_LIMITS.compressorRatio.min - 0.1 },
      { ...DEFAULT_MASTERING_PLAN, compressorRatio: DSP_LIMITS.compressorRatio.max + 0.1 },
      {
        ...DEFAULT_MASTERING_PLAN,
        eq: { ...DEFAULT_MASTERING_PLAN.eq, bass: { hz: DSP_LIMITS.eqHz.min - 1, gain: 0 } },
      },
      {
        ...DEFAULT_MASTERING_PLAN,
        eq: { ...DEFAULT_MASTERING_PLAN.eq, mid: { hz: DSP_LIMITS.eqHz.max + 1, gain: 0 } },
      },
      {
        ...DEFAULT_MASTERING_PLAN,
        eq: {
          ...DEFAULT_MASTERING_PLAN.eq,
          treble: { hz: 10000, gain: DSP_LIMITS.eqGainDb.max + 0.1 },
        },
      },
      {
        ...DEFAULT_MASTERING_PLAN,
        eq: {
          ...DEFAULT_MASTERING_PLAN.eq,
          bass: { hz: 80, gain: DSP_LIMITS.eqGainDb.min - 0.1 },
        },
      },
    ];

    for (const invalid of invalidPlans) {
      expect(conformsToGenAiSchema(MASTERING_PLAN_SCHEMA, invalid)).toBe(false);
      expect(MasteringPlanSchema.safeParse(invalid).success).toBe(false);
    }

    expect(conformsToGenAiSchema(EQ_BAND_SCHEMA, minBand)).toBe(true);
    expect(EqBandSchema.safeParse(minBand).success).toBe(true);
    expect(conformsToGenAiSchema(EQ_BAND_SCHEMA, { hz: DSP_LIMITS.eqHz.min - 1, gain: 0 })).toBe(
      false,
    );
    expect(EqBandSchema.safeParse({ hz: DSP_LIMITS.eqHz.min - 1, gain: 0 }).success).toBe(false);
  });

  it("enforces score 0..100 and required response fields in ANALYZE_RESPONSE_SCHEMA matching AnalyzeResponseSchema", () => {
    const baseResponse = {
      score: 85,
      critique: {
        hiss: "Low hiss.",
        hum: "No hum.",
        clipping: "None.",
        dynamicRange: "Balanced.",
        generalComments: "Clean vocal recording.",
      },
      masteringPlan: DEFAULT_MASTERING_PLAN,
      reportMarkdown: "### Summary\nClean capture.",
    };

    for (const validScore of [DSP_LIMITS.score.min, 50, DSP_LIMITS.score.max]) {
      const candidate = { ...baseResponse, score: validScore };
      expect(conformsToGenAiSchema(ANALYZE_RESPONSE_SCHEMA, candidate)).toBe(true);
      expect(AnalyzeResponseSchema.safeParse(candidate).success).toBe(true);
    }

    for (const invalidScore of [DSP_LIMITS.score.min - 1, DSP_LIMITS.score.max + 1]) {
      const candidate = { ...baseResponse, score: invalidScore };
      expect(conformsToGenAiSchema(ANALYZE_RESPONSE_SCHEMA, candidate)).toBe(false);
      expect(AnalyzeResponseSchema.safeParse(candidate).success).toBe(false);
    }
  });
});
