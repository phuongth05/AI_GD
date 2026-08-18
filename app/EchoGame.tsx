"use client";

import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import {
  AudioManager,
  type FacingDirection,
  type CardinalDirection,
  type GameplayCueFamily,
} from "./audio/AudioManager";
import {
  AUDIO_SETTINGS_STORAGE_KEY,
  DEFAULT_AUDIO_SETTINGS,
  parseAudioSettings,
} from "./audio/settings";
import {
  isAudioFirstNavigationUnavailable,
  type AudioAvailability,
  type AudioNavigationMode,
} from "./audio/audio-first-safety";
import {
  WallProximityScheduler,
  ECHO_STEP_INTERVAL_MS,
  createEchoBreadcrumb,
  detectNearbyWalls,
  type AudioPriority,
  type NearbyWalls,
  type WallProximityPlan,
} from "./audio/CardinalAudioNavigation";
import {
  COLS,
  EXIT,
  MAZE,
  ROWS,
  SPAWN,
  detectLoop,
  getNavigationContext,
  hasPlayerEnteredExit,
  isWall,
  localHint,
  shortestPath,
  shouldRequestAgentHint,
  worldToCell,
  type AgentHint,
  type AgentTrigger,
  type Direction,
  type NavigationContext,
  type Point,
  type Telemetry,
} from "./game";
import { canTransitionGameState, type GameState } from "./game-state";
import { GAMEPLAY_HELP, shouldOpenGameplayHelp } from "./gameplay-help";
import { formatNearbyWalls, shouldToggleDeveloperMode } from "./developer-mode";
import {
  canEmitEcho,
  canOccupyCircle,
  isGameplayKey,
  movementInputFromKeys,
  resolvePlayerMovement,
  shouldRegisterCollision,
  shouldSuppressGameplayKey,
  shouldTriggerEchoKey,
} from "./gameplay-robustness";
import {
  shouldOpenRestartConfirmation,
  shouldResumeAfterRestartCancel,
  type RestartConfirmationOrigin,
} from "./restart-confirmation";
import {
  createRunStats,
  recordRunCellVisit,
  recordRunDirection,
  shiftRunStatsAfterPause,
  updateRunStatsClock,
  type RunMode,
  type RunMovementDirection,
} from "./run-stats";

type PausePanel = "menu" | "audio-settings" | "help" | "restart-confirm";
type TutorialStep = 1 | 2 | 3 | 4;

interface Pulse extends Point {
  startedAt: number;
}

interface Ripple extends Point {
  startedAt: number;
}

interface TrailPoint extends Point {
  time: number;
}

const ECHO_COOLDOWN = 2_000;
const ECHO_DURATION = 1_000;
const ECHO_RADIUS = 6.3;
const PLAYER_RADIUS = 0.22;
const MOVE_SPEED = 2.85;
const REVEAL_DURATION = 1_500;
const AUDIO_FIRST_REVEAL_DURATION = 360;
const WALL_ANALYSIS_INTERVAL = 110;
const COLLISION_AUDIO_COOLDOWN = 320;
const TUTORIAL_CORRIDOR_Y = 1.5;
const TUTORIAL_WALL_START_X = 4.45;
const TUTORIAL_COLLISION_START_X = 5.3;
const INITIAL_RUN_STATS = {
  duration: 0,
  echoes: 0,
  collisions: 0,
  distance: 0,
};

const INITIAL_NEARBY_WALLS = detectNearbyWalls(
  { x: SPAWN.x + 0.5, y: SPAWN.y + 0.5 },
  isWall,
);

function createTelemetry(now: number, mode: RunMode = "VISUAL_AUDIO"): Telemetry {
  const initialPath = shortestPath(SPAWN).length - 1;
  return {
    runStats: createRunStats(now, mode, `${SPAWN.x},${SPAWN.y}`),
    playerPosition: { x: SPAWN.x + 0.5, y: SPAWN.y + 0.5 },
    movementDirection: "idle",
    movementHistory: [],
    wallCollisions: 0,
    collisionHistory: [],
    echoUses: 0,
    lastEchoAt: null,
    totalDistance: 0,
    distanceToExit: initialPath,
    distanceHistory: [{ time: now, distance: initialPath }],
    lastMeaningfulProgressAt: now,
    visitedRegions: new Map([["0,0", 1]]),
  };
}

function formatTime(milliseconds: number): string {
  const totalSeconds = Math.max(0, Math.floor(milliseconds / 1_000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${seconds.toString().padStart(2, "0")}`;
}

function wordCount(value: string): number {
  return value.trim().split(/\s+/).filter(Boolean).length;
}

export default function EchoGame() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const frameRef = useRef<number | null>(null);
  const gameStateRef = useRef<GameState>("MENU");
  const playerRef = useRef<Point>({ x: SPAWN.x + 0.5, y: SPAWN.y + 0.5 });
  const keysRef = useRef(new Set<string>());
  const echoKeyHeldRef = useRef(false);
  const pulsesRef = useRef<Pulse[]>([]);
  const ripplesRef = useRef<Ripple[]>([]);
  const trailRef = useRef<TrailPoint[]>([]);
  const revealsRef = useRef(new Map<string, number>());
  const lastEchoRef = useRef(-Infinity);
  const lastFrameRef = useRef(0);
  const lastTrailRef = useRef(0);
  const wallSchedulerRef = useRef(new WallProximityScheduler());
  const navigationTimersRef = useRef<number[]>([]);
  const navigationSequenceRef = useRef(0);
  const nearbyWallsRef = useRef<NearbyWalls>(INITIAL_NEARBY_WALLS);
  const lastWallAnalysisRef = useRef(0);
  const wallSuppressedUntilRef = useRef(-Infinity);
  const audioPriorityRef = useRef<{ priority: AudioPriority; until: number }>({
    priority: "NONE",
    until: -Infinity,
  });
  const lastTelemetryRef = useRef(0);
  const lastAgentCheckRef = useRef(0);
  const lastHintAtRef = useRef(0);
  const startedAtRef = useRef(0);
  const wonAtRef = useRef(0);
  const hasCompletedGameRef = useRef(false);
  const pausedAtRef = useRef(0);
  const previousBestDistanceRef = useRef(Infinity);
  const lastCollisionCueRef = useRef(-Infinity);
  const hintCountRef = useRef(0);
  const unsuccessfulHintsRef = useRef(0);
  const telemetryRef = useRef<Telemetry>(createTelemetry(0));
  const lastRunDirectionRef = useRef<RunMovementDirection>("idle");
  const lastMeaningfulMovementAtRef = useRef(0);
  const lastRunCellRef = useRef(`${SPAWN.x},${SPAWN.y}`);
  const recentRunCellVisitsRef = useRef(new Map([[`${SPAWN.x},${SPAWN.y}`, 0]]));
  const pendingHintRef = useRef<AbortController | null>(null);
  const developerModeRef = useRef(false);
  const showCompleteMazeRef = useRef(false);
  const showShortestPathRef = useRef(false);
  const highlightExitRef = useRef(false);
  const reducedMotionRef = useRef(false);
  const mutedRef = useRef(!DEFAULT_AUDIO_SETTINGS.masterEnabled);
  const volumeRef = useRef(DEFAULT_AUDIO_SETTINGS.masterVolume);
  const navigationAudioRef = useRef(DEFAULT_AUDIO_SETTINGS.navigationEnabled);
  const ambientAudioRef = useRef(DEFAULT_AUDIO_SETTINGS.ambientEnabled);
  const audioNavigationModeRef = useRef<AudioNavigationMode>("visual-audio");
  const audioFailureHandlerRef = useRef<() => void>(() => undefined);
  const blindNavigationRef = useRef(false);
  const audioManagerRef = useRef<AudioManager | null>(null);
  const tutorialStepRef = useRef<TutorialStep>(1);
  const tutorialPlayerRef = useRef<Point>({
    x: TUTORIAL_WALL_START_X,
    y: TUTORIAL_CORRIDOR_Y,
  });
  const tutorialWallSchedulerRef = useRef(new WallProximityScheduler());
  const tutorialLastWallAnalysisRef = useRef(0);
  const tutorialLastCollisionRef = useRef(-Infinity);
  const tutorialLastUiUpdateRef = useRef(0);

  const [gameState, setGameState] = useState<GameState>("MENU");
  const [hint, setHint] = useState<AgentHint>({
    hint: "Listen to the space around you.",
    intent: "encouragement",
  });
  const [guideStatus, setGuideStatus] = useState<"quiet" | "listening" | "speaking">(
    "quiet",
  );
  const [cooldownLeft, setCooldownLeft] = useState(0);
  const [developerMode, setDeveloperMode] = useState(false);
  const [showCompleteMaze, setShowCompleteMaze] = useState(false);
  const [showShortestPath, setShowShortestPath] = useState(false);
  const [highlightExit, setHighlightExit] = useState(false);
  const [debugTrigger, setDebugTrigger] = useState("Waiting for play");
  const [muted, setMuted] = useState(!DEFAULT_AUDIO_SETTINGS.masterEnabled);
  const [volume, setVolume] = useState(DEFAULT_AUDIO_SETTINGS.masterVolume);
  const [navigationAudioEnabled, setNavigationAudioEnabled] = useState(
    DEFAULT_AUDIO_SETTINGS.navigationEnabled,
  );
  const [ambientAudioEnabled, setAmbientAudioEnabled] = useState(
    DEFAULT_AUDIO_SETTINGS.ambientEnabled,
  );
  const [audioSettingsLoaded, setAudioSettingsLoaded] = useState(false);
  const [pausePanel, setPausePanel] = useState<PausePanel>("menu");
  const [restartConfirmationOrigin, setRestartConfirmationOrigin] =
    useState<RestartConfirmationOrigin>("PLAYING");
  const [tutorialStep, setTutorialStep] = useState<TutorialStep>(1);
  const [tutorialPosition, setTutorialPosition] = useState(TUTORIAL_WALL_START_X);
  const [tutorialCollisionCount, setTutorialCollisionCount] = useState(0);
  const [tutorialEchoPlayed, setTutorialEchoPlayed] = useState(false);
  const [audioNavigationMode, setAudioNavigationMode] =
    useState<AudioNavigationMode>("visual-audio");
  const [audioAvailability, setAudioAvailability] = useState<AudioAvailability>("idle");
  const [showAudioSafety, setShowAudioSafety] = useState(false);
  const [audioEnablePending, setAudioEnablePending] = useState(false);
  const [nearbyWalls, setNearbyWalls] = useState<NearbyWalls>(INITIAL_NEARBY_WALLS);
  const [playerCell, setPlayerCell] = useState(SPAWN);
  const [currentCollision, setCurrentCollision] =
    useState<CardinalDirection | "NONE">("NONE");
  const [shortestPathLength, setShortestPathLength] = useState(
    Math.max(0, shortestPath(SPAWN).length - 1),
  );
  const [echoNextDirection, setEchoNextDirection] =
    useState<CardinalDirection | "NONE">("NONE");
  const [audioPriority, setAudioPriority] = useState<AudioPriority>("NONE");
  const [audioOutput, setAudioOutput] = useState("NONE");
  const [blindNavigationTest, setBlindNavigationTest] = useState(false);
  const [audioDebug, setAudioDebug] = useState({
    x: SPAWN.x + 0.5,
    z: SPAWN.y + 0.5,
    direction: "idle" as FacingDirection,
    facing: "east" as Exclude<FacingDirection, "idle">,
    spatializer: "HRTF" as "HRTF" | "stereo" | "center",
  });
  const [stats, setStats] = useState(INITIAL_RUN_STATS);
  const audioInitialized = audioAvailability === "ready";

  const transitionTo = useCallback((next: GameState) => {
    if (!canTransitionGameState(gameStateRef.current, next)) return;
    gameStateRef.current = next;
    setGameState(next);
  }, []);

  useEffect(() => {
    const manager = new AudioManager({
      onAvailabilityChanged: (available) => {
        setAudioAvailability(available ? "ready" : "failed");
        if (!available && audioNavigationModeRef.current === "audio-first") {
          if (gameStateRef.current === "PLAYING") audioFailureHandlerRef.current();
          else setShowAudioSafety(true);
        }
      },
    });
    manager.setEnabled(!mutedRef.current);
    manager.setMasterVolume(volumeRef.current);
    manager.setNavigationEnabled(navigationAudioRef.current);
    manager.setAmbientEnabled(ambientAudioRef.current);
    manager.updateListenerFromPlayer(playerRef.current, "idle");
    audioManagerRef.current = manager;
    return () => {
      manager.dispose();
      if (audioManagerRef.current === manager) audioManagerRef.current = null;
    };
  }, []);

  useEffect(() => {
    const loadTimer = window.setTimeout(() => {
      let settings = DEFAULT_AUDIO_SETTINGS;
      try {
        settings = parseAudioSettings(window.localStorage.getItem(AUDIO_SETTINGS_STORAGE_KEY));
      } catch {
        settings = { ...DEFAULT_AUDIO_SETTINGS };
      }

      mutedRef.current = !settings.masterEnabled;
      volumeRef.current = settings.masterVolume;
      navigationAudioRef.current = settings.navigationEnabled;
      ambientAudioRef.current = settings.ambientEnabled;
      setMuted(!settings.masterEnabled);
      setVolume(settings.masterVolume);
      setNavigationAudioEnabled(settings.navigationEnabled);
      setAmbientAudioEnabled(settings.ambientEnabled);
      const manager = audioManagerRef.current;
      manager?.setEnabled(settings.masterEnabled);
      manager?.setMasterVolume(settings.masterVolume);
      manager?.setNavigationEnabled(settings.navigationEnabled);
      manager?.setAmbientEnabled(settings.ambientEnabled);
      setAudioSettingsLoaded(true);
    }, 0);
    return () => window.clearTimeout(loadTimer);
  }, []);

  useEffect(() => {
    if (!audioSettingsLoaded) return;
    try {
      window.localStorage.setItem(
        AUDIO_SETTINGS_STORAGE_KEY,
        JSON.stringify({
          masterEnabled: !muted,
          masterVolume: volume,
          navigationEnabled: navigationAudioEnabled,
          ambientEnabled: ambientAudioEnabled,
        }),
      );
    } catch {
      // Settings still remain active for the current page session.
    }
  }, [ambientAudioEnabled, audioSettingsLoaded, muted, navigationAudioEnabled, volume]);

  const initializeAudio = useCallback(() => {
    const manager = audioManagerRef.current;
    if (!manager) return false;
    manager.setEnabled(!mutedRef.current);
    manager.setMasterVolume(volumeRef.current);
    manager.setNavigationEnabled(navigationAudioRef.current);
    manager.setAmbientEnabled(ambientAudioRef.current);
    const initialized = manager.initialize();
    if (!initialized) setAudioAvailability("failed");
    return initialized;
  }, []);

  const ensureNavigationAudio = useCallback(async () => {
    if (mutedRef.current || !navigationAudioRef.current) return false;
    const manager = audioManagerRef.current;
    if (!manager) {
      setAudioAvailability("failed");
      return false;
    }
    manager.setEnabled(true);
    manager.setNavigationEnabled(true);
    manager.setMasterVolume(volumeRef.current);
    const available = await manager.ensureReady();
    setAudioAvailability(available ? "ready" : "failed");
    return available;
  }, []);

  const tone = useCallback(
    (
      frequency: number,
      duration: number,
      gainAmount: number,
      type: OscillatorType = "sine",
      endFrequency?: number,
    ) => {
      audioManagerRef.current?.playTone({
        frequency,
        duration,
        gain: gainAmount,
        type,
        endFrequency,
      });
    },
    [],
  );

  const startAmbient = useCallback(() => {
    audioManagerRef.current?.startAmbient();
  }, []);

  const stopAmbient = useCallback(() => {
    audioManagerRef.current?.stopAmbient();
  }, []);

  const cancelGameplaySequence = useCallback((clearHud = true) => {
    navigationSequenceRef.current += 1;
    for (const timer of navigationTimersRef.current) window.clearTimeout(timer);
    navigationTimersRef.current = [];
    audioManagerRef.current?.cancelGameplayCues();
    audioPriorityRef.current = { priority: "NONE", until: -Infinity };
    audioManagerRef.current?.setGameplayPriority("NONE");
    if (clearHud) {
      audioManagerRef.current?.stopExitProximity();
      setAudioPriority("NONE");
      setAudioOutput("NONE");
    }
  }, []);

  const clearTransientVisuals = useCallback(() => {
    pulsesRef.current = [];
    ripplesRef.current = [];
    trailRef.current = [];
    revealsRef.current.clear();
  }, []);

  const playWallProximityPlan = useCallback(
    (cuePlan: WallProximityPlan, now: number, activeState: GameState = "PLAYING") => {
      cancelGameplaySequence(false);
      if (mutedRef.current || !navigationAudioRef.current) {
        setAudioPriority("NONE");
        setAudioOutput("NONE");
        return;
      }

      audioPriorityRef.current = { priority: "WALL", until: now + cuePlan.durationMs };
      setAudioPriority("WALL");
      const sequence = navigationSequenceRef.current;
      for (const cue of cuePlan.events) {
        const timer = window.setTimeout(() => {
          if (
            navigationSequenceRef.current !== sequence ||
            gameStateRef.current !== activeState ||
            !navigationAudioRef.current
          ) {
            return;
          }
          audioManagerRef.current?.playGameplayCue({
            family: "WALL",
            direction: cue.direction,
            distance: cue.distance,
          });
          setAudioOutput(`WALL_${cue.direction}`);
        }, cue.delayMs);
        navigationTimersRef.current.push(timer);
      }

      const finishTimer = window.setTimeout(() => {
        if (navigationSequenceRef.current !== sequence) return;
        audioPriorityRef.current = { priority: "NONE", until: -Infinity };
        setAudioPriority("NONE");
        setAudioOutput("NONE");
      }, cuePlan.durationMs + 45);
      navigationTimersRef.current.push(finishTimer);
    },
    [cancelGameplaySequence],
  );

  const playEchoRoute = useCallback(
    (
      directions: CardinalDirection[],
      now: number,
      startDelayMs = 0,
      activeState: GameState = "PLAYING",
    ) => {
      cancelGameplaySequence(false);
      if (mutedRef.current || !navigationAudioRef.current || directions.length === 0) {
        setAudioPriority("NONE");
        setAudioOutput("NONE");
        return;
      }

      const durationMs =
        startDelayMs + (directions.length - 1) * ECHO_STEP_INTERVAL_MS + 340;
      wallSuppressedUntilRef.current = Math.max(
        wallSuppressedUntilRef.current,
        now + durationMs + 900,
      );
      audioPriorityRef.current = { priority: "ECHO", until: now + durationMs };
      setAudioPriority("ECHO");
      const sequence = navigationSequenceRef.current;
      directions.forEach((direction, index) => {
        const timer = window.setTimeout(() => {
          if (
            navigationSequenceRef.current !== sequence ||
            gameStateRef.current !== activeState ||
            !navigationAudioRef.current
          ) {
            return;
          }
          audioManagerRef.current?.playGameplayCue({
            family: "ECHO",
            direction,
            intensity: Math.max(0.55, 1 - index * 0.12),
          });
          setAudioOutput(`ECHO_${direction}`);
        }, startDelayMs + index * ECHO_STEP_INTERVAL_MS);
        navigationTimersRef.current.push(timer);
      });
      const finishTimer = window.setTimeout(() => {
        if (navigationSequenceRef.current !== sequence) return;
        audioPriorityRef.current = { priority: "NONE", until: -Infinity };
        setAudioPriority("NONE");
        setAudioOutput("NONE");
      }, durationMs + 35);
      navigationTimersRef.current.push(finishTimer);
    },
    [cancelGameplaySequence],
  );

  const playIsolatedGameplayCue = useCallback(
    (
      family: GameplayCueFamily,
      direction: CardinalDirection,
      activeState: GameState = "PLAYING",
    ) => {
      if (gameStateRef.current !== activeState) return;
      mutedRef.current = false;
      setMuted(false);
      const manager = audioManagerRef.current;
      if (!manager) return;
      manager.setEnabled(true);
      manager.setMasterVolume(volumeRef.current);
      if (!initializeAudio()) return;
      cancelGameplaySequence(false);
      const priority: AudioPriority = family === "COLLISION" ? "COLLISION" : family;
      manager.playGameplayCue({
        family,
        direction,
        distance: family === "WALL" ? 0.42 : undefined,
      });
      audioPriorityRef.current = { priority, until: performance.now() + 420 };
      setAudioPriority(priority);
      setAudioOutput(`${family}_${direction}`);
      setCurrentCollision(family === "COLLISION" ? direction : "NONE");
      if (family === "ECHO") setEchoNextDirection(direction);
      const sequence = navigationSequenceRef.current;
      const timer = window.setTimeout(() => {
        if (navigationSequenceRef.current !== sequence) return;
        audioPriorityRef.current = { priority: "NONE", until: -Infinity };
        setAudioPriority("NONE");
        setAudioOutput("NONE");
        setCurrentCollision("NONE");
      }, family === "ECHO" ? 420 : 180);
      navigationTimersRef.current.push(timer);
    },
    [cancelGameplaySequence, initializeAudio],
  );

  const prepareTutorialNavigationAudio = useCallback(() => {
    mutedRef.current = false;
    navigationAudioRef.current = true;
    setMuted(false);
    setNavigationAudioEnabled(true);
    const manager = audioManagerRef.current;
    manager?.setEnabled(true);
    manager?.setNavigationEnabled(true);
    manager?.setMasterVolume(volumeRef.current);
    return initializeAudio();
  }, [initializeAudio]);

  const setTutorialStage = useCallback(
    (nextStep: TutorialStep) => {
      cancelGameplaySequence();
      keysRef.current.clear();
      tutorialStepRef.current = nextStep;
      setTutorialStep(nextStep);
      tutorialWallSchedulerRef.current.reset();
      tutorialLastWallAnalysisRef.current = performance.now();
      tutorialLastCollisionRef.current = -Infinity;
      const startX = nextStep === 3 ? TUTORIAL_COLLISION_START_X : TUTORIAL_WALL_START_X;
      tutorialPlayerRef.current = { x: startX, y: TUTORIAL_CORRIDOR_Y };
      setTutorialPosition(startX);
      setTutorialCollisionCount(0);
      if (nextStep === 4) setTutorialEchoPlayed(false);
    },
    [cancelGameplaySequence],
  );

  const playTutorialDirection = useCallback(
    (direction: CardinalDirection) => {
      if (gameStateRef.current !== "TUTORIAL" || tutorialStepRef.current !== 1) return;
      if (!prepareTutorialNavigationAudio()) return;
      playIsolatedGameplayCue("ECHO", direction, "TUTORIAL");
    },
    [playIsolatedGameplayCue, prepareTutorialNavigationAudio],
  );

  const playTutorialEcho = useCallback(() => {
    if (gameStateRef.current !== "TUTORIAL" || tutorialStepRef.current !== 4) return;
    if (!prepareTutorialNavigationAudio()) return;
    const path = shortestPath(SPAWN);
    const breadcrumb = createEchoBreadcrumb(path, isWall);
    setTutorialEchoPlayed(true);
    playEchoRoute(breadcrumb, performance.now(), 0, "TUTORIAL");
  }, [playEchoRoute, prepareTutorialNavigationAudio]);

  const handleAudioToggle = useCallback(() => {
    const nextMuted = !mutedRef.current;
    mutedRef.current = nextMuted;
    setMuted(nextMuted);
    const manager = audioManagerRef.current;
    if (!nextMuted) {
      manager?.setEnabled(true);
      initializeAudio();
      if (gameStateRef.current === "PLAYING") manager?.startAmbient();
    } else {
      cancelGameplaySequence();
      manager?.setEnabled(false);
      if (
        audioNavigationModeRef.current === "audio-first" &&
        gameStateRef.current === "PLAYING"
      ) {
        audioFailureHandlerRef.current();
      }
    }
  }, [cancelGameplaySequence, initializeAudio]);

  const handleNavigationAudioToggle = useCallback(() => {
    const nextEnabled = !navigationAudioRef.current;
    navigationAudioRef.current = nextEnabled;
    setNavigationAudioEnabled(nextEnabled);
    audioManagerRef.current?.setNavigationEnabled(nextEnabled);
    if (!nextEnabled) {
      cancelGameplaySequence();
      if (
        audioNavigationModeRef.current === "audio-first" &&
        gameStateRef.current === "PLAYING"
      ) {
        audioFailureHandlerRef.current();
      }
    }
  }, [cancelGameplaySequence]);

  const handleAmbientAudioToggle = useCallback(() => {
    setAmbientAudioEnabled((current) => {
      const nextEnabled = !current;
      ambientAudioRef.current = nextEnabled;
      audioManagerRef.current?.setAmbientEnabled(nextEnabled);
      if (nextEnabled && !mutedRef.current && gameStateRef.current === "PLAYING") {
        initializeAudio();
        startAmbient();
      }
      return nextEnabled;
    });
  }, [initializeAudio, startAmbient]);

  const handleAudioNavigationMode = useCallback(
    (nextMode: AudioNavigationMode) => {
      audioNavigationModeRef.current = nextMode;
      setAudioNavigationMode(nextMode);
      if (
        gameStateRef.current === "PLAYING" ||
        gameStateRef.current === "PAUSED"
      ) {
        telemetryRef.current.runStats.mode =
          nextMode === "audio-first" ? "AUDIO_FIRST" : "VISUAL_AUDIO";
      }
      if (nextMode === "audio-first") {
        revealsRef.current.clear();
        if (
          mutedRef.current ||
          !navigationAudioRef.current ||
          audioAvailability === "failed"
        ) {
          setShowAudioSafety(true);
          if (gameStateRef.current === "PLAYING") audioFailureHandlerRef.current();
        }
        if (!mutedRef.current) {
          if (!initializeAudio()) setShowAudioSafety(true);
          if (gameStateRef.current === "PLAYING") startAmbient();
        }
      }
      if (nextMode === "visual-audio") setShowAudioSafety(false);
      if (gameStateRef.current === "PLAYING") {
        window.setTimeout(() => canvasRef.current?.focus(), 0);
      }
    },
    [audioAvailability, initializeAudio, startAmbient],
  );

  const handleEnableNavigationAudio = useCallback(async () => {
    if (audioEnablePending) return;
    setAudioEnablePending(true);
    mutedRef.current = false;
    navigationAudioRef.current = true;
    setMuted(false);
    setNavigationAudioEnabled(true);
    audioManagerRef.current?.setEnabled(true);
    audioManagerRef.current?.setNavigationEnabled(true);
    const available = await ensureNavigationAudio();
    setShowAudioSafety(!available);
    setAudioEnablePending(false);
  }, [audioEnablePending, ensureNavigationAudio]);

  const useVisualAudioMode = useCallback(() => {
    handleAudioNavigationMode("visual-audio");
    setShowAudioSafety(false);
  }, [handleAudioNavigationMode]);

  const handleBlindNavigationTest = useCallback((enabled: boolean) => {
    blindNavigationRef.current = enabled;
    setBlindNavigationTest(enabled);
    revealsRef.current.clear();
    window.setTimeout(() => canvasRef.current?.focus(), 0);
  }, []);

  const setDeveloperModeEnabled = useCallback(
    (enabled: boolean) => {
      developerModeRef.current = enabled;
      setDeveloperMode(enabled);
      if (!enabled) handleBlindNavigationTest(false);
    },
    [handleBlindNavigationTest],
  );

  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("debug") !== "1") return;
    const timer = window.setTimeout(() => setDeveloperModeEnabled(true), 0);
    return () => window.clearTimeout(timer);
  }, [setDeveloperModeEnabled]);

  const handleTestAudio = useCallback(() => {
    mutedRef.current = false;
    setMuted(false);
    const manager = audioManagerRef.current;
    manager?.setEnabled(true);
    manager?.setMasterVolume(volumeRef.current);
    if (initializeAudio()) {
      manager?.cancelGameplayCues();
      manager?.playGameplayCue({ family: "ECHO", direction: "EAST" });
    }
    setAudioDebug({
      x: playerRef.current.x,
      z: playerRef.current.y,
      direction: telemetryRef.current.movementDirection,
      facing: manager?.currentFacingDirection ?? "east",
      spatializer: manager?.spatializer ?? "HRTF",
    });
  }, [initializeAudio]);

  const canOccupy = useCallback(
    (x: number, y: number): boolean =>
      canOccupyCircle(x, y, PLAYER_RADIUS, isWall),
    [],
  );

  const playCollisionFeedback = useCallback(
    (now: number, direction: CardinalDirection, activeState: GameState = "PLAYING") => {
      if (
        gameStateRef.current !== activeState ||
        mutedRef.current ||
        !navigationAudioRef.current
      ) {
        return;
      }
      cancelGameplaySequence(false);
      wallSuppressedUntilRef.current = Math.max(wallSuppressedUntilRef.current, now + 430);
      audioPriorityRef.current = { priority: "COLLISION", until: now + 150 };
      setAudioPriority("COLLISION");
      setAudioOutput(`COLLISION_${direction}`);
      setCurrentCollision(direction);
      audioManagerRef.current?.playGameplayCue({ family: "COLLISION", direction });
      const sequence = navigationSequenceRef.current;
      const clearTimer = window.setTimeout(() => {
        if (navigationSequenceRef.current !== sequence) return;
        audioPriorityRef.current = { priority: "NONE", until: -Infinity };
        setAudioPriority("NONE");
        setAudioOutput("NONE");
        setCurrentCollision("NONE");
      }, 170);
      navigationTimersRef.current.push(clearTimer);
    },
    [cancelGameplaySequence],
  );

  const registerCollision = useCallback(
    (
      now: number,
      attemptedX: number,
      attemptedY: number,
      direction: CardinalDirection,
    ) => {
      if (gameStateRef.current !== "PLAYING") return;
      if (
        !shouldRegisterCollision(
          now,
          lastCollisionCueRef.current,
          COLLISION_AUDIO_COOLDOWN,
        )
      ) {
        return;
      }
      lastCollisionCueRef.current = now;
      const telemetry = telemetryRef.current;
      telemetry.wallCollisions += 1;
      telemetry.runStats.collisionCount += 1;
      telemetry.collisionHistory.push({ x: attemptedX, y: attemptedY, time: now });
      telemetry.collisionHistory = telemetry.collisionHistory.filter(
        (collision) => now - collision.time < 30_000,
      );
      ripplesRef.current.push({ x: attemptedX, y: attemptedY, startedAt: now });
      playCollisionFeedback(now, direction);
    },
    [playCollisionFeedback],
  );

  const emitEcho = useCallback(
    (now = performance.now()) => {
      if (!canEmitEcho(gameStateRef.current, now, lastEchoRef.current, ECHO_COOLDOWN)) {
        return;
      }
      lastEchoRef.current = now;
      const player = playerRef.current;
      pulsesRef.current.push({ x: player.x, y: player.y, startedAt: now });
      telemetryRef.current.echoUses += 1;
      telemetryRef.current.runStats.echoCount += 1;
      telemetryRef.current.lastEchoAt = now;
      setCooldownLeft(ECHO_COOLDOWN);
      const cell = worldToCell(player);
      const path = shortestPath(cell);
      const breadcrumb = createEchoBreadcrumb(path, isWall);
      const nextDirection = breadcrumb[0] ?? "NONE";
      setPlayerCell(cell);
      setShortestPathLength(Math.max(0, path.length - 1));
      setEchoNextDirection(nextDirection);

      const collisionDelay =
        audioPriorityRef.current.priority === "COLLISION" && audioPriorityRef.current.until > now
          ? audioPriorityRef.current.until - now + 35
          : 0;
      wallSuppressedUntilRef.current = Math.max(
        wallSuppressedUntilRef.current,
        now +
          collisionDelay +
          Math.max(1, breadcrumb.length) * ECHO_STEP_INTERVAL_MS +
          1_000,
      );
      if (collisionDelay > 0) {
        const timer = window.setTimeout(
          () => playEchoRoute(breadcrumb, performance.now()),
          collisionDelay,
        );
        navigationTimersRef.current.push(timer);
      } else {
        playEchoRoute(breadcrumb, now);
      }
    },
    [playEchoRoute],
  );

  const requestHint = useCallback(async (trigger: AgentTrigger, navigation: NavigationContext) => {
    if (!trigger.shouldRequest || pendingHintRef.current || gameStateRef.current !== "PLAYING") return;
    const controller = new AbortController();
    pendingHintRef.current = controller;
    setGuideStatus("listening");
    setDebugTrigger(`${trigger.reason} · ${trigger.severity}`);

    const telemetry = telemetryRef.current;
    const fallback = localHint(trigger, navigation, unsuccessfulHintsRef.current);
    const recentDirections = telemetry.movementHistory
      .slice(-8)
      .map((sample) => sample.direction)
      .filter((value) => value !== "idle");
    const timeout = window.setTimeout(() => controller.abort(), 3_500);

    try {
      const response = await fetch("/api/echo-guide", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          triggerReason: trigger.reason,
          severity: trigger.severity,
          playerCell: navigation.playerCell,
          relativeExitDirection: navigation.relativeExitDirection,
          recommendedDirection: navigation.recommendedDirection,
          pathDistance: navigation.pathDistance,
          inDeadEnd: navigation.inDeadEnd,
          nearIntersection: navigation.nearIntersection,
          recentCollisionCount: navigation.recentCollisionCount,
          looping: navigation.recentLoopDetected,
          recentMovementDirections: recentDirections,
          timeSinceProgress: Math.round(
            (performance.now() - telemetry.lastMeaningfulProgressAt) / 1_000,
          ),
          timeSincePreviousHint: Math.round(
            (performance.now() - lastHintAtRef.current) / 1_000,
          ),
          unsuccessfulHints: unsuccessfulHintsRef.current,
        }),
      });
      if (!response.ok) throw new Error("Guide unavailable");
      const candidate = (await response.json()) as Partial<AgentHint>;
      const intents = ["direction", "loop_warning", "collision_help", "encouragement"];
      if (
        typeof candidate.hint !== "string" ||
        wordCount(candidate.hint) > 15 ||
        candidate.hint.length > 120 ||
        !intents.includes(candidate.intent ?? "") ||
        /\b\d+\s*,\s*\d+\b/.test(candidate.hint)
      ) {
        throw new Error("Invalid guide response");
      }
      if (gameStateRef.current === "PLAYING" && pendingHintRef.current === controller) {
        setHint(candidate as AgentHint);
      }
    } catch {
      if (gameStateRef.current === "PLAYING" && pendingHintRef.current === controller) {
        setHint(fallback);
      }
    } finally {
      window.clearTimeout(timeout);
      if (pendingHintRef.current === controller) {
        pendingHintRef.current = null;
        if (gameStateRef.current === "PLAYING") {
          lastHintAtRef.current = performance.now();
          hintCountRef.current += 1;
          unsuccessfulHintsRef.current += 1;
          setGuideStatus("speaking");
          window.setTimeout(() => {
            if (gameStateRef.current === "PLAYING") setGuideStatus("quiet");
          }, 2_200);
        }
      }
    }
  }, []);

  const initializeRun = useCallback((now: number) => {
    pendingHintRef.current?.abort();
    pendingHintRef.current = null;
    playerRef.current = { x: SPAWN.x + 0.5, y: SPAWN.y + 0.5 };
    keysRef.current.clear();
    echoKeyHeldRef.current = false;
    clearTransientVisuals();
    lastEchoRef.current = -Infinity;
    lastFrameRef.current = now;
    lastTrailRef.current = now;
    cancelGameplaySequence();
    wallSchedulerRef.current.reset();
    nearbyWallsRef.current = INITIAL_NEARBY_WALLS;
    lastWallAnalysisRef.current = now;
    wallSuppressedUntilRef.current = -Infinity;
    audioPriorityRef.current = { priority: "NONE", until: -Infinity };
    lastTelemetryRef.current = now;
    lastAgentCheckRef.current = now;
    startedAtRef.current = now;
    wonAtRef.current = 0;
    hasCompletedGameRef.current = false;
    pausedAtRef.current = 0;
    lastHintAtRef.current = now;
    lastCollisionCueRef.current = -Infinity;
    previousBestDistanceRef.current = shortestPath(SPAWN).length - 1;
    hintCountRef.current = 0;
    unsuccessfulHintsRef.current = 0;
    const runMode: RunMode =
      audioNavigationModeRef.current === "audio-first" ? "AUDIO_FIRST" : "VISUAL_AUDIO";
    telemetryRef.current = createTelemetry(now, runMode);
    lastRunDirectionRef.current = "idle";
    lastMeaningfulMovementAtRef.current = now;
    lastRunCellRef.current = `${SPAWN.x},${SPAWN.y}`;
    recentRunCellVisitsRef.current = new Map([[lastRunCellRef.current, now]]);
    setHint({ hint: "Listen to the space around you.", intent: "encouragement" });
    setGuideStatus("quiet");
    setDebugTrigger("No trigger yet");
    setCooldownLeft(0);
    setNearbyWalls(INITIAL_NEARBY_WALLS);
    setPlayerCell(SPAWN);
    setCurrentCollision("NONE");
    setStats(INITIAL_RUN_STATS);
    setShortestPathLength(Math.max(0, shortestPath(SPAWN).length - 1));
    setEchoNextDirection(
      createEchoBreadcrumb(shortestPath(SPAWN), isWall)[0] ?? "NONE",
    );
    setAudioPriority("NONE");
    setAudioOutput("NONE");
    audioManagerRef.current?.setGameplayPriority("NONE");
    initializeAudio();
    audioManagerRef.current?.updateListenerFromPlayer(playerRef.current, "east");
    setAudioDebug({
      x: playerRef.current.x,
      z: playerRef.current.y,
      direction: "idle",
      facing: audioManagerRef.current?.currentFacingDirection ?? "east",
      spatializer: audioManagerRef.current?.spatializer ?? "HRTF",
    });
    startAmbient();
    window.setTimeout(() => canvasRef.current?.focus(), 0);
  }, [cancelGameplaySequence, clearTransientVisuals, initializeAudio, startAmbient]);

  const confirmAudioFirstReady = useCallback(async () => {
    const unavailable = isAudioFirstNavigationUnavailable({
      mode: audioNavigationModeRef.current,
      masterAudioEnabled: !mutedRef.current,
      navigationAudioEnabled: navigationAudioRef.current,
      availability: audioAvailability,
    });
    if (unavailable) {
      setShowAudioSafety(true);
      return false;
    }
    if (audioNavigationModeRef.current !== "audio-first") return true;
    const available = await ensureNavigationAudio();
    if (!available) setShowAudioSafety(true);
    return available;
  }, [audioAvailability, ensureNavigationAudio]);

  const startGame = useCallback(async () => {
    if (gameStateRef.current !== "MENU" && gameStateRef.current !== "TUTORIAL") return;
    if (!(await confirmAudioFirstReady())) return;
    if (gameStateRef.current !== "MENU" && gameStateRef.current !== "TUTORIAL") return;
    initializeRun(performance.now());
    transitionTo("PLAYING");
  }, [confirmAudioFirstReady, initializeRun, transitionTo]);

  const showTutorial = useCallback(() => {
    if (gameStateRef.current !== "MENU") return;
    setTutorialStage(1);
    transitionTo("TUTORIAL");
  }, [setTutorialStage, transitionTo]);

  const pauseGame = useCallback(() => {
    if (gameStateRef.current !== "PLAYING") return;
    pausedAtRef.current = performance.now();
    updateRunStatsClock(
      telemetryRef.current.runStats,
      pausedAtRef.current,
      lastMeaningfulMovementAtRef.current,
    );
    setPausePanel("menu");
    keysRef.current.clear();
    echoKeyHeldRef.current = false;
    pendingHintRef.current?.abort();
    pendingHintRef.current = null;
    cancelGameplaySequence();
    wallSchedulerRef.current.reset();
    stopAmbient();
    setCurrentCollision("NONE");
    setGuideStatus("quiet");
    transitionTo("PAUSED");
  }, [cancelGameplaySequence, stopAmbient, transitionTo]);

  const showGameplayHelp = useCallback(() => {
    if (gameStateRef.current !== "PLAYING") return;
    pauseGame();
    setPausePanel("help");
  }, [pauseGame]);

  useEffect(() => {
    audioFailureHandlerRef.current = () => {
      if (
        audioNavigationModeRef.current !== "audio-first" ||
        gameStateRef.current !== "PLAYING"
      ) {
        return;
      }
      pauseGame();
      setShowAudioSafety(true);
    };
    return () => {
      audioFailureHandlerRef.current = () => undefined;
    };
  }, [pauseGame]);

  const resumeGame = useCallback(async () => {
    if (gameStateRef.current !== "PAUSED") return;
    if (!(await confirmAudioFirstReady())) return;
    if (gameStateRef.current !== "PAUSED") return;
    const now = performance.now();
    const pausedFor = Math.max(0, now - pausedAtRef.current);
    const shift = (timestamp: number) =>
      Number.isFinite(timestamp) ? timestamp + pausedFor : timestamp;

    startedAtRef.current = shift(startedAtRef.current);
    shiftRunStatsAfterPause(telemetryRef.current.runStats, pausedFor);
    lastMeaningfulMovementAtRef.current = shift(lastMeaningfulMovementAtRef.current);
    recentRunCellVisitsRef.current = new Map(
      [...recentRunCellVisitsRef.current].map(([cell, visitedAt]) => [cell, shift(visitedAt)]),
    );
    lastEchoRef.current = shift(lastEchoRef.current);
    lastTrailRef.current = shift(lastTrailRef.current);
    lastHintAtRef.current = shift(lastHintAtRef.current);
    lastCollisionCueRef.current = shift(lastCollisionCueRef.current);
    wallSuppressedUntilRef.current = shift(wallSuppressedUntilRef.current);
    pulsesRef.current = pulsesRef.current.map((pulse) => ({
      ...pulse,
      startedAt: shift(pulse.startedAt),
    }));
    ripplesRef.current = ripplesRef.current.map((ripple) => ({
      ...ripple,
      startedAt: shift(ripple.startedAt),
    }));
    trailRef.current = trailRef.current.map((point) => ({
      ...point,
      time: shift(point.time),
    }));
    revealsRef.current = new Map(
      [...revealsRef.current].map(([cell, expiresAt]) => [cell, shift(expiresAt)]),
    );
    const telemetry = telemetryRef.current;
    telemetry.lastMeaningfulProgressAt = shift(telemetry.lastMeaningfulProgressAt);
    telemetry.lastEchoAt =
      telemetry.lastEchoAt === null ? null : shift(telemetry.lastEchoAt);
    telemetry.movementHistory = telemetry.movementHistory.map((sample) => ({
      ...sample,
      time: shift(sample.time),
    }));
    telemetry.collisionHistory = telemetry.collisionHistory.map((collision) => ({
      ...collision,
      time: shift(collision.time),
    }));
    telemetry.distanceHistory = telemetry.distanceHistory.map((sample) => ({
      ...sample,
      time: shift(sample.time),
    }));

    pausedAtRef.current = 0;
    lastFrameRef.current = now;
    lastWallAnalysisRef.current = now;
    lastTelemetryRef.current = now;
    lastAgentCheckRef.current = now;
    wallSchedulerRef.current.reset();
    setPausePanel("menu");
    transitionTo("PLAYING");
    if (!mutedRef.current) {
      initializeAudio();
      startAmbient();
    }
    window.setTimeout(() => canvasRef.current?.focus(), 0);
  }, [confirmAudioFirstReady, initializeAudio, startAmbient, transitionTo]);

  const restartGame = useCallback(async () => {
    if (!(await confirmAudioFirstReady())) return;
    setPausePanel("menu");
    initializeRun(performance.now());
    transitionTo("PLAYING");
  }, [confirmAudioFirstReady, initializeRun, transitionTo]);

  const resetPlayerForDebug = useCallback(() => {
    if (
      !developerModeRef.current ||
      (gameStateRef.current !== "PLAYING" && gameStateRef.current !== "PAUSED")
    ) {
      return;
    }
    const now = performance.now();
    const spawnPosition = { x: SPAWN.x + 0.5, y: SPAWN.y + 0.5 };
    const path = shortestPath(SPAWN);
    const walls = detectNearbyWalls(spawnPosition, isWall);

    keysRef.current.clear();
    echoKeyHeldRef.current = false;
    cancelGameplaySequence();
    clearTransientVisuals();
    wallSchedulerRef.current.reset();
    playerRef.current = spawnPosition;
    nearbyWallsRef.current = walls;
    lastWallAnalysisRef.current = now;
    lastFrameRef.current = now;
    lastRunCellRef.current = `${SPAWN.x},${SPAWN.y}`;

    telemetryRef.current.playerPosition = { ...spawnPosition };
    telemetryRef.current.movementDirection = "idle";
    telemetryRef.current.distanceToExit = Math.max(0, path.length - 1);

    setPlayerCell(SPAWN);
    setNearbyWalls(walls);
    setCurrentCollision("NONE");
    setShortestPathLength(Math.max(0, path.length - 1));
    setEchoNextDirection(createEchoBreadcrumb(path, isWall)[0] ?? "NONE");
    setAudioPriority("NONE");
    setAudioOutput("NONE");
    audioManagerRef.current?.setGameplayPriority("NONE");
    audioManagerRef.current?.updateListenerFromPlayer(spawnPosition, "idle");
    audioManagerRef.current?.updateExitProximity(
      Math.hypot(EXIT.x + 0.5 - spawnPosition.x, EXIT.y + 0.5 - spawnPosition.y),
    );
    if (gameStateRef.current === "PLAYING") {
      window.setTimeout(() => canvasRef.current?.focus(), 0);
    }
  }, [cancelGameplaySequence, clearTransientVisuals]);

  const requestRestartConfirmation = useCallback(() => {
    const state = gameStateRef.current;
    if (state !== "PLAYING" && state !== "PAUSED") return;
    setRestartConfirmationOrigin(state);
    if (state === "PLAYING") pauseGame();
    setPausePanel("restart-confirm");
  }, [pauseGame]);

  const cancelRestartConfirmation = useCallback(() => {
    setPausePanel("menu");
    if (shouldResumeAfterRestartCancel(restartConfirmationOrigin)) {
      void resumeGame();
    }
  }, [restartConfirmationOrigin, resumeGame]);

  const returnToMainMenu = useCallback(() => {
    if (gameStateRef.current !== "PAUSED") return;
    pendingHintRef.current?.abort();
    pendingHintRef.current = null;
    keysRef.current.clear();
    echoKeyHeldRef.current = false;
    cancelGameplaySequence();
    clearTransientVisuals();
    wallSchedulerRef.current.reset();
    stopAmbient();
    pausedAtRef.current = 0;
    setCurrentCollision("NONE");
    setGuideStatus("quiet");
    setPausePanel("menu");
    transitionTo("MENU");
  }, [cancelGameplaySequence, clearTransientVisuals, stopAmbient, transitionTo]);

  const completeGame = useCallback(
    (now: number) => {
      if (gameStateRef.current !== "PLAYING" || hasCompletedGameRef.current) return;
      hasCompletedGameRef.current = true;
      wonAtRef.current = now;
      pendingHintRef.current?.abort();
      pendingHintRef.current = null;
      keysRef.current.clear();
      echoKeyHeldRef.current = false;
      cancelGameplaySequence();
      clearTransientVisuals();
      wallSchedulerRef.current.reset();
      stopAmbient();
      setCurrentCollision("NONE");
      updateRunStatsClock(
        telemetryRef.current.runStats,
        now,
        lastMeaningfulMovementAtRef.current,
      );
      tone(392, 0.9, 0.045, "sine", 784);
      setStats({
        duration: telemetryRef.current.runStats.elapsedTime,
        echoes: telemetryRef.current.runStats.echoCount,
        collisions: telemetryRef.current.runStats.collisionCount,
        distance: telemetryRef.current.runStats.distanceTravelled,
      });
      setGuideStatus("quiet");
      transitionTo("VICTORY");
    },
    [cancelGameplaySequence, clearTransientVisuals, stopAmbient, tone, transitionTo],
  );

  useEffect(() => {
    showCompleteMazeRef.current = showCompleteMaze;
  }, [showCompleteMaze]);

  useEffect(() => {
    showShortestPathRef.current = showShortestPath;
  }, [showShortestPath]);

  useEffect(() => {
    highlightExitRef.current = highlightExit;
  }, [highlightExit]);

  useEffect(() => {
    mutedRef.current = muted;
    audioManagerRef.current?.setEnabled(!muted);
    if (muted) stopAmbient();
    else if (gameStateRef.current === "PLAYING" && audioInitialized) startAmbient();
  }, [audioInitialized, muted, startAmbient, stopAmbient]);

  useEffect(() => {
    volumeRef.current = volume;
    audioManagerRef.current?.setMasterVolume(volume);
  }, [volume]);

  useEffect(() => {
    audioManagerRef.current?.setGameplayPriority(audioPriority);
  }, [audioPriority]);

  useEffect(() => {
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => {
      reducedMotionRef.current = media.matches;
    };
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const key = event.key.toLowerCase();
      const isUiControl = Boolean(
        target?.closest(
          'button, input, summary, select, textarea, a[href], [contenteditable="true"]',
        ),
      );
      if (
        shouldToggleDeveloperMode(
          event.key,
          event.shiftKey,
          event.repeat,
          isUiControl,
        )
      ) {
        event.preventDefault();
        setDeveloperModeEnabled(!developerMode);
        return;
      }
      if (key === "escape" && !event.repeat) {
        if (gameStateRef.current === "PLAYING") pauseGame();
        else if (gameStateRef.current === "PAUSED" && pausePanel === "restart-confirm") {
          cancelRestartConfirmation();
        } else if (gameStateRef.current === "PAUSED") resumeGame();
        event.preventDefault();
        return;
      }
      if (
        !isUiControl &&
        shouldOpenRestartConfirmation(
          key,
          gameStateRef.current,
          event.repeat,
          pausePanel === "restart-confirm",
        )
      ) {
        event.preventDefault();
        requestRestartConfirmation();
        return;
      }
      if (isUiControl) return;
      if (shouldSuppressGameplayKey(gameStateRef.current, key, false)) {
        event.preventDefault();
      }
      if (gameStateRef.current === "TUTORIAL") {
        if (key === " " && tutorialStepRef.current === 4) {
          if (shouldTriggerEchoKey(event.repeat, echoKeyHeldRef.current)) {
            echoKeyHeldRef.current = true;
            playTutorialEcho();
          }
          return;
        }
        if (
          (tutorialStepRef.current === 2 || tutorialStepRef.current === 3) &&
          ["a", "d", "arrowleft", "arrowright"].includes(key)
        ) {
          event.preventDefault();
          prepareTutorialNavigationAudio();
          keysRef.current.add(key);
        }
        return;
      }
      if (gameStateRef.current === "PAUSED") {
        return;
      }
      if (gameStateRef.current !== "PLAYING") return;
      if (shouldOpenGameplayHelp(key, true, event.repeat)) {
        event.preventDefault();
        showGameplayHelp();
        return;
      }
      if (key === " ") {
        if (shouldTriggerEchoKey(event.repeat, echoKeyHeldRef.current)) {
          echoKeyHeldRef.current = true;
          emitEcho();
        }
        return;
      }
      if (isGameplayKey(key)) keysRef.current.add(key);
    };
    const handleKeyUp = (event: KeyboardEvent) => {
      const key = event.key.toLowerCase();
      keysRef.current.delete(key);
      if (key === " ") echoKeyHeldRef.current = false;
    };
    const handleBlur = () => {
      keysRef.current.clear();
      echoKeyHeldRef.current = false;
    };
    window.addEventListener("keydown", handleKeyDown, { passive: false });
    window.addEventListener("keyup", handleKeyUp);
    window.addEventListener("blur", handleBlur);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("keyup", handleKeyUp);
      window.removeEventListener("blur", handleBlur);
    };
  }, [
    cancelRestartConfirmation,
    emitEcho,
    pauseGame,
    pausePanel,
    playTutorialEcho,
    prepareTutorialNavigationAudio,
    requestRestartConfirmation,
    resumeGame,
    developerMode,
    setDeveloperModeEnabled,
    showGameplayHelp,
  ]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const context = canvas.getContext("2d");
    if (!context) return;

    const render = (now: number) => {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const displayWidth = Math.max(1, Math.round(rect.width * dpr));
      const displayHeight = Math.max(1, Math.round(rect.height * dpr));
      if (canvas.width !== displayWidth || canvas.height !== displayHeight) {
        canvas.width = displayWidth;
        canvas.height = displayHeight;
      }
      context.setTransform(dpr, 0, 0, dpr, 0, 0);
      const width = rect.width;
      const height = rect.height;
      const scale = Math.min(width / COLS, height / ROWS);
      const offsetX = (width - COLS * scale) / 2;
      const offsetY = (height - ROWS * scale) / 2;
      const timelineNow =
        gameStateRef.current === "PAUSED" ? pausedAtRef.current : now;
      const delta = Math.min(0.035, Math.max(0, (now - lastFrameRef.current) / 1_000));
      lastFrameRef.current = now;

      if (
        gameStateRef.current === "TUTORIAL" &&
        (tutorialStepRef.current === 2 || tutorialStepRef.current === 3)
      ) {
        const tutorialPlayer = tutorialPlayerRef.current;
        let xInput = 0;
        if (keysRef.current.has("a") || keysRef.current.has("arrowleft")) xInput -= 1;
        if (keysRef.current.has("d") || keysRef.current.has("arrowright")) xInput += 1;
        if (xInput !== 0) {
          const moveX = xInput * MOVE_SPEED * delta;
          if (canOccupy(tutorialPlayer.x + moveX, tutorialPlayer.y)) {
            tutorialPlayer.x += moveX;
          } else if (
            tutorialStepRef.current === 3 &&
            now - tutorialLastCollisionRef.current >= COLLISION_AUDIO_COOLDOWN
          ) {
            tutorialLastCollisionRef.current = now;
            const direction: CardinalDirection = moveX < 0 ? "WEST" : "EAST";
            playCollisionFeedback(now, direction, "TUTORIAL");
            setTutorialCollisionCount((count) => count + 1);
          }
          audioManagerRef.current?.updateListenerFromPlayer(
            tutorialPlayer,
            xInput < 0 ? "west" : "east",
          );
        }

        if (
          tutorialStepRef.current === 2 &&
          now - tutorialLastWallAnalysisRef.current >= WALL_ANALYSIS_INTERVAL
        ) {
          const walls = detectNearbyWalls(tutorialPlayer, isWall);
          const wallPlan = tutorialWallSchedulerRef.current.next(now, walls, -Infinity);
          const higherPriorityActive =
            (audioPriorityRef.current.priority === "COLLISION" ||
              audioPriorityRef.current.priority === "ECHO") &&
            audioPriorityRef.current.until > now;
          if (wallPlan && !higherPriorityActive) {
            playWallProximityPlan(wallPlan, now, "TUTORIAL");
          }
          tutorialLastWallAnalysisRef.current = now;
        }

        if (now - tutorialLastUiUpdateRef.current >= 50) {
          setTutorialPosition(tutorialPlayer.x);
          tutorialLastUiUpdateRef.current = now;
        }
      }

      if (gameStateRef.current === "PLAYING") {
        const movementInput = movementInputFromKeys(keysRef.current);
        const magnitude = Math.hypot(movementInput.x, movementInput.y);
        const player = playerRef.current;
        const oldX = player.x;
        const oldY = player.y;
        let travelled = 0;
        if (magnitude > 0) {
          const resolution = resolvePlayerMovement(
            player,
            movementInput,
            MOVE_SPEED * delta,
            canOccupy,
          );
          const { x: xInput, y: yInput } = resolution.normalizedInput;
          const moveX = xInput * MOVE_SPEED * delta;
          const moveY = yInput * MOVE_SPEED * delta;
          player.x = resolution.position.x;
          player.y = resolution.position.y;
          if (resolution.blockedX) {
            registerCollision(
              now,
              oldX + Math.sign(moveX) * 0.28,
              oldY,
              moveX < 0 ? "WEST" : "EAST",
            );
          }
          if (resolution.blockedY) {
            registerCollision(
              now,
              player.x,
              oldY + Math.sign(moveY) * 0.28,
              moveY < 0 ? "NORTH" : "SOUTH",
            );
          }

          telemetryRef.current.movementDirection =
            Math.abs(xInput) > Math.abs(yInput)
              ? xInput > 0
                ? "east"
                : "west"
              : yInput > 0
                ? "south"
                : "north";
          travelled = Math.hypot(player.x - oldX, player.y - oldY);
          telemetryRef.current.totalDistance += travelled;
          telemetryRef.current.runStats.distanceTravelled += travelled;
          const movedMeaningfully = travelled > 0.001;
          lastRunDirectionRef.current = recordRunDirection(
            telemetryRef.current.runStats,
            lastRunDirectionRef.current,
            telemetryRef.current.movementDirection,
            movedMeaningfully,
          );
          if (movedMeaningfully) lastMeaningfulMovementAtRef.current = now;
          if (travelled > 0.001 && now - lastTrailRef.current > 75) {
            trailRef.current.push({ x: oldX, y: oldY, time: now });
            lastTrailRef.current = now;
          }
        } else {
          telemetryRef.current.movementDirection = "idle";
        }

        const runCell = worldToCell(player);
        const runCellKey = `${runCell.x},${runCell.y}`;
        if (runCellKey !== lastRunCellRef.current) {
          recordRunCellVisit(
            telemetryRef.current.runStats,
            recentRunCellVisitsRef.current,
            runCellKey,
            now,
          );
          lastRunCellRef.current = runCellKey;
        }
        updateRunStatsClock(
          telemetryRef.current.runStats,
          now,
          lastMeaningfulMovementAtRef.current,
        );

        audioManagerRef.current?.updateListenerFromPlayer(
          player,
          telemetryRef.current.movementDirection,
        );

        if (now - lastWallAnalysisRef.current >= WALL_ANALYSIS_INTERVAL) {
          const walls = detectNearbyWalls(player, isWall);
          audioManagerRef.current?.updateExitProximity(
            Math.hypot(EXIT.x + 0.5 - player.x, EXIT.y + 0.5 - player.y),
          );
          nearbyWallsRef.current = walls;
          setNearbyWalls(walls);
          const wallPlan = wallSchedulerRef.current.next(
            now,
            walls,
            wallSuppressedUntilRef.current,
          );
          const higherPriorityActive =
            (audioPriorityRef.current.priority === "COLLISION" ||
              audioPriorityRef.current.priority === "ECHO") &&
            audioPriorityRef.current.until > now;
          if (wallPlan && !higherPriorityActive) {
            playWallProximityPlan(wallPlan, now);
          }
          lastWallAnalysisRef.current = now;
        }

        if (now - lastTelemetryRef.current > 500) {
          const cell = worldToCell(player);
          const currentPath = shortestPath(cell);
          const pathDistance = Math.max(0, currentPath.length - 1);
          setPlayerCell(cell);
          setShortestPathLength(pathDistance);
          setEchoNextDirection(
            createEchoBreadcrumb(currentPath, isWall)[0] ?? "NONE",
          );
          const telemetry = telemetryRef.current;
          telemetry.playerPosition = { ...player };
          telemetry.distanceToExit = pathDistance;
          telemetry.movementHistory.push({
            x: player.x,
            y: player.y,
            time: now,
            direction: telemetry.movementDirection,
            distanceToExit: pathDistance,
          });
          telemetry.movementHistory = telemetry.movementHistory.filter(
            (sample) => now - sample.time < 30_000,
          );
          telemetry.distanceHistory.push({ time: now, distance: pathDistance });
          telemetry.distanceHistory = telemetry.distanceHistory.filter(
            (sample) => now - sample.time < 30_000,
          );
          const regionKey = `${Math.floor(cell.x / 3)},${Math.floor(cell.y / 3)}`;
          telemetry.visitedRegions.set(regionKey, (telemetry.visitedRegions.get(regionKey) ?? 0) + 1);
          if (pathDistance <= previousBestDistanceRef.current - 2) {
            previousBestDistanceRef.current = pathDistance;
            telemetry.lastMeaningfulProgressAt = now;
            unsuccessfulHintsRef.current = 0;
          }
          const manager = audioManagerRef.current;
          setAudioDebug({
            x: player.x,
            z: player.y,
            direction: telemetry.movementDirection,
            facing: manager?.currentFacingDirection ?? "east",
            spatializer: manager?.spatializer ?? "HRTF",
          });
          lastTelemetryRef.current = now;
        }

        if (now - lastAgentCheckRef.current > 1_000) {
          const telemetry = telemetryRef.current;
          const trigger = shouldRequestAgentHint(
            telemetry,
            now,
            lastHintAtRef.current,
            startedAtRef.current,
          );
          if (trigger.shouldRequest) {
            const loop = detectLoop(telemetry, now);
            const navigation = getNavigationContext(player, telemetry, loop);
            void requestHint(trigger, navigation);
          }
          lastAgentCheckRef.current = now;
        }

        if (hasPlayerEnteredExit(player, PLAYER_RADIUS)) {
          completeGame(now);
        }
      }

      const cooldown =
        gameStateRef.current === "PLAYING" || gameStateRef.current === "PAUSED"
          ? Math.max(0, ECHO_COOLDOWN - (timelineNow - lastEchoRef.current))
          : 0;
      setCooldownLeft((previous) =>
        Math.abs(previous - cooldown) > 70 || cooldown === 0 ? cooldown : previous,
      );

      context.clearRect(0, 0, width, height);
      context.fillStyle = "#05080b";
      context.fillRect(0, 0, width, height);

      const player = playerRef.current;
      const audioFirst = audioNavigationModeRef.current === "audio-first";
      const blindTest = blindNavigationRef.current;
      const activeRevealDuration = audioFirst
        ? AUDIO_FIRST_REVEAL_DURATION
        : REVEAL_DURATION;
      pulsesRef.current = pulsesRef.current.filter(
        (pulse) => timelineNow - pulse.startedAt <= ECHO_DURATION,
      );
      ripplesRef.current = ripplesRef.current.filter(
        (ripple) => timelineNow - ripple.startedAt <= 430,
      );
      trailRef.current = trailRef.current.filter(
        (point) => timelineNow - point.time <= 900,
      );

      for (const pulse of blindTest ? [] : pulsesRef.current) {
        const progress = Math.min(1, (timelineNow - pulse.startedAt) / ECHO_DURATION);
        const easedProgress = reducedMotionRef.current ? 1 : 1 - Math.pow(1 - progress, 2.2);
        const radius = easedProgress * ECHO_RADIUS;
        for (let y = 0; y < ROWS; y += 1) {
          for (let x = 0; x < COLS; x += 1) {
            if (MAZE[y][x] !== "1") continue;
            const distance = Math.hypot(x + 0.5 - pulse.x, y + 0.5 - pulse.y);
            if (Math.abs(distance - radius) < (reducedMotionRef.current ? ECHO_RADIUS : 0.62)) {
              revealsRef.current.set(`${x},${y}`, timelineNow + activeRevealDuration);
            }
          }
        }
      }

      const victoryReveal =
        gameStateRef.current === "VICTORY"
          ? Math.min(7, 1.4 + ((timelineNow - wonAtRef.current) / 1_000) * 3.2)
          : 0;

      if (!blindTest) {
        for (let y = 0; y < ROWS; y += 1) {
          for (let x = 0; x < COLS; x += 1) {
          if (MAZE[y][x] !== "1") continue;
          const distance = Math.hypot(x + 0.5 - player.x, y + 0.5 - player.y);
          const remaining = (revealsRef.current.get(`${x},${y}`) ?? 0) - timelineNow;
          let alpha =
            developerModeRef.current && showCompleteMazeRef.current ? 0.42 : 0;
          if (!audioFirst) {
            const localRadius = 1.28;
            const localStrength = 0.36;
            if (distance < localRadius) {
              alpha = Math.max(alpha, (localRadius - distance) * localStrength);
            }
          }
          if (remaining > 0) {
            alpha = Math.max(
              alpha,
              audioFirst
                ? 0.02 + (remaining / activeRevealDuration) * 0.08
                : 0.12 + (remaining / activeRevealDuration) * 0.7,
            );
          }
          if (victoryReveal > 0 && distance < victoryReveal) {
            alpha = Math.max(alpha, Math.min(0.74, 0.2 + (victoryReveal - distance) * 0.12));
          }
          if (alpha <= 0.01) continue;
          context.fillStyle = `rgba(116, 225, 236, ${alpha.toFixed(3)})`;
          const inset = scale * 0.1;
          context.fillRect(
            offsetX + x * scale + inset,
            offsetY + y * scale + inset,
            scale - inset * 2,
            scale - inset * 2,
          );
          }
        }
      }

      const exitDistance = Math.hypot(EXIT.x + 0.5 - player.x, EXIT.y + 0.5 - player.y);
      let exitAlpha =
        developerModeRef.current && highlightExitRef.current ? 0.92 : 0;
      if (!audioFirst && exitDistance < 1.8) {
        exitAlpha = Math.max(
          exitAlpha,
          0.2 + (1.8 - exitDistance) * 0.4,
        );
      }
      if (!audioFirst) {
        for (const pulse of pulsesRef.current) {
          const progress = Math.min(1, (timelineNow - pulse.startedAt) / ECHO_DURATION);
          const radius = (reducedMotionRef.current ? 1 : 1 - Math.pow(1 - progress, 2.2)) * ECHO_RADIUS;
          if (Math.abs(exitDistance - radius) < 0.72) {
            exitAlpha = 0.8;
          }
        }
      }
      if (gameStateRef.current === "VICTORY") exitAlpha = 1;
      if (!blindTest && exitAlpha > 0) {
        const cx = offsetX + (EXIT.x + 0.5) * scale;
        const cy = offsetY + (EXIT.y + 0.5) * scale;
        context.strokeStyle = `rgba(184, 255, 231, ${exitAlpha})`;
        context.lineWidth = Math.max(1, scale * 0.09);
        context.beginPath();
        context.arc(cx, cy, scale * 0.28, 0, Math.PI * 2);
        context.stroke();
        context.beginPath();
        context.arc(cx, cy, scale * 0.08, 0, Math.PI * 2);
        context.fillStyle = `rgba(184, 255, 231, ${exitAlpha})`;
        context.fill();
      }

      if (
        developerModeRef.current &&
        showShortestPathRef.current &&
        !blindTest
      ) {
        const debugPath = shortestPath(worldToCell(player));
        if (debugPath.length > 1) {
          context.save();
          context.beginPath();
          debugPath.forEach((cell, index) => {
            const x = offsetX + (cell.x + 0.5) * scale;
            const y = offsetY + (cell.y + 0.5) * scale;
            if (index === 0) context.moveTo(x, y);
            else context.lineTo(x, y);
          });
          context.strokeStyle = "rgba(255, 205, 119, 0.78)";
          context.lineWidth = Math.max(1.5, scale * 0.1);
          context.setLineDash([scale * 0.28, scale * 0.18]);
          context.stroke();
          context.restore();
        }
      }

      for (const trail of blindTest ? [] : trailRef.current) {
        const age = (timelineNow - trail.time) / 900;
        context.beginPath();
        context.arc(
          offsetX + trail.x * scale,
          offsetY + trail.y * scale,
          scale * 0.09 * (1 - age * 0.5),
          0,
          Math.PI * 2,
        );
        context.fillStyle = `rgba(192, 251, 255, ${Math.max(0, 0.28 * (1 - age))})`;
        context.fill();
      }

      for (const pulse of blindTest ? [] : pulsesRef.current) {
        const progress = Math.min(1, (timelineNow - pulse.startedAt) / ECHO_DURATION);
        const easedProgress = reducedMotionRef.current ? 1 : 1 - Math.pow(1 - progress, 2.2);
        const radius = easedProgress * ECHO_RADIUS * scale;
        context.beginPath();
        context.arc(offsetX + pulse.x * scale, offsetY + pulse.y * scale, radius, 0, Math.PI * 2);
        context.strokeStyle = `rgba(132, 238, 246, ${
          (audioFirst ? 0.18 : 0.65) * (1 - progress)
        })`;
        context.lineWidth = Math.max(1, scale * 0.08);
        context.stroke();
      }

      for (const ripple of blindTest ? [] : ripplesRef.current) {
        const progress = Math.min(1, (timelineNow - ripple.startedAt) / 430);
        context.beginPath();
        context.arc(
          offsetX + ripple.x * scale,
          offsetY + ripple.y * scale,
          scale * (0.12 + progress * 0.36),
          0,
          Math.PI * 2,
        );
        context.strokeStyle = `rgba(255, 214, 155, ${0.42 * (1 - progress)})`;
        context.lineWidth = Math.max(1, scale * 0.055);
        context.stroke();
      }

      const px = offsetX + player.x * scale;
      const py = offsetY + player.y * scale;
      const halo = context.createRadialGradient(px, py, 0, px, py, scale * 0.9);
      halo.addColorStop(0, "rgba(204, 255, 255, 0.22)");
      halo.addColorStop(1, "rgba(204, 255, 255, 0)");
      context.fillStyle = halo;
      context.beginPath();
      context.arc(px, py, scale * 0.9, 0, Math.PI * 2);
      context.fill();
      context.beginPath();
      context.arc(px, py, scale * PLAYER_RADIUS, 0, Math.PI * 2);
      context.fillStyle = "#ecffff";
      context.shadowColor = "rgba(149, 244, 251, 0.9)";
      context.shadowBlur = scale * 0.42;
      context.fill();
      context.shadowBlur = 0;

      frameRef.current = requestAnimationFrame(render);
    };

    frameRef.current = requestAnimationFrame(render);
    return () => {
      if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
    };
  }, [
    canOccupy,
    completeGame,
    playCollisionFeedback,
    playWallProximityPlan,
    registerCollision,
    requestHint,
  ]);

  useEffect(() => {
    return () => {
      pendingHintRef.current?.abort();
      cancelGameplaySequence();
      stopAmbient();
    };
  }, [cancelGameplaySequence, stopAmbient]);

  const touchMove = (direction: Direction, pressed: boolean) => {
    if (pressed && gameStateRef.current !== "PLAYING") return;
    const key =
      direction === "north"
        ? "arrowup"
        : direction === "south"
          ? "arrowdown"
          : direction === "east"
            ? "arrowright"
            : "arrowleft";
    if (pressed) keysRef.current.add(key);
    else keysRef.current.delete(key);
  };

  const tutorialMove = (direction: "left" | "right", pressed: boolean) => {
    if (
      gameStateRef.current !== "TUTORIAL" ||
      (tutorialStepRef.current !== 2 && tutorialStepRef.current !== 3)
    ) {
      return;
    }
    const key = direction === "left" ? "arrowleft" : "arrowright";
    if (pressed) {
      prepareTutorialNavigationAudio();
      keysRef.current.add(key);
    } else {
      keysRef.current.delete(key);
    }
  };

  return (
    <main className="game-shell">
      <header className="topbar">
        <div className="brand-lockup">
          <span className="brand-mark" aria-hidden="true" />
          <div>
            <p className="eyebrow">A sound-shaped maze</p>
            <h1>ECHO STEPS</h1>
          </div>
        </div>
        <div className="topbar-tools">
          <div className="audio-mode-control">
            <span className="audio-mode-label" id="audio-mode-label">
              Audio Navigation Mode
            </span>
            <div className="audio-mode-options" role="group" aria-labelledby="audio-mode-label">
              <button
                type="button"
                aria-pressed={audioNavigationMode === "visual-audio"}
                onClick={() => handleAudioNavigationMode("visual-audio")}
              >
                Visual + Audio
              </button>
              <button
                type="button"
                aria-pressed={audioNavigationMode === "audio-first"}
                aria-describedby="audio-mode-helper"
                onClick={() => handleAudioNavigationMode("audio-first")}
              >
                Audio-First
              </button>
            </div>
            <span className="audio-mode-helper" id="audio-mode-helper">
              Use headphones for directional audio.
            </span>
          </div>
          <div className="audio-controls" aria-label="Audio controls">
            <button
              className="text-button"
              type="button"
              aria-pressed={!muted}
              onClick={handleAudioToggle}
            >
              {muted ? "Audio Off" : "Audio On"}
            </button>
            <label className="volume-control">
              <span>Master Volume</span>
              <input
                type="range"
                min="0"
                max="1"
                step="0.05"
                value={volume}
                onChange={(event) => setVolume(Number(event.target.value))}
                aria-label="Master audio volume"
              />
            </label>
            <button className="test-audio-button" type="button" onClick={handleTestAudio}>
              Test Audio
            </button>
          </div>
        </div>
      </header>

      <section className="experience" aria-label="Echo Steps game">
        <div className="world-panel">
          <canvas
            ref={canvasRef}
            className="game-canvas"
            tabIndex={0}
            aria-label="Dark maze game area. Use WASD or arrow keys to move and Space to echo."
            onPointerDown={() => canvasRef.current?.focus()}
          />

          {developerMode && (
            <div className="spatial-audio-debug" aria-live="polite">
              <div className="spatial-debug-heading">
                <span>Developer mode</span>
                <strong>{gameState}</strong>
              </div>
              <dl>
                <div><dt>Player cell</dt><dd>{playerCell.x}, {playerCell.y}</dd></div>
                <div><dt>Exit cell</dt><dd>{EXIT.x}, {EXIT.y}</dd></div>
                <div><dt>BFS path length</dt><dd>{shortestPathLength}</dd></div>
                <div><dt>Next Echo direction</dt><dd>{echoNextDirection}</dd></div>
                <div className="spatial-debug-wide"><dt>Nearby walls</dt><dd>{formatNearbyWalls(nearbyWalls)}</dd></div>
                <div className="spatial-debug-wide"><dt>Current audio output</dt><dd>{audioOutput}</dd></div>
                <div><dt>Echo cooldown</dt><dd>{cooldownLeft > 0 ? `${(cooldownLeft / 1_000).toFixed(1)}s` : "READY"}</dd></div>
                <div><dt>Game state</dt><dd>{gameState}</dd></div>
                <div><dt>Collision</dt><dd>{currentCollision}</dd></div>
              </dl>
            </div>
          )}

          {showAudioSafety && audioNavigationMode === "audio-first" && (
            <div
              className="screen-overlay audio-safety-screen"
              role="dialog"
              aria-modal="true"
              aria-labelledby="audio-safety-title"
              aria-describedby="audio-safety-description"
            >
              <div className="audio-safety-copy">
                <p className="eyebrow">Audio First safeguard</p>
                <h2 id="audio-safety-title">Navigation audio unavailable</h2>
                <p id="audio-safety-description">
                  Audio First mode requires navigation audio.
                </p>
                <div className="audio-safety-actions">
                  <button
                    className="primary-button"
                    type="button"
                    disabled={audioEnablePending}
                    aria-busy={audioEnablePending}
                    onClick={handleEnableNavigationAudio}
                  >
                    ENABLE AUDIO
                  </button>
                  <button className="secondary-button" type="button" onClick={useVisualAudioMode}>
                    USE VISUAL + AUDIO
                  </button>
                </div>
              </div>
            </div>
          )}

          {gameState === "MENU" && (
            <div className="screen-overlay intro-screen">
              <div className="intro-copy menu-copy">
                <p className="eyebrow">Navigate what you cannot see.</p>
                <h2>ECHO STEPS</h2>
                <p>Use sound and echo to find your way through the maze.</p>
                <div
                  className="game-mode-selector"
                  role="group"
                  aria-labelledby="game-mode-selector-label"
                >
                  <p className="game-mode-selector-label" id="game-mode-selector-label">
                    Choose a gameplay mode
                  </p>
                  <div className="game-mode-options">
                    <button
                      className="game-mode-option"
                      type="button"
                      aria-pressed={audioNavigationMode === "visual-audio"}
                      onClick={() => handleAudioNavigationMode("visual-audio")}
                    >
                      <strong>VISUAL + AUDIO</strong>
                      <span>
                        Echo reveals nearby walls visually while directional audio helps you
                        navigate.
                      </span>
                    </button>
                    <button
                      className="game-mode-option"
                      type="button"
                      aria-pressed={audioNavigationMode === "audio-first"}
                      aria-describedby={
                        audioNavigationMode === "audio-first"
                          ? "audio-first-menu-recommendation"
                          : undefined
                      }
                      onClick={() => handleAudioNavigationMode("audio-first")}
                    >
                      <strong>AUDIO FIRST</strong>
                      <span>
                        Navigate primarily through sound. Visual maze information is heavily
                        reduced.
                      </span>
                    </button>
                  </div>
                </div>
                <div className="control-list menu-control-list" aria-label="Game controls">
                  <div><kbd>WASD / Arrow Keys</kbd><span>Move</span></div>
                  <div><kbd>SPACE</kbd><span>Echo</span></div>
                </div>
                {audioNavigationMode === "audio-first" && (
                  <p
                    className="headphone-recommendation"
                    id="audio-first-menu-recommendation"
                    role="status"
                  >
                    Headphones recommended
                  </p>
                )}
                <div className="menu-actions">
                  <button className="primary-button" type="button" onClick={startGame}>
                    START <span aria-hidden="true">→</span>
                  </button>
                  <button className="secondary-button" type="button" onClick={showTutorial}>
                    HOW TO PLAY
                  </button>
                </div>
              </div>
            </div>
          )}

          {gameState === "TUTORIAL" && (
            <div className="screen-overlay tutorial-screen" role="dialog" aria-modal="true">
              <div className="tutorial-copy">
                <div className="tutorial-heading">
                  <div>
                    <p className="eyebrow">Audio tutorial · Step {tutorialStep} of 4</p>
                    <h2>
                      {tutorialStep === 1
                        ? "Listen for direction"
                        : tutorialStep === 2
                          ? "Nearby walls have a soft sound."
                          : tutorialStep === 3
                            ? "If you hit a wall, you will hear an impact."
                            : "Echo tells you which way leads toward the exit."}
                    </h2>
                  </div>
                  <div className="tutorial-progress" aria-label={`Tutorial step ${tutorialStep} of 4`}>
                    {([1, 2, 3, 4] as const).map((step) => (
                      <span key={step} className={step === tutorialStep ? "active" : ""} />
                    ))}
                  </div>
                </div>

                {tutorialStep === 1 && (
                  <div className="tutorial-step-content">
                    <div className="direction-test-grid" aria-label="Direction sound tests">
                      <button type="button" onClick={() => playTutorialDirection("WEST")}>Play Left</button>
                      <button type="button" onClick={() => playTutorialDirection("EAST")}>Play Right</button>
                      <button type="button" onClick={() => playTutorialDirection("NORTH")}>Play Up</button>
                      <button type="button" onClick={() => playTutorialDirection("SOUTH")}>Play Down</button>
                    </div>
                    <dl className="direction-legend">
                      <div><dt>LEFT</dt><dd>left ear</dd></div>
                      <div><dt>RIGHT</dt><dd>right ear</dd></div>
                      <div><dt>UP</dt><dd>high centered tone</dd></div>
                      <div><dt>DOWN</dt><dd>low centered tone</dd></div>
                    </dl>
                  </div>
                )}

                {(tutorialStep === 2 || tutorialStep === 3) && (
                  <div className="tutorial-step-content">
                    <p className="tutorial-instruction">
                      {tutorialStep === 2
                        ? "Move right and notice how the real wall cue grows clearer nearby."
                        : "Move right into the nearby wall and listen for the impact."}
                    </p>
                    <div className="tutorial-test-space" aria-label="Isolated wall practice area">
                      <span className="tutorial-wall tutorial-wall-left" aria-hidden="true" />
                      <span className="tutorial-wall tutorial-wall-right" aria-hidden="true" />
                      <span
                        className="tutorial-player-dot"
                        style={{
                          left: `${Math.max(5, Math.min(95, ((tutorialPosition - 1) / 5) * 100))}%`,
                        }}
                        aria-hidden="true"
                      />
                      {tutorialStep === 3 && tutorialCollisionCount > 0 && (
                        <span
                          className="tutorial-impact"
                          key={tutorialCollisionCount}
                          aria-hidden="true"
                        />
                      )}
                    </div>
                    <div className="tutorial-move-controls" aria-label="Tutorial movement controls">
                      <button
                        type="button"
                        onPointerDown={() => tutorialMove("left", true)}
                        onPointerUp={() => tutorialMove("left", false)}
                        onPointerCancel={() => tutorialMove("left", false)}
                        onPointerLeave={() => tutorialMove("left", false)}
                      >
                        Hold Left
                      </button>
                      <span><kbd>A / D</kbd> or <kbd>← / →</kbd></span>
                      <button
                        type="button"
                        onPointerDown={() => tutorialMove("right", true)}
                        onPointerUp={() => tutorialMove("right", false)}
                        onPointerCancel={() => tutorialMove("right", false)}
                        onPointerLeave={() => tutorialMove("right", false)}
                      >
                        Hold Right
                      </button>
                    </div>
                  </div>
                )}

                {tutorialStep === 4 && (
                  <div className="tutorial-step-content tutorial-echo-step">
                    <p className="tutorial-instruction">Press <kbd>SPACE</kbd>.</p>
                    <button className="tutorial-echo-button" type="button" onClick={playTutorialEcho}>
                      <span aria-hidden="true">◉</span> Play Echo
                    </button>
                    <p className={tutorialEchoPlayed ? "echo-follow active" : "echo-follow"}>
                      Follow the direction of the Echo.
                    </p>
                  </div>
                )}

                <div className="tutorial-actions">
                  {tutorialStep < 4 ? (
                    <button
                      className="primary-button"
                      type="button"
                      onClick={() => setTutorialStage((tutorialStep + 1) as TutorialStep)}
                    >
                      CONTINUE <span aria-hidden="true">→</span>
                    </button>
                  ) : (
                    <button
                      className="primary-button"
                      type="button"
                      onClick={startGame}
                      disabled={!tutorialEchoPlayed}
                    >
                      ENTER MAZE <span aria-hidden="true">→</span>
                    </button>
                  )}
                  <button className="text-button" type="button" onClick={startGame}>
                    SKIP TUTORIAL
                  </button>
                </div>
                <p className="disclaimer">
                  Echo Steps is an accessibility-inspired mechanic, not a simulation of low vision.
                </p>
              </div>
            </div>
          )}

          {gameState === "PAUSED" && (
            <div
              className="screen-overlay pause-screen"
              role="dialog"
              aria-modal="true"
              aria-labelledby={
                pausePanel === "menu"
                  ? "pause-title"
                  : pausePanel === "help"
                    ? "gameplay-help-title"
                    : pausePanel === "restart-confirm"
                      ? "restart-confirm-title"
                      : "audio-settings-title"
              }
            >
              {pausePanel === "menu" ? (
                <div className="victory-copy pause-copy">
                  <p className="eyebrow">The maze is holding still</p>
                  <h2 id="pause-title">PAUSED</h2>
                  <p className="victory-lead">
                    Movement, Echo, navigation cues, and exploration time are paused.
                  </p>
                  <div className="pause-menu-actions">
                    <button className="primary-button" type="button" onClick={resumeGame}>
                      RESUME <span aria-hidden="true">→</span>
                    </button>
                    <button className="secondary-button" type="button" onClick={requestRestartConfirmation}>
                      RESTART
                    </button>
                    <button
                      className="secondary-button"
                      type="button"
                      onClick={() => setPausePanel("audio-settings")}
                    >
                      AUDIO SETTINGS
                    </button>
                    <button className="text-button pause-main-menu" type="button" onClick={returnToMainMenu}>
                      MAIN MENU
                    </button>
                  </div>
                  <p className="pause-shortcut"><kbd>ESC</kbd> Resume</p>
                </div>
              ) : pausePanel === "help" ? (
                <div className="gameplay-help-copy">
                  <p className="eyebrow">Static gameplay reference</p>
                  <h2 id="gameplay-help-title">HELP</h2>
                  <dl className="gameplay-help-controls">
                    {GAMEPLAY_HELP.controls.map((control) => (
                      <div key={control.action}>
                        <dt>{control.action}</dt>
                        <dd>{control.keys}</dd>
                      </div>
                    ))}
                  </dl>
                  <div className="audio-language-reference" aria-labelledby="audio-language-title">
                    <h3 id="audio-language-title">Audio language</h3>
                    <ul>
                      {GAMEPLAY_HELP.audioLanguage.map((cue) => (
                        <li key={cue}>{cue}</li>
                      ))}
                    </ul>
                  </div>
                  <button className="primary-button gameplay-help-resume" type="button" onClick={resumeGame}>
                    RESUME <span aria-hidden="true">→</span>
                  </button>
                  <p className="pause-shortcut"><kbd>ESC</kbd> Resume</p>
                </div>
              ) : pausePanel === "restart-confirm" ? (
                <div className="restart-confirm-copy">
                  <p className="eyebrow">Current run</p>
                  <h2 id="restart-confirm-title">Restart run?</h2>
                  <p className="restart-confirm-lead">
                    Your current run progress will be reset.
                  </p>
                  <div className="restart-confirm-actions">
                    <button className="primary-button" type="button" onClick={restartGame}>
                      RESTART
                    </button>
                    <button
                      className="secondary-button"
                      type="button"
                      onClick={cancelRestartConfirmation}
                    >
                      CANCEL
                    </button>
                  </div>
                  <p className="pause-shortcut"><kbd>ESC</kbd> Cancel</p>
                </div>
              ) : (
                <div className="audio-settings-copy">
                  <p className="eyebrow">Player audio</p>
                  <h2 id="audio-settings-title">AUDIO SETTINGS</h2>
                  <div className="player-audio-settings">
                    <div className="audio-setting-row">
                      <div>
                        <strong>Master Audio</strong>
                        <span>All game sound</span>
                      </div>
                      <button
                        className="setting-toggle"
                        type="button"
                        aria-pressed={!muted}
                        onClick={handleAudioToggle}
                      >
                        {muted ? "OFF" : "ON"}
                      </button>
                    </div>
                    <label className="audio-volume-setting" htmlFor="pause-master-volume">
                      <span>Master Volume</span>
                      <output htmlFor="pause-master-volume">{Math.round(volume * 100)}%</output>
                      <input
                        id="pause-master-volume"
                        type="range"
                        min="0"
                        max="100"
                        step="1"
                        value={Math.round(volume * 100)}
                        onChange={(event) => setVolume(Number(event.target.value) / 100)}
                      />
                    </label>
                    <div className="audio-setting-row">
                      <div>
                        <strong>Navigation Audio</strong>
                        <span>Echo route, walls, and collisions</span>
                      </div>
                      <button
                        className="setting-toggle"
                        type="button"
                        aria-pressed={navigationAudioEnabled}
                        onClick={handleNavigationAudioToggle}
                      >
                        {navigationAudioEnabled ? "ON" : "OFF"}
                      </button>
                    </div>
                    {!navigationAudioEnabled && (
                      <p className="navigation-audio-warning" role="alert">
                        Navigation audio is required for audio-first play.
                      </p>
                    )}
                    <div className="audio-setting-row">
                      <div>
                        <strong>Ambient Audio</strong>
                        <span>Quiet atmospheric room tone</span>
                      </div>
                      <button
                        className="setting-toggle"
                        type="button"
                        aria-pressed={ambientAudioEnabled}
                        onClick={handleAmbientAudioToggle}
                      >
                        {ambientAudioEnabled ? "ON" : "OFF"}
                      </button>
                    </div>
                  </div>
                  <button
                    className="secondary-button audio-settings-back"
                    type="button"
                    onClick={() => setPausePanel("menu")}
                  >
                    BACK TO PAUSE
                  </button>
                  <p className="pause-shortcut"><kbd>ESC</kbd> Resume game</p>
                </div>
              )}
            </div>
          )}

          {gameState === "VICTORY" && (
            <div
              className="screen-overlay victory-screen"
              role="dialog"
              aria-modal="true"
              aria-labelledby="victory-title"
            >
              <div className="victory-copy">
                <p className="eyebrow">The passage opens</p>
                <h2 id="victory-title">You found the way out.</h2>
                <p className="victory-lead">No score. Just the path you made through the dark.</p>
                <dl className="stats-grid">
                  <div><dt>Time</dt><dd>{formatTime(stats.duration)}</dd></div>
                  <div><dt>Echoes used</dt><dd>{stats.echoes}</dd></div>
                  <div><dt>Wall collisions</dt><dd>{stats.collisions}</dd></div>
                  <div><dt>Distance travelled</dt><dd>{Math.round(stats.distance)} m</dd></div>
                </dl>
                <button className="primary-button" type="button" onClick={restartGame}>
                  PLAY AGAIN <span aria-hidden="true">↻</span>
                </button>
              </div>
            </div>
          )}
        </div>

        <aside className="guide-panel" aria-live="polite" aria-atomic="true">
          <div className="guide-heading">
            <div>
              <p className="eyebrow">Navigation companion</p>
              <h2>Echo Guide</h2>
            </div>
            <span className={`status-dot status-${guideStatus}`} aria-hidden="true" />
          </div>
          <div className="guide-status">
            {guideStatus === "listening" ? "listening" : guideStatus === "speaking" ? "signal found" : "quiet"}
          </div>
          <blockquote key={hint.hint}>“{hint.hint}”</blockquote>
          <div className="guide-footer">
            <span>Hints preserve exploration.</span>
            <span className="signal-bars" aria-hidden="true"><i /><i /><i /></span>
          </div>
        </aside>
      </section>

      <footer className="hud">
        <div className="echo-meter" aria-live="polite">
          <span className="echo-ring" style={{ "--cooldown": `${1 - cooldownLeft / ECHO_COOLDOWN}` } as CSSProperties}>
            <i />
          </span>
          <span><b>ECHO</b><small>{cooldownLeft > 0 ? `${(cooldownLeft / 1_000).toFixed(1)}s` : "Ready"}</small></span>
        </div>
        <button
          type="button"
          className="echo-button"
          disabled={gameState !== "PLAYING" || cooldownLeft > 0}
          onKeyDown={(event) => {
            if (event.key === " " && event.repeat) event.preventDefault();
          }}
          onClick={() => {
            emitEcho();
            window.setTimeout(() => canvasRef.current?.focus(), 0);
          }}
        >
          Echo <kbd>Space</kbd>
        </button>
        <div className="hud-controls" aria-label="Game controls">
          {(gameState === "PLAYING" || gameState === "PAUSED") && (
            <button
              className="text-button"
              type="button"
              onClick={gameState === "PAUSED" ? resumeGame : pauseGame}
            >
              {gameState === "PAUSED" ? "Resume" : "Pause"}
            </button>
          )}
          <span><kbd>WASD</kbd> Move</span>
          <span><kbd>SPACE</kbd> Echo</span>
          <span><kbd>ESC</kbd> Pause</span>
          <span><kbd>H</kbd> Help</span>
          <span><kbd>R</kbd> Restart</span>
        </div>
      </footer>

      <div className="touch-controls" aria-label="Touch movement controls">
        <button type="button" aria-label="Move north" onPointerDown={() => touchMove("north", true)} onPointerUp={() => touchMove("north", false)} onPointerCancel={() => touchMove("north", false)}>↑</button>
        <button type="button" aria-label="Move west" onPointerDown={() => touchMove("west", true)} onPointerUp={() => touchMove("west", false)} onPointerCancel={() => touchMove("west", false)}>←</button>
        <button type="button" aria-label="Echo" onClick={() => emitEcho()}>◉</button>
        <button type="button" aria-label="Move east" onPointerDown={() => touchMove("east", true)} onPointerUp={() => touchMove("east", false)} onPointerCancel={() => touchMove("east", false)}>→</button>
        <button type="button" aria-label="Move south" onPointerDown={() => touchMove("south", true)} onPointerUp={() => touchMove("south", false)} onPointerCancel={() => touchMove("south", false)}>↓</button>
      </div>

      {developerMode && (
        <aside className="developer-panel" aria-label="Developer debug controls">
          <div className="developer-mode-heading">
            <strong>Developer Mode</strong>
            <button
              type="button"
              aria-pressed="true"
              onClick={() => setDeveloperModeEnabled(false)}
            >
              ON
            </button>
          </div>
          <label>
            <input
              type="checkbox"
              checked={showCompleteMaze}
              onChange={(event) => setShowCompleteMaze(event.target.checked)}
            />
            Show complete maze
          </label>
          <label>
            <input
              type="checkbox"
              checked={showShortestPath}
              onChange={(event) => setShowShortestPath(event.target.checked)}
            />
            Show shortest path
          </label>
          <label>
            <input
              type="checkbox"
              checked={highlightExit}
              onChange={(event) => setHighlightExit(event.target.checked)}
            />
            Highlight exit
          </label>
          <label>
            <input
              type="checkbox"
              checked={blindNavigationTest}
              onChange={(event) => handleBlindNavigationTest(event.target.checked)}
            />
            Blind Navigation Test
          </label>
          <button
            className="developer-reset-button"
            type="button"
            disabled={gameState !== "PLAYING" && gameState !== "PAUSED"}
            onClick={resetPlayerForDebug}
          >
            Reset Player
          </button>
          <p>Agent trigger: {debugTrigger}</p>
          <div className="isolated-audio-tests">
            <strong>Isolated cardinal tests</strong>
            <p>One cue at a time. Headphones recommended.</p>
            {(["WALL", "COLLISION", "ECHO"] as const).map((family) => (
              <div className="audio-test-family" key={family}>
                <span>{family === "COLLISION" ? "Collision" : family}</span>
                <div className="audio-test-grid">
                  {(["NORTH", "SOUTH", "WEST", "EAST"] as const).map((direction) => (
                    <button
                      type="button"
                      key={`${family}-${direction}`}
                      disabled={gameState !== "PLAYING"}
                      onClick={() => playIsolatedGameplayCue(family, direction)}
                    >
                      {family === "COLLISION" ? "Hit" : family === "ECHO" ? "Echo" : "Wall"}{" "}
                      {direction}
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>
          <div className="developer-audio-readout">
            <strong>Spatial audio</strong>
            <p>Audio initialized: {audioInitialized ? "true" : "false"}</p>
            <p>Headphones recommended</p>
            <p>Listener: x {audioDebug.x.toFixed(2)} / z {audioDebug.z.toFixed(2)}</p>
            <p>Player direction: {audioDebug.direction}</p>
            <p>Listener facing: {audioDebug.facing}</p>
            <p>Spatializer: {audioDebug.spatializer}</p>
          </div>
          <p className="developer-shortcut"><kbd>SHIFT</kbd> + <kbd>D</kbd> Toggle developer mode</p>
        </aside>
      )}
    </main>
  );
}
