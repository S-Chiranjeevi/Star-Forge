import { PwaInstallPrompt } from './components/PwaInstallPrompt';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  Download,
  Globe,
  Map as MapIcon,
  MapPin,
  Mountain,
  Search,
  ShieldAlert,
  X,
} from 'lucide-react';
import {
  ApiError,
  cancelJob,
  downscaleRasterFile,
  getApiBaseUrl,
  getImagePreviewUrl,
  getJobResults,
  getJobStatus,
  listImages,
  listJobs,
  startProcessingJob,
  testApiConnection,
  uploadImage,
} from './api/client';
import { ApiConfigModal } from './components/ApiConfigModal';
import { CameraCaptureModal } from './components/CameraCaptureModal';
import { CoverHeroPage } from './components/CoverHeroPage';
import { TacticalDrawer, type HudTab, type InspectorSubTab } from './components/TacticalDrawer';
import { TelemetrySceneBar } from './components/WorkbenchToolbars';
import {
  buildClientFallbackLandingAdvice,
  computeDivertCorridors,
  evaluateAutonomousFailsafe,
  fetchGeminiStatus,
  isNominalTargetUnsafe,
  LeafletMapCanvas,
  OrbitalMoonCanvas,
  recommendLandingZones,
  requestLandingAdvice,
  resolveViewerFrame,
  type OrbitalPin,
  type RecommendedLandingZone,
} from '../features/map';
import { evaluateLandingFootprint, hasReliableGsd } from '../features/map/missionTools';
import {
  renderSampleRegionDataUrl,
  runClientSideScreening,
} from '../features/detection/clientScreening';
import type {
  DetectionWithGeo,
  FootprintProbe,
  ImageAdjustments,
  LandingAdvisoryPayload,
  MapLayerState,
  SelectedMapFeature,
  ThresholdRecalcPayload,
} from '../features/map/types';
import {
  ILLUSTRATIVE_PROFILES,
  type GeminiStatus,
  type ImageMetadata,
  type JobResultsResponse,
  type JobStatusResponse,
  type LandingAdvice,
  type LandingCandidate,
  type RiskClass,
  type RiskGrid,
  type ThresholdConfig,
  type ThresholdProfile,
} from './types/contracts';

const TerrainContext3D = lazy(() =>
  import('../features/map/TerrainContext3D').then((m) => ({ default: m.TerrainContext3D })),
);
const RoverMonitorPanel = lazy(() =>
  import('../features/rover/RoverMonitorPanel').then((m) => ({ default: m.RoverMonitorPanel })),
);

type ViewMode = '3d_orbit' | '3d_surface' | '2d_map' | 'rover_monitor';

interface StoredManifestTemplate {
  gsd_x_m_per_px: number | null;
  gsd_y_m_per_px: number | null;
  coverage: 'valid' | 'partial' | 'missing';
  coordinate_frame: 'image_px' | 'lunar_local_m';
  image_to_lunar: ImageMetadata['image_to_lunar'];
  sourceName: string;
}

const MANIFEST_STORAGE_KEY = 'moonsafe.stored_manifest_v2';

const DEFAULT_STORED_MANIFEST: StoredManifestTemplate = {
  gsd_x_m_per_px: 0.5,
  gsd_y_m_per_px: 0.5,
  coverage: 'valid',
  coordinate_frame: 'image_px',
  image_to_lunar: null,
  sourceName: 'Auto-manifest (0.50 m/px · valid)',
};

function loadStoredManifest(): StoredManifestTemplate {
  try {
    const raw = window.localStorage.getItem(MANIFEST_STORAGE_KEY);
    if (!raw) return DEFAULT_STORED_MANIFEST;
    const parsed = JSON.parse(raw) as Partial<StoredManifestTemplate>;
    return {
      gsd_x_m_per_px:
        typeof parsed.gsd_x_m_per_px === 'number' && parsed.gsd_x_m_per_px > 0
          ? parsed.gsd_x_m_per_px
          : 0.5,
      gsd_y_m_per_px:
        typeof parsed.gsd_y_m_per_px === 'number' && parsed.gsd_y_m_per_px > 0
          ? parsed.gsd_y_m_per_px
          : 0.5,
      coverage: parsed.coverage === 'partial' ? 'partial' : 'valid',
      coordinate_frame:
        parsed.coordinate_frame === 'lunar_local_m' ? 'lunar_local_m' : 'image_px',
      image_to_lunar: parsed.image_to_lunar ?? null,
      sourceName: parsed.sourceName || 'Saved manifest template',
    };
  } catch {
    return DEFAULT_STORED_MANIFEST;
  }
}

interface PresetRegion {
  id: string;
  name: string;
  product: string;
  coordsLabel: string;
  tag: string;
  latDeg: number;
  lonDeg: number;
  description: string;
}

const ORBITAL_SAMPLE_REGIONS: PresetRegion[] = [
  {
    id: 'mare_tranquillitatis',
    name: 'Mare Tranquillitatis',
    product: 'M183717830LC',
    coordsLabel: '1.5°N / 23.5°E · 0.50 m/px NAC',
    tag: 'BASALT MARE',
    latDeg: 1.5,
    lonDeg: 23.5,
    description:
      'Basaltic mare plain sample raster with small impact craters and scattered ejecta blocks. Ready for YOLO boulder + Gemini terrain screening.',
  },
  {
    id: 'south_pole_rim',
    name: 'South Pole Crater Rim',
    product: 'M139481022RC',
    coordsLabel: '88.7°S / 124.2°E · 0.50 m/px NAC',
    tag: 'HIGHLAND RIM',
    latDeg: -68.0,
    lonDeg: 35.0,
    description:
      'Low sun-angle polar highland ridge with long crater shadows and steep slope hazards requiring Gemini macro-relief vetting.',
  },
  {
    id: 'tycho_ejecta',
    name: 'Tycho Ejecta Blanket',
    product: 'M104672891LE',
    coordsLabel: '43.3°S / 11.2°W · 0.50 m/px NAC',
    tag: 'EJECTA FIELD',
    latDeg: -43.3,
    lonDeg: -11.2,
    description:
      'Dense secondary crater and angular boulder field from recent impact ejecta. Tests both YOLO rock density and pad clearance.',
  },
];

const DEFAULT_ADJUSTMENTS: ImageAdjustments = {
  contrast: 100,
  brightness: 100,
  invert: false,
};

interface OverlapThresholdInputs {
  cell_size_m: number;
  caution_boulder_size_m: number;
  unsafe_boulder_size_m: number;
  caution_boulder_count: number;
  unsafe_boulder_count: number;
  min_valid_coverage?: number;
  min_cell_coverage?: number;
  min_detection_confidence?: number;
  min_confidence?: number;
}

/**
 * Recompute RiskGrid cell classes using full boulder bounding-box overlap with safety buffer.
 */
function recalculateRiskGridWithBoxOverlap(
  baseGrid: RiskGrid,
  detections: JobResultsResponse['detections'],
  thresholds: OverlapThresholdInputs,
  profile: ThresholdProfile,
  image: ImageMetadata | null,
): RiskGrid {
  const minConf = thresholds.min_detection_confidence ?? thresholds.min_confidence ?? 0.25;
  const minValidCoverage = thresholds.min_valid_coverage ?? thresholds.min_cell_coverage ?? 0.8;
  const dets = detections.filter((d) => (d.confidence ?? 1) >= minConf);
  const gsd = image?.gsd_x_m_per_px && image.gsd_x_m_per_px > 0 ? image.gsd_x_m_per_px : 0.5;
  const cellSizeM = thresholds.cell_size_m || baseGrid.cell_size_m || 10;
  const isLunarFrame = baseGrid.coordinate_frame === 'lunar_local_m';
  const halfSpan = isLunarFrame ? cellSizeM / 2 : Math.max(8, cellSizeM / gsd / 2);

  const hasValidDims = Boolean(image && image.width_px > 0 && image.height_px > 0);
  const effectiveCoverage =
    image?.coverage === 'partial'
      ? 'partial'
      : image?.coverage === 'valid' || hasValidDims
        ? 'valid'
        : 'missing';
  const sceneUnresolvable =
    effectiveCoverage === 'missing' || effectiveCoverage === 'partial' || !(gsd > 0);

  const cells = baseGrid.cells;
  const cellCount = cells.length;
  const innerCounts = new Int32Array(cellCount);
  const innerMaxSize = new Float32Array(cellCount);
  const outerHazardFlags = new Uint8Array(cellCount);

  if (cellCount > 0 && dets.length > 0) {
    // O(G) spatial index of cells by bucket size (~1 cell span) for O(N + G) overlap queries
    const bucketSize = Math.max(1e-3, halfSpan * 2);
    const cellBuckets = new Map<string, number[]>();
    for (let ci = 0; ci < cellCount; ci += 1) {
      const c = cells[ci];
      const minBx = Math.floor((c.x - halfSpan) / bucketSize);
      const maxBx = Math.floor((c.x + halfSpan) / bucketSize);
      const minBy = Math.floor((c.y - halfSpan) / bucketSize);
      const maxBy = Math.floor((c.y + halfSpan) / bucketSize);
      for (let by = minBy; by <= maxBy; by += 1) {
        for (let bx = minBx; bx <= maxBx; bx += 1) {
          const key = `${bx}:${by}`;
          let arr = cellBuckets.get(key);
          if (!arr) {
            arr = [];
            cellBuckets.set(key, arr);
          }
          arr.push(ci);
        }
      }
    }

    const visitedInner = new Int32Array(cellCount);
    const visitedOuter = new Int32Array(cellCount);

    for (let di = 0; di < dets.length; di += 1) {
      const d = dets[di];
      const sizeM =
        typeof d.estimated_size_m === 'number'
          ? d.estimated_size_m
          : Math.max(d.bbox_px[2] - d.bbox_px[0], d.bbox_px[3] - d.bbox_px[1]) * gsd;
      const stamp = di + 1;

      const inPad = isLunarFrame ? (d.estimated_size_m ?? 1.0) / 2 + 1.0 : 6;
      const inMinX = isLunarFrame ? d.position.x - inPad : d.bbox_px[0] - inPad;
      const inMaxX = isLunarFrame ? d.position.x + inPad : d.bbox_px[2] + inPad;
      const inMinY = isLunarFrame ? d.position.y - inPad : d.bbox_px[1] - inPad;
      const inMaxY = isLunarFrame ? d.position.y + inPad : d.bbox_px[3] + inPad;

      const bx0 = Math.floor(inMinX / bucketSize);
      const bx1 = Math.floor(inMaxX / bucketSize);
      const by0 = Math.floor(inMinY / bucketSize);
      const by1 = Math.floor(inMaxY / bucketSize);

      for (let by = by0; by <= by1; by += 1) {
        for (let bx = bx0; bx <= bx1; bx += 1) {
          const list = cellBuckets.get(`${bx}:${by}`);
          if (!list) continue;
          for (let li = 0; li < list.length; li += 1) {
            const ci = list[li];
            if (visitedInner[ci] === stamp) continue;
            visitedInner[ci] = stamp;
            const c = cells[ci];
            if (
              inMaxX >= c.x - halfSpan &&
              inMinX <= c.x + halfSpan &&
              inMaxY >= c.y - halfSpan &&
              inMinY <= c.y + halfSpan
            ) {
              innerCounts[ci] += 1;
              if (sizeM > innerMaxSize[ci]) innerMaxSize[ci] = sizeM;
            }
          }
        }
      }

      if (sizeM >= thresholds.unsafe_boulder_size_m) {
        const outPad = isLunarFrame ? (d.estimated_size_m ?? 1.0) / 2 + 3.0 : 14;
        const outMinX = isLunarFrame ? d.position.x - outPad : d.bbox_px[0] - outPad;
        const outMaxX = isLunarFrame ? d.position.x + outPad : d.bbox_px[2] + outPad;
        const outMinY = isLunarFrame ? d.position.y - outPad : d.bbox_px[1] - outPad;
        const outMaxY = isLunarFrame ? d.position.y + outPad : d.bbox_px[3] + outPad;

        const obx0 = Math.floor(outMinX / bucketSize);
        const obx1 = Math.floor(outMaxX / bucketSize);
        const oby0 = Math.floor(outMinY / bucketSize);
        const oby1 = Math.floor(outMaxY / bucketSize);

        for (let by = oby0; by <= oby1; by += 1) {
          for (let bx = obx0; bx <= obx1; bx += 1) {
            const list = cellBuckets.get(`${bx}:${by}`);
            if (!list) continue;
            for (let li = 0; li < list.length; li += 1) {
              const ci = list[li];
              if (visitedOuter[ci] === stamp || outerHazardFlags[ci] === 1) continue;
              visitedOuter[ci] = stamp;
              const c = cells[ci];
              if (
                outMaxX >= c.x - halfSpan &&
                outMinX <= c.x + halfSpan &&
                outMaxY >= c.y - halfSpan &&
                outMinY <= c.y + halfSpan
              ) {
                outerHazardFlags[ci] = 1;
              }
            }
          }
        }
      }
    }
  }

  const updatedCells = cells.map((cell, ci) => {
    const count = innerCounts[ci];
    const maxBoulderM = innerMaxSize[ci];
    const inOuterHazardBuffer = outerHazardFlags[ci] === 1;

    const effectiveCellCoverage =
      effectiveCoverage === 'valid' ? Math.max(cell.coverage ?? 0, 1) : cell.coverage;

    let nextClass: RiskClass = 'safe';
    if ((sceneUnresolvable && cell.class === 'uncertain') || effectiveCellCoverage < minValidCoverage) {
      nextClass = 'uncertain';
    } else if (maxBoulderM >= thresholds.unsafe_boulder_size_m || count >= thresholds.unsafe_boulder_count) {
      nextClass = 'unsafe';
    } else if (
      maxBoulderM >= thresholds.caution_boulder_size_m ||
      count >= thresholds.caution_boulder_count ||
      inOuterHazardBuffer
    ) {
      nextClass = 'caution';
    }

    return {
      ...cell,
      coverage: effectiveCellCoverage,
      class: nextClass,
      boulder_count: count,
      max_size_m: count > 0 ? maxBoulderM : null,
    };
  });

  return {
    ...baseGrid,
    cell_size_m: thresholds.cell_size_m || baseGrid.cell_size_m,
    threshold_profile: profile,
    cells: updatedCells,
  };
}

function downloadJson(filename: string, payload: unknown) {
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function shouldStartInRoverMode(): boolean {
  if (typeof window === 'undefined') return false;
  const params = new URLSearchParams(window.location.search);
  return (
    params.get('mode') === 'rover' ||
    Boolean(params.get('pair')) ||
    window.location.hash === '#rover'
  );
}

function readPairSessionId(): string | null {
  if (typeof window === 'undefined') return null;
  const params = new URLSearchParams(window.location.search);
  return params.get('pair');
}

function isMobileBrowser(): boolean {
  if (typeof window === 'undefined') return false;
  const ua = window.navigator.userAgent || '';
  const mobileUa = /Android|iPhone|iPad|iPod|Mobile/i.test(ua);
  const coarse =
    typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
  return mobileUa || coarse;
}

function requestGyroFromUserGesture(): void {
  if (typeof window === 'undefined' || !isMobileBrowser()) return;
  const OrientationCtor = window.DeviceOrientationEvent as unknown as {
    requestPermission?: () => Promise<'granted' | 'denied'>;
  };
  if (OrientationCtor && typeof OrientationCtor.requestPermission === 'function') {
    void OrientationCtor.requestPermission().catch(() => undefined);
  }
}

export function App() {
  const rasterFileInputRef = useRef<HTMLInputElement | null>(null);
  const [showCover, setShowCover] = useState(() => !shouldStartInRoverMode());
  const [viewMode, setViewMode] = useState<ViewMode>(() =>
    shouldStartInRoverMode() ? 'rover_monitor' : '2d_map',
  );
  const [hudTab, setHudTab] = useState<HudTab>('overview');
  const [inspectorSubTab, setInspectorSubTab] = useState<InspectorSubTab>('landing');
  const [railVisible, setRailVisible] = useState(true);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [apiModalOpen, setApiModalOpen] = useState(false);
  const [cameraOpen, setCameraOpen] = useState(false);

  const [apiConnected, setApiConnected] = useState<boolean | null>(null);
  const [geminiStatus, setGeminiStatus] = useState<GeminiStatus | null>(null);
  const [images, setImages] = useState<ImageMetadata[]>([]);
  const [jobs, setJobs] = useState<JobStatusResponse[]>([]);
  const [selectedImageId, setSelectedImageId] = useState<string | null>(null);
  const [activeRegionId, setActiveRegionId] = useState<string>(ORBITAL_SAMPLE_REGIONS[0].id);
  const [selectedProfile, setSelectedProfile] = useState<ThresholdProfile>('lander');

  const [activeJob, setActiveJob] = useState<JobStatusResponse | null>(null);
  const [results, setResults] = useState<JobResultsResponse | null>(null);
  const [overrideGrid, setOverrideGrid] = useState<RiskGrid | null>(null);
  const [landingAdviceOverride, setLandingAdviceOverride] = useState<LandingAdvice | null>(null);
  const [isStartingJob, setIsStartingJob] = useState(false);
  const [scanElapsedSec, setScanElapsedSec] = useState(0);
  const [jobError, setJobError] = useState<string | null>(null);

  // Input / Upload form state
  const [storedManifest, setStoredManifest] = useState<StoredManifestTemplate>(() =>
    loadStoredManifest(),
  );
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const [pendingManifest, setPendingManifest] = useState<File | null>(null);
  const [showGsdOverride, setShowGsdOverride] = useState(false);
  const [gsdInput, setGsdInput] = useState(() =>
    storedManifest.gsd_x_m_per_px ? String(storedManifest.gsd_x_m_per_px) : '0.50',
  );
  const [coverageInput, setCoverageInput] = useState<'valid' | 'partial' | 'missing'>(
    () => storedManifest.coverage,
  );
  const [isUploading, setIsUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [localPreviewUrls, setLocalPreviewUrls] = useState<Record<string, string>>({});

  // Map / Inspector state
  const [selectedFeature, setSelectedFeature] = useState<SelectedMapFeature>(null);
  const [hoveredDetectionId, setHoveredDetectionId] = useState<string | null>(null);
  const [selectedCandidateId, setSelectedCandidateId] = useState<string | null>(null);
  const [footprintProbe, setFootprintProbe] = useState<FootprintProbe | null>(null);
  const [isUpdatingThresholds, setIsUpdatingThresholds] = useState(false);
  const [thresholdError, setThresholdError] = useState<string | null>(null);
  const [thresholdSuccess, setThresholdSuccess] = useState(false);
  const [isRunningLandingAi, setIsRunningLandingAi] = useState(false);
  const [landingAiError, setLandingAiError] = useState<string | null>(null);
  const [fitSignal, setFitSignal] = useState(0);
  const [splitCompare, setSplitCompare] = useState(false);
  const [traverseMode, setTraverseMode] = useState(false);
  const [crossSectionMode, setCrossSectionMode] = useState(false);
  const [verdictDismissed, setVerdictDismissed] = useState(true);
  const [verdictNonce, setVerdictNonce] = useState(0);
  const [focusedLandingZone, setFocusedLandingZone] = useState<{
    id: string;
    nonce: number;
  } | null>(null);
  const [selectedLandingZoneId, setSelectedLandingZoneId] = useState<string | null>(null);

  const [layers, setLayers] = useState<MapLayerState>({
    showImage: true,
    imageOpacity: 1,
    showDetections: true,
    minDetectionConfidence: 0.25,
    showRiskGrid: true,
    riskOpacity: 0.35,
    showGraticule: false,
    showLandingZones: true,
    showSafeZones: false,
    showShadowSweep: false,
    sunElevationDeg: 15,
    sunAzimuthDeg: 135,
    showRockfallDensity: false,
    visibleRiskClasses: {
      safe: true,
      caution: true,
      unsafe: true,
      uncertain: true,
    },
  });

  const pollTimerRef = useRef<number | null>(null);
  const pollFailureCountRef = useRef(0);
  const imagesRef = useRef<ImageMetadata[]>([]);
  const selectedImageIdRef = useRef<string | null>(null);
  const selectedProfileRef = useRef<ThresholdProfile>(selectedProfile);
  const localPreviewUrlsRef = useRef<Record<string, string>>(localPreviewUrls);

  useEffect(() => {
    localPreviewUrlsRef.current = localPreviewUrls;
  }, [localPreviewUrls]);

  useEffect(() => {
    imagesRef.current = images;
  }, [images]);

  useEffect(() => {
    selectedImageIdRef.current = selectedImageId;
  }, [selectedImageId]);

  useEffect(() => {
    selectedProfileRef.current = selectedProfile;
  }, [selectedProfile]);

  const fetchResults = useCallback(async (jobId: string, showVerdict = false) => {
    try {
      const rawPayload = await getJobResults(jobId);
      const payload: JobResultsResponse = {
        ...rawPayload,
        status_message: rawPayload.status_message || 'YOLOv8n Backend Complete',
      };
      setResults(payload);
      setViewMode('2d_map');
      setFitSignal((n) => n + 1);
      if (window.innerWidth < 1024) setRailVisible(false);
      if (payload.risk_grid && payload.risk_grid.cells.length > 0) {
        const imgId = payload.image_id ?? payload.risk_grid.image_id ?? selectedImageIdRef.current;
        const matchedImage = imagesRef.current.find((i) => i.image_id === imgId) ?? null;
        const profile = payload.risk_grid.threshold_profile ?? selectedProfileRef.current;
        const fallbackThresholds: ThresholdConfig =
          ILLUSTRATIVE_PROFILES[profile]?.defaults ?? ILLUSTRATIVE_PROFILES.lander.defaults;
        const effectiveThresholds = payload.thresholds ?? fallbackThresholds;
        setOverrideGrid(
          recalculateRiskGridWithBoxOverlap(
            payload.risk_grid,
            payload.detections ?? [],
            effectiveThresholds,
            profile,
            matchedImage,
          ),
        );
      } else {
        setOverrideGrid(null);
      }
      setLandingAdviceOverride(null);
      if (payload.landing_advice?.joint_winner_id) {
        setSelectedCandidateId(payload.landing_advice.joint_winner_id);
      }
      if (showVerdict) {
        setHudTab('overview');
        setVerdictDismissed(false);
        setVerdictNonce((n) => n + 1);
      }
    } catch (err) {
      setJobError(err instanceof ApiError ? err.message : 'Failed to load job results.');
    }
  }, []);

  const syncJobForImage = useCallback(
    (imageId: string | null, allJobs: JobStatusResponse[]) => {
      if (!imageId) {
        setActiveJob(null);
        setResults(null);
        return;
      }
      const matching = allJobs
        .filter((j) => j.image_id === imageId)
        .sort((a, b) => Date.parse(b.created_at ?? '0') - Date.parse(a.created_at ?? '0'));
      const latest = matching[0] ?? null;
      setActiveJob(latest);
      setResults(null);
      setOverrideGrid(null);
      setLandingAdviceOverride(null);
      setSelectedFeature(null);
      setSelectedLandingZoneId(null);
      setFocusedLandingZone(null);
      if (latest?.status === 'completed') {
        void fetchResults(latest.job_id);
      }
    },
    [fetchResults],
  );

  const checkBackendConnection = useCallback(async () => {
    try {
      const [health, loadedGemini] = await Promise.all([
        testApiConnection(),
        fetchGeminiStatus(getApiBaseUrl()).catch(() => null),
      ]);
      setApiConnected(health.ok);
      setGeminiStatus(loadedGemini);
    } catch {
      setApiConnected(false);
    }
  }, []);

  const refreshWorkspace = useCallback(async () => {
    try {
      const [loadedImages, loadedJobs, loadedGemini] = await Promise.all([
        listImages(),
        listJobs().catch(() => [] as JobStatusResponse[]),
        fetchGeminiStatus(getApiBaseUrl()).catch(() => null),
      ]);
      setApiConnected(true);
      setImages(loadedImages);
      setJobs(loadedJobs);
      setGeminiStatus(loadedGemini);
      setSelectedImageId((prev) => {
        const validPrev = prev && loadedImages.some((i) => i.image_id === prev) ? prev : null;
        const chosen = validPrev ?? loadedImages[0]?.image_id ?? null;
        syncJobForImage(chosen, loadedJobs);
        return chosen;
      });
    } catch {
      setApiConnected(false);
    }
  }, [syncJobForImage]);

  useEffect(() => {
    // Always start fresh on page load/refresh: clear prior uploads/results and prompt for a new image.
    void checkBackendConnection();
  }, [checkBackendConnection]);

  const ensureSampleSceneRegistered = useCallback(
    (region: PresetRegion): { metadata: ImageMetadata; previewUrl: string } => {
      const imageId = `local_${region.id}`;
      const existingImg = imagesRef.current.find((i) => i.image_id === imageId);
      const existingPreview = localPreviewUrlsRef.current[imageId];
      if (existingImg && existingPreview) {
        setSelectedImageId(existingImg.image_id);
        return { metadata: existingImg, previewUrl: existingPreview };
      }

      const parsedGsd = Number(gsdInput);
      const gsd = Number.isFinite(parsedGsd) && parsedGsd > 0 ? parsedGsd : 0.5;
      const previewUrl =
        existingPreview || renderSampleRegionDataUrl(region.id, 800, 600);
      const metadata: ImageMetadata = {
        image_id: imageId,
        source_image_id: region.name,
        width_px: 800,
        height_px: 600,
        gsd_x_m_per_px: gsd,
        gsd_y_m_per_px: gsd,
        coverage: coverageInput === 'partial' ? 'partial' : 'valid',
        coordinate_frame: 'image_px',
        image_to_lunar: null,
      };
      setLocalPreviewUrls((prev) => ({ ...prev, [imageId]: previewUrl }));
      setImages((prev) => [metadata, ...prev.filter((i) => i.image_id !== imageId)]);
      setSelectedImageId(imageId);
      return { metadata, previewUrl };
    },
    [gsdInput, coverageInput],
  );

  const executeClientFallbackScreening = useCallback(
    async (
      targetImage: ImageMetadata,
      previewUrlOverride?: string,
      statusLabel = 'Client CV Screening Complete',
    ) => {
      const resolvedUrl =
        previewUrlOverride ??
        localPreviewUrlsRef.current[targetImage.image_id] ??
        getImagePreviewUrl(targetImage.image_id);
      const profile = selectedProfileRef.current;
      const payload = await runClientSideScreening({
        imageMetadata: targetImage,
        previewUrl: resolvedUrl,
        regionId: activeRegionId,
        profile,
        confidenceThreshold: Math.max(0.25, layers.minDetectionConfidence),
        statusMessage: statusLabel,
      });

      const effectiveThresholds =
        payload.thresholds ?? ILLUSTRATIVE_PROFILES[profile].defaults;
      const overlappedGrid = recalculateRiskGridWithBoxOverlap(
        payload.risk_grid,
        payload.detections,
        effectiveThresholds,
        profile,
        targetImage,
      );

      setResults(payload);
      setOverrideGrid(overlappedGrid);
      setLandingAdviceOverride(null);
      setJobError(null);
      const completedJob: JobStatusResponse = {
        job_id: payload.job_id ?? `client_${Date.now()}`,
        image_id: targetImage.image_id,
        status: 'completed',
        stage: 'completed',
        threshold_profile: profile,
        model_status: 'client_cv_fallback',
        model_version: payload.model_version,
        status_message: statusLabel,
      };
      setActiveJob(completedJob);
      setJobs((prev) => [completedJob, ...prev.filter((j) => j.job_id !== completedJob.job_id)]);
      setViewMode('2d_map');
      setFitSignal((n) => n + 1);
      setHudTab('overview');
      setRailVisible(true);
      setVerdictDismissed(false);
      setVerdictNonce((n) => n + 1);
    },
    [activeRegionId, layers.minDetectionConfidence],
  );

  const pollJobOnce = useCallback(
    async (jobId: string) => {
      const fallbackActiveScene = async () => {
        const currentImg =
          imagesRef.current.find((i) => i.image_id === selectedImageIdRef.current) ??
          ensureSampleSceneRegistered(
            ORBITAL_SAMPLE_REGIONS.find((r) => r.id === activeRegionId) ??
              ORBITAL_SAMPLE_REGIONS[0],
          ).metadata;
        await executeClientFallbackScreening(
          currentImg,
          localPreviewUrlsRef.current[currentImg.image_id],
          'Client CV Screening Complete',
        );
      };

      try {
        const status = await getJobStatus(jobId);
        pollFailureCountRef.current = 0;
        const normalizedStatus: JobStatusResponse = {
          ...status,
          status_message:
            status.status === 'completed'
              ? status.status_message || 'YOLOv8n Backend Complete'
              : status.status_message,
        };
        setActiveJob(normalizedStatus);
        setJobs((prev) => [
          normalizedStatus,
          ...prev.filter((j) => j.job_id !== normalizedStatus.job_id),
        ]);
        if (normalizedStatus.status === 'completed') {
          try {
            await fetchResults(jobId, true);
          } catch {
            await fallbackActiveScene();
          }
          return false;
        }
        if (normalizedStatus.status === 'failed') {
          await fallbackActiveScene();
          return false;
        }
        return true;
      } catch {
        pollFailureCountRef.current += 1;
        if (pollFailureCountRef.current >= 1) {
          await fallbackActiveScene();
          return false;
        }
        return true;
      }
    },
    [activeRegionId, ensureSampleSceneRegistered, executeClientFallbackScreening, fetchResults],
  );

  useEffect(() => {
    if (!activeJob || activeJob.status === 'completed' || activeJob.status === 'failed') return;
    let cancelled = false;
    pollFailureCountRef.current = 0;
    const schedule = () => {
      pollTimerRef.current = window.setTimeout(async () => {
        if (cancelled) return;
        const more = await pollJobOnce(activeJob.job_id);
        if (!cancelled && more) schedule();
      }, 250);
    };
    schedule();
    return () => {
      cancelled = true;
      if (pollTimerRef.current !== null) window.clearTimeout(pollTimerRef.current);
    };
  }, [activeJob?.job_id, activeJob?.status, pollJobOnce]);

  const selectedImage = images.find((i) => i.image_id === selectedImageId) ?? null;
  const activeRegion =
    ORBITAL_SAMPLE_REGIONS.find((r) => r.id === activeRegionId) ?? ORBITAL_SAMPLE_REGIONS[0];
  const activeGrid = overrideGrid ?? results?.risk_grid ?? null;
  const activeAdvice = landingAdviceOverride ?? results?.landing_advice ?? null;
  const detections = (results?.detections ?? []) as DetectionWithGeo[];

  const filteredDetections = useMemo(
    () => detections.filter((d) => d.confidence >= layers.minDetectionConfidence),
    [detections, layers.minDetectionConfidence],
  );

  const safeTerrainPct = useMemo(() => {
    if (!activeGrid || activeGrid.cells.length === 0) return null;
    const safe = activeGrid.cells.filter((c) => c.class === 'safe').length;
    return (safe / activeGrid.cells.length) * 100;
  }, [activeGrid]);

  const landingVerdict = useMemo(() => {
    const cells = activeGrid?.cells ?? [];
    if (!activeGrid || cells.length === 0 || safeTerrainPct === null) {
      return null;
    }

    const totalCells = cells.length;
    const safeCells = cells.filter((c) => c.class === 'safe').length;
    const uncertainCells = cells.filter((c) => c.class === 'uncertain').length;
    const pctText = safeTerrainPct.toFixed(1);
    const profileLabel = (activeGrid.threshold_profile ?? selectedProfile).toUpperCase();

    if (uncertainCells === totalCells) {
      return {
        tone: 'purple' as const,
        title: 'UNVERIFIED TERRAIN — CANNOT CONFIRM LANDING SAFETY',
        subtitle: `${uncertainCells}/${totalCells} uncertain cells · ${filteredDetections.length} boulders · ${profileLabel} profile`,
      };
    }

    if (safeTerrainPct >= 50) {
      return {
        tone: 'emerald' as const,
        title: `SAFE TO LAND — ${pctText}% CLEAR TERRAIN`,
        subtitle: `${safeCells}/${totalCells} safe cells · ${filteredDetections.length} boulders · ${profileLabel} profile`,
      };
    }

    if (safeTerrainPct >= 20) {
      return {
        tone: 'amber' as const,
        title: `CAUTION — LIMITED SAFE ZONES (${pctText}% CLEAR)`,
        subtitle: `${safeCells}/${totalCells} safe cells · ${filteredDetections.length} boulders · ${profileLabel} profile`,
      };
    }

    return {
      tone: 'red' as const,
      title: `NOT SAFE TO LAND — HIGH BOULDER HAZARD (${pctText}% SAFE)`,
      subtitle: `${safeCells}/${totalCells} safe cells · ${filteredDetections.length} boulders · ${profileLabel} profile`,
    };
  }, [activeGrid, safeTerrainPct, filteredDetections.length, selectedProfile]);

  const isLowSafeTerrain = safeTerrainPct !== null && safeTerrainPct < 50;

  const nominalUnsafe = useMemo(() => {
    if (!activeGrid || !selectedImage) return false;
    const resultFrame = activeGrid.coordinate_frame ?? selectedImage.coordinate_frame;
    const { canvasFrame, affine } = resolveViewerFrame(selectedImage, resultFrame);
    return isNominalTargetUnsafe(safeTerrainPct, activeGrid, selectedImage, canvasFrame, affine);
  }, [safeTerrainPct, activeGrid, selectedImage]);

  const recommendedZones = useMemo(() => {
    if (!activeGrid || !selectedImage) {
      return [];
    }
    const resultFrame = activeGrid.coordinate_frame ?? selectedImage.coordinate_frame;
    const { canvasFrame, affine } = resolveViewerFrame(selectedImage, resultFrame);
    return recommendLandingZones(
      activeGrid,
      selectedImage,
      canvasFrame,
      affine,
      filteredDetections,
    );
  }, [activeGrid, selectedImage, filteredDetections]);

  const divertCorridors = useMemo(() => {
    if (!nominalUnsafe || !selectedImage || recommendedZones.length === 0) {
      return [];
    }
    const resultFrame = activeGrid?.coordinate_frame ?? selectedImage.coordinate_frame;
    const { canvasFrame, affine } = resolveViewerFrame(selectedImage, resultFrame);
    return computeDivertCorridors(
      recommendedZones,
      filteredDetections,
      selectedImage,
      canvasFrame,
      affine,
    );
  }, [nominalUnsafe, selectedImage, recommendedZones, activeGrid, filteredDetections]);

  const footprintEvaluation = useMemo(() => {
    if (!footprintProbe || !selectedImage) return null;
    return evaluateLandingFootprint(
      footprintProbe.centerPx,
      footprintProbe.diameter,
      footprintProbe.unit,
      selectedImage,
      filteredDetections,
      activeGrid,
    );
  }, [footprintProbe, selectedImage, filteredDetections, activeGrid]);

  const shadowObscuredPct = useMemo(() => {
    if (!layers.showShadowSweep || !selectedImage || filteredDetections.length === 0) return 0;
    const gsdX =
      selectedImage.gsd_x_m_per_px && selectedImage.gsd_x_m_per_px > 0
        ? selectedImage.gsd_x_m_per_px
        : 0.5;
    const elevRad = (Math.max(5, Math.min(85, layers.sunElevationDeg)) * Math.PI) / 180;
    const cotElev = 1 / Math.tan(elevRad);
    let shadowAreaPx = 0;
    for (const d of filteredDetections.slice(0, 400)) {
      const wPx = Math.max(1, Math.abs(d.bbox_px[2] - d.bbox_px[0]));
      const hPx = Math.max(1, Math.abs(d.bbox_px[3] - d.bbox_px[1]));
      const heightM =
        d.estimated_size_m && d.estimated_size_m > 0
          ? d.estimated_size_m * 0.55
          : (wPx + hPx) * 0.5 * gsdX * 0.55;
      const shadowLenPx = (heightM * cotElev) / gsdX;
      shadowAreaPx += Math.max(wPx, hPx) * shadowLenPx;
    }
    const totalPx = Math.max(1, selectedImage.width_px * selectedImage.height_px);
    return Math.min(100, (shadowAreaPx / totalPx) * 100);
  }, [layers.showShadowSweep, layers.sunElevationDeg, selectedImage, filteredDetections]);

  const autonomousFailsafe = useMemo(() => {
    if (!selectedImage) return null;
    const resultFrame = activeGrid?.coordinate_frame ?? selectedImage.coordinate_frame;
    const { canvasFrame, affine } = resolveViewerFrame(selectedImage, resultFrame);
    return evaluateAutonomousFailsafe({
      safeTerrainPct,
      riskGrid: activeGrid,
      detections: filteredDetections,
      imageMetadata: selectedImage,
      canvasFrame,
      affine,
      recommendedZones,
      footprintEvaluation,
      shadowObscuredPct,
    });
  }, [
    selectedImage,
    activeGrid,
    safeTerrainPct,
    filteredDetections,
    recommendedZones,
    footprintEvaluation,
    shadowObscuredPct,
  ]);

  const activeDivertCorridors = useMemo(() => {
    if ((!nominalUnsafe && !autonomousFailsafe?.active) || !selectedImage || recommendedZones.length === 0) {
      return [];
    }
    if (divertCorridors.length > 0) return divertCorridors;
    const resultFrame = activeGrid?.coordinate_frame ?? selectedImage.coordinate_frame;
    const { canvasFrame, affine } = resolveViewerFrame(selectedImage, resultFrame);
    return computeDivertCorridors(
      recommendedZones,
      filteredDetections,
      selectedImage,
      canvasFrame,
      affine,
    );
  }, [nominalUnsafe, autonomousFailsafe?.active, divertCorridors, selectedImage, recommendedZones, activeGrid, filteredDetections]);

  const handleSetTraverseMode = useCallback((next: boolean) => {
    setTraverseMode(next);
    if (next) setCrossSectionMode(false);
  }, []);

  const handleSetCrossSectionMode = useCallback((next: boolean) => {
    setCrossSectionMode(next);
    if (next) setTraverseMode(false);
  }, []);

  useEffect(() => {
    const shouldShowSafe =
      isLowSafeTerrain || nominalUnsafe || Boolean(autonomousFailsafe?.active);
    setLayers((prev) =>
      prev.showSafeZones === shouldShowSafe
        ? prev
        : { ...prev, showSafeZones: shouldShowSafe },
    );
  }, [isLowSafeTerrain, nominalUnsafe, autonomousFailsafe?.active, activeGrid]);

  const lastAutoFailsafeSigRef = useRef<string | null>(null);
  useEffect(() => {
    if (!autonomousFailsafe?.active) {
      lastAutoFailsafeSigRef.current = null;
      return;
    }
    const sig = `${results?.job_id ?? 'nojob'}:${autonomousFailsafe.triggerSignature}`;
    if (lastAutoFailsafeSigRef.current === sig) return;
    lastAutoFailsafeSigRef.current = sig;

    if (autonomousFailsafe.autoSelectedZone) {
      const zone = autonomousFailsafe.autoSelectedZone;
      setSelectedLandingZoneId(zone.id);
      setFocusedLandingZone({ id: zone.id, nonce: Date.now() });
    }
    setVerdictDismissed(false);
    setVerdictNonce((n) => n + 1);
  }, [autonomousFailsafe, results?.job_id]);

  useEffect(() => {
    if (!landingVerdict || verdictDismissed) return;
    const timer = window.setTimeout(() => {
      setVerdictDismissed(true);
    }, 12_000);
    return () => window.clearTimeout(timer);
  }, [landingVerdict, verdictDismissed, verdictNonce]);

  const handleLocateLandingZone = useCallback((zone: RecommendedLandingZone) => {
    setShowCover(false);
    setViewMode('2d_map');
    setLayers((prev) => ({ ...prev, showSafeZones: true }));
    setSelectedLandingZoneId(zone.id);
    setFocusedLandingZone({ id: zone.id, nonce: Date.now() });
  }, []);

  const classCounts = useMemo(() => {
    if (!activeGrid) return null;
    return activeGrid.cells.reduce(
      (acc, cell) => {
        acc[cell.class] = (acc[cell.class] ?? 0) + 1;
        return acc;
      },
      { safe: 0, caution: 0, unsafe: 0, uncertain: 0 } as Record<RiskClass, number>,
    );
  }, [activeGrid]);

  const orbitalPins: OrbitalPin[] = useMemo(() => {
    const presetPins: OrbitalPin[] = ORBITAL_SAMPLE_REGIONS.map((r) => ({
      id: r.id,
      label: r.product,
      subtitle: r.name,
      latDeg: r.latDeg,
      lonDeg: r.lonDeg,
      active: activeRegionId === r.id,
    }));
    if (images.length === 0) return presetPins;
    return images.map((img, idx) => {
      const preset = ORBITAL_SAMPLE_REGIONS[idx % ORBITAL_SAMPLE_REGIONS.length];
      return {
        id: img.image_id,
        label: img.source_image_id || img.image_id,
        subtitle: `${img.width_px}×${img.height_px} px`,
        latDeg: preset.latDeg + (idx > 2 ? (idx * 13) % 35 : 0),
        lonDeg: preset.lonDeg + (idx > 2 ? (idx * 27) % 60 : 0),
        active: selectedImageId === img.image_id,
      };
    });
  }, [images, selectedImageId, activeRegionId]);

  const handleSelectScene = useCallback(
    (id: string) => {
      const matchedImage = images.find((img) => img.image_id === id);
      if (matchedImage) {
        setSelectedImageId(matchedImage.image_id);
        syncJobForImage(matchedImage.image_id, jobs);
      } else {
        setActiveRegionId(id);
        const presetRegion = ORBITAL_SAMPLE_REGIONS.find((r) => r.id === id);
        if (presetRegion && (apiConnected === false || images.length === 0 || images.every((i) => i.image_id.startsWith('local_')))) {
          const sample = ensureSampleSceneRegistered(presetRegion);
          syncJobForImage(sample.metadata.image_id, jobs);
        } else if (images.length > 0) {
          const idx = ORBITAL_SAMPLE_REGIONS.findIndex((r) => r.id === id);
          const fallbackImg = images[Math.max(0, idx) % images.length];
          setSelectedImageId(fallbackImg.image_id);
          syncJobForImage(fallbackImg.image_id, jobs);
        }
      }
    },
    [images, jobs, apiConnected, ensureSampleSceneRegistered, syncJobForImage],
  );

  const cycleScene = useCallback(
    (delta: number) => {
      if (images.length > 1 && selectedImageId) {
        const cur = images.findIndex((i) => i.image_id === selectedImageId);
        const next = images[(cur + delta + images.length) % images.length];
        handleSelectScene(next.image_id);
        return;
      }
      const curR = ORBITAL_SAMPLE_REGIONS.findIndex((r) => r.id === activeRegionId);
      const nextR =
        ORBITAL_SAMPLE_REGIONS[
          (curR + delta + ORBITAL_SAMPLE_REGIONS.length) % ORBITAL_SAMPLE_REGIONS.length
        ];
      setActiveRegionId(nextR.id);
    },
    [images, selectedImageId, activeRegionId, handleSelectScene],
  );

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA')
      ) {
        if (e.key === 'Escape') setSearchOpen(false);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen((v) => !v);
      } else if (e.key.toLowerCase() === 'm') {
        setViewMode((prev) => (prev === '2d_map' ? '3d_orbit' : '2d_map'));
      } else if (e.key === '[') {
        cycleScene(-1);
      } else if (e.key === ']') {
        cycleScene(1);
      } else if (e.key === 'Escape') {
        setSearchOpen(false);
        setSelectedFeature(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [cycleScene]);

  async function registerLocalRasterFile(
    rawFile: File,
  ): Promise<{ metadata: ImageMetadata; previewUrl: string }> {
    const prepared = await downscaleRasterFile(rawFile, 1024, 0.88, 1600);
    const parsedGsd = Number(gsdInput);
    const baseGsd =
      Number.isFinite(parsedGsd) && parsedGsd > 0 ? parsedGsd : storedManifest.gsd_x_m_per_px ?? 0.5;
    const effectiveGsdX = baseGsd * prepared.scaleX;
    const effectiveGsdY = baseGsd * prepared.scaleY;
    const sourceStem = rawFile.name.replace(/\.[^.]+$/, '') || 'nac_scene';
    const slug = sourceStem.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 32);
    const imageId = `local_${Date.now()}_${slug}`;
    const previewUrl = URL.createObjectURL(prepared.file);
    const metadata: ImageMetadata = {
      image_id: imageId,
      source_image_id: sourceStem,
      width_px: prepared.resizedWidth || 800,
      height_px: prepared.resizedHeight || 600,
      gsd_x_m_per_px: effectiveGsdX,
      gsd_y_m_per_px: effectiveGsdY,
      coverage:
        (prepared.resizedWidth || 800) > 0 && (prepared.resizedHeight || 600) > 0
          ? coverageInput === 'partial'
            ? 'partial'
            : 'valid'
          : 'missing',
      coordinate_frame: storedManifest.coordinate_frame,
      image_to_lunar: storedManifest.image_to_lunar,
    };
    setLocalPreviewUrls((prev) => ({ ...prev, [imageId]: previewUrl }));
    setImages((prev) => [metadata, ...prev.filter((i) => i.image_id !== imageId)]);
    setSelectedImageId(imageId);
    setPendingFile(null);
    setPendingManifest(null);
    setUploadError(null);
    return { metadata, previewUrl };
  }

  async function handleRunCollectiveScan() {
    setIsStartingJob(true);
    setJobError(null);
    setResults(null);
    setOverrideGrid(null);
    setLandingAdviceOverride(null);
    setSelectedFeature(null);
    setSelectedLandingZoneId(null);
    setFocusedLandingZone(null);
    try {
      let targetImage: ImageMetadata;
      let targetPreviewUrl: string | undefined;

      if (pendingFile) {
        const prepared = await downscaleRasterFile(pendingFile, 1024, 0.88, 1600);
        if (apiConnected !== false) {
          try {
            const uploaded = await handleUploadRaster();
            if (uploaded) {
              targetImage = uploaded.metadata;
              targetPreviewUrl = uploaded.previewUrl;
            } else {
              const localReg = await registerLocalRasterFile(prepared.file);
              targetImage = localReg.metadata;
              targetPreviewUrl = localReg.previewUrl;
            }
          } catch {
            const localReg = await registerLocalRasterFile(prepared.file);
            targetImage = localReg.metadata;
            targetPreviewUrl = localReg.previewUrl;
          }
        } else {
          const localReg = await registerLocalRasterFile(prepared.file);
          targetImage = localReg.metadata;
          targetPreviewUrl = localReg.previewUrl;
        }
      } else if (selectedImage) {
        targetImage = selectedImage;
        targetPreviewUrl =
          localPreviewUrls[selectedImage.image_id] ?? getImagePreviewUrl(selectedImage.image_id);
      } else {
        const sample = ensureSampleSceneRegistered(activeRegion);
        targetImage = sample.metadata;
        targetPreviewUrl = sample.previewUrl;
      }

      const isLocalScene =
        apiConnected === false || targetImage.image_id.startsWith('local_');
      if (isLocalScene) {
        await executeClientFallbackScreening(
          targetImage,
          targetPreviewUrl,
          'Client CV Screening Complete',
        );
        return;
      }

      try {
        const created = await startProcessingJob({
          image_id: targetImage.image_id,
          threshold_profile: selectedProfile,
          size_method: 'max_bbox_extent',
          include_landing_advice: false,
          detection_options: {
            confidence_threshold: 0.3,
            tile_size: 512,
            tile_overlap_ratio: 0.15,
            merge_strategy: 'nms',
            slicing_backend: 'builtin',
          },
        });
        if (!created?.job_id) {
          await executeClientFallbackScreening(
            targetImage,
            targetPreviewUrl,
            'Client CV Screening Complete',
          );
          return;
        }
        const initial: JobStatusResponse = {
          job_id: created.job_id,
          image_id: created.image_id || targetImage.image_id,
          status: created.status || 'queued',
          stage: 'queued',
          threshold_profile: selectedProfile,
        };
        setActiveJob(initial);
        setJobs((prev) => [initial, ...prev.filter((j) => j.job_id !== initial.job_id)]);
      } catch {
        // Backend offline, 404/500, or static Vercel hosting: run client-side screening seamlessly.
        await executeClientFallbackScreening(
          targetImage,
          targetPreviewUrl,
          'Client CV Screening Complete',
        );
      }
    } catch {
      const sample = ensureSampleSceneRegistered(activeRegion);
      await executeClientFallbackScreening(
        sample.metadata,
        sample.previewUrl,
        'Client CV Screening Complete',
      );
    } finally {
      setIsStartingJob(false);
    }
  }

  function handleCancelScan() {
    const cancelledJobId = activeJob?.job_id;
    if (pollTimerRef.current !== null) {
      window.clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    setIsStartingJob(false);
    setActiveJob(null);
    setJobError('Scan cancelled by user.');
    if (cancelledJobId) {
      void cancelJob(cancelledJobId).catch(() => {});
    }
  }

  function persistManifestTemplate(next: StoredManifestTemplate) {
    setStoredManifest(next);
    try {
      window.localStorage.setItem(MANIFEST_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage quota issues cleanly.
    }
  }

  async function handleSelectManifestFile(file: File | null) {
    setPendingManifest(file);
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as Record<string, unknown>;
      const gx =
        typeof parsed.gsd_x_m_per_px === 'number' && parsed.gsd_x_m_per_px > 0
          ? parsed.gsd_x_m_per_px
          : storedManifest.gsd_x_m_per_px;
      const gy =
        typeof parsed.gsd_y_m_per_px === 'number' && parsed.gsd_y_m_per_px > 0
          ? parsed.gsd_y_m_per_px
          : gx;
      const cov =
        parsed.coverage === 'valid' || parsed.coverage === 'partial' || parsed.coverage === 'missing'
          ? parsed.coverage
          : 'valid';
      const frame =
        parsed.coordinate_frame === 'lunar_local_m' ? 'lunar_local_m' : 'image_px';
      const next: StoredManifestTemplate = {
        gsd_x_m_per_px: gx,
        gsd_y_m_per_px: gy,
        coverage: cov,
        coordinate_frame: frame,
        image_to_lunar: (parsed.image_to_lunar as ImageMetadata['image_to_lunar']) ?? null,
        sourceName: file.name,
      };
      persistManifestTemplate(next);
      if (gx) setGsdInput(String(gx));
      setCoverageInput(cov);
      setUploadError(null);
    } catch {
      setUploadError(`Selected file ${file.name} is not valid JSON.`);
    }
  }

  async function handleUploadRaster(): Promise<{
    metadata: ImageMetadata;
    previewUrl: string;
  } | null> {
    if (!pendingFile) return null;
    setIsUploading(true);
    setUploadError(null);
    try {
      if (apiConnected === false) {
        return await registerLocalRasterFile(pendingFile);
      }
      const prepared = await downscaleRasterFile(pendingFile, 1024, 0.88, 1600);
      const parsedGsd = Number(gsdInput);
      const baseGsd =
        Number.isFinite(parsedGsd) && parsedGsd > 0 ? parsedGsd : storedManifest.gsd_x_m_per_px;
      const effectiveGsdX = baseGsd ? baseGsd * prepared.scaleX : null;
      const effectiveGsdY = baseGsd ? baseGsd * prepared.scaleY : null;
      const sourceStem = pendingFile.name.replace(/\.[^.]+$/, '') || 'nac_scene';

      // Auto-attach a sidecar manifest from stored settings when none was manually picked,
      // and proportionally scale GSD / affine matrix if the raster was downscaled.
      let manifestToSend = pendingManifest;
      const effectiveCov = coverageInput === 'partial' ? 'partial' : 'valid';
      if (manifestToSend && prepared.wasResized) {
        try {
          const parsedManifest = JSON.parse(await manifestToSend.text()) as Record<string, unknown>;
          if (typeof parsedManifest.gsd_x_m_per_px === 'number' && parsedManifest.gsd_x_m_per_px > 0) {
            parsedManifest.gsd_x_m_per_px = parsedManifest.gsd_x_m_per_px * prepared.scaleX;
          }
          if (typeof parsedManifest.gsd_y_m_per_px === 'number' && parsedManifest.gsd_y_m_per_px > 0) {
            parsedManifest.gsd_y_m_per_px = parsedManifest.gsd_y_m_per_px * prepared.scaleY;
          }
          const lunar = parsedManifest.image_to_lunar as Record<string, unknown> | undefined;
          if (lunar && Array.isArray(lunar.matrix) && lunar.matrix.length >= 2) {
            const m0 = lunar.matrix[0] as number[];
            const m1 = lunar.matrix[1] as number[];
            if (Array.isArray(m0) && m0.length >= 2 && Array.isArray(m1) && m1.length >= 2) {
              lunar.matrix[0] = [m0[0] * prepared.scaleX, m0[1] * prepared.scaleY, m0[2]];
              lunar.matrix[1] = [m1[0] * prepared.scaleX, m1[1] * prepared.scaleY, m1[2]];
            }
          }
          manifestToSend = new File(
            [JSON.stringify(parsedManifest, null, 2)],
            manifestToSend.name,
            { type: 'application/json' },
          );
        } catch {
          // Keep original manifest if JSON parsing fails cleanly.
        }
      } else if (!manifestToSend) {
        const autoManifest = {
          source_image_id: sourceStem,
          gsd_x_m_per_px: effectiveGsdX,
          gsd_y_m_per_px: effectiveGsdY,
          coverage: effectiveCov,
          coordinate_frame: storedManifest.coordinate_frame,
          image_to_lunar: storedManifest.image_to_lunar,
        };
        manifestToSend = new File(
          [JSON.stringify(autoManifest, null, 2)],
          `${prepared.file.name}.json`,
          { type: 'application/json' },
        );
      }

      const resp = await uploadImage({
        file: prepared.file,
        manifest: manifestToSend,
        sourceImageId: sourceStem,
        gsdXMPerPx: effectiveGsdX ? String(effectiveGsdX) : undefined,
        gsdYMPerPx: effectiveGsdY ? String(effectiveGsdY) : undefined,
        coverage: effectiveCov,
        overwrite: true,
        skipDownscale: true,
      });
      const blobUrl = !/\.tiff?$/i.test(prepared.file.name)
        ? URL.createObjectURL(prepared.file)
        : resp.preview_url || getImagePreviewUrl(resp.image_id);
      setLocalPreviewUrls((prev) => ({ ...prev, [resp.image_id]: blobUrl }));
      setImages((prev) => [
        resp.metadata,
        ...prev.filter((i) => i.image_id !== resp.metadata.image_id),
      ]);
      setSelectedImageId(resp.image_id);
      setActiveJob(null);
      setJobError(null);
      setResults(null);
      setOverrideGrid(null);
      setLandingAdviceOverride(null);
      setSelectedFeature(null);
      setSelectedLandingZoneId(null);
      setFocusedLandingZone(null);
      setPendingFile(null);
      setPendingManifest(null);
      return { metadata: resp.metadata, previewUrl: blobUrl };
    } catch {
      return await registerLocalRasterFile(pendingFile);
    } finally {
      setIsUploading(false);
    }
  }

  async function handleApplyThresholds(payload: ThresholdRecalcPayload) {
    const baseGrid = overrideGrid ?? results?.risk_grid;
    if (!baseGrid) return;
    setIsUpdatingThresholds(true);
    setThresholdError(null);
    setThresholdSuccess(false);
    try {
      setSelectedProfile(payload.threshold_profile);
      const recalculated = recalculateRiskGridWithBoxOverlap(
        baseGrid,
        results?.detections ?? [],
        payload.thresholds,
        payload.threshold_profile,
        selectedImage,
      );

      setOverrideGrid(recalculated);
      setLandingAdviceOverride(null);
      setThresholdSuccess(true);
      setVerdictDismissed(false);
      setVerdictNonce((n) => n + 1);
    } catch (err) {
      setThresholdError(err instanceof Error ? err.message : 'Failed to recalculate thresholds.');
    } finally {
      setIsUpdatingThresholds(false);
    }
  }

  const handleRunLandingConsensus = useCallback(
    async (payload: LandingAdvisoryPayload, options?: { auto?: boolean }) => {
      if (!selectedImage || !activeGrid) return;
      const jobId = results?.job_id ?? activeJob?.job_id;
      const localFallback = buildClientFallbackLandingAdvice({
        jobId,
        imageMetadata: selectedImage,
        detections: filteredDetections,
        riskGrid: activeGrid,
        recommendedZones,
        padDiameter: payload.pad_diameter,
        unit: payload.unit,
        autonomousFailsafe,
        reasonLabel: geminiStatus?.configured ? 'RiskGrid Local' : 'RiskGrid Fallback',
      });

      const applyAdviceSelection = (advice: LandingAdvice) => {
        setLandingAdviceOverride(advice);
        setLandingAiError(null);
        setLayers((prev) => ({ ...prev, showLandingZones: true }));
        const winner = advice.candidates.find((c) => c.candidate_id === advice.joint_winner_id);
        if (winner) {
          setSelectedCandidateId(winner.candidate_id);
          if (!options?.auto) {
            setViewMode('2d_map');
            setFootprintProbe({
              centerPx: winner.center_px,
              diameter: advice.pad_diameter,
              unit: advice.unit,
            });
          }
        }
      };

      applyAdviceSelection(localFallback);

      if (!jobId || jobId.startsWith('client_') || !geminiStatus?.configured) {
        return;
      }

      if (!options?.auto) {
        setIsRunningLandingAi(true);
      }
      setLandingAiError(null);
      try {
        const advice = await requestLandingAdvice(jobId, payload, getApiBaseUrl());
        applyAdviceSelection(advice);
      } catch {
        applyAdviceSelection({
          ...localFallback,
          gemini_model: 'RiskGrid 404/Offline Fallback',
        });
      } finally {
        setIsRunningLandingAi(false);
      }
    },
    [
      selectedImage,
      activeGrid,
      results?.job_id,
      activeJob?.job_id,
      filteredDetections,
      recommendedZones,
      autonomousFailsafe,
      geminiStatus?.configured,
    ],
  );

  const lastAutoLandingSigRef = useRef<string | null>(null);
  useEffect(() => {
    if (!results || !selectedImage || !activeGrid || activeGrid.cells.length === 0) {
      lastAutoLandingSigRef.current = null;
      return;
    }
    const profileTag = activeGrid.threshold_profile ?? selectedProfile;
    const sig = [
      results.job_id ?? activeJob?.job_id ?? 'nojob',
      selectedImage.image_id,
      filteredDetections.length,
      profileTag,
      safeTerrainPct?.toFixed(2) ?? 'na',
      overrideGrid ? 'override' : 'base',
      autonomousFailsafe?.triggerSignature ?? 'nominal',
      geminiStatus?.configured ? 'gem1' : 'gem0',
    ].join('|');

    if (lastAutoLandingSigRef.current === sig) return;
    lastAutoLandingSigRef.current = sig;

    const gsdKnown = hasReliableGsd(selectedImage);
    void handleRunLandingConsensus(
      {
        pad_diameter: gsdKnown ? (profileTag === 'rover' ? 8 : 25) : 96,
        unit: gsdKnown ? 'm' : 'px',
        num_candidates: 3,
        ml_weight: 0.55,
      },
      { auto: true },
    );
  }, [
    results,
    activeJob?.job_id,
    selectedImage,
    activeGrid,
    selectedProfile,
    filteredDetections.length,
    safeTerrainPct,
    overrideGrid,
    autonomousFailsafe?.triggerSignature,
    geminiStatus?.configured,
    handleRunLandingConsensus,
  ]);

  function handleSelectCandidate(cand: LandingCandidate) {
    setSelectedCandidateId(cand.candidate_id);
    setViewMode('2d_map');
    if (activeAdvice) {
      setFootprintProbe({
        centerPx: cand.center_px,
        diameter: activeAdvice.pad_diameter,
        unit: activeAdvice.unit,
      });
    }
  }

  function handleExportGeoJson() {
    if (!results && !selectedImage) return;
    const slug = (selectedImage?.source_image_id ?? selectedImage?.image_id ?? 'scene').replace(
      /[^a-zA-Z0-9_-]/g,
      '_',
    );
    downloadJson(`moonsafe_${slug}_screening.geojson`, {
      type: 'FeatureCollection',
      screening_only: true,
      image_metadata: selectedImage,
      risk_grid: activeGrid,
      landing_advice: activeAdvice,
      features: filteredDetections.map((d) => ({
        type: 'Feature',
        id: d.detection_id,
        properties: {
          confidence: d.confidence,
          estimated_size_m: d.estimated_size_m,
          frame: d.position.frame,
          bbox_px: d.bbox_px,
        },
        geometry: {
          type: 'Point',
          coordinates: [d.position.x, d.position.y],
        },
      })),
    });
  }

  const gsdDisplay =
    selectedImage?.gsd_x_m_per_px && selectedImage.gsd_x_m_per_px > 0
      ? selectedImage.gsd_x_m_per_px.toFixed(2)
      : '0.50';
  const sceneTitle = selectedImage?.source_image_id || activeRegion.name;
  const sceneProduct = selectedImage?.image_id || activeRegion.product;
  const previewUrl = selectedImage
    ? localPreviewUrls[selectedImage.image_id] ?? getImagePreviewUrl(selectedImage.image_id)
    : undefined;
  const jobIsRunning =
    isStartingJob || activeJob?.status === 'queued' || activeJob?.status === 'running';

  useEffect(() => {
    if (!jobIsRunning) {
      setScanElapsedSec(0);
      return;
    }
    const id = window.setInterval(() => {
      setScanElapsedSec((sec) => sec + 1);
    }, 1000);
    return () => window.clearInterval(id);
  }, [jobIsRunning]);

  if (showCover) {
    return (
      <>
        <CoverHeroPage
          apiConnected={apiConnected}
          geminiConfigured={geminiStatus?.configured ?? false}
          sceneCount={images.length}
          onOpenOrbit={() => {
            setShowCover(false);
            setViewMode('3d_orbit');
            setRailVisible(true);
            setHudTab(images.length === 0 ? 'input' : 'overview');
          }}
          onOpenSurface={() => {
            setShowCover(false);
            if (!selectedImageId && images.length > 0) setSelectedImageId(images[0].image_id);
            setViewMode('3d_surface');
            setRailVisible(true);
            setHudTab(images.length === 0 ? 'input' : 'overview');
          }}
          onOpenMap={() => {
            setShowCover(false);
            if (!selectedImageId && images.length > 0) setSelectedImageId(images[0].image_id);
            setViewMode('2d_map');
            setFitSignal((n) => n + 1);
            setRailVisible(true);
            setHudTab(images.length === 0 ? 'input' : 'overview');
          }}
          onOpenInput={() => {
            setShowCover(false);
            setViewMode('2d_map');
            setRailVisible(true);
            setHudTab('input');
          }}
          onOpenThresholds={() => {
            setShowCover(false);
            if (!selectedImageId && images.length > 0) setSelectedImageId(images[0].image_id);
            setViewMode('2d_map');
            setFitSignal((n) => n + 1);
            setRailVisible(true);
            setHudTab('thresholds');
          }}
          onOpenGemini={() => {
            setShowCover(false);
            if (!selectedImageId && images.length > 0) setSelectedImageId(images[0].image_id);
            setViewMode('2d_map');
            setFitSignal((n) => n + 1);
            setRailVisible(true);
            setHudTab('inspector');
            setInspectorSubTab('landing');
          }}
          onOpenRover={() => {
            requestGyroFromUserGesture();
            setShowCover(false);
            setViewMode('rover_monitor');
          }}
          onOpenApiModal={() => setApiModalOpen(true)}
        />
        <ApiConfigModal
          isOpen={apiModalOpen}
          onClose={() => setApiModalOpen(false)}
          onConnected={() => void checkBackendConnection()}
        />
      </>
    );
  }

  const handleSelectViewMode = (mode: ViewMode) => {
    if (mode === 'rover_monitor') {
      requestGyroFromUserGesture();
    }
    setViewMode(mode);
    if (mode === '2d_map') setFitSignal((n) => n + 1);
  };

  const showMapTools = () => {
    setViewMode('2d_map');
    setFitSignal((n) => n + 1);
  };
  const handleTopLayerChange = (next: typeof layers) => {
    setLayers(next);
    showMapTools();
  };
  const handleToggleSplitCompare = () => {
    showMapTools();
    setSplitCompare((prev) => !prev);
  };
  const handleToggleTraverse = () => {
    showMapTools();
    setTraverseMode((prev) => {
      const next = !prev;
      if (next) setCrossSectionMode(false);
      return next;
    });
  };
  const handleToggleCrossSection = () => {
    showMapTools();
    handleSetCrossSectionMode(!crossSectionMode);
  };

  return (
    <div className="moonsafe-space min-h-dvh w-full overflow-x-hidden overflow-y-auto flex flex-col lg:h-dvh lg:w-screen lg:overflow-hidden bg-[#060818] text-[#f1f5f9] select-none">
      <input
        ref={rasterFileInputRef}
        type="file"
        accept=".png,.jpg,.jpeg,.tif,.tiff"
        className="hidden"
        onChange={(event) => {
          const file = event.currentTarget.files?.[0] ?? null;
          event.currentTarget.value = '';
          if (!file) return;
          setPendingFile(file);
          setHudTab('input');
          setRailVisible(true);
        }}
      />
      {/* Top Orbital HUD Bar */}
      <header className="min-h-[68px] lg:min-h-12 shrink-0 px-3.5 sm:px-6 lg:px-4 border-b border-slate-800/80 bg-[#0d1430]/95 backdrop-blur-md flex items-center justify-between gap-2 z-40">
        <div className="flex items-center gap-2 sm:gap-2.5 lg:gap-1.5 min-w-0">
          <button
            type="button"
            onClick={() => setShowCover(true)}
            className="inline-flex items-center gap-1.5 lg:gap-1 text-base sm:text-lg lg:text-xs font-semibold lg:font-medium text-slate-100 lg:text-slate-200 hover:text-white px-3 py-2.5 lg:px-2 lg:py-1 rounded-xl lg:rounded-md hover:bg-white/10 cursor-pointer shrink-0"
          >
            <span>Cover</span>
            <ChevronDown className="w-5 h-5 lg:w-3.5 lg:h-3.5 text-slate-300 lg:text-slate-400" />
          </button>

          {viewMode === 'rover_monitor' && (
            <button
              type="button"
              onClick={() => setViewMode('3d_orbit')}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-700/70 bg-[#151f3b] px-3 py-2 text-sm text-slate-200 transition-colors hover:border-sky-400/50 hover:text-white"
            >
              <ChevronDown className="h-4 w-4 rotate-90 text-sky-400" />
              <span>Exit Rover Guard</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setSearchOpen(true)}
            className="inline-flex items-center gap-2 lg:gap-1.5 px-3.5 py-2.5 lg:px-2.5 lg:py-1 rounded-xl lg:rounded-lg bg-[#151f3b] border border-slate-700/70 text-base lg:text-xs text-slate-100 lg:text-slate-300 hover:border-sky-400/50 hover:text-white cursor-pointer shrink-0"
            aria-label="Search scenes"
          >
            <Search className="w-5 h-5 lg:w-3.5 lg:h-3.5 text-sky-400" />
            <span className="hidden sm:inline font-medium lg:font-normal">Search</span>
            <kbd className="hidden md:inline-block font-mono text-xs lg:text-[10px] px-2 lg:px-1.5 py-0.5 rounded bg-slate-800 text-slate-200 lg:text-slate-400">
              Ctrl+K
            </kbd>
          </button>

          <div className="hidden xl:flex items-center gap-2 pl-2 font-mono text-[10px] text-slate-400 tabular-nums whitespace-nowrap">
            <span>{gsdDisplay} M/PX</span>
            <span className="text-slate-700">|</span>
            <span className="text-sky-300 font-semibold">{filteredDetections.length} ROCKS</span>
          </div>
        </div>

        {/* Center Brand */}
        <div className="hidden md:flex items-center gap-2.5 lg:gap-2 text-lg lg:text-sm tracking-tight text-white font-bold lg:font-semibold whitespace-nowrap shrink-0">
          <span className="w-8 h-8 lg:w-6 lg:h-6 rounded-xl lg:rounded-lg border border-sky-400/45 bg-sky-500/15 flex items-center justify-center">
            <Globe className="w-5 h-5 lg:w-3.5 lg:h-3.5 text-sky-400" />
          </span>
          <span>
            MoonSafe <span className="text-slate-500 font-normal">//</span>{' '}
            <span className="text-slate-300 lg:text-slate-400 font-mono text-sm lg:text-[11px] font-normal">LRO NAC</span>
          </span>
        </div>

        {/* Right Controls */}
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setApiModalOpen(true)}
            className="inline-flex items-center gap-2 lg:gap-1.5 px-3 py-2 lg:px-2.5 lg:py-1 rounded-xl lg:rounded-lg bg-[#151f3b] border border-slate-700/70 text-sm lg:text-[11px] font-mono cursor-pointer hover:border-sky-400/50 whitespace-nowrap"
          >
            <span className="hidden sm:inline text-slate-300 lg:text-slate-400">API</span>
            <span
              className={`inline-flex items-center gap-1.5 lg:gap-1 px-2 lg:px-1.5 py-0.5 rounded-md lg:rounded text-xs lg:text-[10px] font-semibold ${
                apiConnected
                  ? 'bg-emerald-500/15 text-emerald-400'
                  : 'bg-amber-500/15 text-amber-300'
              }`}
            >
              <span
                className={`w-2 h-2 lg:w-1.5 lg:h-1.5 rounded-full ${
                  apiConnected ? 'bg-emerald-400' : 'bg-amber-400'
                }`}
              />
              {apiConnected ? 'LIVE' : 'OFFLINE'}
            </span>
          </button>

          <button
            type="button"
            onClick={handleExportGeoJson}
            disabled={!results && !selectedImage}
            aria-label="Export GeoJSON"
            className="inline-flex items-center gap-2 lg:gap-1.5 px-3 py-2 lg:px-2.5 lg:py-1 rounded-xl lg:rounded-lg bg-[#151f3b] border border-slate-700/70 text-sm lg:text-xs font-medium lg:font-normal text-slate-100 lg:text-slate-200 hover:border-sky-400/50 disabled:opacity-40 cursor-pointer whitespace-nowrap"
          >
            <Download className="w-5 h-5 lg:w-3.5 lg:h-3.5 text-sky-400" />
            <span className="hidden lg:inline">Export GeoJSON</span>
          </button>
        </div>
      </header>

      {viewMode !== 'rover_monitor' && (
        <div className="hidden lg:flex shrink-0 items-center justify-center border-b border-slate-800/80 bg-[#101832]/90 px-3 py-2">
          <TelemetrySceneBar
            sceneTitle={sceneTitle}
            selectedImage={selectedImage}
            gsdDisplay={gsdDisplay}
            coordsLabel={activeRegion.coordsLabel}
            viewMode={viewMode}
            onCycleScene={cycleScene}
            onSelectViewMode={handleSelectViewMode}
            variant="desktop"
            showSceneCycle={false}
            showModeTabs
            layers={layers}
            onChangeLayers={handleTopLayerChange}
            detectionCount={filteredDetections.length}
            riskGridCount={activeGrid?.cells.length ?? 0}
            splitCompare={splitCompare}
            onToggleSplitCompare={handleToggleSplitCompare}
            traverseMode={traverseMode}
            onToggleTraverse={handleToggleTraverse}
            crossSectionMode={crossSectionMode}
            onToggleCrossSection={handleToggleCrossSection}
          />
        </div>
      )}

      {/* Mobile Docked Scene and View Controls (< lg) */}
      <div className="lg:hidden shrink-0 border-b border-slate-800/80 bg-[#101832]/95 px-2.5 py-2 flex flex-col gap-1.5 z-30">
        <TelemetrySceneBar
          sceneTitle={sceneTitle}
          selectedImage={selectedImage}
          gsdDisplay={gsdDisplay}
          coordsLabel={activeRegion.coordsLabel}
          viewMode={viewMode}
          onCycleScene={cycleScene}
          onSelectViewMode={handleSelectViewMode}
          variant="mobile"
          showModeTabs
          layers={layers}
          onChangeLayers={handleTopLayerChange}
          detectionCount={filteredDetections.length}
          riskGridCount={activeGrid?.cells.length ?? 0}
          splitCompare={splitCompare}
          onToggleSplitCompare={handleToggleSplitCompare}
          traverseMode={traverseMode}
          onToggleTraverse={handleToggleTraverse}
          crossSectionMode={crossSectionMode}
          onToggleCrossSection={handleToggleCrossSection}
        />
      </div>

      {/* Main Full-Viewport Orbital / Map Stage + Scrollable Mobile HUD */}
      <div className="relative flex-1 flex flex-col lg:min-h-0 w-full">
        <main
          className={`moonsafe-space-stage relative w-full lg:h-full lg:flex-1 lg:min-h-0 ${
            viewMode === 'rover_monitor'
              ? 'min-h-[70dvh] h-auto overflow-hidden'
              : (viewMode === '2d_map' || viewMode === '3d_surface') && !selectedImage
                ? 'h-auto py-3 overflow-visible lg:py-0 lg:h-full'
                : 'h-[48dvh] min-h-[300px] overflow-hidden lg:h-full'
          }`}
        >
          {/* Background Canvas Layer */}
          <div
            className={`${
              (viewMode === '2d_map' || viewMode === '3d_surface') && !selectedImage
                ? 'relative lg:absolute lg:inset-0'
                : 'absolute inset-0'
            } z-0 transition-all duration-200 ${
              viewMode !== 'rover_monitor' && railVisible ? 'lg:pl-[516px]' : ''
            }`}
          >
          {viewMode === '3d_orbit' && (
            <OrbitalMoonCanvas
              pins={orbitalPins}
              activePinId={selectedImageId ?? activeRegionId}
              onSelectPin={handleSelectScene}
            />
          )}

          {viewMode === '3d_surface' && selectedImage && (
            <Suspense
              fallback={
                <div className="w-full h-full flex items-center justify-center text-xs font-mono text-slate-400">
                  Loading 3D lunar surface mesh…
                </div>
              }
            >
              <TerrainContext3D
                imageMetadata={selectedImage}
                previewUrl={previewUrl}
                detections={filteredDetections}
                riskGrid={activeGrid}
              />
            </Suspense>
          )}

          {viewMode === '3d_surface' && !selectedImage && (
            <div className="w-full h-full flex items-center justify-center p-4">
              <div className="ms-panel max-w-md w-full p-5 flex flex-col items-center text-center gap-3 shadow-xl">
                <span className="w-11 h-11 rounded-xl bg-sky-500/15 border border-sky-400/35 flex items-center justify-center">
                  <Mountain className="w-7 h-7 lg:w-5 lg:h-5 text-sky-300" />
                </span>
                <div>
                  <h3 className="text-lg lg:text-sm font-semibold text-white">No Terrain Raster Loaded</h3>
                  <p className="text-sm lg:text-xs text-slate-300 lg:text-slate-400 mt-1">
                    Upload an LRO NAC image or capture from camera to inspect 3D surface relief.
                  </p>
                </div>
                <div className="flex flex-wrap items-center justify-center gap-2.5 lg:gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setRailVisible(true);
                      setHudTab('input');
                      rasterFileInputRef.current?.click();
                    }}
                    className="ms-btn-primary text-sm lg:text-xs font-semibold lg:font-medium px-5 py-3 lg:px-4 lg:py-2 rounded-xl lg:rounded-lg"
                  >
                    Upload Image
                  </button>
                  <button
                    type="button"
                    onClick={() => setViewMode('3d_orbit')}
                    className="ms-btn-secondary text-sm lg:text-xs font-medium px-5 py-3 lg:px-4 lg:py-2 rounded-xl lg:rounded-lg"
                  >
                    3D Orbit Moon
                  </button>
                </div>
              </div>
            </div>
          )}

          {viewMode === '2d_map' && selectedImage && previewUrl && (
            <div className="w-full h-full p-2 select-text">
              <LeafletMapCanvas
                imageMetadata={selectedImage}
                previewUrl={previewUrl}
                detections={filteredDetections}
                riskGrid={activeGrid}
                layers={layers}
                selected={selectedFeature}
                hoveredDetectionId={hoveredDetectionId}
                toolMode="select"
                footprintProbe={footprintProbe}
                traverseWaypointsPx={[]}
                traverseCorridorHalfWidthPx={12}
                landingCandidates={activeAdvice?.candidates ?? []}
                selectedCandidateId={selectedCandidateId}
                imageAdjustments={DEFAULT_ADJUSTMENTS}
                fitSignal={fitSignal}
                splitCompare={splitCompare}
                traverseMode={traverseMode}
                onChangeTraverseMode={handleSetTraverseMode}
                crossSectionMode={crossSectionMode}
                onChangeCrossSectionMode={handleSetCrossSectionMode}
                landingZones={
                  layers.showSafeZones || nominalUnsafe || Boolean(autonomousFailsafe?.active)
                    ? recommendedZones
                    : []
                }
                divertCorridors={activeDivertCorridors}
                selectedLandingZoneId={selectedLandingZoneId}
                focusedLandingZone={focusedLandingZone}
                autonomousFailsafe={autonomousFailsafe}
                onSelect={(f) => {
                  setSelectedFeature(f);
                  if (f) {
                    setRailVisible(true);
                    setHudTab('inspector');
                    setInspectorSubTab('boulders');
                  }
                }}
                onPlaceProbe={() => {}}
                onAddTraverseWaypoint={() => {}}
                onSelectLandingCandidate={handleSelectCandidate}
                onSelectLandingZone={(zone) => setSelectedLandingZoneId(zone?.id ?? null)}
              />
            </div>
          )}

          {viewMode === 'rover_monitor' && (
            <Suspense
              fallback={
                <div className="w-full h-full flex items-center justify-center text-xs font-mono text-slate-400">
                  Loading Rover Guard telemetry…
                </div>
              }
            >
              <RoverMonitorPanel
                initialSessionId={readPairSessionId()}
                forceMobileRole={shouldStartInRoverMode()}
              />
            </Suspense>
          )}

          {viewMode === '2d_map' && !selectedImage && (
            <div className="w-full h-full flex items-center justify-center p-4">
              <div className="ms-panel max-w-md w-full p-6 lg:p-5 flex flex-col items-center text-center gap-4 lg:gap-3 shadow-xl rounded-2xl lg:rounded-xl">
                <span className="w-16 h-16 lg:w-11 lg:h-11 rounded-2xl lg:rounded-xl bg-sky-500/15 border border-sky-400/35 flex items-center justify-center">
                  <MapIcon className="w-8 h-8 lg:w-5 lg:h-5 text-sky-300" />
                </span>
                <div>
                  <h3 className="text-xl lg:text-sm font-semibold text-white">Ready to Screen Lunar Terrain</h3>
                  <p className="text-sm sm:text-base lg:text-xs text-slate-300 lg:text-slate-400 mt-1.5 lg:mt-1 leading-relaxed">
                    Upload a lunar NAC image in the INPUT panel to detect boulders and map safe landing zones.
                  </p>
                </div>
                <div className="flex flex-wrap items-center justify-center gap-3 lg:gap-2">
                  <button
                    type="button"
                    onClick={() => void handleRunCollectiveScan()}
                    className="ms-btn-primary text-base lg:text-xs font-semibold lg:font-medium px-6 py-3.5 lg:px-4 lg:py-2 rounded-xl lg:rounded-lg"
                  >
                    Run Sample Screening
                  </button>
                  <button
                    type="button"
                    onClick={() => rasterFileInputRef.current?.click()}
                    className="ms-btn-secondary text-base lg:text-xs font-semibold lg:font-medium px-6 py-3.5 lg:px-4 lg:py-2 rounded-xl lg:rounded-lg"
                  >
                    Upload Image
                  </button>
                  <button
                    type="button"
                    onClick={() => setCameraOpen(true)}
                    className="ms-btn-secondary text-base lg:text-xs font-medium px-6 py-3.5 lg:px-4 lg:py-2 rounded-xl lg:rounded-lg"
                  >
                    Use Camera
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Toggle Show HUD Button when hidden */}
        {!railVisible && viewMode !== 'rover_monitor' && (
          <button
            type="button"
            onClick={() => setRailVisible(true)}
            className="absolute top-3 left-3 z-20 bg-[#11182e]/95 border border-[#d83933]/60 rounded-lg px-3.5 py-2 lg:px-3 lg:py-1.5 font-mono text-sm lg:text-xs text-white cursor-pointer"
          >
            Open workspace panel
          </button>
        )}
      </main>

        {/* Floating Right Tactical Drawer (in-flow below stage on mobile, floating right rail on lg+) */}
        {railVisible && viewMode !== 'rover_monitor' && (
          <TacticalDrawer
            hudTab={hudTab}
            onChangeHudTab={setHudTab}
            inspectorSubTab={inspectorSubTab}
            onChangeInspectorSubTab={setInspectorSubTab}
            onCollapse={() => setRailVisible(false)}
            onOpen2DMap={() => {
              setViewMode('2d_map');
              setFitSignal((n) => n + 1);
            }}
            onRequestUpload={() => rasterFileInputRef.current?.click()}
            sceneTitle={sceneTitle}
            sceneProduct={sceneProduct}
            gsdDisplay={gsdDisplay}
            selectedProfile={selectedProfile}
            onChangeProfile={setSelectedProfile}
            images={images}
            selectedImage={selectedImage}
            selectedImageId={selectedImageId}
            activeRegionId={activeRegionId}
            activeRegionDescription={activeRegion.description}
            sampleRegions={ORBITAL_SAMPLE_REGIONS}
            onSelectScene={handleSelectScene}
            onRefreshWorkspace={() => void refreshWorkspace()}
            onOpenSearch={() => setSearchOpen(true)}
            onExportGeoJson={handleExportGeoJson}
            jobIsRunning={jobIsRunning}
            activeJob={activeJob}
            scanElapsedSec={scanElapsedSec}
            jobError={jobError}
            results={results}
            onRunCollectiveScan={() => void handleRunCollectiveScan()}
            onCancelScan={handleCancelScan}
            activeGrid={activeGrid}
            activeAdvice={activeAdvice}
            detections={detections}
            filteredDetections={filteredDetections}
            safeTerrainPct={safeTerrainPct}
            classCounts={classCounts}
            recommendedZones={recommendedZones}
            selectedLandingZoneId={selectedLandingZoneId}
            onLocateLandingZone={handleLocateLandingZone}
            autonomousFailsafe={autonomousFailsafe}
            pendingFile={pendingFile}
            pendingManifest={pendingManifest}
            onChangePendingFile={setPendingFile}
            onOpenCamera={() => setCameraOpen(true)}
            onSelectManifestFile={(f) => void handleSelectManifestFile(f)}
            showGsdOverride={showGsdOverride}
            onToggleGsdOverride={() => setShowGsdOverride((v) => !v)}
            gsdInput={gsdInput}
            coverageInput={coverageInput}
            onChangeGsdInput={(val) => {
              setGsdInput(val);
              const num = Number(val);
              if (Number.isFinite(num) && num > 0) {
                persistManifestTemplate({
                  ...storedManifest,
                  gsd_x_m_per_px: num,
                  gsd_y_m_per_px: num,
                  sourceName: `Custom (${num.toFixed(2)} m/px · ${coverageInput})`,
                });
              }
            }}
            onChangeCoverageInput={(cov) => {
              setCoverageInput(cov);
              persistManifestTemplate({
                ...storedManifest,
                coverage: cov,
                sourceName: `Custom (${gsdInput} m/px · ${cov})`,
              });
            }}
            storedManifestSourceName={storedManifest.sourceName}
            onResetManifestTemplate={() => {
              persistManifestTemplate(DEFAULT_STORED_MANIFEST);
              setGsdInput('0.50');
              setCoverageInput('valid');
              setPendingManifest(null);
            }}
            isUploading={isUploading}
            uploadError={uploadError}
            onUploadRaster={() => void handleUploadRaster()}
            onDownloadSampleManifest={() =>
              downloadJson('sample_manifest.json', {
                gsd_x_m_per_px: 0.5,
                gsd_y_m_per_px: 0.5,
                coverage: 'valid',
                coordinate_frame: 'image_px',
              })
            }
            isUpdatingThresholds={isUpdatingThresholds}
            thresholdError={thresholdError}
            thresholdSuccess={thresholdSuccess}
            onApplyThresholds={(p) => void handleApplyThresholds(p)}
            geminiStatus={geminiStatus}
            selectedCandidateId={selectedCandidateId}
            isRunningLandingAi={isRunningLandingAi}
            landingAiError={landingAiError}
            onRunLandingConsensus={(p) => void handleRunLandingConsensus(p)}
            onSelectCandidate={handleSelectCandidate}
            layers={layers}
            onChangeLayers={setLayers}
            traverseMode={traverseMode}
            onToggleTraverse={handleToggleTraverse}
            splitCompare={splitCompare}
            onToggleSplitCompare={handleToggleSplitCompare}
            crossSectionMode={crossSectionMode}
            onToggleCrossSectionMode={handleToggleCrossSection}
            selectedFeature={selectedFeature}
            onSelectFeature={setSelectedFeature}
            onHoverDetection={setHoveredDetectionId}
          />
        )}
      </div>

      {/* Landing Safety Verdict Notification Popup (12s or until dismissed) */}
      {landingVerdict && !verdictDismissed && (
        <div
          role="status"
          aria-live="polite"
          className={`fixed bottom-5 left-1/2 -translate-x-1/2 z-[650] max-w-[calc(100vw-2rem)] rounded-[6px] border px-4 py-2.5 shadow-2xl backdrop-blur-md flex items-center gap-3 bg-[#11182e]/95 ${
            landingVerdict.tone === 'emerald'
              ? 'border-emerald-400/60 text-emerald-100'
              : landingVerdict.tone === 'amber'
                ? 'border-amber-400/60 text-amber-100'
                : landingVerdict.tone === 'red'
                  ? 'border-[#d83933] text-red-100'
                  : 'border-violet-400/60 text-purple-100'
          }`}
        >
          {landingVerdict.tone === 'emerald' ? (
            <CheckCircle2 className="w-5 h-5 text-emerald-300 shrink-0" />
          ) : landingVerdict.tone === 'red' ? (
            <ShieldAlert className="w-5 h-5 text-[#d83933] shrink-0" />
          ) : (
            <AlertTriangle
              className={`w-5 h-5 shrink-0 ${
                landingVerdict.tone === 'amber' ? 'text-amber-300' : 'text-violet-300'
              }`}
            />
          )}
          <div className="min-w-0">
            <div className="font-mono text-xs font-bold tracking-wide">
              {landingVerdict.title}
            </div>
            <div className="font-mono text-[11px] opacity-85 truncate">
              {landingVerdict.subtitle}
            </div>
            {(isLowSafeTerrain || nominalUnsafe || autonomousFailsafe?.active) && (
              <div className="font-mono text-[11px] font-semibold mt-0.5 space-y-0.5">
                {autonomousFailsafe?.active && (
                  <div
                    className={
                      autonomousFailsafe.severity === 'critical'
                        ? 'text-[#ff8b86]'
                        : 'text-amber-300'
                    }
                  >
                    {autonomousFailsafe.throttleAdvisory}
                  </div>
                )}
                {recommendedZones.length > 0 && (
                  <div className="text-[#10b981] truncate">
                    Nearest Safe Pad: {recommendedZones[0].rank} (
                    {recommendedZones[0].safePct.toFixed(1)}% Clear •{' '}
                    {recommendedZones[0].nearestBoulderM !== null
                      ? `${recommendedZones[0].nearestBoulderM.toFixed(2)} m Boulder Clearance`
                      : 'No Boulders Detected'}
                    )
                  </div>
                )}
                {activeDivertCorridors[0] && (
                  <div className="text-[10.5px] text-sky-300 font-medium truncate">
                    Divert: ΔR {activeDivertCorridors[0].deltaRM.toFixed(2)} m · Hdg{' '}
                    {activeDivertCorridors[0].headingDeg.toFixed(1)}° · Est. Δv{' '}
                    {activeDivertCorridors[0].deltaVMps.toFixed(2)} m/s · TRN:{' '}
                    {activeDivertCorridors[0].landmarkLock}
                  </div>
                )}
              </div>
            )}
          </div>
          {(isLowSafeTerrain || nominalUnsafe) && recommendedZones.length > 0 && (
            <button
              type="button"
              onClick={() => handleLocateLandingZone(recommendedZones[0])}
              className="inline-flex items-center gap-1.5 rounded-[4px] bg-[#d83933] hover:bg-[#b92b27] text-white px-2.5 py-1.5 font-mono text-[11px] font-semibold transition cursor-pointer shrink-0"
            >
              <MapPin className="w-3.5 h-3.5" />
              <span>Locate {recommendedZones[0].rank}</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setVerdictDismissed(true)}
            aria-label="Dismiss landing verdict"
            className="p-1 rounded hover:bg-white/10 transition cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Ctrl+K Search Modal */}
      {searchOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-start justify-center pt-20 p-4"
          onClick={() => setSearchOpen(false)}
        >
          <div
            className="bg-[#11182e] rounded-[6px] w-full max-w-md border border-white/20 p-3 flex flex-col gap-2 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-2 border-b border-white/10 pb-2">
              <Search className="w-4 h-4 text-[#d83933]" />
              <input
                autoFocus
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search lunar scenes or product IDs…"
                className="bg-transparent text-xs text-slate-100 outline-none flex-1"
              />
              <button
                type="button"
                onClick={() => setSearchOpen(false)}
                className="text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="max-h-60 overflow-y-auto flex flex-col gap-1">
              {images
                .filter((i) =>
                  `${i.source_image_id} ${i.image_id}`
                    .toLowerCase()
                    .includes(searchQuery.toLowerCase()),
                )
                .map((img) => (
                  <button
                    key={img.image_id}
                    type="button"
                    onClick={() => {
                      handleSelectScene(img.image_id);
                      setSearchOpen(false);
                    }}
                    className="text-left px-2.5 py-2 rounded hover:bg-[#d83933]/15 text-xs flex justify-between cursor-pointer"
                  >
                    <span className="text-slate-100">{img.source_image_id}</span>
                    <span className="font-mono text-[10px] text-slate-400">
                      {img.width_px}×{img.height_px}
                    </span>
                  </button>
                ))}
            </div>
          </div>
        </div>
      )}

      <ApiConfigModal
        isOpen={apiModalOpen}
        onClose={() => setApiModalOpen(false)}
        onConnected={() => void checkBackendConnection()}
      />

      <CameraCaptureModal
        isOpen={cameraOpen}
        onClose={() => setCameraOpen(false)}
        onCapture={(file) => {
          setPendingFile(file);
          setUploadError(null);
        }}
      />

      <PwaInstallPrompt />
    </div>
  );
}

export default App;
