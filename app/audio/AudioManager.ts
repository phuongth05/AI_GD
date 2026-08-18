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

export type CardinalDirection = "NORTH" | "SOUTH" | "WEST" | "EAST";
export type GameplayCueFamily = "WALL" | "COLLISION" | "ECHO";
export type GameplayAudioPriority = GameplayCueFamily | "NONE";

export interface GameplayCueOptions {
  family: GameplayCueFamily;
  direction: CardinalDirection;
  distance?: number;
  intensity?: number;
}

export interface GameplayCueAcoustics {
  frequency: number;
  endFrequency: number;
  duration: number;
  gain: number;
  type: OscillatorType;
  pan: number;
}

export interface ExitProximityAcoustics {
  active: boolean;
  closeness: number;
  gain: number;
  frequency: number;
  pulseRate: number;
}

export const EXIT_PROXIMITY_RADIUS_CELLS = 3.5;

/** A centered, non-directional signal that only exists close to the exit. */
export function getExitProximityAcoustics(
  distanceCells: number,
  radiusCells = EXIT_PROXIMITY_RADIUS_CELLS,
): ExitProximityAcoustics {
  const radius = Math.max(0.1, radiusCells);
  const distance = Math.max(0, distanceCells);
  const active = distance < radius;
  const closeness = active ? Math.max(0, Math.min(1, 1 - distance / radius)) : 0;
  return {
    active,
    closeness,
    gain: active ? 0.002 + closeness * 0.006 : 0,
    frequency: 430 + closeness * 30,
    pulseRate: 0.48 + closeness * 0.32,
  };
}

/** Deterministic cardinal grammar shared by runtime audio and tests. */
export function getGameplayCueAcoustics(
  options: GameplayCueOptions,
): GameplayCueAcoustics {
  const directionFrequency = {
    WALL: { NORTH: 720, SOUTH: 190, WEST: 390, EAST: 390 },
    COLLISION: { NORTH: 620, SOUTH: 105, WEST: 210, EAST: 210 },
    ECHO: { NORTH: 1_080, SOUTH: 245, WEST: 560, EAST: 560 },
  } satisfies Record<GameplayCueFamily, Record<CardinalDirection, number>>;
  const frequency = directionFrequency[options.family][options.direction];
  const closeness = Math.max(0, Math.min(1, (0.68 - (options.distance ?? 0.45)) / 0.46));
  const intensity = Math.max(0.25, Math.min(1, options.intensity ?? 1));
  return {
    frequency,
    endFrequency:
      options.family === "WALL"
        ? frequency * 0.82
        : options.family === "COLLISION"
          ? frequency * 0.42
          : frequency * 1.08,
    duration: options.family === "WALL" ? 0.062 : options.family === "COLLISION" ? 0.075 : 0.34,
    gain:
      (options.family === "WALL"
        ? 0.009 + closeness * 0.012
        : options.family === "COLLISION"
          ? 0.09
          : 0.105) * intensity,
    type: options.family === "COLLISION" ? "square" : "sine",
    // Calibrated against Echo Steps' deployed headphone output: its channel
    // path reaches the listener mirrored, so compensate once at this boundary.
    pan: options.direction === "WEST" ? 0.98 : options.direction === "EAST" ? -0.98 : 0,
  };
}

interface ToneSource {
  oscillator: OscillatorNode;
  envelope: GainNode;
  startAt: number;
  stopAt: number;
  nodes: AudioNode[];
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

interface AudioManagerOptions {
  onInitialized?: () => void;
  onAvailabilityChanged?: (available: boolean) => void;
}

interface ExitProximityVoice {
  primary: OscillatorNode;
  harmonic: OscillatorNode;
  primaryGain: GainNode;
  harmonicGain: GainNode;
  mixGain: GainNode;
  pulse: OscillatorNode;
  pulseDepth: GainNode;
  targetGain: number;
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
  private activeVoices = new Set<ToneSource>();
  private exitProximity: ExitProximityVoice | null = null;
  private ambient: { oscillator: OscillatorNode; gain: GainNode } | null = null;
  private enabled = true;
  private navigationEnabled = true;
  private ambientEnabled = true;
  private masterVolume = 0.45;
  private gameplayPriority: GameplayAudioPriority = "NONE";
  private facing: Exclude<FacingDirection, "idle"> = "east";
  private listenerYaw = 0;
  private listenerForward = { x: 1, z: 0 };
  private listenerPosition: AudioWorldPosition = { x: 0, y: 0, z: 0 };
  private readonly onInitialized?: () => void;
  private readonly onAvailabilityChanged?: (available: boolean) => void;

  constructor(options?: AudioManagerOptions) {
    this.onInitialized = options?.onInitialized;
    this.onAvailabilityChanged = options?.onAvailabilityChanged;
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
      if (this.context.state === "closed") {
        this.context.onstatechange = null;
        this.context = null;
        this.masterGain = null;
        this.navigationGain = null;
        this.activeVoices.clear();
        this.exitProximity = null;
        this.ambient = null;
      } else {
        if (this.context.state === "suspended") {
          void this.context
            .resume()
            .then(() => this.reportAvailability(this.context?.state === "running"))
            .catch(() => this.reportAvailability(false));
        }
        return true;
      }
    }
    if (typeof window === "undefined") {
      return false;
    }

    const AudioContextClass =
      window.AudioContext ?? (window as WindowWithLegacyAudio).webkitAudioContext;
    if (!AudioContextClass) {
      this.reportAvailability(false);
      return false;
    }

    let context: AudioContext | null = null;
    try {
      context = new AudioContextClass();
      const masterGain = context.createGain();
      const navigationGain = context.createGain();
      masterGain.gain.value = this.enabled ? this.masterVolume : 0;
      navigationGain.gain.value = this.navigationEnabled ? 1 : 0;
      navigationGain.connect(masterGain);
      masterGain.connect(context.destination);
      this.context = context;
      this.masterGain = masterGain;
      this.navigationGain = navigationGain;
      context.onstatechange = () => this.reportAvailability(context.state === "running");
      this.applyListenerPose();
      if (context.state === "suspended") {
        void context
          .resume()
          .then(() => this.reportAvailability(context.state === "running"))
          .catch(() => this.reportAvailability(false));
      } else {
        this.reportAvailability(context.state === "running");
      }
      this.onInitialized?.();
      return true;
    } catch {
      if (context) {
        context.onstatechange = null;
        if (context.state !== "closed") void context.close();
      }
      this.context = null;
      this.masterGain = null;
      this.navigationGain = null;
      this.reportAvailability(false);
      return false;
    }
  }

  async ensureReady(): Promise<boolean> {
    if (!this.initialize() || !this.context) {
      this.reportAvailability(false);
      return false;
    }

    try {
      if (this.context.state !== "running" && this.context.state !== "closed") {
        await this.context.resume();
      }
      const available = this.context.state === "running";
      this.reportAvailability(available);
      return available;
    } catch {
      this.reportAvailability(false);
      return false;
    }
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!this.context || !this.masterGain) return;
    this.masterGain.gain.setTargetAtTime(
      enabled ? this.masterVolume : 0,
      this.context.currentTime,
      0.025,
    );
    if (!enabled) {
      this.cancelGameplayCues();
      this.stopExitProximity();
      this.stopAmbient();
    }
  }

  setNavigationEnabled(enabled: boolean): void {
    this.navigationEnabled = enabled;
    if (this.context && this.navigationGain) {
      this.navigationGain.gain.setTargetAtTime(
        enabled ? 1 : 0,
        this.context.currentTime,
        0.022,
      );
    }
    if (!enabled) {
      this.cancelGameplayCues();
      this.stopExitProximity();
    }
  }

  setAmbientEnabled(enabled: boolean): void {
    this.ambientEnabled = enabled;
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

  setGameplayPriority(priority: GameplayAudioPriority): void {
    this.gameplayPriority = priority;
    if (!this.context) return;
    if (this.ambient) {
      const ambientLevel =
        priority === "COLLISION" || priority === "ECHO"
          ? 0.0015
          : priority === "WALL"
            ? 0.0035
            : 0.006;
      this.ambient.gain.gain.setTargetAtTime(
        ambientLevel,
        this.context.currentTime,
        0.035,
      );
    }
    if (this.exitProximity) this.applyExitProximityLevel(this.exitProximity, 0.06);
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
    return { oscillator, envelope, startAt, stopAt, nodes: [oscillator, envelope] };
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
        source.nodes.push(panner);
        source.envelope.connect(panner).connect(this.masterGain);
        connected = true;
      } catch {
        connected = false;
      }
    }

    if (!connected && typeof this.context.createStereoPanner === "function") {
      const panner = this.context.createStereoPanner();
      const distanceGain = this.createDistanceGain(options, source.startAt);
      source.nodes.push(distanceGain, panner);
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
      source.nodes.push(distanceGain);
      source.envelope.connect(distanceGain).connect(this.masterGain);
    }

    this.startToneSource(source);
    return true;
  }

  playGameplayCue(options: GameplayCueOptions): boolean {
    if (!this.context || !this.navigationGain || !this.enabled || !this.navigationEnabled) {
      return false;
    }
    const acoustics = getGameplayCueAcoustics(options);
    const source = this.createToneSource({
      frequency: acoustics.frequency,
      endFrequency: acoustics.endFrequency,
      duration: acoustics.duration,
      gain: acoustics.gain,
      type: acoustics.type,
    });
    if (!source) return false;

    let output: AudioNode = source.envelope;
    if (typeof this.context.createStereoPanner === "function") {
      const stereo = this.context.createStereoPanner();
      source.nodes.push(stereo);
      stereo.pan.setValueAtTime(acoustics.pan, source.startAt);
      output.connect(stereo);
      output = stereo;
    }

    output.connect(this.navigationGain);
    this.startToneSource(source);
    return true;
  }

  cancelGameplayCues(fadeSeconds = 0.022): void {
    if (!this.context) return;
    const at = this.context.currentTime;
    for (const voice of this.activeVoices) {
      voice.envelope.gain.cancelScheduledValues(at);
      voice.envelope.gain.setTargetAtTime(0.0001, at, fadeSeconds);
      try {
        voice.oscillator.stop(at + fadeSeconds * 3);
      } catch {
        // The voice may already have ended between frames.
      }
    }
    this.activeVoices.clear();
  }

  updateExitProximity(distanceCells: number): void {
    const acoustics = getExitProximityAcoustics(distanceCells);
    if (
      !acoustics.active ||
      !this.context ||
      !this.navigationGain ||
      !this.enabled ||
      !this.navigationEnabled
    ) {
      this.stopExitProximity();
      return;
    }

    let voice = this.exitProximity;
    if (!voice) {
      const primary = this.context.createOscillator();
      const harmonic = this.context.createOscillator();
      const primaryGain = this.context.createGain();
      const harmonicGain = this.context.createGain();
      const mixGain = this.context.createGain();
      const pulse = this.context.createOscillator();
      const pulseDepth = this.context.createGain();
      primary.type = "sine";
      harmonic.type = "sine";
      pulse.type = "sine";
      primaryGain.gain.value = 0.74;
      harmonicGain.gain.value = 0.26;
      mixGain.gain.value = 0;
      pulseDepth.gain.value = 0;
      primary.connect(primaryGain).connect(mixGain);
      harmonic.connect(harmonicGain).connect(mixGain);
      pulse.connect(pulseDepth).connect(mixGain.gain);
      mixGain.connect(this.navigationGain);
      primary.start();
      harmonic.start();
      pulse.start();
      voice = {
        primary,
        harmonic,
        primaryGain,
        harmonicGain,
        mixGain,
        pulse,
        pulseDepth,
        targetGain: 0,
      };
      this.exitProximity = voice;
    }

    const at = this.context.currentTime;
    voice.targetGain = acoustics.gain;
    voice.primary.frequency.setTargetAtTime(acoustics.frequency, at, 0.12);
    voice.harmonic.frequency.setTargetAtTime(acoustics.frequency * 1.5, at, 0.12);
    voice.pulse.frequency.setTargetAtTime(acoustics.pulseRate, at, 0.18);
    this.applyExitProximityLevel(voice, 0.16);
  }

  stopExitProximity(fadeSeconds = 0.12): void {
    if (!this.exitProximity || !this.context) return;
    const voice = this.exitProximity;
    this.exitProximity = null;
    const at = this.context.currentTime;
    voice.mixGain.gain.cancelScheduledValues(at);
    voice.pulseDepth.gain.cancelScheduledValues(at);
    voice.mixGain.gain.setTargetAtTime(0, at, fadeSeconds);
    voice.pulseDepth.gain.setTargetAtTime(0, at, fadeSeconds);
    const stopAt = at + fadeSeconds * 4;
    voice.primary.addEventListener(
      "ended",
      () => {
        for (const node of [
          voice.primary,
          voice.harmonic,
          voice.pulse,
          voice.primaryGain,
          voice.harmonicGain,
          voice.pulseDepth,
          voice.mixGain,
        ]) {
          try {
            node.disconnect();
          } catch {
            // The node may already be disconnected during context teardown.
          }
        }
      },
      { once: true },
    );
    for (const oscillator of [voice.primary, voice.harmonic, voice.pulse]) {
      try {
        oscillator.stop(stopAt);
      } catch {
        // A simultaneous state change may already have stopped the layer.
      }
    }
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
    if (
      !this.context ||
      !this.masterGain ||
      !this.enabled ||
      !this.ambientEnabled ||
      this.ambient
    ) {
      return;
    }
    const oscillator = this.context.createOscillator();
    const gain = this.context.createGain();
    oscillator.type = "sine";
    oscillator.frequency.value = 54;
    gain.gain.value =
      this.gameplayPriority === "COLLISION" || this.gameplayPriority === "ECHO"
        ? 0.0015
        : this.gameplayPriority === "WALL"
          ? 0.0035
          : 0.006;
    oscillator.connect(gain).connect(this.masterGain);
    oscillator.start();
    this.ambient = { oscillator, gain };
  }

  stopAmbient(): void {
    if (!this.ambient) return;
    const ambient = this.ambient;
    this.ambient = null;
    try {
      ambient.oscillator.stop();
    } catch {
      // The oscillator may already have stopped during a concurrent mute.
    }
    ambient.oscillator.disconnect();
    ambient.gain.disconnect();
  }

  dispose(): void {
    this.cancelGameplayCues(0.005);
    this.stopExitProximity(0.005);
    this.stopAmbient();
    const context = this.context;
    if (context) context.onstatechange = null;
    this.context = null;
    this.masterGain = null;
    this.navigationGain = null;
    if (context && context.state !== "closed") void context.close();
  }

  private reportAvailability(available: boolean): void {
    this.onAvailabilityChanged?.(available);
  }

  private applyExitProximityLevel(voice: ExitProximityVoice, smoothing: number): void {
    if (!this.context) return;
    const ducking =
      this.gameplayPriority === "COLLISION" || this.gameplayPriority === "ECHO"
        ? 0.28
        : this.gameplayPriority === "WALL"
          ? 0.55
          : 1;
    const level = voice.targetGain * ducking;
    const at = this.context.currentTime;
    voice.mixGain.gain.setTargetAtTime(level, at, smoothing);
    voice.pulseDepth.gain.setTargetAtTime(level * 0.28, at, smoothing);
  }

  private startToneSource(source: ToneSource): void {
    this.activeVoices.add(source);
    source.oscillator.addEventListener(
      "ended",
      () => {
        this.activeVoices.delete(source);
        for (const node of source.nodes) {
          try {
            node.disconnect();
          } catch {
            // Disconnect is best-effort when the AudioContext is closing.
          }
        }
      },
      { once: true },
    );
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
