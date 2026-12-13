import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  Check,
  Compass,
  Copy,
  Crosshair,
  Gauge,
  Laptop,
  Play,
  QrCode,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  Square,
  Volume2,
  VolumeX,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { getApiBaseUrl } from '../../app/api/client';

interface RoverMonitorPanelProps {
  initialSessionId?: string | null;
  forceMobileRole?: boolean;
  onCriticalAlert?: (alert: RoverAlertEvent | null) => void;
}

export interface RoverAlertEvent {
  id: string;
  timestamp: string;
  severity: 'caution' | 'critical';
  source: 'pothole' | 'tilt';
  message: string;
}

interface TelemetryState {
  pitchDeg: number;
  rollDeg: number;
  yawDeg: number;
  hasRealGyro: boolean;
}

interface PotholeDetectionResult {
  score: number;
  areaPercent: number;
  sector: 'LEFT' | 'CENTER' | 'RIGHT' | 'NONE';
  boxes: Array<{ x: number; y: number; w: number; h: number; depthScore: number }>;
}

interface RemoteRoverSession {
  session_id: string;
  desired_command: 'start' | 'stop' | 'standby';
  command_seq: number;
  tilt_limit_deg: number;
  pothole_alert_threshold: number;
  depth_sensitivity: number;
  phone_online: boolean;
  sensors_active: boolean;
  pitch_deg: number;
  roll_deg: number;
  yaw_deg: number;
  total_tilt_deg: number;
  pothole_score: number;
  pothole_sector: 'LEFT' | 'CENTER' | 'RIGHT' | 'NONE';
  status: 'SAFE' | 'CAUTION' | 'CRITICAL';
  alert_message: string | null;
  frame_data_url: string | null;
  updated_at_epoch: number;
}

const ANALYSIS_W = 160;
const ANALYSIS_H = 120;
const STREAM_W = 200;
const STREAM_H = 150;
const ROVER_SESSION_STORAGE_KEY = 'moonsafe.rover_session_id';

export function isLikelyMobileDevice(): boolean {
  if (typeof window === 'undefined') return false;
  const ua = window.navigator.userAgent || '';
  const mobileUa = /Android|iPhone|iPad|iPod|Mobile/i.test(ua);
  const coarsePointer =
    typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
  return mobileUa || coarsePointer;
}

function resolveDefaultSessionId(initial?: string | null): string {
  if (initial && initial.trim()) {
    return initial.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 32) || 'MY-ROVER-1';
  }
  if (typeof window !== 'undefined') {
    const stored = window.localStorage.getItem(ROVER_SESSION_STORAGE_KEY);
    if (stored && stored.trim()) return stored.trim().toUpperCase();
  }
  return 'MY-ROVER-1';
}

function normalizeAngle180(deg: number): number {
  let a = (((deg + 180) % 360) + 360) % 360 - 180;
  if (a < -180) a += 360;
  return a;
}

function analyzePotholeFrame(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  sensitivity: number,
): PotholeDetectionResult {
  const { data } = ctx.getImageData(0, 0, w, h);
  const lum = new Float32Array(w * h);
  for (let i = 0; i < w * h; i += 1) {
    const idx = i * 4;
    lum[i] = 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
  }

  const yStart = Math.floor(h * 0.4);
  const yEnd = h - 2;
  const xStart = Math.floor(w * 0.05);
  const xEnd = Math.floor(w * 0.95);

  let sum = 0;
  let sumSq = 0;
  let count = 0;
  for (let y = yStart; y < yEnd; y += 1) {
    for (let x = xStart; x < xEnd; x += 1) {
      const v = lum[y * w + x];
      sum += v;
      sumSq += v * v;
      count += 1;
    }
  }
  const mean = count > 0 ? sum / count : 128;
  const variance = count > 0 ? Math.max(0, sumSq / count - mean * mean) : 0;
  const std = Math.sqrt(variance);

  const sensFactor = 0.45 + ((100 - sensitivity) / 100) * 0.85;
  const darkCutoff = Math.max(14, Math.min(mean * 0.72, mean - std * sensFactor));

  const cols = 10;
  const rows = 6;
  const roiW = xEnd - xStart;
  const roiH = yEnd - yStart;
  const cellW = roiW / cols;
  const cellH = roiH / rows;

  const cellMeans = new Float32Array(rows * cols);
  const cellDarkRatios = new Float32Array(rows * cols);
  const cellEdges = new Float32Array(rows * cols);
  const cellDarkCounts = new Int32Array(rows * cols);
  const cellBounds: Array<{ cx0: number; cy0: number; cx1: number; cy1: number }> = [];

  for (let r = 0; r < rows; r += 1) {
    const cy0 = Math.floor(yStart + r * cellH);
    const cy1 = Math.floor(yStart + (r + 1) * cellH);
    for (let c = 0; c < cols; c += 1) {
      const cx0 = Math.floor(xStart + c * cellW);
      const cx1 = Math.floor(xStart + (c + 1) * cellW);
      cellBounds.push({ cx0, cy0, cx1, cy1 });

      let cellDark = 0;
      let cellPixels = 0;
      let cellLumSum = 0;
      let edgeEnergy = 0;

      for (let y = cy0; y < cy1; y += 1) {
        for (let x = cx0; x < cx1; x += 1) {
          const idx = y * w + x;
          const v = lum[idx];
          cellLumSum += v;
          cellPixels += 1;
          if (v < darkCutoff) cellDark += 1;
          if (x > 0 && y > 0) {
            edgeEnergy += Math.abs(v - lum[idx - 1]) + Math.abs(v - lum[idx - w]);
          }
        }
      }

      const gIdx = r * cols + c;
      if (cellPixels > 0) {
        cellMeans[gIdx] = cellLumSum / cellPixels;
        cellDarkRatios[gIdx] = cellDark / cellPixels;
        cellEdges[gIdx] = edgeEnergy / cellPixels;
        cellDarkCounts[gIdx] = cellDark;
      }
    }
  }

  const boxes: PotholeDetectionResult['boxes'] = [];
  let totalPitPixels = 0;
  let weightedX = 0;
  let maxCellScore = 0;

  for (let r = 0; r < rows; r += 1) {
    for (let c = 0; c < cols; c += 1) {
      const gIdx = r * cols + c;
      const cellMean = cellMeans[gIdx];
      const darkRatio = cellDarkRatios[gIdx];
      const avgEdge = cellEdges[gIdx];
      const cellDark = cellDarkCounts[gIdx];

      // Local ring contrast: compare cell against its 8 neighbors to reject uniform dark floors.
      let nSum = 0;
      let nCount = 0;
      for (let dr = -1; dr <= 1; dr += 1) {
        for (let dc = -1; dc <= 1; dc += 1) {
          if (dr === 0 && dc === 0) continue;
          const nr = r + dr;
          const nc = c + dc;
          if (nr >= 0 && nr < rows && nc >= 0 && nc < cols) {
            nSum += cellMeans[nr * cols + nc];
            nCount += 1;
          }
        }
      }
      const localRef = nCount > 0 ? Math.max(mean, nSum / nCount) : mean;
      const localDrop = localRef > 1 ? Math.max(0, (localRef - cellMean) / localRef) : 0;

      if (darkRatio >= 0.28 && localDrop >= 0.22 && avgEdge > 7.5) {
        const depthScore = Math.min(
          100,
          Math.round(darkRatio * 48 + localDrop * 52 + Math.min(20, avgEdge * 0.45)),
        );
        if (depthScore > maxCellScore) maxCellScore = depthScore;
        totalPitPixels += cellDark;
        weightedX += ((c + 0.5) / cols) * cellDark;
        const { cx0, cy0, cx1, cy1 } = cellBounds[gIdx];
        boxes.push({
          x: cx0 / w,
          y: cy0 / h,
          w: (cx1 - cx0) / w,
          h: (cy1 - cy0) / h,
          depthScore,
        });
      }
    }
  }

  const areaPercent = count > 0 ? (totalPitPixels / count) * 100 : 0;
  let sector: PotholeDetectionResult['sector'] = 'NONE';
  if (totalPitPixels > 0) {
    const avgNormX = weightedX / totalPitPixels;
    sector = avgNormX < 0.36 ? 'LEFT' : avgNormX > 0.64 ? 'RIGHT' : 'CENTER';
  }

  const score =
    boxes.length === 0
      ? 0
      : Math.min(100, Math.round(maxCellScore * 0.72 + Math.min(100, areaPercent * 3.5) * 0.28));

  return { score, areaPercent, sector, boxes };
}

export function RoverMonitorPanel({
  initialSessionId,
  forceMobileRole = false,
  onCriticalAlert,
}: RoverMonitorPanelProps) {
  const [role, setRole] = useState<'laptop_monitor' | 'mobile_rover'>(() =>
    forceMobileRole || isLikelyMobileDevice() ? 'mobile_rover' : 'laptop_monitor',
  );
  const [sessionId, setSessionId] = useState<string>(() =>
    resolveDefaultSessionId(initialSessionId),
  );
  const [sessionInput, setSessionInput] = useState<string>(() =>
    resolveDefaultSessionId(initialSessionId),
  );
  const [copiedLink, setCopiedLink] = useState(false);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const analysisCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const autoStartedRef = useRef(false);
  const lastBeepAtRef = useRef<number>(0);
  const lastAlertLogAtRef = useRef<number>(0);
  const lastHandledCommandSeqRef = useRef<number>(0);
  const lastYawHeadingRef = useRef<number | null>(null);
  const lastYawGyroTimeRef = useRef<number | null>(null);
  const sensorEventSeenRef = useRef(false);
  const yawRotationRef = useRef(0);

  const [monitoring, setMonitoring] = useState(false);
  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [gyroError, setGyroError] = useState<string | null>(null);
  const [relayError, setRelayError] = useState<string | null>(null);
  const [soundEnabled, setSoundEnabled] = useState(true);

  const [tiltLimitDeg, setTiltLimitDeg] = useState(30);
  const [potholeAlertThreshold, setPotholeAlertThreshold] = useState(62);
  const [depthSensitivity, setDepthSensitivity] = useState(60);

  const [rawTelemetry, setRawTelemetry] = useState<TelemetryState>({
    pitchDeg: 0,
    rollDeg: 0,
    yawDeg: 0,
    hasRealGyro: false,
  });
  const [zeroOffset, setZeroOffset] = useState<{ pitch: number; roll: number; yaw: number }>({
    pitch: 0,
    roll: 0,
    yaw: 0,
  });
  const [simMode, setSimMode] = useState(false);
  const [simPitch, setSimPitch] = useState(0);
  const [simRoll, setSimRoll] = useState(0);
  const [simYaw, setSimYaw] = useState(0);

  const [potholeResult, setPotholeResult] = useState<PotholeDetectionResult>({
    score: 0,
    areaPercent: 0,
    sector: 'NONE',
    boxes: [],
  });

  const [remoteSession, setRemoteSession] = useState<RemoteRoverSession | null>(null);
  const [isSendingCommand, setIsSendingCommand] = useState(false);
  const [alertHistory, setAlertHistory] = useState<RoverAlertEvent[]>([]);

  // Persist chosen sessionId
  useEffect(() => {
    try {
      window.localStorage.setItem(ROVER_SESSION_STORAGE_KEY, sessionId);
    } catch {
      // Ignore storage errors
    }
  }, [sessionId]);

  const mobilePairUrl = useMemo(() => {
    if (typeof window === 'undefined') return '';
    return `${window.location.origin}/?mode=rover&pair=${encodeURIComponent(sessionId)}`;
  }, [sessionId]);

  const qrImageUrl = useMemo(() => {
    if (!mobilePairUrl) return '';
    return `https://api.qrserver.com/v1/create-qr-code/?size=168x168&margin=6&data=${encodeURIComponent(mobilePairUrl)}`;
  }, [mobilePairUrl]);

  // Compute active telemetry depending on whether this device is Laptop Monitor or Mobile Rover
  const localPitch = useMemo(
    () => normalizeAngle180(simMode ? simPitch : rawTelemetry.pitchDeg - zeroOffset.pitch),
    [simMode, simPitch, rawTelemetry.pitchDeg, zeroOffset.pitch],
  );
  const localRoll = useMemo(
    () => normalizeAngle180(simMode ? simRoll : rawTelemetry.rollDeg - zeroOffset.roll),
    [simMode, simRoll, rawTelemetry.rollDeg, zeroOffset.roll],
  );
  const localYawRotation = useMemo(
    () => (simMode ? simYaw : rawTelemetry.yawDeg - zeroOffset.yaw),
    [simMode, simYaw, rawTelemetry.yawDeg, zeroOffset.yaw],
  );
  const localTotalTilt = useMemo(
    () => Math.hypot(localPitch, localRoll),
    [localPitch, localRoll],
  );

  const displayPitch =
    role === 'laptop_monitor' ? (remoteSession?.pitch_deg ?? 0) : localPitch;
  const displayRoll =
    role === 'laptop_monitor' ? (remoteSession?.roll_deg ?? 0) : localRoll;
  const displayYaw =
    role === 'laptop_monitor' ? (remoteSession?.yaw_deg ?? 0) : localYawRotation;
  const totalTiltDeg =
    role === 'laptop_monitor' ? (remoteSession?.total_tilt_deg ?? 0) : localTotalTilt;
  const displayPotholeScore =
    role === 'laptop_monitor' ? (remoteSession?.pothole_score ?? 0) : potholeResult.score;
  const displayPotholeSector =
    role === 'laptop_monitor' ? (remoteSession?.pothole_sector ?? 'NONE') : potholeResult.sector;

  const activeSensorsRunning =
    role === 'laptop_monitor' ? Boolean(remoteSession?.sensors_active) : monitoring;

  const isUpsideDown = Math.abs(displayPitch) > 95 || Math.abs(displayRoll) > 95;
  const tiltCritical = isUpsideDown || totalTiltDeg >= tiltLimitDeg;
  const tiltCaution = !tiltCritical && totalTiltDeg >= tiltLimitDeg * 0.72;

  const potholeCritical = activeSensorsRunning && displayPotholeScore >= potholeAlertThreshold;
  const potholeCaution =
    activeSensorsRunning &&
    !potholeCritical &&
    displayPotholeScore >= potholeAlertThreshold * 0.68;

  const overallStatus: 'SAFE' | 'CAUTION' | 'CRITICAL' =
    role === 'laptop_monitor' && remoteSession?.status === 'CRITICAL'
      ? 'CRITICAL'
      : tiltCritical || potholeCritical
        ? 'CRITICAL'
        : tiltCaution || potholeCaution
          ? 'CAUTION'
          : 'SAFE';

  const activeAlertMessage = useMemo(() => {
    if (role === 'laptop_monitor' && remoteSession?.alert_message && remoteSession.sensors_active) {
      return remoteSession.alert_message;
    }
    if (isUpsideDown) {
      return `ROLLOVER / INVERTED: Rover inverted (${displayPitch.toFixed(0)}° pitch / ${displayRoll.toFixed(0)}° roll)!`;
    }
    if (tiltCritical && potholeCritical) {
      return `DUAL HAZARD: Steep tilt ${totalTiltDeg.toFixed(1)}° (limit ${tiltLimitDeg}°) + deep pothole ${displayPotholeSector}!`;
    }
    if (tiltCritical) {
      return `TILT LIMIT EXCEEDED: ${totalTiltDeg.toFixed(1)}° exceeds ${tiltLimitDeg}° safety threshold — abort climb!`;
    }
    if (potholeCritical) {
      return `DEEP POTHOLE / PIT AHEAD (${displayPotholeSector}): Depth score ${displayPotholeScore}% — stop or steer around!`;
    }
    if (tiltCaution) {
      return `STEEP INCLINE CAUTION: ${totalTiltDeg.toFixed(1)}° approaching ${tiltLimitDeg}° limit.`;
    }
    if (potholeCaution) {
      return `SURFACE DEPRESSION CAUTION (${displayPotholeSector}): Score ${displayPotholeScore}%.`;
    }
    return null;
  }, [
    role,
    remoteSession?.alert_message,
    remoteSession?.sensors_active,
    isUpsideDown,
    displayPitch,
    displayRoll,
    tiltCritical,
    potholeCritical,
    totalTiltDeg,
    tiltLimitDeg,
    displayPotholeSector,
    displayPotholeScore,
    tiltCaution,
    potholeCaution,
  ]);

  const playHazardAlarm = useCallback(() => {
    if (!soundEnabled || typeof window === 'undefined') return;
    const now = Date.now();
    if (now - lastBeepAtRef.current < 1400) return;
    lastBeepAtRef.current = now;

    try {
      const AudioCtor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtor) return;
      if (!audioCtxRef.current) audioCtxRef.current = new AudioCtor();
      const ctx = audioCtxRef.current;
      if (ctx.state === 'suspended') void ctx.resume();

      const playTone = (startOffset: number, freq: number, duration: number) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(freq, ctx.currentTime + startOffset);
        gain.gain.setValueAtTime(0.001, ctx.currentTime + startOffset);
        gain.gain.exponentialRampToValueAtTime(0.14, ctx.currentTime + startOffset + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + startOffset + duration);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(ctx.currentTime + startOffset);
        osc.stop(ctx.currentTime + startOffset + duration);
      };
      playTone(0, 880, 0.14);
      playTone(0.18, 660, 0.18);
    } catch {
      // Ignore audio blocks
    }

    if (role === 'mobile_rover' && 'vibrate' in navigator) {
      try {
        navigator.vibrate([180, 90, 180]);
      } catch {
        // Ignore
      }
    }
  }, [soundEnabled, role]);

  useEffect(() => {
    if (overallStatus !== 'CRITICAL' || !activeAlertMessage) {
      onCriticalAlert?.(null);
      return;
    }

    if (activeSensorsRunning) {
      playHazardAlarm();
    }

    const now = Date.now();
    const source: RoverAlertEvent['source'] = tiltCritical ? 'tilt' : 'pothole';
    const event: RoverAlertEvent = {
      id: `${now}-${Math.random().toString(36).slice(2, 6)}`,
      timestamp: new Date().toLocaleTimeString(),
      severity: 'critical',
      source,
      message: activeAlertMessage,
    };
    onCriticalAlert?.(event);

    if (now - lastAlertLogAtRef.current >= 2200) {
      lastAlertLogAtRef.current = now;
      setAlertHistory((prev) => [event, ...prev].slice(0, 25));
    }
  }, [
    overallStatus,
    activeAlertMessage,
    activeSensorsRunning,
    tiltCritical,
    playHazardAlarm,
    onCriticalAlert,
  ]);

  const stopSensors = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setMonitoring(false);
  }, []);

  const startSensors = useCallback(async () => {
    setCameraError(null);
    setGyroError(null);
    lastYawHeadingRef.current = null;
    lastYawGyroTimeRef.current = null;
    sensorEventSeenRef.current = false;
    setRawTelemetry((prev) => ({ ...prev, hasRealGyro: false }));

    if (!window.isSecureContext) {
      setGyroError('Phone motion sensors require HTTPS or localhost. Open Guard Live using the secure MoonSafe URL.');
      return;
    }

    try {
      const AudioCtor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (AudioCtor && !audioCtxRef.current) audioCtxRef.current = new AudioCtor();
      if (audioCtxRef.current?.state === 'suspended') void audioCtxRef.current.resume();
    } catch {
      // Non-fatal
    }

    const permissionRequests: Array<Promise<'granted' | 'denied'>> = [];
    const OrientationCtor = window.DeviceOrientationEvent as unknown as {
      requestPermission?: () => Promise<'granted' | 'denied'>;
    };
    if (OrientationCtor && typeof OrientationCtor.requestPermission === 'function') {
      try {
        permissionRequests.push(OrientationCtor.requestPermission());
      } catch {
        setGyroError('Allow motion and orientation access in your browser settings, then start sensors again.');
      }
    }
    const MotionCtor = window.DeviceMotionEvent as unknown as {
      requestPermission?: () => Promise<'granted' | 'denied'>;
    };
    if (MotionCtor && typeof MotionCtor.requestPermission === 'function') {
      try {
        // iOS Safari gates DeviceMotion rotation-rate data separately from
        // DeviceOrientation. Request both directly from the user tap.
        permissionRequests.push(MotionCtor.requestPermission());
      } catch {
        setGyroError('Allow motion and orientation access in your browser settings, then start sensors again.');
      }
    }
    if (permissionRequests.length > 0) {
      try {
        const permissions = await Promise.all(permissionRequests);
        if (permissions.some((permission) => permission !== 'granted')) {
          setGyroError('Allow both Motion and Orientation access, then tap "Start Mobile Sensors" again.');
        }
      } catch {
        setGyroError('Motion access was not granted. Allow motion and orientation in browser settings, then retry.');
      }
    }

    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraError('Live camera requires HTTPS or localhost. Gyroscope / Sim monitoring active.');
      setMonitoring(true);
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: facingMode },
          width: { ideal: 640 },
          height: { ideal: 480 },
        },
        audio: false,
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play().catch(() => undefined);
      }
      setMonitoring(true);
    } catch (err) {
      setCameraError(
        err instanceof Error && err.name === 'NotAllowedError'
          ? 'Camera permission denied. Allow camera access on your phone.'
          : 'No camera stream available. Gyroscope monitoring remains active.',
      );
      setMonitoring(true);
    }
  }, [facingMode]);

  // Mobile-only auto-start on initial mount when opened directly in Mobile Rover mode
  useEffect(() => {
    if (role !== 'mobile_rover' || autoStartedRef.current) return;
    autoStartedRef.current = true;
    const OrientationCtor = window.DeviceOrientationEvent as unknown as {
      requestPermission?: () => Promise<'granted' | 'denied'>;
    };
    const MotionCtor = window.DeviceMotionEvent as unknown as {
      requestPermission?: () => Promise<'granted' | 'denied'>;
    };
    // iOS requires these prompts to happen inside a user gesture. Wait for the
    // explicit Start button rather than silently starting and losing permission.
    if (OrientationCtor?.requestPermission || MotionCtor?.requestPermission) return;
    void startSensors();
  }, [role, startSensors]);

  // Stop local sensors if user switches to Laptop Monitor mode
  useEffect(() => {
    if (role === 'laptop_monitor' && monitoring) {
      stopSensors();
    }
  }, [role, monitoring, stopSensors]);

  // DeviceOrientation + DeviceMotion listeners on Mobile Rover
  useEffect(() => {
    if (role !== 'mobile_rover' || !monitoring) return;

    const handleOrientation = (event: DeviceOrientationEvent) => {
      if (event.alpha === null && event.beta === null && event.gamma === null) return;
      sensorEventSeenRef.current = true;
      setGyroError(null);

      // Alpha is a heading fallback for devices without usable angular-rate
      // data. Prefer gyro integration below: alpha often measures pitch/roll
      // coupling instead of a full rover-like turn when a phone is held upright.
      const now = performance.now();
      const hasRecentYawGyro =
        lastYawGyroTimeRef.current !== null && now - lastYawGyroTimeRef.current < 500;
      if (!hasRecentYawGyro && event.alpha !== null) {
        const heading = ((event.alpha % 360) + 360) % 360;
        const previousHeading = lastYawHeadingRef.current;
        if (previousHeading !== null) {
          // Unwrap the 0°/360° boundary so a complete turn reads as 360°, not 0°.
          yawRotationRef.current += normalizeAngle180(heading - previousHeading);
        }
        lastYawHeadingRef.current = heading;
      }

      setRawTelemetry((prev) => ({
        pitchDeg: event.beta ?? prev.pitchDeg,
        rollDeg: event.gamma ?? prev.rollDeg,
        yawDeg: yawRotationRef.current,
        hasRealGyro: true,
      }));
    };

    const handleMotion = (event: DeviceMotionEvent) => {
      sensorEventSeenRef.current = true;
      setGyroError(null);
      const g = event.accelerationIncludingGravity;
      const rate = event.rotationRate;
      if (
        g && g.x !== null && g.y !== null && g.z !== null &&
        rate && [rate.alpha, rate.beta, rate.gamma].some((axisRate) => Number.isFinite(axisRate))
      ) {
        const gravityMagnitude = Math.hypot(g.x, g.y, g.z);
        if (gravityMagnitude > 3 && gravityMagnitude < 20) {
          // DeviceMotion rotationRate maps alpha/beta/gamma to device X/Y/Z.
          // Project the angular velocity onto gravity so
          // spins around world-up are tracked regardless of how the phone is held.
          const verticalRateDegPerSec =
            ((rate.alpha ?? 0) * g.x + (rate.beta ?? 0) * g.y + (rate.gamma ?? 0) * g.z) /
            gravityMagnitude;
          const now = Number.isFinite(event.timeStamp) ? event.timeStamp : performance.now();
          const previousTime = lastYawGyroTimeRef.current;
          lastYawGyroTimeRef.current = now;
          if (previousTime !== null) {
            const deltaSec = (now - previousTime) / 1000;
            if (deltaSec > 0 && deltaSec <= 0.25 && Number.isFinite(verticalRateDegPerSec)) {
              yawRotationRef.current += verticalRateDegPerSec * deltaSec;
            }
          }
          setRawTelemetry((prev) => ({ ...prev, yawDeg: yawRotationRef.current, hasRealGyro: true }));
        }
      }

      if (!g || g.x === null || g.y === null || g.z === null) return;
      setRawTelemetry((prev) => {
        if (prev.hasRealGyro) return prev;
        const pitch = (Math.atan2(g.y ?? 0, Math.hypot(g.x ?? 0, g.z ?? 9.8)) * 180) / Math.PI;
        const roll = (Math.atan2(g.x ?? 0, g.z ?? 9.8) * 180) / Math.PI;
        return { pitchDeg: pitch, rollDeg: roll, yawDeg: prev.yawDeg, hasRealGyro: true };
      });
    };

    window.addEventListener('deviceorientation', handleOrientation);
    window.addEventListener('devicemotion', handleMotion);
    const noSensorTimer = window.setTimeout(() => {
      if (!sensorEventSeenRef.current) {
        setGyroError('No phone motion data received. Check HTTPS and allow Motion and Orientation permissions for MoonSafe.');
      }
    }, 2500);
    return () => {
      window.clearTimeout(noSensorTimer);
      window.removeEventListener('deviceorientation', handleOrientation);
      window.removeEventListener('devicemotion', handleMotion);
    };
  }, [role, monitoring]);

  // Continuous local camera CV loop on Mobile Rover (~6.5 fps)
  useEffect(() => {
    if (role !== 'mobile_rover' || !monitoring) return;

    if (!analysisCanvasRef.current) {
      const c = document.createElement('canvas');
      c.width = ANALYSIS_W;
      c.height = ANALYSIS_H;
      analysisCanvasRef.current = c;
    }

    const interval = window.setInterval(() => {
      const video = videoRef.current;
      const overlay = overlayCanvasRef.current;
      const analysisCanvas = analysisCanvasRef.current;
      if (!video || !analysisCanvas || video.readyState < 2 || video.videoWidth === 0) return;

      const actx = analysisCanvas.getContext('2d', { willReadFrequently: true });
      if (!actx) return;
      actx.drawImage(video, 0, 0, ANALYSIS_W, ANALYSIS_H);
      const res = analyzePotholeFrame(actx, ANALYSIS_W, ANALYSIS_H, depthSensitivity);
      setPotholeResult(res);

      if (overlay) {
        if (overlay.width !== video.videoWidth || overlay.height !== video.videoHeight) {
          overlay.width = video.videoWidth;
          overlay.height = video.videoHeight;
        }
        const octx = overlay.getContext('2d');
        if (octx) {
          octx.clearRect(0, 0, overlay.width, overlay.height);
          const roiY = overlay.height * 0.4;
          octx.strokeStyle = 'rgba(56, 189, 248, 0.35)';
          octx.lineWidth = 1.5;
          octx.setLineDash([6, 6]);
          octx.beginPath();
          octx.moveTo(0, roiY);
          octx.lineTo(overlay.width, roiY);
          octx.stroke();
          octx.setLineDash([]);

          for (const box of res.boxes) {
            const isCrit = box.depthScore >= potholeAlertThreshold;
            octx.strokeStyle = isCrit ? '#ef4444' : '#f59e0b';
            octx.fillStyle = isCrit ? 'rgba(239, 68, 68, 0.28)' : 'rgba(245, 158, 11, 0.22)';
            octx.lineWidth = isCrit ? 3 : 2;
            octx.fillRect(
              box.x * overlay.width,
              box.y * overlay.height,
              box.w * overlay.width,
              box.h * overlay.height,
            );
            octx.strokeRect(
              box.x * overlay.width,
              box.y * overlay.height,
              box.w * overlay.width,
              box.h * overlay.height,
            );
          }
        }
      }
    }, 150);

    return () => window.clearInterval(interval);
  }, [role, monitoring, depthSensitivity, potholeAlertThreshold]);

  // Ref holding latest local telemetry so Mobile Rover relay loop posts fresh data without recreating timer
  const latestMobilePayloadRef = useRef<{
    sensorsActive: boolean;
    pitch: number;
    roll: number;
    yaw: number;
    totalTilt: number;
    potholeScore: number;
    potholeSector: PotholeDetectionResult['sector'];
    status: 'SAFE' | 'CAUTION' | 'CRITICAL';
    alertMessage: string | null;
  }>({
    sensorsActive: false,
    pitch: 0,
    roll: 0,
    yaw: 0,
    totalTilt: 0,
    potholeScore: 0,
    potholeSector: 'NONE',
    status: 'SAFE',
    alertMessage: null,
  });
  latestMobilePayloadRef.current = {
    sensorsActive: monitoring,
    pitch: localPitch,
    roll: localRoll,
    yaw: rawTelemetry.yawDeg,
    totalTilt: localTotalTilt,
    potholeScore: potholeResult.score,
    potholeSector: potholeResult.sector,
    status: overallStatus,
    alertMessage: activeAlertMessage,
  };

  // Mobile Rover -> Backend Relay heartbeat & telemetry stream + remote command receiver
  useEffect(() => {
    if (role !== 'mobile_rover') return;

    if (!streamCanvasRef.current) {
      const c = document.createElement('canvas');
      c.width = STREAM_W;
      c.height = STREAM_H;
      streamCanvasRef.current = c;
    }

    let cancelled = false;
    const syncOnce = async () => {
      const snap = latestMobilePayloadRef.current;
      let frameDataUrl: string | null = null;
      if (snap.sensorsActive && videoRef.current && videoRef.current.readyState >= 2) {
        const sc = streamCanvasRef.current;
        const sctx = sc?.getContext('2d');
        if (sc && sctx) {
          sctx.drawImage(videoRef.current, 0, 0, STREAM_W, STREAM_H);
          if (overlayCanvasRef.current && overlayCanvasRef.current.width > 0) {
            sctx.drawImage(overlayCanvasRef.current, 0, 0, STREAM_W, STREAM_H);
          }
          frameDataUrl = sc.toDataURL('image/jpeg', 0.42);
        }
      }

      try {
        const res = await fetch(
          `${getApiBaseUrl()}/rover/sessions/${encodeURIComponent(sessionId)}/telemetry`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              sensors_active: snap.sensorsActive,
              pitch_deg: snap.pitch,
              roll_deg: snap.roll,
              yaw_deg: snap.yaw,
              total_tilt_deg: snap.totalTilt,
              pothole_score: snap.potholeScore,
              pothole_sector: snap.potholeSector,
              status: snap.status,
              alert_message: snap.alertMessage,
              frame_data_url: frameDataUrl,
            }),
          },
        );
        if (!res.ok) return;
        const data = (await res.json()) as RemoteRoverSession;
        if (cancelled) return;
        setRelayError(null);
        setRemoteSession(data);

        // Apply remote threshold updates from laptop
        if (typeof data.tilt_limit_deg === 'number') setTiltLimitDeg(data.tilt_limit_deg);
        if (typeof data.pothole_alert_threshold === 'number') {
          setPotholeAlertThreshold(data.pothole_alert_threshold);
        }
        if (typeof data.depth_sensitivity === 'number') {
          setDepthSensitivity(data.depth_sensitivity);
        }

        // Execute remote start/stop commands sent from Laptop Monitor
        if (data.command_seq > lastHandledCommandSeqRef.current) {
          lastHandledCommandSeqRef.current = data.command_seq;
          if (data.desired_command === 'start' && !snap.sensorsActive) {
            void startSensors();
          } else if (data.desired_command === 'stop' && snap.sensorsActive) {
            stopSensors();
          }
        }
      } catch {
        if (!cancelled) {
          setRelayError('Relay offline — connect FastAPI backend in API Setup for laptop sync.');
        }
      }
    };

    let timerId: number | null = null;
    const scheduleNext = () => {
      if (cancelled) return;
      timerId = window.setTimeout(() => {
        void loop();
      }, monitoring ? 140 : 1200);
    };

    const loop = async () => {
      await syncOnce();
      scheduleNext();
    };

    void loop();

    return () => {
      cancelled = true;
      if (timerId !== null) window.clearTimeout(timerId);
    };
  }, [role, sessionId, monitoring, startSensors, stopSensors]);

  // Laptop Monitor -> Poll Backend Relay for live phone camera & gyroscope telemetry
  useEffect(() => {
    if (role !== 'laptop_monitor') return;

    let cancelled = false;
    let timerId: number | null = null;
    const pollOnce = async () => {
      try {
        const res = await fetch(
          `${getApiBaseUrl()}/rover/sessions/${encodeURIComponent(sessionId)}`,
        );
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        const contentType = res.headers.get('content-type') ?? '';
        if (!contentType.toLowerCase().includes('application/json')) {
          throw new Error('Non-JSON response');
        }
        const data = (await res.json()) as RemoteRoverSession;
        if (cancelled) return;
        setRelayError(null);
        setRemoteSession(data);
      } catch {
        if (!cancelled) {
          setRelayError(
            'Unable to reach Rover Relay backend. Verify FastAPI URL in API Setup.',
          );
        }
      }
    };

    const loop = async () => {
      await pollOnce();
      if (!cancelled) {
        timerId = window.setTimeout(() => {
          void loop();
        }, 160);
      }
    };

    void loop();

    return () => {
      cancelled = true;
      if (timerId !== null) window.clearTimeout(timerId);
    };
  }, [role, sessionId]);

  // Cleanup camera on unmount
  useEffect(() => {
    return () => {
      stopSensors();
      onCriticalAlert?.(null);
    };
  }, [stopSensors, onCriticalAlert]);

  async function sendRemoteCommand(
    command: 'start' | 'stop' | 'standby',
    overrides?: {
      tiltLimit?: number;
      potholeLimit?: number;
      sensitivity?: number;
    },
  ) {
    setIsSendingCommand(true);
    try {
      const res = await fetch(
        `${getApiBaseUrl()}/rover/sessions/${encodeURIComponent(sessionId)}/command`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            command,
            tilt_limit_deg: overrides?.tiltLimit ?? tiltLimitDeg,
            pothole_alert_threshold: overrides?.potholeLimit ?? potholeAlertThreshold,
            depth_sensitivity: overrides?.sensitivity ?? depthSensitivity,
          }),
        },
      );
      if (res.ok) {
        const data = (await res.json()) as RemoteRoverSession;
        setRemoteSession(data);
        setRelayError(null);
      }
    } catch {
      setRelayError('Failed to send command to Rover Relay.');
    } finally {
      setIsSendingCommand(false);
    }
  }

  async function handleFlipCamera() {
    const next = facingMode === 'environment' ? 'user' : 'environment';
    setFacingMode(next);
    if (!monitoring) return;
    stopSensors();
    window.setTimeout(() => {
      void startSensors();
    }, 120);
  }

  function handleZeroGyro() {
    setZeroOffset({
      pitch: rawTelemetry.pitchDeg,
      roll: rawTelemetry.rollDeg,
      yaw: rawTelemetry.yawDeg,
    });
    setSimPitch(0);
    setSimRoll(0);
    setSimYaw(0);
  }

  function handleCopyMobileLink() {
    if (!mobilePairUrl) return;
    void navigator.clipboard?.writeText(mobilePairUrl);
    setCopiedLink(true);
    window.setTimeout(() => setCopiedLink(false), 1800);
  }

  const statusColors =
    overallStatus === 'CRITICAL'
      ? 'border-rose-500 bg-rose-950/90 text-rose-100'
      : overallStatus === 'CAUTION'
        ? 'border-amber-400 bg-amber-950/85 text-amber-100'
        : 'border-emerald-500/40 bg-emerald-950/40 text-emerald-200';

  const phoneOnline = Boolean(remoteSession?.phone_online);

  return (
    <div
      className={`h-full w-full overflow-y-auto bg-[#03060c] p-3 sm:p-5 transition-colors ${
        overallStatus === 'CRITICAL' ? 'ring-4 ring-inset ring-rose-500/80' : ''
      }`}
    >
      <div className="max-w-6xl mx-auto flex flex-col gap-4 pb-20 lg:pb-6">
        {/* Top Role & Channel Bar */}
        <div className="ms-panel px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-3 border-white/15">
          <div className="flex items-center gap-2 flex-wrap">
            <div className="inline-flex rounded bg-black/60 border border-white/15 p-0.5 font-mono text-[11px]">
              <button
                type="button"
                onClick={() => setRole('laptop_monitor')}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[3px] cursor-pointer ${
                  role === 'laptop_monitor'
                    ? 'bg-[#d83933] text-white font-semibold'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                <Laptop className="w-3.5 h-3.5" />
                <span>Laptop Mission Control</span>
              </button>
              <button
                type="button"
                onClick={() => setRole('mobile_rover')}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[3px] cursor-pointer ${
                  role === 'mobile_rover'
                    ? 'bg-[#d83933] text-white font-semibold'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                <Smartphone className="w-3.5 h-3.5" />
                <span>This Device as Rover</span>
              </button>
            </div>

            <span
              className={`inline-flex items-center gap-1.5 font-mono text-[10.5px] px-2 py-1 rounded border ${
                phoneOnline
                  ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                  : 'border-slate-700 bg-slate-900 text-slate-400'
              }`}
            >
              {phoneOnline ? <Wifi className="w-3 h-3" /> : <WifiOff className="w-3 h-3" />}
              <span>
                {role === 'mobile_rover'
                  ? `LINKED · ${sessionId}`
                  : phoneOnline
                    ? remoteSession?.sensors_active
                      ? 'MOBILE ROVER STREAMING'
                      : 'MOBILE APP ONLINE (STANDBY)'
                    : 'WAITING FOR MOBILE APP'}
              </span>
            </span>
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              const clean =
                sessionInput.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 32) ||
                'MY-ROVER-1';
              setSessionId(clean);
              setSessionInput(clean);
            }}
            className="flex items-center gap-1.5 font-mono text-[11px]"
          >
            <span className="text-slate-400">ROVER ID:</span>
            <input
              type="text"
              value={sessionInput}
              onChange={(e) => setSessionInput(e.target.value.toUpperCase())}
              className="ms-input py-1 px-2 text-xs font-mono w-32"
              aria-label="Rover pairing ID"
            />
            <button type="submit" className="ms-btn-secondary text-[11px] py-1 px-2.5">
              Bind
            </button>
          </form>
        </div>

        {relayError && (
          <div className="rounded border border-amber-500/40 bg-amber-950/70 px-3.5 py-2 text-xs text-amber-200">
            {relayError}
          </div>
        )}

        {/* Live Hazard Alert Banner */}
        <div
          role={overallStatus === 'CRITICAL' ? 'alert' : 'status'}
          className={`rounded-lg border px-4 py-3 flex flex-wrap items-center justify-between gap-3 ${statusColors} ${
            overallStatus === 'CRITICAL' ? 'animate-pulse shadow-lg shadow-rose-950/60' : ''
          }`}
        >
          <div className="flex items-center gap-3 min-w-0">
            {overallStatus === 'CRITICAL' ? (
              <ShieldAlert className="w-6 h-6 text-rose-400 shrink-0" />
            ) : overallStatus === 'CAUTION' ? (
              <AlertTriangle className="w-6 h-6 text-amber-300 shrink-0" />
            ) : (
              <ShieldCheck className="w-6 h-6 text-emerald-400 shrink-0" />
            )}
            <div className="min-w-0">
              <div className="font-mono text-xs font-bold tracking-wider uppercase">
                ROVER GUARD · {overallStatus}
              </div>
              <div className="text-xs sm:text-sm font-medium mt-0.5">
                {activeAlertMessage ??
                  (role === 'laptop_monitor'
                    ? phoneOnline
                      ? remoteSession?.sensors_active
                        ? 'Mobile rover camera & gyroscope active — terrain clear and tilt within safe limit.'
                        : 'Mobile app connected in standby. Click "Start Mobile Camera & Gyro" to begin monitoring.'
                      : 'Open the installed MoonSafe app on your phone (or scan the QR code below) to link your mobile camera & gyroscope.'
                    : monitoring
                      ? 'Phone rear camera & gyroscope active — monitoring for deep potholes and steep tilt.'
                      : 'Standing by — tap "Start Mobile Sensors" or trigger from Laptop Mission Control.')}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setSoundEnabled((prev) => !prev)}
              className="ms-btn-secondary text-xs py-1.5 px-2.5"
              title="Toggle audible hazard alarm"
            >
              {soundEnabled ? (
                <Volume2 className="w-3.5 h-3.5 text-sky-400" />
              ) : (
                <VolumeX className="w-3.5 h-3.5 text-slate-400" />
              )}
              <span>{soundEnabled ? 'Alarm On' : 'Muted'}</span>
            </button>

            {role === 'laptop_monitor' ? (
              remoteSession?.sensors_active ? (
                <button
                  type="button"
                  disabled={isSendingCommand}
                  onClick={() => void sendRemoteCommand('stop')}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold cursor-pointer"
                >
                  <Square className="w-3.5 h-3.5" />
                  <span>Stop Mobile Rover</span>
                </button>
              ) : (
                <button
                  type="button"
                  disabled={isSendingCommand}
                  onClick={() => void sendRemoteCommand('start')}
                  className="ms-btn-primary text-xs py-1.5 px-4"
                >
                  <Play className="w-3.5 h-3.5" />
                  <span>Start Mobile Camera &amp; Gyro</span>
                </button>
              )
            ) : monitoring ? (
              <button
                type="button"
                onClick={stopSensors}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold cursor-pointer"
              >
                <Square className="w-3.5 h-3.5" />
                <span>Stop Mobile Sensors</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void startSensors()}
                className="ms-btn-primary text-xs py-1.5 px-4"
              >
                <Play className="w-3.5 h-3.5" />
                <span>Start Mobile Sensors</span>
              </button>
            )}
          </div>
        </div>

        {/* Main 2-column Rover Telemetry Grid */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          {/* Left: Camera Feed (Laptop receives phone stream; Mobile shows local camera) */}
          <div className="lg:col-span-7 ms-panel p-4 flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Camera className="w-4 h-4 text-sky-400" />
                <h2 className="text-sm font-semibold text-slate-100">
                  {role === 'laptop_monitor'
                    ? 'Live Mobile Rover Camera Feed (Laptop Mirror)'
                    : 'Forward Terrain Camera (Deep Pit / Pothole Scan)'}
                </h2>
              </div>
              <div className="flex items-center gap-2">
                {role === 'mobile_rover' && (
                  <button
                    type="button"
                    onClick={() => void handleFlipCamera()}
                    className="ms-btn-secondary text-[11px] py-1 px-2.5"
                  >
                    <RefreshCw className="w-3 h-3" />
                    <span>{facingMode === 'environment' ? 'Rear Cam' : 'Front Cam'}</span>
                  </button>
                )}
                <span
                  className={`font-mono text-[10px] px-2 py-0.5 rounded border ${
                    potholeCritical
                      ? 'border-rose-500/60 bg-rose-500/20 text-rose-200'
                      : potholeCaution
                        ? 'border-amber-400/50 bg-amber-500/15 text-amber-200'
                        : 'border-slate-700 bg-slate-900 text-slate-300'
                  }`}
                >
                  PIT RISK: {displayPotholeScore}%
                </span>
              </div>
            </div>

            {role === 'laptop_monitor' ? (
              <div className="relative aspect-[4/3] w-full rounded border border-slate-800 bg-black overflow-hidden flex items-center justify-center">
                {remoteSession?.sensors_active && remoteSession.frame_data_url ? (
                  <img
                    src={remoteSession.frame_data_url}
                    alt="Live mobile rover camera"
                    className="h-full w-full object-contain"
                  />
                ) : (
                  <div className="p-5 flex flex-col items-center gap-3 text-center max-w-md">
                    <div className="p-2 rounded-lg bg-white">
                      {qrImageUrl ? (
                        <img
                          src={qrImageUrl}
                          alt="Scan to open Mobile Rover app"
                          className="w-36 h-36"
                        />
                      ) : (
                        <QrCode className="w-36 h-36 text-black" />
                      )}
                    </div>
                    <div className="text-xs text-slate-200 font-medium">
                      {phoneOnline
                        ? 'Mobile app is connected! Click "Start Mobile Camera & Gyro" above.'
                        : 'Open MoonSafe PWA on your mobile phone (or scan this QR code) to link your phone camera & gyroscope.'}
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={handleCopyMobileLink}
                        className="ms-btn-secondary text-[11px] py-1.5 px-3"
                      >
                        {copiedLink ? (
                          <Check className="w-3.5 h-3.5 text-emerald-400" />
                        ) : (
                          <Copy className="w-3.5 h-3.5" />
                        )}
                        <span>{copiedLink ? 'Link Copied' : 'Copy Mobile Rover Link'}</span>
                      </button>
                    </div>
                    <p className="text-[10.5px] text-slate-500">
                      Laptop webcam stays off — only your mobile app turns on its camera and
                      gyroscope.
                    </p>
                  </div>
                )}

                {remoteSession?.sensors_active && (
                  <div className="pointer-events-none absolute top-2.5 left-2.5 rounded bg-black/75 border border-slate-700 px-2 py-1 font-mono text-[10px] text-sky-300">
                    MOBILE STREAM · SECTOR {displayPotholeSector} · PIT {displayPotholeScore}%
                  </div>
                )}
              </div>
            ) : (
              <div className="relative aspect-[4/3] w-full rounded border border-slate-800 bg-black overflow-hidden flex items-center justify-center">
                <video
                  ref={videoRef}
                  playsInline
                  autoPlay
                  muted
                  className="h-full w-full object-cover"
                />
                <canvas
                  ref={overlayCanvasRef}
                  className="pointer-events-none absolute inset-0 h-full w-full object-cover"
                />

                {!monitoring && (
                  <div className="absolute inset-0 bg-[#050b16]/90 flex flex-col items-center justify-center gap-2 text-center p-5">
                    <Crosshair className="w-8 h-8 text-sky-400/70" />
                    <p className="text-xs text-slate-300 max-w-sm">
                      Mobile Rover Standby ({sessionId}). Waiting for Laptop Mission Control or tap
                      &ldquo;Start Mobile Sensors&rdquo; above.
                    </p>
                  </div>
                )}

                {cameraError && (
                  <div className="absolute bottom-3 left-3 right-3 rounded border border-amber-400/40 bg-amber-950/90 px-3 py-2 text-[11px] text-amber-200">
                    {cameraError}
                  </div>
                )}

                {monitoring && !cameraError && (
                  <div className="pointer-events-none absolute top-2.5 left-2.5 rounded bg-black/75 border border-slate-700 px-2 py-1 font-mono text-[10px] text-sky-300">
                    SCANNING FORWARD ROI · {potholeResult.boxes.length} ZONES · SECTOR{' '}
                    {potholeResult.sector}
                  </div>
                )}
              </div>
            )}

            {/* Camera Threshold Controls */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-[11px] font-mono text-slate-300">
              <label className="ms-well p-2.5 flex flex-col gap-1.5">
                <div className="flex justify-between">
                  <span>POTHOLE ALERT LIMIT</span>
                  <span className="text-sky-300">{potholeAlertThreshold}%</span>
                </div>
                <input
                  type="range"
                  min={35}
                  max={90}
                  step={1}
                  value={potholeAlertThreshold}
                  onChange={(e) => {
                    const next = Number(e.target.value);
                    setPotholeAlertThreshold(next);
                    if (role === 'laptop_monitor') {
                      void sendRemoteCommand(
                        remoteSession?.desired_command === 'start' ? 'start' : 'standby',
                        { potholeLimit: next },
                      );
                    }
                  }}
                  className="accent-sky-400 cursor-pointer"
                />
              </label>

              <label className="ms-well p-2.5 flex flex-col gap-1.5">
                <div className="flex justify-between">
                  <span>DARK PIT SENSITIVITY</span>
                  <span className="text-sky-300">{depthSensitivity}%</span>
                </div>
                <input
                  type="range"
                  min={20}
                  max={95}
                  step={1}
                  value={depthSensitivity}
                  onChange={(e) => {
                    const next = Number(e.target.value);
                    setDepthSensitivity(next);
                    if (role === 'laptop_monitor') {
                      void sendRemoteCommand(
                        remoteSession?.desired_command === 'start' ? 'start' : 'standby',
                        { sensitivity: next },
                      );
                    }
                  }}
                  className="accent-sky-400 cursor-pointer"
                />
              </label>
            </div>
          </div>

          {/* Right: Gyroscope Attitude & Rollover Guard */}
          <div className="lg:col-span-5 flex flex-col gap-4">
            <div className="ms-panel p-4 flex flex-col gap-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Compass className="w-4 h-4 text-sky-400" />
                  <h2 className="text-sm font-semibold text-slate-100">
                    {role === 'laptop_monitor'
                      ? 'Mobile Gyroscope Telemetry'
                      : 'Gyroscope & Inclination Guard'}
                  </h2>
                </div>
                {role === 'mobile_rover' && (
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={handleZeroGyro}
                      className="ms-btn-secondary text-[11px] py-1 px-2"
                      title="Set current phone angle as 0° flat reference"
                    >
                      <RotateCcw className="w-3 h-3" />
                      <span>Zero Flat</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setSimMode((prev) => !prev)}
                      className={`text-[11px] font-mono px-2 py-1 rounded border cursor-pointer ${
                        simMode
                          ? 'bg-sky-500/20 border-sky-400/60 text-sky-200'
                          : 'border-slate-700 text-slate-400 hover:text-white'
                      }`}
                    >
                      {simMode ? 'Sim: ON' : 'Sim'}
                    </button>
                  </div>
                )}
              </div>

              {gyroError && (
                <div className="rounded border border-amber-400/40 bg-amber-950/80 px-3 py-2 text-[11px] text-amber-200">
                  {gyroError}
                </div>
              )}

              {/* Artificial Horizon Gauge */}
              <div className="flex items-center justify-center py-2">
                <div className="relative w-44 h-44 rounded-full border-2 border-slate-700 bg-[#050b16] overflow-hidden shadow-inner">
                  <div
                    className="absolute inset-[-40%] transition-transform duration-100"
                    style={{
                      transform: `rotate(${-displayRoll}deg) translateY(${Math.max(-45, Math.min(45, displayPitch * 0.9))}px)`,
                    }}
                  >
                    <div className="h-1/2 w-full bg-sky-950/60 border-b-2 border-sky-400/80" />
                    <div className="h-1/2 w-full bg-[#1a1510]/85" />
                  </div>
                  <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                    <div
                      className={`w-24 h-0.5 ${
                        tiltCritical
                          ? 'bg-rose-400'
                          : tiltCaution
                            ? 'bg-amber-300'
                            : 'bg-emerald-400'
                      }`}
                    />
                  </div>
                  <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                    <div className="w-3 h-3 rounded-full border-2 border-white/90 bg-transparent" />
                  </div>
                  <div className="pointer-events-none absolute bottom-2 inset-x-0 text-center font-mono text-[11px] font-bold text-white drop-shadow">
                    TILT {totalTiltDeg.toFixed(1)}°
                  </div>
                </div>
              </div>

              {/* Numeric Pitch / Roll / Limit Readouts */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 font-mono text-center">
                <div className="ms-well p-2">
                  <div className="text-[10px] text-slate-400">PITCH</div>
                  <div className="text-sm font-bold text-slate-100 tabular-nums mt-0.5">
                    {displayPitch.toFixed(1)}°
                  </div>
                </div>
                <div className="ms-well p-2">
                  <div className="text-[10px] text-slate-400">ROLL</div>
                  <div className="text-sm font-bold text-slate-100 tabular-nums mt-0.5">
                    {displayRoll.toFixed(1)}°
                  </div>
                </div>
                <div className="ms-well p-2">
                  <div className="text-[10px] text-slate-400">360° YAW ROTATION</div>
                  <div className="text-sm font-bold text-sky-200 tabular-nums mt-0.5">
                    {displayYaw > 0 ? '+' : ''}{displayYaw.toFixed(1)}°
                  </div>
                  <div className="mt-0.5 text-[9px] text-slate-500">Rotation around gravity axis</div>
                </div>
                <div className="ms-well p-2">
                  <div className="text-[10px] text-slate-400">LIMIT</div>
                  <div
                    className={`text-sm font-bold tabular-nums mt-0.5 ${
                      tiltCritical ? 'text-rose-400' : 'text-emerald-300'
                    }`}
                  >
                    {tiltLimitDeg}°
                  </div>
                </div>
              </div>

              {/* Tilt Threshold Slider */}
              <label className="ms-well p-2.5 flex flex-col gap-1.5 text-[11px] font-mono text-slate-300">
                <div className="flex justify-between">
                  <span className="inline-flex items-center gap-1.5">
                    <Gauge className="w-3.5 h-3.5 text-sky-400" />
                    <span>MAX SAFE INCLINE THRESHOLD</span>
                  </span>
                  <span className="text-sky-300">{tiltLimitDeg}°</span>
                </div>
                <input
                  type="range"
                  min={10}
                  max={60}
                  step={1}
                  value={tiltLimitDeg}
                  onChange={(e) => {
                    const next = Number(e.target.value);
                    setTiltLimitDeg(next);
                    if (role === 'laptop_monitor') {
                      void sendRemoteCommand(
                        remoteSession?.desired_command === 'start' ? 'start' : 'standby',
                        { tiltLimit: next },
                      );
                    }
                  }}
                  className="accent-sky-400 cursor-pointer"
                />
              </label>

              {role === 'mobile_rover' && simMode && (
                <div className="ms-well p-2.5 flex flex-col gap-2 text-[11px] font-mono text-sky-200 border border-sky-500/30">
                  <div className="text-[10px] text-sky-400">ATTITUDE SIMULATOR</div>
                  <label className="flex items-center justify-between gap-2">
                    <span>Pitch ({simPitch}°)</span>
                    <input
                      type="range"
                      min={-110}
                      max={110}
                      value={simPitch}
                      onChange={(e) => setSimPitch(Number(e.target.value))}
                      className="w-36 accent-sky-400"
                    />
                  </label>
                  <label className="flex items-center justify-between gap-2">
                    <span>Roll ({simRoll}°)</span>
                    <input
                      type="range"
                      min={-110}
                      max={110}
                      value={simRoll}
                      onChange={(e) => setSimRoll(Number(e.target.value))}
                      className="w-36 accent-sky-400"
                    />
                  </label>
                  <label className="flex items-center justify-between gap-2">
                    <span>Yaw / turn ({simYaw}°)</span>
                    <input
                      type="range"
                      min={-720}
                      max={720}
                      value={simYaw}
                      onChange={(e) => setSimYaw(Number(e.target.value))}
                      className="w-36 accent-sky-400"
                    />
                  </label>
                </div>
              )}

              <div className="text-[10.5px] font-mono text-slate-500 flex items-center justify-between">
                <span>
                  Sensor source:{' '}
                  {role === 'laptop_monitor'
                    ? phoneOnline
                      ? 'Remote Mobile Phone'
                      : 'Waiting for Phone'
                    : simMode
                      ? 'Simulator'
                      : rawTelemetry.hasRealGyro
                        ? 'Live Device Gyroscope'
                        : 'Waiting for motion events'}
                </span>
                <span>
                  {displayYaw > 0 ? 'Right' : displayYaw < 0 ? 'Left' : 'Centered'} ·{' '}
                  {Math.floor(Math.abs(displayYaw) / 360)} full 360° turns
                </span>
              </div>
            </div>

            {/* Incident Alert Log */}
            <div className="ms-panel p-4 flex flex-col gap-2">
              <div className="flex items-center justify-between">
                <span className="font-mono text-[11px] font-semibold text-slate-200">
                  HAZARD ALERT LOG ({alertHistory.length})
                </span>
                {alertHistory.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setAlertHistory([])}
                    className="text-[10px] font-mono text-slate-400 hover:text-white cursor-pointer"
                  >
                    Clear
                  </button>
                )}
              </div>
              {alertHistory.length === 0 ? (
                <p className="text-xs text-slate-500">
                  No critical alerts recorded yet. Alerts appear here automatically whenever tilt
                  or pothole limits are crossed.
                </p>
              ) : (
                <div className="flex flex-col gap-1.5 max-h-44 overflow-y-auto pr-1">
                  {alertHistory.map((item) => (
                    <div
                      key={item.id}
                      className="rounded border border-rose-500/35 bg-rose-950/35 px-2.5 py-1.5 text-[11px]"
                    >
                      <div className="flex items-center justify-between font-mono text-[10px] text-rose-300">
                        <span>{item.source.toUpperCase()} ALERT</span>
                        <span>{item.timestamp}</span>
                      </div>
                      <div className="text-rose-100 mt-0.5">{item.message}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
