export type FacingDirection = "north" | "south" | "east" | "west" | "idle";

export interface AudioWorldPosition {
  x: number;
  y?: number;
  z: number;
}

export interface ToneSourceOptions {
  frequency: number;
  duration: number;
  gain: number;
  type?: OscillatorType;
  endFrequency?: number;
  delay?: number;
}

export interface SpatialCueOptions extends ToneSourceOptions {
  position: AudioWorldPosition;
  maxDistance?: number;
  refDistance?: number;
}

interface ToneSource {
  oscillator: OscillatorNode;
  envelope: GainNode;
  startAt: number;
  stopAt: number;
}

interface LegacyAudioListener extends AudioListener {
  setOrientation?: (
    forwardX: number,
    forwardY: number,
    forwardZ: number,
    upX: number,
    upY: number,
    upZ: number,
  ) => void;
  setPosition?: (x: number, y: number, z: number) => void;
}

interface LegacyPannerNode extends PannerNode {
  setPosition?: (x: number, y: number, z: number) => void;
}

interface WindowWithLegacyAudio extends Window {
  webkitAudioContext?: typeof AudioContext;
}

const DIRECTION_VECTORS: Record<Exclude<FacingDirection, "idle">, { x: number; z: number }> = {
  north: { x: 0, z: -1 },
  south: { x: 0, z: 1 },
  east: { x: 1, z: 0 },
  west: { x: -1, z: 0 },
};

/**
 * Owns the Web Audio graph for Echo Steps.
 *
 * The class deliberately knows nothing about maze geometry. Future audio
 * navigation layers can feed geometry-derived positions into playSpatialCue
 * without coupling the audio graph to movement or rendering.
 */
export class AudioManager {
  private context: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private ambient: { oscillator: OscillatorNode; gain: GainNode } | null = null;
  private enabled = true;
  private masterVolume = 0.45;
  private facing: Exclude<FacingDirection, "idle"> = "east";
  private listenerPosition: AudioWorldPosition = { x: 0, y: 0, z: 0 };
  private readonly onInitialized?: () => void;

  constructor(options?: { onInitialized?: () => void }) {
    this.onInitialized = options?.onInitialized;
  }

  get initialized(): boolean {
    return this.context !== null && this.masterGain !== null;
  }

  get currentListenerPosition(): AudioWorldPosition {
    return { ...this.listenerPosition };
  }

  get currentFacingDirection(): Exclude<FacingDirection, "idle"> {
    return this.facing;
  }

  get spatializer(): "HRTF" | "stereo" | "center" {
    if (!this.context) return "HRTF";
    if (typeof this.context.createPanner === "function") return "HRTF";
    if (typeof this.context.createStereoPanner === "function") return "stereo";
    return "center";
  }

  /** Must be called from a click, key press, or other user gesture. */
  initialize(): boolean {
    if (this.context && this.masterGain) {
      if (this.context.state === "suspended") void this.context.resume();
      return true;
    }
    if (typeof window === "undefined") {
      return false;
    }

    const AudioContextClass =
      window.AudioContext ?? (window as WindowWithLegacyAudio).webkitAudioContext;
    if (!AudioContextClass) return false;
    const context = new AudioContextClass();
    const masterGain = context.createGain();
    masterGain.gain.value = this.enabled ? this.masterVolume : 0;
    masterGain.connect(context.destination);
    this.context = context;
    this.masterGain = masterGain;
    this.applyListenerPose();
    if (context.state === "suspended") void context.resume();
    this.onInitialized?.();
    return true;
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!this.context || !this.masterGain) return;
    this.masterGain.gain.setTargetAtTime(
      enabled ? this.masterVolume : 0,
      this.context.currentTime,
      0.025,
    );
    if (!enabled) this.stopAmbient();
  }

  setMasterVolume(volume: number): void {
    this.masterVolume = Math.max(0, Math.min(1, volume));
    if (!this.context || !this.masterGain || !this.enabled) return;
    this.masterGain.gain.setTargetAtTime(
      this.masterVolume,
      this.context.currentTime,
      0.025,
    );
  }

  createToneSource(options: ToneSourceOptions): ToneSource | null {
    if (!this.context || !this.masterGain || !this.enabled) return null;
    const startAt = this.context.currentTime + Math.max(0, options.delay ?? 0);
    const stopAt = startAt + Math.max(0.025, options.duration);
    const oscillator = this.context.createOscillator();
    const envelope = this.context.createGain();

    oscillator.type = options.type ?? "sine";
    oscillator.frequency.setValueAtTime(Math.max(1, options.frequency), startAt);
    if (options.endFrequency) {
      oscillator.frequency.exponentialRampToValueAtTime(
        Math.max(1, options.endFrequency),
        stopAt,
      );
    }
    envelope.gain.setValueAtTime(0.0001, startAt);
    envelope.gain.exponentialRampToValueAtTime(
      Math.max(0.0001, options.gain),
      startAt + Math.min(0.018, options.duration * 0.25),
    );
    envelope.gain.exponentialRampToValueAtTime(0.0001, stopAt);
    oscillator.connect(envelope);
    return { oscillator, envelope, startAt, stopAt };
  }

  playTone(options: ToneSourceOptions): boolean {
    const source = this.createToneSource(options);
    if (!source || !this.masterGain) return false;
    source.envelope.connect(this.masterGain);
    this.startToneSource(source);
    return true;
  }

  playSpatialCue(options: SpatialCueOptions): boolean {
    const source = this.createToneSource(options);
    if (!source || !this.context || !this.masterGain) return false;
    const { position } = options;

    if (typeof this.context.createPanner === "function") {
      const panner = this.context.createPanner() as LegacyPannerNode;
      panner.panningModel = "HRTF";
      panner.distanceModel = "inverse";
      panner.refDistance = options.refDistance ?? 0.8;
      panner.maxDistance = options.maxDistance ?? 14;
      panner.rolloffFactor = 1.15;
      if (panner.positionX) {
        panner.positionX.setValueAtTime(position.x, source.startAt);
        panner.positionY.setValueAtTime(position.y ?? 0, source.startAt);
        panner.positionZ.setValueAtTime(position.z, source.startAt);
      } else {
        panner.setPosition?.(position.x, position.y ?? 0, position.z);
      }
      source.envelope.connect(panner).connect(this.masterGain);
    } else if (typeof this.context.createStereoPanner === "function") {
      const panner = this.context.createStereoPanner();
      const forward = DIRECTION_VECTORS[this.facing];
      const right = { x: -forward.z, z: forward.x };
      const offsetX = position.x - this.listenerPosition.x;
      const offsetZ = position.z - this.listenerPosition.z;
      const distance = Math.max(1, Math.hypot(offsetX, offsetZ));
      const pan = Math.max(-1, Math.min(1, (offsetX * right.x + offsetZ * right.z) / distance));
      panner.pan.setValueAtTime(pan, source.startAt);
      source.envelope.connect(panner).connect(this.masterGain);
    } else {
      source.envelope.connect(this.masterGain);
    }

    this.startToneSource(source);
    return true;
  }

  updateListenerFromPlayer(
    player: { x: number; y: number },
    direction: FacingDirection,
  ): void {
    this.listenerPosition = { x: player.x, y: 0, z: player.y };
    if (direction !== "idle") this.facing = direction;
    this.applyListenerPose();
  }

  testSpatialAudio(): boolean {
    if (!this.context || !this.enabled) return false;
    const forward = DIRECTION_VECTORS[this.facing];
    const right = { x: -forward.z, z: forward.x };
    const base = this.listenerPosition;
    const cuePosition = (side: number): AudioWorldPosition => ({
      x: base.x + forward.x * 1.2 + right.x * side * 1.8,
      y: 0,
      z: base.z + forward.z * 1.2 + right.z * side * 1.8,
    });

    const left = this.playSpatialCue({
      position: cuePosition(-1),
      frequency: 330,
      endFrequency: 420,
      duration: 0.28,
      gain: 0.075,
      type: "sine",
    });
    const rightPlayed = this.playSpatialCue({
      position: cuePosition(1),
      frequency: 420,
      endFrequency: 520,
      duration: 0.28,
      gain: 0.075,
      type: "sine",
      delay: 0.38,
    });
    return left || rightPlayed;
  }

  startAmbient(): void {
    if (!this.context || !this.masterGain || !this.enabled || this.ambient) return;
    const oscillator = this.context.createOscillator();
    const gain = this.context.createGain();
    oscillator.type = "sine";
    oscillator.frequency.value = 54;
    gain.gain.value = 0.006;
    oscillator.connect(gain).connect(this.masterGain);
    oscillator.start();
    this.ambient = { oscillator, gain };
  }

  stopAmbient(): void {
    if (!this.ambient) return;
    this.ambient.oscillator.stop();
    this.ambient = null;
  }

  dispose(): void {
    this.stopAmbient();
    const context = this.context;
    this.context = null;
    this.masterGain = null;
    if (context && context.state !== "closed") void context.close();
  }

  private startToneSource(source: ToneSource): void {
    source.oscillator.start(source.startAt);
    source.oscillator.stop(source.stopAt + 0.025);
  }

  private applyListenerPose(): void {
    if (!this.context) return;
    const listener = this.context.listener as LegacyAudioListener;
    const forward = DIRECTION_VECTORS[this.facing];
    const at = this.context.currentTime;
    const { x, y = 0, z } = this.listenerPosition;

    if (listener.positionX) {
      listener.positionX.setValueAtTime(x, at);
      listener.positionY.setValueAtTime(y, at);
      listener.positionZ.setValueAtTime(z, at);
      listener.forwardX.setValueAtTime(forward.x, at);
      listener.forwardY.setValueAtTime(0, at);
      listener.forwardZ.setValueAtTime(forward.z, at);
      listener.upX.setValueAtTime(0, at);
      listener.upY.setValueAtTime(1, at);
      listener.upZ.setValueAtTime(0, at);
    } else {
      listener.setPosition?.(x, y, z);
      listener.setOrientation?.(forward.x, 0, forward.z, 0, 1, 0);
    }
  }
}
