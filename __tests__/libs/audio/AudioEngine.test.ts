/**
 * @jest-environment jsdom
 */
import { AudioEngine } from "@/libs/audio/AudioEngine";

interface MockAudioNode {
  connect: jest.Mock;
  disconnect: jest.Mock;
  gain: {
    value: number;
    cancelScheduledValues: jest.Mock;
    setValueAtTime: jest.Mock;
    linearRampToValueAtTime: jest.Mock;
    exponentialRampToValueAtTime: jest.Mock;
  };
  frequency: {
    value: number;
    cancelScheduledValues: jest.Mock;
    setValueAtTime: jest.Mock;
    linearRampToValueAtTime: jest.Mock;
    exponentialRampToValueAtTime: jest.Mock;
  };
  pan: {
    value: number;
  };
  Q: {
    value: number;
  };
  buffer: unknown;
  start: jest.Mock;
  stop: jest.Mock;
  curve: Float32Array | null;
  oversample: string;
  type: string;
}

const mockLinearRampToValueAtTime = jest.fn();
const mockExponentialRampToValueAtTime = jest.fn();
const mockCancelScheduledValues = jest.fn();
const mockSetValueAtTime = jest.fn();

const createMockAudioNode = (): MockAudioNode => ({
  connect: jest.fn(),
  disconnect: jest.fn(),
  gain: {
    value: 0,
    cancelScheduledValues: mockCancelScheduledValues,
    setValueAtTime: mockSetValueAtTime,
    linearRampToValueAtTime: mockLinearRampToValueAtTime,
    exponentialRampToValueAtTime: mockExponentialRampToValueAtTime,
  },
  frequency: {
    value: 0,
    cancelScheduledValues: mockCancelScheduledValues,
    setValueAtTime: mockSetValueAtTime,
    linearRampToValueAtTime: mockLinearRampToValueAtTime,
    exponentialRampToValueAtTime: mockExponentialRampToValueAtTime,
  },
  pan: {
    value: 0,
  },
  Q: {
    value: 0,
  },
  buffer: null,
  start: jest.fn(),
  stop: jest.fn(),
  curve: null,
  oversample: "none",
  type: "sine",
});

const mockAudioContext = {
  createMediaElementSource: jest.fn(() => createMockAudioNode()),
  createBiquadFilter: jest.fn(() => createMockAudioNode()),
  createGain: jest.fn(() => createMockAudioNode()),
  createConvolver: jest.fn(() => createMockAudioNode()),
  createStereoPanner: jest.fn(() => createMockAudioNode()),
  createWaveShaper: jest.fn(() => createMockAudioNode()),
  createOscillator: jest.fn(() => createMockAudioNode()),
  createAnalyser: jest.fn(() => ({
    fftSize: 0,
    smoothingTimeConstant: 0,
    frequencyBinCount: 128,
    connect: jest.fn(),
    disconnect: jest.fn(),
    getByteFrequencyData: jest.fn(),
    getByteTimeDomainData: jest.fn(),
  })),
  createBuffer: jest.fn(() => ({
    getChannelData: jest.fn(() => new Float32Array(100)),
  })),
  currentTime: 0,
  sampleRate: 44100,
  state: "suspended",
  resume: jest.fn().mockResolvedValue(undefined),
  suspend: jest.fn().mockResolvedValue(undefined),
  close: jest.fn().mockResolvedValue(undefined),
  destination: {},
};

const mockAudioElement = {
  crossOrigin: "",
  preservesPitch: true,
  paused: true,
};

global.AudioContext = jest.fn(() => mockAudioContext) as unknown as typeof AudioContext;
global.Audio = jest.fn(() => mockAudioElement) as unknown as typeof Audio;

describe("AudioEngine (Desktop)", () => {
  let engine: AudioEngine;

  beforeEach(() => {
    jest.clearAllMocks();
    mockAudioContext.state = "suspended";
    mockAudioElement.paused = true;
    (AudioEngine as unknown as { instance: AudioEngine | null }).instance = null;
    engine = AudioEngine.getInstance();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("should be a singleton", () => {
    const engine2 = AudioEngine.getInstance();
    expect(engine).toBe(engine2);
  });

  it("should initialize minimal graph (gainNode -> analyser -> destination) without creating effects", () => {
    engine.initialize();

    expect(mockAudioContext.createMediaElementSource).not.toHaveBeenCalled();
    expect(mockAudioContext.createGain).toHaveBeenCalledTimes(1);
    expect(mockAudioContext.createAnalyser).toHaveBeenCalledTimes(1);
    expect(mockAudioContext.createBiquadFilter).not.toHaveBeenCalled();
    expect(mockAudioContext.createConvolver).not.toHaveBeenCalled();
    expect(mockAudioContext.createStereoPanner).not.toHaveBeenCalled();
    expect(mockAudioContext.createWaveShaper).not.toHaveBeenCalled();
    expect(mockAudioContext.createOscillator).not.toHaveBeenCalled();
    expect(mockAudioContext.createBuffer).not.toHaveBeenCalled();
    expect(engine.gainNode?.connect).toHaveBeenCalledWith(engine.analyser);
    expect(engine.analyser?.connect).toHaveBeenCalledWith(
      mockAudioContext.destination
    );
    expect(engine.isInitialized).toBe(true);
  });

  it("should attach MediaElementSource and bypass straight to gainNode when all effects are off", () => {
    engine.initialize();
    expect(mockAudioContext.createMediaElementSource).not.toHaveBeenCalled();

    engine.attachWebAudio();

    expect(mockAudioContext.createMediaElementSource).toHaveBeenCalledWith(
      engine.audio
    );
    expect(engine.sourceNode).not.toBeNull();
    expect(engine.sourceNode?.connect).toHaveBeenCalledWith(engine.gainNode);
  });

  it("should route through active EQ filters when enabled before attachWebAudio", () => {
    engine.initialize();
    engine.setEqualizer(true, [4, 0, -2, 0, 3, 0]);
    engine.attachWebAudio();

    expect(engine.filters).toHaveLength(6);
    expect(engine.sourceNode?.connect).toHaveBeenCalledWith(engine.filters[0]);
    expect(engine.filters[5].connect).toHaveBeenCalledWith(engine.gainNode);
  });

  it("should not initialize twice", () => {
    engine.initialize();
    mockAudioContext.createGain.mockClear();

    engine.initialize();
    expect(mockAudioContext.createGain).not.toHaveBeenCalled();
  });

  describe("AnalyserNode", () => {
    it("should have null analyser before initialization", () => {
      expect(engine.analyser).toBeNull();
    });

    it("should configure analyser fftSize=256 and smoothingTimeConstant=0.8", () => {
      engine.initialize();
      expect(engine.analyser!.fftSize).toBe(256);
      expect(engine.analyser!.smoothingTimeConstant).toBe(0.8);
    });
  });

  describe("Equalizer dynamic bypass (setEqualizer)", () => {
    beforeEach(() => {
      engine.initialize();
      engine.attachWebAudio();
      jest.clearAllMocks();
    });

    it("should not create EQ nodes when disabled or all gains are 0", () => {
      engine.setEqualizer(false, [5, 2, 0, 0, 0, 0]);
      engine.setEqualizer(true, [0, 0, 0, 0, 0, 0]);
      expect(mockAudioContext.createBiquadFilter).not.toHaveBeenCalled();
      expect(engine.filters).toHaveLength(0);
    });

    it("should create, connect, and later bypass EQ nodes", () => {
      engine.setEqualizer(true, [3, 0, 0, 0, 0, 0]);
      expect(mockAudioContext.createBiquadFilter).toHaveBeenCalledTimes(6);
      expect(engine.sourceNode?.connect).toHaveBeenCalledWith(engine.filters[0]);

      jest.clearAllMocks();
      engine.setEqualizer(false, [3, 0, 0, 0, 0, 0]);
      expect(engine.filters[0].gain.value).toBe(0);
      expect(engine.sourceNode?.connect).toHaveBeenCalledWith(engine.gainNode);
    });
  });

  describe("Effect Controls (lazy creation & dynamic bypass)", () => {
    beforeEach(() => {
      engine.initialize();
      engine.attachWebAudio();
      jest.clearAllMocks();
    });

    it("should dynamically start and stop 8D Audio LFO and recreate on re-enable", () => {
      jest.useFakeTimers();

      // unused false is a no-op
      engine.set8DAudioMode(false);
      expect(mockAudioContext.createOscillator).not.toHaveBeenCalled();

      engine.set8DAudioMode(true, 4);
      expect(mockAudioContext.createOscillator).toHaveBeenCalledTimes(1);
      const firstOsc = mockAudioContext.createOscillator.mock
        .results[0].value as MockAudioNode;
      expect(firstOsc.start).toHaveBeenCalledTimes(1);
      expect(mockLinearRampToValueAtTime).toHaveBeenCalledWith(
        1,
        expect.any(Number)
      );

      engine.set8DAudioMode(false);
      jest.advanceTimersByTime(350);
      expect(firstOsc.stop).toHaveBeenCalledTimes(1);
      expect(firstOsc.disconnect).toHaveBeenCalled();
      expect(engine.sourceNode?.connect).toHaveBeenCalledWith(engine.gainNode);

      engine.set8DAudioMode(true, 2);
      expect(mockAudioContext.createOscillator).toHaveBeenCalledTimes(2);
    });

    it("should cancel pending LFO stop if re-enabled during fade-out", () => {
      jest.useFakeTimers();
      engine.set8DAudioMode(true, 4);
      const osc = mockAudioContext.createOscillator.mock
        .results[0].value as MockAudioNode;

      engine.set8DAudioMode(false);
      jest.advanceTimersByTime(100);
      engine.set8DAudioMode(true, 4);
      jest.advanceTimersByTime(400);

      expect(osc.stop).not.toHaveBeenCalled();
    });

    it("should lazily create Retro nodes with retroHighPass=10Hz, cache distortion curve, and bypass", () => {
      jest.useFakeTimers();
      engine.setRetroMode(false);
      expect(mockAudioContext.createWaveShaper).not.toHaveBeenCalled();

      engine.setRetroMode(true);
      expect(mockExponentialRampToValueAtTime).toHaveBeenCalledTimes(2);
      const firstCurve = engine.distortionNode!.curve;
      expect(firstCurve).toBeInstanceOf(Float32Array);

      engine.setRetroMode(false);
      expect(engine.distortionNode!.curve).toBeNull();
      jest.advanceTimersByTime(350);
      expect(engine.sourceNode?.connect).toHaveBeenCalledWith(engine.gainNode);

      engine.setRetroMode(true);
      expect(engine.distortionNode!.curve).toBe(firstCurve);
    });

    it("should lazily create Spatial & Convolver, respect reverb priority, and disconnect convolver when idle", () => {
      jest.useFakeTimers();
      engine.setSpatialMode(false);
      expect(mockAudioContext.createConvolver).not.toHaveBeenCalled();

      engine.setSpatialMode(true);
      expect(engine.reverbGainNode?.gain.value).toBe(0.8);
      expect(engine.convolver?.connect).toHaveBeenCalledWith(engine.gainNode);
      expect(mockAudioContext.createBuffer).toHaveBeenCalledTimes(1);

      engine.setSlowedReverbMode(true);
      expect(engine.reverbGainNode?.gain.value).toBe(0.8);

      engine.setSpatialMode(false);
      expect(engine.reverbGainNode?.gain.value).toBe(0.6);

      const reverbGain = engine.reverbGainNode!;
      const convolver = engine.convolver!;
      engine.setSlowedReverbMode(false);
      expect(engine.reverbGainNode?.gain.value).toBe(0);

      jest.advanceTimersByTime(350);
      expect(reverbGain.disconnect).not.toHaveBeenCalled();
      expect(convolver.disconnect).not.toHaveBeenCalled();

      jest.advanceTimersByTime(2849);
      expect(reverbGain.disconnect).not.toHaveBeenCalled();
      expect(convolver.disconnect).not.toHaveBeenCalled();

      jest.advanceTimersByTime(1);
      expect(reverbGain.disconnect).toHaveBeenCalled();
      expect(convolver.disconnect).toHaveBeenCalled();

      // Re-enable reuses buffer
      engine.setSlowedReverbMode(true);
      expect(mockAudioContext.createBuffer).toHaveBeenCalledTimes(1);
    });

    it("should lazily create Bass Boost node and bypass after delay", () => {
      jest.useFakeTimers();
      engine.setBassBoostMode(false);
      expect(mockAudioContext.createBiquadFilter).not.toHaveBeenCalled();

      engine.setBassBoostMode(true);
      expect(mockLinearRampToValueAtTime).toHaveBeenCalledWith(
        9,
        expect.any(Number)
      );

      jest.clearAllMocks();
      engine.setBassBoostMode(false);
      jest.advanceTimersByTime(350);
      expect(engine.sourceNode?.connect).toHaveBeenCalledWith(engine.gainNode);
    });

    it("should reset AudioParams to neutral values on bypass completion even when context is suspended", () => {
      jest.useFakeTimers();
      mockAudioContext.state = "running";

      const gainCallsBefore8D = mockAudioContext.createGain.mock.results.length;
      engine.setSpatialMode(true);
      engine.set8DAudioMode(true, 4);
      const lfoGain = mockAudioContext.createGain.mock.results[
        gainCallsBefore8D + 1
      ]?.value as MockAudioNode;
      engine.setRetroMode(true);
      engine.setBassBoostMode(true);

      mockAudioContext.state = "suspended";
      engine.spatialFilter!.frequency.value = 800;
      lfoGain.gain.value = 1;
      engine.stereoPanner!.pan.value = 0.7;
      engine.retroHighPass!.frequency.value = 400;
      engine.retroLowPass!.frequency.value = 2500;
      engine.bassBoostFilter!.gain.value = 9;

      engine.setSpatialMode(false);
      engine.set8DAudioMode(false);
      engine.setRetroMode(false);
      engine.setBassBoostMode(false);

      mockCancelScheduledValues.mockClear();
      mockSetValueAtTime.mockClear();
      jest.advanceTimersByTime(350);

      expect(mockCancelScheduledValues).toHaveBeenCalled();
      expect(mockSetValueAtTime).toHaveBeenCalledWith(22050, 0);
      expect(mockSetValueAtTime).toHaveBeenCalledWith(10, 0);
      expect(mockSetValueAtTime).toHaveBeenCalledWith(0, 0);
      expect(engine.spatialFilter!.frequency.value).toBe(22050);
      expect(lfoGain.gain.value).toBe(0);
      expect(engine.stereoPanner!.pan.value).toBe(0);
      expect(engine.retroHighPass!.frequency.value).toBe(10);
      expect(engine.retroLowPass!.frequency.value).toBe(22050);
      expect(engine.bassBoostFilter!.gain.value).toBe(0);
    });
  });

  describe("suspend / resume scheduling", () => {
    beforeEach(() => {
      engine.initialize();
    });

    it("should suspend running context after delay when paused", () => {
      jest.useFakeTimers();
      mockAudioContext.state = "running";
      mockAudioElement.paused = true;

      engine.scheduleSuspend(5000);
      jest.advanceTimersByTime(4999);
      expect(mockAudioContext.suspend).not.toHaveBeenCalled();

      jest.advanceTimersByTime(1);
      expect(mockAudioContext.suspend).toHaveBeenCalledTimes(1);
    });

    it("should cancel scheduled suspend on cancelScheduledSuspend or resumeContext", async () => {
      jest.useFakeTimers();
      mockAudioContext.state = "running";
      mockAudioElement.paused = true;

      engine.scheduleSuspend(5000);
      engine.cancelScheduledSuspend();
      jest.advanceTimersByTime(6000);
      expect(mockAudioContext.suspend).not.toHaveBeenCalled();

      engine.scheduleSuspend(5000);
      await engine.resumeContext();
      jest.advanceTimersByTime(6000);
      expect(mockAudioContext.suspend).not.toHaveBeenCalled();
    });

    it("should swallow suspend rejection without throwing or causing unhandled rejection", async () => {
      jest.useFakeTimers();
      mockAudioContext.state = "running";
      mockAudioElement.paused = true;
      mockAudioContext.suspend.mockRejectedValueOnce(
        new Error("InvalidStateError")
      );

      await expect(engine.suspendContext()).resolves.toBeUndefined();

      mockAudioContext.suspend.mockRejectedValueOnce(
        new Error("InvalidStateError")
      );
      engine.scheduleSuspend(5000);
      jest.advanceTimersByTime(5000);
      await Promise.resolve();
      expect(mockAudioContext.suspend).toHaveBeenCalledTimes(2);
    });
  });

  describe("Lifecycle", () => {
    it("should notify subscribeInitialized listeners after initialization and immediately when already initialized", () => {
      const listener = jest.fn();
      const unsubscribe = engine.subscribeInitialized(listener);
      expect(listener).not.toHaveBeenCalled();

      engine.initialize();
      expect(listener).toHaveBeenCalledTimes(1);

      const immediateListener = jest.fn();
      engine.subscribeInitialized(immediateListener);
      expect(immediateListener).toHaveBeenCalledTimes(1);
      unsubscribe();
    });

    it("should close context, clear scheduled timers, and reset state on dispose", () => {
      jest.useFakeTimers();
      engine.initialize();
      mockAudioContext.state = "running";
      mockAudioElement.paused = true;

      engine.scheduleSuspend(5000);
      engine.dispose();
      jest.advanceTimersByTime(10000);

      expect(mockAudioContext.suspend).not.toHaveBeenCalled();
      expect(mockAudioContext.close).toHaveBeenCalled();
      expect(engine.isInitialized).toBe(false);
      expect(engine.context).toBeNull();
    });
  });
});
