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
  rolloffFactor?: number;
}

export type NavigationSector = "LEFT" | "FRONT" | "RIGHT" | "NONE";
export type NavigationCueKind = "WALL" | "OPENING";

export interface NavigationCueOptions {
  kind: NavigationCueKind;
  sector: Exclude<NavigationSector, "NONE">;
  distance: number;
  emphasis?: "primary" | "secondary";
  lowReflection?: boolean;
}

export interface NavigationCueAcoustics {
  frequency: number;
  endFrequency: number;
  duration: number;
  gain: number;
  type: OscillatorType;
  pan: number;
}

/** Pure cue description used by the Web Audio graph and navigation tests. */
export function getNavigationCueAcoustics(
  options: NavigationCueOptions,
): NavigationCueAcoustics {
  const distance = Math.max(0.18, Math.min(6, options.distance));
  const proximity = 1 - (distance - 0.18) / 5.82;
  const secondaryScale = options.emphasis === "secondary" ? 0.58 : 1;
  const isWall = options.kind === "WALL";
  const frequency = isWall
    ? options.lowReflection
      ? 248
      : 430 + proximity * 390
    : 205 + proximity * 55;
  return {
    frequency,
    endFrequency: isWall
      ? frequency * (options.lowReflection ? 0.78 : 0.52)
      : 348 + proximity * 42,
    duration: isWall ? (options.lowReflection ? 0.068 : 0.078) : 0.235,
    gain:
      (isWall ? 0.045 + proximity * 0.035 : 0.052 + proximity * 0.008) *
      secondaryScale,
    type: isWall ? "triangle" : "sine",
    pan: options.sector === "LEFT" ? -0.98 : options.sector === "RIGHT" ? 0.98 : 0,
  };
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

const DIRECTION_YAWS: Record<Exclude<FacingDirection, "idle">, number> = {
  east: 0,
  south: Math.PI / 2,
  west: Math.PI,
  north: -Math.PI / 2,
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
  private navigationGain: GainNode | null = null;
  private navigationVoices = new Set<ToneSource>();
  private ambient: { oscillator: OscillatorNode; gain: GainNode } | null = null;
  private enabled = true;
  private masterVolume = 0.45;
  private facing: Exclude<FacingDirection, "idle"> = "east";
  private listenerYaw = 0;
  private listenerForward = { x: 1, z: 0 };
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
    const navigationGain = context.createGain();
    masterGain.gain.value = this.enabled ? this.masterVolume : 0;
    navigationGain.gain.value = 1;
    navigationGain.connect(masterGain);
    masterGain.connect(context.destination);
    this.context = context;
    this.masterGain = masterGain;
    this.navigationGain = navigationGain;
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

    let connected = false;
    if (typeof this.context.createPanner === "function") {
      try {
        const panner = this.context.createPanner() as LegacyPannerNode;
        panner.panningModel = "HRTF";
        panner.distanceModel = "inverse";
        panner.refDistance = options.refDistance ?? 0.8;
        panner.maxDistance = Math.max(
          panner.refDistance + 0.1,
          options.maxDistance ?? 14,
        );
        panner.rolloffFactor = options.rolloffFactor ?? 1.15;
        panner.coneInnerAngle = 360;
        panner.coneOuterAngle = 360;
        if (panner.positionX) {
          panner.positionX.setValueAtTime(position.x, source.startAt);
          panner.positionY.setValueAtTime(position.y ?? 0, source.startAt);
          panner.positionZ.setValueAtTime(position.z, source.startAt);
        } else {
          panner.setPosition?.(position.x, position.y ?? 0, position.z);
        }
        source.envelope.connect(panner).connect(this.masterGain);
        connected = true;
      } catch {
        connected = false;
      }
    }

    if (!connected && typeof this.context.createStereoPanner === "function") {
      const panner = this.context.createStereoPanner();
      const distanceGain = this.createDistanceGain(options, source.startAt);
      const forward = this.listenerForward;
      const right = { x: -forward.z, z: forward.x };
      const offsetX = position.x - this.listenerPosition.x;
      const offsetZ = position.z - this.listenerPosition.z;
      const distance = Math.max(0.001, Math.hypot(offsetX, offsetZ));
      const pan = Math.max(
        -1,
        Math.min(1, (offsetX * right.x + offsetZ * right.z) / distance),
      );
      panner.pan.setTargetAtTime(pan, source.startAt, 0.018);
      source.envelope
        .connect(distanceGain)
        .connect(panner)
        .connect(this.masterGain);
      connected = true;
    }

    if (!connected) {
      const distanceGain = this.createDistanceGain(options, source.startAt);
      source.envelope.connect(distanceGain).connect(this.masterGain);
    }

    this.startToneSource(source);
    return true;
  }

  playNavigationCue(options: NavigationCueOptions): boolean {
    if (!this.context || !this.navigationGain || !this.enabled) return false;
    const acoustics = getNavigationCueAcoustics(options);
    const source = this.createToneSource({
      frequency: acoustics.frequency,
      endFrequency: acoustics.endFrequency,
      duration: acoustics.duration,
      gain: acoustics.gain,
      type: acoustics.type,
    });
    if (!source) return false;

    let output: AudioNode = source.envelope;
    if (typeof this.context.createPanner === "function") {
      try {
        const hrtf = this.context.createPanner() as LegacyPannerNode;
        const forward = this.listenerForward;
        const right = { x: -forward.z, z: forward.x };
        const side = options.sector === "LEFT" ? -1 : options.sector === "RIGHT" ? 1 : 0;
        const forwardAmount = options.sector === "FRONT" ? 1.35 : 0.55;
        const sideAmount = side * 1.55;
        const position = {
          x: this.listenerPosition.x + forward.x * forwardAmount + right.x * sideAmount,
          z: this.listenerPosition.z + forward.z * forwardAmount + right.z * sideAmount,
        };
        hrtf.panningModel = "HRTF";
        hrtf.distanceModel = "inverse";
        hrtf.refDistance = 1;
        hrtf.maxDistance = 4;
        hrtf.rolloffFactor = 0.12;
        if (hrtf.positionX) {
          hrtf.positionX.setValueAtTime(position.x, source.startAt);
          hrtf.positionY.setValueAtTime(0, source.startAt);
          hrtf.positionZ.setValueAtTime(position.z, source.startAt);
        } else {
          hrtf.setPosition?.(position.x, 0, position.z);
        }
        source.envelope.connect(hrtf);
        output = hrtf;
      } catch {
        output = source.envelope;
      }
    }

    if (typeof this.context.createStereoPanner === "function") {
      const stereo = this.context.createStereoPanner();
      stereo.pan.setValueAtTime(acoustics.pan, source.startAt);
      output.connect(stereo);
      output = stereo;
    }

    output.connect(this.navigationGain);
    this.navigationVoices.add(source);
    source.oscillator.addEventListener(
      "ended",
      () => this.navigationVoices.delete(source),
      { once: true },
    );
    this.startToneSource(source);
    return true;
  }

  cancelNavigationCues(fadeSeconds = 0.022): void {
    if (!this.context) return;
    const at = this.context.currentTime;
    for (const voice of this.navigationVoices) {
      voice.envelope.gain.cancelScheduledValues(at);
      voice.envelope.gain.setTargetAtTime(0.0001, at, fadeSeconds);
      try {
        voice.oscillator.stop(at + fadeSeconds * 3);
      } catch {
        // The voice may already have ended between frames.
      }
    }
    this.navigationVoices.clear();
  }

  updateListenerFromPlayer(
    player: { x: number; y: number },
    direction: FacingDirection,
  ): void {
    this.listenerPosition = { x: player.x, y: 0, z: player.y };
    if (direction !== "idle") this.facing = direction;
    const targetYaw = DIRECTION_YAWS[this.facing];
    const yawDelta = Math.atan2(
      Math.sin(targetYaw - this.listenerYaw),
      Math.cos(targetYaw - this.listenerYaw),
    );
    this.listenerYaw += yawDelta * 0.22;
    this.listenerForward = {
      x: Math.cos(this.listenerYaw),
      z: Math.sin(this.listenerYaw),
    };
    this.applyListenerPose();
  }

  testSpatialAudio(): boolean {
    if (!this.context || !this.enabled) return false;
    const forward = this.listenerForward;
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
    this.cancelNavigationCues(0.005);
    this.stopAmbient();
    const context = this.context;
    this.context = null;
    this.masterGain = null;
    this.navigationGain = null;
    if (context && context.state !== "closed") void context.close();
  }

  private startToneSource(source: ToneSource): void {
    source.oscillator.start(source.startAt);
    source.oscillator.stop(source.stopAt + 0.025);
  }

  private createDistanceGain(
    options: SpatialCueOptions,
    at: number,
  ): GainNode {
    const context = this.context as AudioContext;
    const gain = context.createGain();
    const offsetX = options.position.x - this.listenerPosition.x;
    const offsetY = (options.position.y ?? 0) - (this.listenerPosition.y ?? 0);
    const offsetZ = options.position.z - this.listenerPosition.z;
    const distance = Math.hypot(offsetX, offsetY, offsetZ);
    const refDistance = Math.max(0.01, options.refDistance ?? 0.8);
    const maxDistance = Math.max(refDistance, options.maxDistance ?? 14);
    const rolloff = Math.max(0, options.rolloffFactor ?? 1.15);
    const clampedDistance = Math.min(maxDistance, Math.max(refDistance, distance));
    const attenuation =
      refDistance /
      (refDistance + rolloff * (clampedDistance - refDistance));
    gain.gain.setValueAtTime(Math.max(0.035, Math.min(1, attenuation)), at);
    return gain;
  }

  private smoothAudioParam(
    parameter: AudioParam,
    value: number,
    at: number,
    timeConstant: number,
  ): void {
    parameter.cancelScheduledValues(at);
    parameter.setTargetAtTime(value, at, timeConstant);
  }

  private applyListenerPose(): void {
    if (!this.context) return;
    const listener = this.context.listener as LegacyAudioListener;
    const forward = this.listenerForward;
    const at = this.context.currentTime;
    const { x, y = 0, z } = this.listenerPosition;

    if (listener.positionX) {
      this.smoothAudioParam(listener.positionX, x, at, 0.018);
      this.smoothAudioParam(listener.positionY, y, at, 0.018);
      this.smoothAudioParam(listener.positionZ, z, at, 0.018);
      this.smoothAudioParam(listener.forwardX, forward.x, at, 0.028);
      this.smoothAudioParam(listener.forwardY, 0, at, 0.028);
      this.smoothAudioParam(listener.forwardZ, forward.z, at, 0.028);
      this.smoothAudioParam(listener.upX, 0, at, 0.028);
      this.smoothAudioParam(listener.upY, 1, at, 0.028);
      this.smoothAudioParam(listener.upZ, 0, at, 0.028);
    } else {
      listener.setPosition?.(x, y, z);
      listener.setOrientation?.(forward.x, 0, forward.z, 0, 1, 0);
    }
  }
}
