import { vi } from "vitest";

export interface OfflineStubOptions {
  /** Optional custom promise factory for startRendering to inspect pending UI states. */
  onStartRendering?: (ctx: { length: number; sampleRate: number }) => Promise<AudioBuffer>;
}

export function createDecodedStereoBuffer(
  sampleRate = 48000,
  length = 4800,
  amplitude = 0.4,
): AudioBuffer {
  const channelSamples = new Float32Array(length);
  for (let i = 0; i < channelSamples.length; i++) {
    channelSamples[i] = Math.sin((2 * Math.PI * 440 * i) / sampleRate) * amplitude;
  }
  return {
    numberOfChannels: 2,
    length,
    sampleRate,
    duration: length / sampleRate,
    getChannelData: () => channelSamples,
  } as unknown as AudioBuffer;
}

export function createMonoRenderedBuffer(
  length: number,
  sampleRate: number,
  fill = 0.2,
): AudioBuffer {
  const mono = new Float32Array(length);
  mono.fill(fill);
  return {
    numberOfChannels: 1,
    length,
    sampleRate,
    duration: length / sampleRate,
    getChannelData: () => mono,
  } as unknown as AudioBuffer;
}

/**
 * Install deterministic Web Audio (`AudioContext` + `OfflineAudioContext`) browser boundary stubs
 * and return a restore callback for clean test teardown.
 */
export function installWebAudioBrowserSeams(
  options: { decodedBuffer?: AudioBuffer; offline?: OfflineStubOptions } = {},
): { decodedBuffer: AudioBuffer; restore: () => void } {
  const origAudioContext = window.AudioContext;
  const origOfflineContext = window.OfflineAudioContext;
  const decodedBuffer = options.decodedBuffer ?? createDecodedStereoBuffer();

  const makeAudioParam = () => ({
    value: 0,
    setValueAtTime: vi.fn(),
    linearRampToValueAtTime: vi.fn(),
  });
  const connectChain = <T>(dest: T): T => dest;

  class StubAudioContext {
    currentTime = 0;
    state = "running";
    destination = {};
    decodeAudioData = vi.fn().mockResolvedValue(decodedBuffer);
    close = vi.fn().mockResolvedValue(undefined);
    resume = vi.fn().mockResolvedValue(undefined);
    createBiquadFilter = vi.fn(() => ({
      type: "peaking",
      frequency: makeAudioParam(),
      gain: makeAudioParam(),
      Q: makeAudioParam(),
      connect: vi.fn(connectChain),
      disconnect: vi.fn(),
    }));
    createDynamicsCompressor = vi.fn(() => ({
      threshold: makeAudioParam(),
      ratio: makeAudioParam(),
      attack: makeAudioParam(),
      release: makeAudioParam(),
      knee: makeAudioParam(),
      connect: vi.fn(connectChain),
      disconnect: vi.fn(),
    }));
    createGain = vi.fn(() => ({
      gain: makeAudioParam(),
      connect: vi.fn(connectChain),
      disconnect: vi.fn(),
    }));
    createAnalyser = vi.fn(() => ({
      fftSize: 256,
      frequencyBinCount: 128,
      getByteTimeDomainData: vi.fn(),
      getByteFrequencyData: vi.fn(),
      connect: vi.fn(connectChain),
      disconnect: vi.fn(),
    }));
    createBufferSource = vi.fn(() => ({
      buffer: null,
      onended: null,
      connect: vi.fn(connectChain),
      disconnect: vi.fn(),
      start: vi.fn(),
      stop: vi.fn(),
    }));
  }

  class StubOfflineAudioContext {
    readonly destination = {};
    readonly length: number;
    readonly sampleRate: number;
    constructor(_channels: number, length: number, sampleRate: number) {
      this.length = length;
      this.sampleRate = sampleRate;
    }
    createBufferSource() {
      return { buffer: null, connect: vi.fn(connectChain), start: vi.fn() };
    }
    async startRendering(): Promise<AudioBuffer> {
      if (options.offline?.onStartRendering) {
        return options.offline.onStartRendering({
          length: this.length,
          sampleRate: this.sampleRate,
        });
      }
      return createMonoRenderedBuffer(this.length, this.sampleRate);
    }
  }

  window.AudioContext = StubAudioContext as unknown as typeof AudioContext;
  window.OfflineAudioContext = StubOfflineAudioContext as unknown as typeof OfflineAudioContext;

  return {
    decodedBuffer,
    restore: () => {
      window.AudioContext = origAudioContext;
      window.OfflineAudioContext = origOfflineContext;
    },
  };
}
