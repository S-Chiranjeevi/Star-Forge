import type {
  CoordinateFrame,
  Detection,
  RiskCell,
  RiskClass,
  RiskGrid,
  ThresholdProfile,
} from '../../app/types/contracts';

export interface DetectionWithGeo extends Detection {
  size_estimation?: {
    method?: string;
    projected_2d_only?: boolean;
    height_3d_inferred?: boolean;
    uncertainty_method?: string;
  };
  position: Detection['position'] & {
    uncertain?: boolean;
    reason_codes?: string[];
    uncertainty_breakdown?: {
      model_localization_px?: { x: number; y: number; radial: number } | null;
      model_localization_m?: number | null;
      georeferencing_m?: number | null;
      combined_m?: number | null;
      combination_rule?: string;
    };
  };
}

export interface RiskCellWithBounds extends RiskCell {
  bounds?: [number, number, number, number];
  size_risk?: RiskClass;
  density_risk?: RiskClass;
  density_per_100m2?: number | null;
}

export interface ElevationGridData {
  width: number;
  height: number;
  heights_m: number[];
  source: string;
  units: 'm';
  vertical_datum?: string;
}

export type MapToolMode = 'select' | 'probe' | 'traverse';

export interface ImageAdjustments {
  contrast: number;
  brightness: number;
  invert: boolean;
}

export interface FootprintProbe {
  centerPx: [number, number];
  diameter: number;
  unit: 'm' | 'px';
}

export interface MapLayerState {
  showImage: boolean;
  imageOpacity: number;
  showDetections: boolean;
  minDetectionConfidence: number;
  showRiskGrid: boolean;
  riskOpacity: number;
  showGraticule: boolean;
  showLandingZones: boolean;
  showSafeZones: boolean;
  showShadowSweep: boolean;
  sunElevationDeg: number;
  sunAzimuthDeg: number;
  showRockfallDensity: boolean;
  visibleRiskClasses: Record<RiskClass, boolean>;
}

export interface LandingAdvisoryPayload {
  pad_diameter: number;
  unit: 'm' | 'px';
  num_candidates: number;
  ml_weight: number;
  gemini_model?: string;
  gemini_api_key?: string;
}

export interface ThresholdRecalcPayload {
  threshold_profile: ThresholdProfile;
  thresholds: {
    cell_size_m: number;
    caution_boulder_size_m: number;
    unsafe_boulder_size_m: number;
    caution_boulder_count: number;
    unsafe_boulder_count: number;
    caution_density_per_100m2?: number;
    unsafe_density_per_100m2?: number;
    min_valid_coverage: number;
    min_detection_confidence?: number;
  };
}

export interface ThresholdRecalcResponse {
  job_id: string;
  image_id: string;
  coordinate_frame: CoordinateFrame;
  risk_grid: RiskGrid;
  recalculated_without_detection?: boolean;
}

export interface ThresholdChatTurn {
  role: 'user' | 'assistant';
  content: string;
}

export interface ThresholdRecommendPayload {
  vehicle_query: string;
  history?: ThresholdChatTurn[];
  gemini_model?: string;
  gemini_api_key?: string;
}

export interface ThresholdRecommendResponse {
  screening_only: boolean;
  validated: boolean;
  gemini_model: string;
  vehicle_name: string;
  vehicle_type: 'lander' | 'rover';
  ground_clearance_m: number;
  max_density_per_100m2: number;
  assistant_reply: string;
  recommended_thresholds: {
    cell_size_m: number;
    caution_boulder_size_m: number;
    unsafe_boulder_size_m: number;
    caution_boulder_count: number;
    unsafe_boulder_count: number;
    min_valid_coverage: number;
    min_detection_confidence: number;
  };
}

export type SelectedMapFeature =
  | { kind: 'detection'; detection: DetectionWithGeo }
  | { kind: 'risk_cell'; cell: RiskCellWithBounds }
  | null;
