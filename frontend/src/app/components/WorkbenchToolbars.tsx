import {
  Activity,
  Columns2,
  ChevronLeft,
  ChevronRight,
  Eye,
  Grid3X3,
  Route,
  Crosshair,
} from 'lucide-react';
import type { ImageMetadata } from '../types/contracts';
import type { MapLayerState } from '../../features/map/types';

export type WorkbenchViewMode = 'solar_system' | '3d_orbit' | '3d_surface' | '2d_map' | 'rover_monitor';

const VIEW_MODE_TABS: ReadonlyArray<{ id: WorkbenchViewMode; label: string }> = [
  { id: 'solar_system', label: 'SOLAR SYSTEM' },
  { id: '2d_map', label: '2D HAZARD MAP' },
  { id: '3d_surface', label: '3D SURFACE' },
  { id: '3d_orbit', label: '3D ORBIT' },
  { id: 'rover_monitor', label: 'ROVER GUARD' },
];

interface TelemetrySceneBarProps {
  sceneTitle: string;
  selectedImage: ImageMetadata | null;
  gsdDisplay: string;
  coordsLabel: string;
  viewMode: WorkbenchViewMode;
  onCycleScene: (delta: number) => void;
  onSelectViewMode: (mode: WorkbenchViewMode) => void;
  variant: 'desktop' | 'mobile';
  showSceneCycle?: boolean;
  showModeTabs?: boolean;
  layers: MapLayerState;
  onChangeLayers: (next: MapLayerState) => void;
  detectionCount: number;
  riskGridCount: number;
  splitCompare: boolean;
  onToggleSplitCompare: () => void;
  traverseMode: boolean;
  onToggleTraverse: () => void;
  crossSectionMode: boolean;
  onToggleCrossSection: () => void;
}

/**
 * Displays active scene telemetry, previous/next scene cycling, and the 3D/2D view-mode switcher.
 */
export function TelemetrySceneBar({
  sceneTitle,
  selectedImage,
  gsdDisplay,
  coordsLabel,
  viewMode,
  onCycleScene,
  onSelectViewMode,
  variant,
  showSceneCycle = true,
  showModeTabs = true,
  layers,
  onChangeLayers,
  detectionCount,
  riskGridCount,
  splitCompare,
  onToggleSplitCompare,
  traverseMode,
  onToggleTraverse,
  crossSectionMode,
  onToggleCrossSection,
}: TelemetrySceneBarProps) {
  const isMobile = variant === 'mobile';
  const subtitle = selectedImage
    ? `${selectedImage.width_px}×${selectedImage.height_px} px · ${gsdDisplay} m/px NAC`
    : coordsLabel;

  return (
    <div
      className={
        isMobile
          ? 'bg-[#101a32]/92 backdrop-blur-md rounded-2xl px-4 py-3.5 border border-slate-700/70 flex flex-col gap-3 w-full shadow-lg'
          : 'bg-[#101a32]/92 backdrop-blur-md rounded-xl px-3 py-2 border border-slate-700/70 flex flex-col gap-2 shadow-lg w-full max-w-[calc(100vw-1rem)]'
      }
    >
      <div className={`grid min-w-0 items-center ${isMobile ? 'grid-cols-1 gap-3' : 'grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] gap-2'}`}>
        <div
          className={`flex items-center min-w-0 ${
            isMobile ? 'gap-3' : 'col-start-1 gap-2 pr-2 border-r border-slate-700/70'
          }`}
        >
          <span className="w-12 h-12 lg:w-6 lg:h-6 rounded-xl lg:rounded-lg border border-sky-400/40 bg-sky-500/15 flex items-center justify-center shrink-0">
            <Crosshair className="w-6 h-6 lg:w-3.5 lg:h-3.5 text-sky-400" />
          </span>
          <div className="leading-tight min-w-0 flex-1">
            <div className="flex items-center gap-2 lg:gap-1.5 text-base sm:text-lg lg:text-xs font-semibold text-slate-100 min-w-0">
              <span
                className={`truncate ${isMobile ? 'flex-1 min-w-0' : 'max-w-[160px]'}`}
              >
                {sceneTitle}
              </span>
              <span className="font-mono text-xs lg:text-[9px] px-2 lg:px-1.5 py-0.5 rounded-md lg:rounded bg-slate-800 text-slate-200 lg:text-slate-300 shrink-0">
                LRO NAC
              </span>
              <span className="font-mono text-xs lg:text-[9px] px-2 lg:px-1.5 py-0.5 rounded-md lg:rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 shrink-0">
                LOCKED
              </span>
            </div>
            <div className="font-mono text-xs sm:text-sm lg:text-[10px] text-slate-400 tabular-nums truncate mt-0.5 lg:mt-0">
              {subtitle}
            </div>
          </div>
        </div>

        {showSceneCycle && <div className="flex items-center gap-2 lg:gap-1 shrink-0">
          <button
            type="button"
            onClick={() => onCycleScene(-1)}
            className="p-3 lg:p-1 rounded-xl lg:rounded-lg border border-slate-700/80 hover:border-sky-400/60 text-slate-200 lg:text-slate-300 cursor-pointer"
            title="Previous scene ([)"
            aria-label="Previous scene"
          >
            <ChevronLeft className="w-6 h-6 lg:w-3.5 lg:h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => onCycleScene(1)}
            className="p-3 lg:p-1 rounded-xl lg:rounded-lg border border-slate-700/80 hover:border-sky-400/60 text-slate-200 lg:text-slate-300 cursor-pointer"
            title="Next scene (])"
            aria-label="Next scene"
          >
            <ChevronRight className="w-6 h-6 lg:w-3.5 lg:h-3.5" />
          </button>
        </div>}
      
      {showModeTabs && <div
        className={`rounded-xl lg:rounded-lg bg-[#090e20]/85 lg:bg-[#090e20]/80 border border-slate-800 p-1.5 lg:p-0.5 text-sm sm:text-base lg:font-mono lg:text-[10.5px] font-medium ${
          isMobile ? 'inline-flex max-w-full justify-self-center gap-0.5 overflow-x-auto' : 'col-start-2 inline-flex shrink-0 justify-self-center'
        }`}
      >
        {VIEW_MODE_TABS.map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => onSelectViewMode(tab.id)}
            className={`px-2.5 py-3 lg:px-2.5 lg:py-1 rounded-lg lg:rounded-md transition-colors cursor-pointer text-center truncate ${
              viewMode === tab.id
                ? 'bg-sky-500/20 text-sky-200 border border-sky-400/50 font-semibold'
                : 'text-slate-300 lg:text-slate-400 hover:text-white lg:hover:text-slate-200 border border-transparent'
            }`}
          >
            {isMobile
              ? tab.id === 'solar_system'
                ? 'Solar'
                : tab.id === '3d_orbit'
                  ? 'Orbit'
                  : tab.id === '3d_surface'
                    ? '3D'
                    : tab.id === '2d_map'
                      ? '2D Map'
                      : 'Rover'
              : tab.label}
          </button>
        ))}
      </div>}
      </div>

      <div className="flex min-w-0 w-full items-center justify-center gap-1.5 overflow-x-auto border-t border-slate-700/60 pt-2 text-xs lg:text-[11px]">
        <button type="button" aria-pressed={layers.showImage} onClick={() => onChangeLayers({ ...layers, showImage: !layers.showImage })} className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg border px-2.5 py-2 transition-colors ${layers.showImage ? 'border-sky-400/50 bg-sky-500/15 text-sky-100' : 'border-slate-700 text-slate-300 hover:border-sky-400/50'}`}>
          <Eye className="h-4 w-4" /><span>Raw Orbiter</span>
        </button>
        <button type="button" aria-pressed={layers.showDetections} onClick={() => onChangeLayers({ ...layers, showDetections: !layers.showDetections })} className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg border px-2.5 py-2 transition-colors ${layers.showDetections ? 'border-sky-400/50 bg-sky-500/15 text-sky-100' : 'border-slate-700 text-slate-300 hover:border-sky-400/50'}`}>
          <Crosshair className="h-4 w-4" /><span>YOLO Detections ({detectionCount})</span>
        </button>
        <button type="button" aria-pressed={layers.showRiskGrid} onClick={() => onChangeLayers({ ...layers, showRiskGrid: !layers.showRiskGrid })} className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg border px-2.5 py-2 transition-colors ${layers.showRiskGrid ? 'border-sky-400/50 bg-sky-500/15 text-sky-100' : 'border-slate-700 text-slate-300 hover:border-sky-400/50'}`}>
          <Grid3X3 className="h-4 w-4" /><span>Hazard Grid ({riskGridCount})</span>
        </button>
        <span aria-hidden="true" className="mx-0.5 h-6 w-px shrink-0 bg-slate-700" />
        <button type="button" aria-pressed={splitCompare} onClick={onToggleSplitCompare} className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-2 transition-colors ${splitCompare ? 'bg-sky-500/15 text-sky-100' : 'text-slate-300 hover:bg-white/5 hover:text-white'}`}>
          <Columns2 className="h-4 w-4" /><span>Split</span>
        </button>
        <button type="button" aria-pressed={traverseMode} onClick={onToggleTraverse} className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-2 transition-colors ${traverseMode ? 'bg-sky-500/15 text-sky-100' : 'text-slate-300 hover:bg-white/5 hover:text-white'}`}>
          <Route className="h-4 w-4" /><span>Traverse</span>
        </button>
        <button type="button" aria-pressed={crossSectionMode} onClick={onToggleCrossSection} className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-2 transition-colors ${crossSectionMode ? 'bg-sky-500/15 text-sky-100' : 'text-slate-300 hover:bg-white/5 hover:text-white'}`}>
          <Activity className="h-4 w-4" /><span>Cross-Section Profile</span>
        </button>
      </div>
    </div>
  );
}
