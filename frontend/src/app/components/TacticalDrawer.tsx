import { useRef } from 'react';
import {
  Activity,
  AlertTriangle,
  Camera,
  CheckCircle2,
  ChevronRight,
  Columns2,
  Download,
  FileJson,
  Globe,
  Layers,
  Loader2,
  MapPin,
  Play,
  RefreshCw,
  Search,
  ShieldAlert,
  Sparkles,
  Upload,
  X,
} from 'lucide-react';
import {
  computeBoulderCsfdStats,
  InspectionPanel,
  LandingAdvisorPanel,
  LayerControls,
  ThresholdControlsPanel,
  type AutonomousFailsafeEvaluation,
  type DetectionWithGeo,
  type LandingAdvisoryPayload,
  type MapLayerState,
  type RecommendedLandingZone,
  type SelectedMapFeature,
  type ThresholdRecalcPayload,
} from '../../features/map';
import { hasReliableGsd } from '../../features/map/missionTools';
import type {
  GeminiStatus,
  ImageMetadata,
  JobResultsResponse,
  JobStatusResponse,
  LandingAdvice,
  LandingCandidate,
  RiskClass,
  RiskGrid,
  ThresholdProfile,
} from '../types/contracts';

export type HudTab = 'overview' | 'input' | 'thresholds' | 'inspector';
export type InspectorSubTab = 'landing' | 'layers' | 'boulders';

interface TacticalDrawerProps {
  hudTab: HudTab;
  onChangeHudTab: (tab: HudTab) => void;
  inspectorSubTab: InspectorSubTab;
  onChangeInspectorSubTab: (sub: InspectorSubTab) => void;
  onCollapse: () => void;
  onOpen2DMap: () => void;
  onRequestUpload: () => void;

  sceneTitle: string;
  sceneProduct: string;
  gsdDisplay: string;
  selectedProfile: ThresholdProfile;
  onChangeProfile?: (profile: ThresholdProfile) => void;
  images: ImageMetadata[];
  selectedImage: ImageMetadata | null;
  selectedImageId: string | null;
  activeRegionId: string;
  activeRegionDescription: string;
  sampleRegions: Array<{ id: string; name: string; tag: string }>;
  onSelectScene: (id: string) => void;
  onRefreshWorkspace: () => void;
  onOpenSearch: () => void;
  onExportGeoJson: () => void;

  jobIsRunning: boolean;
  activeJob: JobStatusResponse | null;
  scanElapsedSec: number;
  jobError: string | null;
  results: JobResultsResponse | null;
  onRunCollectiveScan: () => void;
  onCancelScan: () => void;

  activeGrid: RiskGrid | null;
  activeAdvice: LandingAdvice | null;
  detections: DetectionWithGeo[];
  filteredDetections: DetectionWithGeo[];
  safeTerrainPct: number | null;
  classCounts: Record<RiskClass, number> | null;
  recommendedZones: RecommendedLandingZone[];
  selectedLandingZoneId?: string | null;
  onLocateLandingZone: (zone: RecommendedLandingZone) => void;
  autonomousFailsafe?: AutonomousFailsafeEvaluation | null;

  pendingFile: File | null;
  pendingManifest: File | null;
  onChangePendingFile: (file: File | null) => void;
  onOpenCamera?: () => void;
  onSelectManifestFile: (file: File | null) => void;
  showGsdOverride: boolean;
  onToggleGsdOverride: () => void;
  gsdInput: string;
  coverageInput: 'valid' | 'partial' | 'missing';
  onChangeGsdInput: (val: string) => void;
  onChangeCoverageInput: (cov: 'valid' | 'partial' | 'missing') => void;
  storedManifestSourceName: string;
  onResetManifestTemplate: () => void;
  isUploading: boolean;
  uploadError: string | null;
  onUploadRaster: () => void;
  onDownloadSampleManifest: () => void;

  isUpdatingThresholds: boolean;
  thresholdError: string | null;
  thresholdSuccess: boolean;
  onApplyThresholds: (payload: ThresholdRecalcPayload) => void;

  geminiStatus: GeminiStatus | null;
  selectedCandidateId: string | null;
  isRunningLandingAi: boolean;
  landingAiError: string | null;
  onRunLandingConsensus: (payload: LandingAdvisoryPayload) => void;
  onSelectCandidate: (cand: LandingCandidate) => void;

  layers: MapLayerState;
  onChangeLayers: (next: MapLayerState) => void;
  traverseMode: boolean;
  onToggleTraverse: () => void;
  splitCompare: boolean;
  onToggleSplitCompare: () => void;
  crossSectionMode: boolean;
  onToggleCrossSectionMode: () => void;

  selectedFeature: SelectedMapFeature;
  onSelectFeature: (feature: SelectedMapFeature) => void;
  onHoverDetection: (id: string | null) => void;
}

export function TacticalDrawer({
  hudTab,
  onChangeHudTab,
  inspectorSubTab,
  onChangeInspectorSubTab,
  onCollapse,
  onOpen2DMap,
  onRequestUpload,
  sceneTitle,
  sceneProduct,
  gsdDisplay,
  selectedProfile,
  onChangeProfile,
  images,
  selectedImage,
  selectedImageId,
  activeRegionId,
  activeRegionDescription,
  sampleRegions,
  onSelectScene,
  onRefreshWorkspace,
  onOpenSearch,
  onExportGeoJson,
  jobIsRunning,
  activeJob,
  scanElapsedSec,
  jobError,
  results,
  onRunCollectiveScan,
  onCancelScan,
  activeGrid,
  activeAdvice,
  detections,
  filteredDetections,
  safeTerrainPct,
  classCounts,
  recommendedZones,
  selectedLandingZoneId = null,
  onLocateLandingZone,
  autonomousFailsafe = null,
  pendingFile,
  pendingManifest,
  onChangePendingFile,
  onOpenCamera,
  onSelectManifestFile,
  showGsdOverride,
  onToggleGsdOverride,
  gsdInput,
  coverageInput,
  onChangeGsdInput,
  onChangeCoverageInput,
  storedManifestSourceName,
  onResetManifestTemplate,
  isUploading,
  uploadError,
  onUploadRaster,
  onDownloadSampleManifest,
  isUpdatingThresholds,
  thresholdError,
  thresholdSuccess,
  onApplyThresholds,
  geminiStatus,
  selectedCandidateId,
  isRunningLandingAi,
  landingAiError,
  onRunLandingConsensus,
  onSelectCandidate,
  layers,
  onChangeLayers,
  traverseMode,
  onToggleTraverse,
  splitCompare,
  onToggleSplitCompare,
  crossSectionMode,
  onToggleCrossSectionMode,
  selectedFeature,
  onSelectFeature,
  onHoverDetection,
}: TacticalDrawerProps) {
  const manifestInputRef = useRef<HTMLInputElement | null>(null);

  return (
    <aside className="relative mx-2.5 my-2.5 pb-[env(safe-area-inset-bottom)] flex-1 min-h-[58dvh] lg:min-h-0 lg:flex-none lg:m-0 lg:pb-0 lg:absolute lg:top-3 lg:left-3 lg:bottom-4 z-30 lg:w-[500px] bg-[#111e35]/96 backdrop-blur-md border border-slate-700/75 rounded-2xl lg:rounded-xl shadow-2xl flex flex-col overflow-hidden">
      {/* Panel Header */}
      <div className="px-4 py-4 lg:px-3.5 lg:py-2.5 border-b border-slate-800/90 flex items-center justify-between gap-2.5 bg-[#0d1628]/70">
        <div className="flex items-center gap-3.5 lg:gap-2.5 min-w-0">
          <div className="w-11 h-11 lg:w-7 lg:h-7 rounded-full bg-gradient-to-br from-slate-200 via-slate-500 to-slate-800 border border-sky-400/50 shrink-0" />
          <div className="min-w-0">
            <div className="text-lg lg:text-xs font-semibold text-slate-100 truncate">{sceneTitle}</div>
            <div className="flex items-center gap-2 lg:gap-1.5 mt-0.5 font-mono text-xs lg:text-[9px]">
              <span className="px-2 py-0.5 lg:px-1.5 rounded-md lg:rounded bg-slate-800 text-slate-200 lg:text-slate-300">LRO NAC</span>
              <span className="px-2 py-0.5 lg:px-1.5 rounded-md lg:rounded bg-sky-500/15 border border-sky-400/35 text-sky-300 uppercase">
                {selectedProfile}
              </span>
            </div>
          </div>
        </div>
        <button
          type="button"
          onClick={onCollapse}
          className="font-mono text-sm lg:text-[10px] font-semibold lg:font-normal text-slate-200 lg:text-slate-400 hover:text-white inline-flex items-center gap-1.5 lg:gap-1 px-3 py-2 lg:p-0 rounded-xl hover:bg-white/10 lg:hover:bg-transparent cursor-pointer shrink-0"
        >
          <span>HIDE</span>
          <ChevronRight className="w-5 h-5 lg:w-3.5 lg:h-3.5" />
        </button>
      </div>

      {/* Non-dismissible Autonomous Failsafe Telemetry Banner */}
      {autonomousFailsafe && (
        <div
          role="status"
          aria-live="polite"
          className={`px-3.5 py-2 border-b font-mono text-[10px] flex flex-col gap-1 ${
            autonomousFailsafe.severity === 'critical'
              ? 'bg-rose-950/90 border-[#d83933] text-rose-100'
              : autonomousFailsafe.severity === 'divert'
                ? 'bg-amber-950/90 border-amber-400/70 text-amber-100'
                : 'bg-[#101923]/90 border-emerald-500/35 text-emerald-100'
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 font-bold text-white min-w-0 truncate">
              {autonomousFailsafe.severity === 'nominal' ? (
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
              ) : autonomousFailsafe.severity === 'critical' ? (
                <ShieldAlert className="w-3.5 h-3.5 text-[#ff6b66] shrink-0" />
              ) : (
                <AlertTriangle className="w-3.5 h-3.5 text-amber-300 shrink-0" />
              )}
              <span className="truncate">{autonomousFailsafe.stateLabel}</span>
            </span>
            <span className="inline-flex items-center gap-1 rounded-[3px] bg-black/55 border border-white/15 px-1.5 py-0.5 text-[9px] uppercase tracking-[0.1em] text-emerald-300 shrink-0">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
              Auto-Failsafe: ON
            </span>
          </div>
          {autonomousFailsafe.active && (
            <div className="flex flex-col gap-0.5 text-[9.5px] leading-snug">
              <div
                className={
                  autonomousFailsafe.severity === 'critical'
                    ? 'text-rose-200 font-semibold'
                    : 'text-amber-200 font-semibold'
                }
              >
                {autonomousFailsafe.throttleAdvisory}
              </div>
              {autonomousFailsafe.divertStatus &&
                autonomousFailsafe.severity !== 'critical' && (
                  <div className="text-[#10b981] font-semibold">
                    {autonomousFailsafe.divertStatus}
                  </div>
                )}
            </div>
          )}
        </div>
      )}

      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        <nav
          aria-label="Workbench navigation"
          className="shrink-0 border-b border-slate-800/90 bg-[#070b18]/70 lg:flex lg:w-[176px] lg:flex-col lg:overflow-y-auto lg:border-b-0 lg:border-r"
        >
          <section className="border-b border-slate-800/80 p-2">
            <div className="mb-1.5 hidden px-1 font-mono text-[9px] font-semibold uppercase tracking-[0.16em] text-slate-500 lg:block">
              Workspace
            </div>
            <div
              role="group"
              aria-label="Workspace sections"
              className="grid grid-cols-2 gap-1.5 font-mono text-xs lg:grid-cols-1 lg:gap-1.5 lg:text-xs"
            >
              {(
                [
                  { id: 'overview', label: 'Overview', icon: Globe },
                  { id: 'input', label: 'Input scene', icon: Upload },
                  { id: 'thresholds', label: 'Thresholds', icon: Activity },
                  { id: 'inspector', label: 'Inspector', icon: Layers },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  aria-pressed={hudTab === tab.id}
                  onClick={() => onChangeHudTab(tab.id)}
                  className={`inline-flex min-h-10 items-center gap-2 rounded-lg border px-2.5 py-2 text-left transition-colors cursor-pointer lg:min-h-[62px] lg:px-3 lg:flex-col lg:items-start lg:justify-center lg:gap-2 ${
                    hudTab === tab.id
                      ? 'border-sky-400/45 bg-sky-500/12 text-sky-200 font-semibold'
                      : 'border-slate-800/80 bg-[#111e35]/60 text-slate-300 hover:border-slate-600 hover:text-white'
                  }`}
                >
                  <tab.icon className="h-5 w-5 lg:h-[22px] lg:w-[22px] shrink-0 text-sky-400" aria-hidden="true" />
                  <span>{tab.label}</span>
                </button>
              ))}
            </div>
          </section>

        </nav>

      {/* Tab Content */}
      <div className="flex-1 min-h-0 min-w-0 overflow-y-auto overflow-x-hidden p-4 sm:p-5 lg:p-3 flex flex-col gap-4 lg:gap-2.5 text-base lg:text-xs select-text">
        {/* OVERVIEW TAB */}
        {hudTab === 'overview' && (
          <>
            <dl className="grid grid-cols-[112px_minmax(0,1fr)] sm:grid-cols-[120px_minmax(0,1fr)] lg:grid-cols-[96px_minmax(0,1fr)] gap-y-2 lg:gap-y-1.5 text-xs sm:text-sm lg:text-[11px] font-mono tabular-nums">
              <dt className="text-slate-500">SCENE ID</dt>
              <dd className="text-right text-slate-200 truncate">{sceneProduct}</dd>
              <dt className="text-slate-500">PRODUCT</dt>
              <dd className="text-right text-slate-200 truncate">{sceneTitle}</dd>
              <dt className="text-slate-500">DIMENSIONS</dt>
              <dd className="text-right text-slate-200">
                {selectedImage
                  ? `${selectedImage.width_px} × ${selectedImage.height_px} px`
                  : '800 × 600 px'}
              </dd>
              <dt className="text-slate-500">RESOLUTION</dt>
              <dd className="text-right text-slate-200">{gsdDisplay} m/px</dd>
              <dt className="text-slate-500">COVERAGE</dt>
              <dd className="text-right text-emerald-400 uppercase">
                {selectedImage?.coverage ?? 'VALID'}
              </dd>
              <dt className="text-slate-500">COORD FRAME</dt>
              <dd className="text-right text-slate-200">
                {selectedImage?.coordinate_frame ?? 'image_px'}
              </dd>
              <dt className="text-slate-500">BOULDERS</dt>
              <dd className="text-right text-white font-semibold">
                {results ? filteredDetections.length : 0}
              </dd>
              <dt className="text-slate-500">SAFE TERRAIN</dt>
              <dd
                className={`text-right font-semibold ${
                  safeTerrainPct !== null && safeTerrainPct < 50
                    ? 'text-[#ff8b86]'
                    : 'text-emerald-400'
                }`}
              >
                {safeTerrainPct !== null ? `${safeTerrainPct.toFixed(1)}%` : '--%'}
              </dd>
              {activeAdvice && (
                <>
                  <dt className="text-slate-500">GEMINI + ML</dt>
                  <dd className="text-right text-emerald-300 font-semibold">
                    {activeAdvice.joint_winner_id ?? 'N/A'} (
                    {activeAdvice.consensus_status.replace('_', ' ')})
                  </dd>
                </>
              )}
            </dl>

            <p className="text-[11px] text-slate-400 leading-relaxed border-t border-white/10 pt-2.5">
              {activeRegionDescription}
            </p>

            <button
              type="button"
              onClick={onExportGeoJson}
              disabled={!results && !selectedImage}
              className="ms-btn-secondary min-h-10 w-full justify-center px-3 py-2 text-[11px] disabled:cursor-not-allowed disabled:opacity-45"
            >
              <Download className="h-3.5 w-3.5 text-sky-400" />
              <span>Export scene results (GeoJSON)</span>
            </button>

            {/* Boulder Size-Frequency Distribution (CSFD) Summary */}
            {results && filteredDetections.length > 0 && (() => {
              const csfd = computeBoulderCsfdStats(filteredDetections, selectedImage);
              const maxBin = Math.max(
                1,
                csfd.bins.lt05,
                csfd.bins.b05_10,
                csfd.bins.b10_20,
                csfd.bins.gt20,
              );
              const binItems = [
                { label: '<0.5m', count: csfd.bins.lt05, color: 'bg-emerald-400' },
                { label: '0.5–1m', count: csfd.bins.b05_10, color: 'bg-amber-400' },
                { label: '1–2m', count: csfd.bins.b10_20, color: 'bg-orange-500' },
                { label: '>2.0m', count: csfd.bins.gt20, color: 'bg-[#d83933]' },
              ];
              return (
                <div className="rounded-[4px] bg-black/50 border border-white/15 p-2.5 flex flex-col gap-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-slate-300">
                      Boulder Size-Frequency (CSFD)
                    </span>
                    <span className="font-mono text-[9.5px] text-slate-400 tabular-nums">
                      n={csfd.totalCount}
                    </span>
                  </div>

                  <div className="grid grid-cols-4 gap-1.5 items-end">
                    {binItems.map((b) => (
                      <div key={b.label} className="flex flex-col items-center gap-1">
                        <span className="font-mono text-[10px] font-semibold text-white tabular-nums">
                          {b.count}
                        </span>
                        <div className="w-full h-7 rounded-[2px] bg-white/5 flex items-end overflow-hidden p-0.5">
                          <div
                            className={`w-full rounded-[1px] ${b.color}`}
                            style={{
                              height: `${b.count === 0 ? 6 : Math.max(18, Math.round((b.count / maxBin) * 100))}%`,
                              opacity: b.count === 0 ? 0.25 : 0.95,
                            }}
                          />
                        </div>
                        <span className="font-mono text-[9px] text-slate-400">{b.label}</span>
                      </div>
                    ))}
                  </div>

                  <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-white/10 font-mono text-[10px] tabular-nums">
                    <span className="text-slate-400">
                      Spacing:{' '}
                      <strong className="text-slate-200">
                        {csfd.meanSpacingM !== null ? `${csfd.meanSpacingM.toFixed(1)} m` : '—'}
                      </strong>
                    </span>
                    <span className="text-slate-400">
                      Cluster:{' '}
                      <strong
                        className={
                          csfd.clusteringLabel === 'CLUSTERED'
                            ? 'text-[#ff8b86]'
                            : 'text-sky-300'
                        }
                      >
                        {csfd.clusteringIndex !== null
                          ? `${csfd.clusteringIndex.toFixed(2)} (${csfd.clusteringLabel})`
                          : 'N/A'}
                      </strong>
                    </span>
                  </div>
                </div>
              );
            })()}

            {/* Autonomous Safe-Landing Zone Recommender Quick-Jump Cards */}
            {safeTerrainPct !== null && safeTerrainPct < 50 && recommendedZones.length > 0 && (
              <div className="flex flex-col gap-1.5 pt-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-[10px] text-[#10b981] uppercase tracking-[0.12em]">
                    Divert Safe Zones (3×3)
                  </span>
                  <span className="font-mono text-[9.5px] text-slate-400">
                    Click to locate
                  </span>
                </div>
                <div className="flex flex-col gap-1.5">
                  {recommendedZones.map((zone) => {
                    const isSelected = selectedLandingZoneId === zone.id;
                    return (
                      <button
                        key={zone.id}
                        type="button"
                        onClick={() => onLocateLandingZone(zone)}
                        className={`flex items-center justify-between gap-2 px-2.5 py-2 rounded-[4px] border text-left text-[11px] transition cursor-pointer ${
                          isSelected
                            ? 'bg-[#10b981]/15 border-[#10b981] text-white'
                            : 'bg-black/50 border-white/15 hover:border-[#10b981]/75 text-slate-200'
                        }`}
                      >
                        <span className="flex items-center gap-2 min-w-0">
                          <MapPin className="w-3.5 h-3.5 text-[#10b981] shrink-0" />
                          <span className="font-mono font-bold text-white">{zone.rank}</span>
                          <span className="text-[#10b981] font-mono font-semibold">
                            {zone.safePct.toFixed(0)}% clear
                          </span>
                        </span>
                        <span className="font-mono text-[10px] text-slate-300 shrink-0">
                          {zone.nearestBoulderM !== null
                            ? `${zone.nearestBoulderM.toFixed(1)} m clearance`
                            : 'No boulders'}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Lunar Sample / Loaded Regions List */}
            <div className="flex flex-col gap-1.5">
              <div className="font-mono text-[10px] tracking-wider text-slate-500 uppercase">
                {images.length > 0 ? 'Loaded Scenes' : 'Lunar Sample Regions'}
              </div>
              {(images.length > 0 ? images.slice(0, 4) : sampleRegions).map((item) => {
                const isImg = 'image_id' in item;
                const id = isImg ? item.image_id : item.id;
                const label = isImg ? item.source_image_id : item.name;
                const tag = isImg ? `${item.width_px}×${item.height_px}` : item.tag;
                const active = isImg ? selectedImageId === id : activeRegionId === id;
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => onSelectScene(id)}
                    className={`px-2.5 py-2 rounded-[4px] border flex items-center justify-between text-left transition-colors cursor-pointer ${
                      active
                        ? 'bg-[#d83933]/15 border-[#d83933]/70 text-white'
                        : 'bg-black/45 border-white/10 text-slate-300 hover:border-white/30'
                    }`}
                  >
                    <span className="inline-flex items-center gap-1.5 text-[11px] min-w-0 truncate">
                      <Sparkles className="w-6 h-6 lg:w-3 lg:h-3 text-[#d83933] shrink-0" />
                      <span className="truncate">{label}</span>
                    </span>
                    <span className="font-mono text-[9.5px] text-slate-400 shrink-0">{tag}</span>
                  </button>
                );
              })}
            </div>

            {/* Live Job / Collective Status */}
            {(results?.status_message || activeJob?.status_message) && (
              <div
                className={`rounded-[4px] border px-2.5 py-1.5 font-mono text-[10px] font-semibold flex items-center justify-between gap-2 ${
                  (results?.status_message ?? activeJob?.status_message ?? '').includes('Client CV')
                    ? 'border-sky-400/45 bg-sky-500/12 text-sky-200'
                    : 'border-emerald-400/45 bg-emerald-500/12 text-emerald-200'
                }`}
              >
                <span>{results?.status_message ?? activeJob?.status_message}</span>
                <span className="text-[9px] opacity-80">
                  {detections.length} boulders
                </span>
              </div>
            )}

            {jobError && (
              <div className="rounded border border-[#d83933]/50 bg-[#2a1211] px-2.5 py-2 text-[11px] text-[#ffb4b0]">
                {jobError}
              </div>
            )}

            {activeAdvice && (
              <div className="ms-well p-2.5 border-white/20 flex flex-col gap-1.5 text-[11px]">
                <div className="flex justify-between font-mono text-[10px] text-emerald-300">
                  <span>COLLECTIVE PICK: {activeAdvice.joint_winner_id}</span>
                  <span>{activeAdvice.gemini_model}</span>
                </div>
                <div className="text-slate-300 leading-snug">
                  {activeAdvice.scene_terrain_summary}
                </div>
              </div>
            )}

            {!activeAdvice &&
              results?.landing_advice_error &&
              !/not\s*found|404|gemini_api_key/i.test(results.landing_advice_error.message) && (
              <div className="rounded border border-amber-500/35 bg-amber-950/30 px-2.5 py-2 text-[11px] text-amber-200 break-words [overflow-wrap:anywhere]">
                ML scan completed ({detections.length} boulders). Gemini note:{' '}
                {results.landing_advice_error.message}
              </div>
            )}

            {jobIsRunning && scanElapsedSec >= 15 && (
              <div className="px-2.5 py-2 rounded-[4px] border border-[#d83933]/40 bg-[#d83933]/10 text-[11px] text-slate-200 leading-snug">
                {activeJob?.status === 'queued'
                  ? `Waiting in queue (${scanElapsedSec}s — Render may be waking from sleep or finishing an earlier CPU scan).`
                  : `Running ${activeJob?.stage ?? 'scan'} (${scanElapsedSec}s) on backend CPU…`}
              </div>
            )}

            {/* Primary Action Row */}
            <div className="pt-1">
              {jobIsRunning ? (
                <div className="flex items-center gap-1.5">
                  <div className="ms-btn-primary text-xs py-2 flex-1 opacity-90 cursor-wait">
                    <Loader2 className="w-4 h-4 lg:w-3.5 lg:h-3.5 animate-spin shrink-0" />
                    <span>
                      {activeJob?.stage ?? 'queued'}
                      {scanElapsedSec > 0 ? ` · ${scanElapsedSec}s` : ''}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={onCancelScan}
                    title="Cancel scan"
                    className="ms-btn-secondary px-2.5 py-2 text-xs text-[#ff938e] border-[#d83933]/50 hover:bg-[#d83933]/20"
                  >
                    <X className="w-4 h-4 lg:w-3.5 lg:h-3.5" />
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={onRunCollectiveScan}
                  className="ms-btn-primary w-full text-xs py-2"
                >
                  <Play className="w-6 h-6 lg:w-3.5 lg:h-3.5 shrink-0" />
                  <span>RUN SCREEN</span>
                </button>
              )}
            </div>
          </>
        )}

        {/* INPUT TAB */}
        {hudTab === 'input' && (
          <div className="flex-1 lg:flex-none flex flex-col justify-between gap-4 lg:gap-2.5">
            <div className="flex items-center justify-between gap-2 font-mono text-base lg:text-[10px] text-slate-200 lg:text-slate-400">
              <span className="font-semibold tracking-wide">ORBITER RASTER UPLOAD</span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={onOpenSearch}
                  className="inline-flex min-h-9 lg:min-h-8 items-center gap-1.5 lg:gap-1 rounded-lg lg:rounded-md border border-slate-700/70 bg-[#172843] px-3 lg:px-2 text-sm lg:text-[10px] text-slate-200 lg:text-slate-300 transition-colors hover:border-sky-400/50 hover:text-white"
                >
                  <Search className="h-4 w-4 lg:h-3.5 lg:w-3.5 text-sky-400" />
                  <span>Find</span>
                </button>
                <button
                  type="button"
                  onClick={onRefreshWorkspace}
                  className="inline-flex min-h-9 lg:min-h-8 items-center gap-1.5 lg:gap-1 rounded-lg lg:rounded-md border border-slate-700/70 bg-[#172843] px-3 lg:px-2 text-sm lg:text-[10px] text-slate-200 lg:text-slate-300 transition-colors hover:border-sky-400/50 hover:text-white"
                >
                  <RefreshCw className="h-4 w-4 lg:h-3.5 lg:w-3.5" />
                  <span>Sync</span>
                </button>
              </div>
            </div>

            <input
              ref={manifestInputRef}
              type="file"
              accept=".json"
              className="hidden"
              onChange={(e) => onSelectManifestFile(e.target.files?.[0] ?? null)}
            />

            <button
              type="button"
              onClick={onRequestUpload}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                const dropped = e.dataTransfer.files?.[0];
                if (dropped) onChangePendingFile(dropped);
              }}
              className="w-full rounded-2xl lg:rounded-xl border border-dashed border-slate-600/80 hover:border-sky-400/80 bg-[#0d1628]/70 py-4 px-5 lg:p-4 flex items-center lg:flex-col justify-center gap-3.5 lg:gap-1.5 text-left lg:text-center transition-colors cursor-pointer"
            >
              <Upload className="w-7 h-7 lg:w-5 lg:h-5 text-sky-400 shrink-0" />
              <div className="min-w-0">
                <div className="text-lg lg:text-xs font-semibold lg:font-medium text-slate-100 truncate">
                  {pendingFile ? pendingFile.name : 'Drop LRO NAC PNG / JPEG / TIFF'}
                </div>
                <div className="text-sm lg:text-[10.5px] text-slate-300 lg:text-slate-400">
                  {pendingFile
                    ? `${(pendingFile.size / 1024).toFixed(0)} KB ready to upload`
                    : 'Click to browse orbiter raster'}
                </div>
              </div>
            </button>

            {onOpenCamera && (
              <button
                type="button"
                onClick={onOpenCamera}
                className="w-full ms-btn-secondary text-xl lg:text-xs font-semibold lg:font-medium py-5 lg:py-2 justify-center rounded-2xl lg:rounded-lg"
              >
                <Camera className="w-7 h-7 lg:w-3.5 lg:h-3.5 text-sky-400" />
                <span>Capture from Camera</span>
              </button>
            )}

            <div className="grid grid-cols-3 gap-2.5 lg:flex lg:items-center lg:justify-between text-base lg:text-[10.5px] font-mono text-slate-100 lg:text-slate-300">
              <button
                type="button"
                onClick={() => manifestInputRef.current?.click()}
                className="inline-flex items-center justify-center lg:justify-start gap-2 lg:gap-1 py-4 px-2.5 rounded-2xl bg-[#0d1628]/80 border border-slate-700/70 lg:border-0 lg:bg-transparent lg:p-0 hover:text-white cursor-pointer truncate"
              >
                <FileJson className="w-6 h-6 lg:w-3.5 lg:h-3.5 text-sky-400 shrink-0" />
                <span className="truncate">{pendingManifest ? pendingManifest.name : 'Attach JSON'}</span>
              </button>
              <button
                type="button"
                onClick={onDownloadSampleManifest}
                className="inline-flex items-center justify-center lg:justify-start gap-2 lg:gap-1 py-4 px-2.5 rounded-2xl bg-[#0d1628]/80 border border-slate-700/70 lg:border-0 lg:bg-transparent lg:p-0 hover:text-white cursor-pointer truncate"
              >
                <Download className="w-6 h-6 lg:w-3.5 lg:h-3.5 shrink-0" />
                <span className="truncate">Sample JSON</span>
              </button>
              <button
                type="button"
                onClick={onToggleGsdOverride}
                className="inline-flex items-center justify-center lg:justify-start py-4 px-2.5 rounded-2xl bg-[#0d1628]/80 border border-slate-700/70 lg:border-0 lg:bg-transparent lg:p-0 hover:text-white cursor-pointer font-semibold lg:font-normal"
              >
                + GSD
              </button>
            </div>

            {showGsdOverride && (
              <div className="ms-well p-3 lg:p-2.5 grid grid-cols-2 gap-2.5 lg:gap-2 text-xs sm:text-sm lg:text-[11px]">
                <label className="flex flex-col gap-1 text-slate-300 lg:text-slate-400">
                  <span>GSD (m/px)</span>
                  <input
                    type="number"
                    step="0.05"
                    value={gsdInput}
                    onChange={(e) => onChangeGsdInput(e.target.value)}
                    className="ms-input py-2 lg:py-1 px-2.5 lg:px-2 text-sm lg:text-xs font-mono"
                  />
                </label>
                <label className="flex flex-col gap-1 text-slate-300 lg:text-slate-400">
                  <span>Coverage</span>
                  <select
                    value={coverageInput}
                    onChange={(e) =>
                      onChangeCoverageInput(e.target.value as 'valid' | 'partial' | 'missing')
                    }
                    className="ms-input py-2 lg:py-1 px-2.5 lg:px-2 text-sm lg:text-xs font-mono"
                  >
                    <option value="valid">valid</option>
                    <option value="partial">partial</option>
                    <option value="missing">missing</option>
                  </select>
                </label>
              </div>
            )}

            <div className="rounded-xl lg:rounded border border-emerald-500/30 bg-emerald-950/20 px-3 py-2.5 lg:px-2.5 lg:py-1.5 text-xs sm:text-sm lg:text-[10.5px] font-mono text-emerald-300 flex items-center justify-between gap-2">
              <span className="truncate">
                Auto-manifest: {storedManifestSourceName} ({gsdInput} m/px · {coverageInput})
              </span>
              <button
                type="button"
                onClick={onResetManifestTemplate}
                className="text-slate-300 lg:text-slate-400 hover:text-white shrink-0 cursor-pointer"
              >
                Reset
              </button>
            </div>

            {uploadError && (
              <div className="rounded-xl lg:rounded border border-[#d83933]/50 bg-[#2a1211] px-3 py-2 lg:px-2.5 lg:py-1.5 text-sm lg:text-[11px] text-[#ffb4b0]">
                {uploadError}
              </div>
            )}

            <label className="flex flex-col gap-1.5 lg:gap-1 font-mono text-xs sm:text-sm lg:text-[10px] text-slate-300 lg:text-slate-400">
              <span>LOADED SCENES ({images.length})</span>
              <select
                value={selectedImageId ?? ''}
                onChange={(e) => onSelectScene(e.target.value)}
                className="ms-input py-3 px-3 lg:py-1.5 lg:px-2 text-base lg:text-xs font-mono"
              >
                {images.length === 0 && <option value="">No scenes uploaded yet</option>}
                {images.map((img) => (
                  <option key={img.image_id} value={img.image_id}>
                    {img.source_image_id} ({img.width_px}×{img.height_px} px)
                  </option>
                ))}
              </select>
            </label>

            {jobError && (
              <div className="p-2.5 lg:p-2 rounded-lg bg-[#4c1c20]/90 border border-[#d83933]/60 text-xs lg:text-[11px] leading-snug text-[#ffb4af]">
                {jobError}
              </div>
            )}

            <div className="grid grid-cols-2 gap-3 lg:gap-2 pt-1">
              <button
                type="button"
                onClick={onUploadRaster}
                disabled={!pendingFile || isUploading}
                className="ms-btn-secondary text-base lg:text-xs font-semibold lg:font-medium py-4 lg:py-2 rounded-xl lg:rounded-lg"
              >
                <Upload className="w-5 h-5 lg:w-3.5 lg:h-3.5" />
                <span>{isUploading ? 'Uploading…' : 'Upload Raster'}</span>
              </button>
              {jobIsRunning ? (
                <div className="flex items-center gap-2 lg:gap-1.5">
                  <div className="ms-btn-primary text-base lg:text-xs font-semibold lg:font-medium py-4 lg:py-2 rounded-xl lg:rounded-lg flex-1 opacity-90 cursor-wait">
                    <Loader2 className="w-5 h-5 lg:w-3.5 lg:h-3.5 animate-spin" />
                    <span>
                      {activeJob?.stage ?? 'queued'}
                      {scanElapsedSec > 0 ? ` · ${scanElapsedSec}s` : ''}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={onCancelScan}
                    title="Cancel scan"
                    className="ms-btn-secondary px-3.5 py-4 lg:px-2.5 lg:py-2 text-base lg:text-xs rounded-xl lg:rounded-lg text-[#ff938e] border-[#d83933]/50 hover:bg-[#d83933]/20"
                  >
                    <X className="w-5 h-5 lg:w-3.5 lg:h-3.5" />
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={onRunCollectiveScan}
                  disabled={jobIsRunning}
                  className="ms-btn-primary text-base lg:text-xs font-semibold lg:font-medium py-4 lg:py-2 rounded-xl lg:rounded-lg"
                >
                  <Play className="w-5 h-5 lg:w-3.5 lg:h-3.5" />
                  <span>Run Screening</span>
                </button>
              )}
            </div>
          </div>
        )}

        {/* THRESHOLDS TAB */}
        {hudTab === 'thresholds' && (
          <ThresholdControlsPanel
            disabled={!results}
            isUpdating={isUpdatingThresholds}
            activeProfile={activeGrid?.threshold_profile ?? selectedProfile}
            onProfileChange={onChangeProfile}
            currentThresholds={results?.thresholds}
            updateError={thresholdError}
            updateSuccess={thresholdSuccess}
            confidenceCutoff={layers.minDetectionConfidence}
            onConfidenceCutoffChange={(nextConf) =>
              onChangeLayers({ ...layers, minDetectionConfidence: nextConf })
            }
            onApply={onApplyThresholds}
          />
        )}

        {/* INSPECTOR TAB */}
        {hudTab === 'inspector' && (
          <div className="flex flex-col gap-3">
            <div
              role="group"
              aria-label="Inspector sections"
              className="grid grid-cols-3 gap-1 rounded-lg border border-slate-700/70 bg-[#070b18]/80 p-1 font-mono text-[9px]"
            >
              {(
                [
                  { id: 'landing', label: 'Landing AI', icon: Sparkles },
                  { id: 'layers', label: 'Layers', icon: Layers },
                  { id: 'boulders', label: `Boulders · ${filteredDetections.length}`, icon: MapPin },
                ] as const
              ).map((sub) => (
                <button
                  key={sub.id}
                  type="button"
                  aria-pressed={inspectorSubTab === sub.id}
                  onClick={() => onChangeInspectorSubTab(sub.id)}
                  className={`inline-flex min-h-9 items-center justify-center gap-1 rounded-md px-1.5 py-1.5 transition-colors cursor-pointer ${
                    inspectorSubTab === sub.id
                      ? 'bg-sky-500/20 text-sky-200 ring-1 ring-inset ring-sky-400/45 font-semibold'
                      : 'text-slate-400 hover:bg-white/5 hover:text-slate-200'
                  }`}
                >
                  <sub.icon className="h-3 w-3 shrink-0" aria-hidden="true" />
                  <span className="truncate">{sub.label}</span>
                </button>
              ))}
            </div>

            {inspectorSubTab === 'landing' && (
              <LandingAdvisorPanel
                disabled={!results}
                gsdKnown={selectedImage ? hasReliableGsd(selectedImage) : false}
                defaultPadDiameter={selectedImage && hasReliableGsd(selectedImage) ? 25 : 96}
                geminiStatus={geminiStatus}
                advice={activeAdvice}
                selectedCandidateId={selectedCandidateId}
                isLoading={isRunningLandingAi}
                error={activeAdvice ? null : landingAiError}
                onRunConsensus={onRunLandingConsensus}
                onSelectCandidate={onSelectCandidate}
              />
            )}

            {inspectorSubTab === 'layers' && (
              <div className="flex flex-col gap-3">
                <LayerControls
                  layers={layers}
                  detectionCount={detections.length}
                  cellCount={activeGrid?.cells.length ?? 0}
                  landingCandidateCount={activeAdvice?.candidates.length ?? 0}
                  safeZoneCount={recommendedZones.length}
                  autoSafeZonesActive={safeTerrainPct !== null && safeTerrainPct < 50}
                  classCounts={classCounts}
                  traverseActive={traverseMode}
                  onToggleTraverse={onToggleTraverse}
                  onChange={onChangeLayers}
                />
                <section className="ms-well flex flex-col gap-2.5 p-2.5">
                  <div>
                    <h3 className="font-semibold text-slate-100">Map tools</h3>
                    <p className="mt-0.5 text-[10px] text-slate-400">
                      Compare the image or inspect the elevation profile.
                    </p>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={onToggleSplitCompare}
                      aria-pressed={splitCompare}
                      className={`inline-flex min-h-10 items-center justify-center gap-2 rounded-lg border px-2 py-2 text-[11px] transition-colors cursor-pointer ${
                        splitCompare
                          ? 'border-sky-400/50 bg-sky-500/15 text-sky-200'
                          : 'border-slate-700/80 bg-[#172843] text-slate-300 hover:border-sky-400/50 hover:text-white'
                      }`}
                    >
                      <Columns2 className="h-3.5 w-3.5" />
                      <span>Split compare</span>
                    </button>
                    <button
                      type="button"
                      onClick={onToggleCrossSectionMode}
                      aria-pressed={crossSectionMode}
                      className={`inline-flex min-h-10 items-center justify-center gap-2 rounded-lg border px-2 py-2 text-[11px] transition-colors cursor-pointer ${
                        crossSectionMode
                          ? 'border-[#d83933]/70 bg-[#d83933]/20 text-[#ffb4b0]'
                          : 'border-slate-700/80 bg-[#172843] text-slate-300 hover:border-sky-400/50 hover:text-white'
                      }`}
                    >
                      <Activity className="h-3.5 w-3.5" />
                      <span>Elevation profile</span>
                    </button>
                  </div>
                </section>
              </div>
            )}

            {inspectorSubTab === 'boulders' && (
              <>
                <InspectionPanel
                  selected={selectedFeature}
                  onClear={() => onSelectFeature(null)}
                  activeProfile={selectedProfile}
                  riskGrid={activeGrid}
                  imageMetadata={selectedImage}
                />
                <div className="flex flex-col gap-1.5 max-h-72 overflow-y-auto">
                  {filteredDetections.slice(0, 120).map((det) => (
                    <button
                      key={det.detection_id}
                      type="button"
                      onMouseEnter={() => onHoverDetection(det.detection_id)}
                      onMouseLeave={() => onHoverDetection(null)}
                      onClick={() => {
                        onSelectFeature({ kind: 'detection', detection: det });
                        onOpen2DMap();
                      }}
                      className="text-left px-2.5 py-2 rounded-[4px] border border-white/10 bg-black/45 hover:border-[#d83933]/70 text-[11px] font-mono cursor-pointer flex justify-between"
                    >
                      <span className="text-sky-300 truncate">{det.detection_id}</span>
                      <span className="text-slate-200">{(det.confidence * 100).toFixed(0)}%</span>
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        )}
      </div>
      </div>
    </aside>
  );
}
