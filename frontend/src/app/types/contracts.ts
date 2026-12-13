export type CoverageState = 'valid' | 'partial' | 'missing';
export type CoordinateFrame = 'image_px' | 'lunar_local_m';
export type ThresholdProfile = 'lander' | 'rover' | 'custom';
export type RiskClass = 'safe' | 'caution' | 'unsafe' | 'uncertain';
export type JobStatus = 'queued' | 'running' | 'completed' | 'failed';

export interface ImageMetadata {
  image_id: string;
  source_image_id: string;
  width_px: number;
  height_px: number;
  gsd_x_m_per_px: number | null;
  gsd_y_m_per_px: number | null;
  coverage: CoverageState;
  coordinate_frame: CoordinateFrame;
  image_to_lunar: Record<string, unknown> | null;
}

export interface DetectionPosition {
  x: number;
  y: number;
  frame: CoordinateFrame;
  uncertainty_m: number | null;
}

export interface Detection {
  detection_id: string;
  image_id: string;
  bbox_px: [number, number, number, number];
  confidence: number;
  model_version: string;
  estimated_size_m: number | null;
  size_uncertainty_m: number | null;
  position: DetectionPosition;
}

export interface RiskCell {
  cell_id: string;
  x: number;
  y: number;
  class: RiskClass;
  boulder_count: number;
  max_size_m: number | null;
  coverage: number;
  density_per_100m2?: number | null;
  reason_codes: string[];
}

export interface RiskGrid {
  image_id: string;
  cell_size_m: number;
  coordinate_frame: CoordinateFrame;
  threshold_profile: ThresholdProfile;
  cells: RiskCell[];
  screening_only: true;
}

export interface ThresholdConfig {
  cell_size_m: number;
  caution_boulder_size_m: number;
  unsafe_boulder_size_m: number;
  caution_boulder_count: number;
  unsafe_boulder_count: number;
  caution_density_per_100m2?: number;
  unsafe_density_per_100m2?: number;
  min_confidence: number;
  min_cell_coverage: number;
  require_lunar_transform_for_safe: boolean;
  illustrative_only: boolean;
  note: string;
}

export interface ImageUploadResponse {
  image_id: string;
  metadata: ImageMetadata;
  has_elevation_data?: boolean;
  preview_url?: string;
}

export interface ImageListResponse {
  images: ImageMetadata[];
}

export type SizeMethod =
  | 'max_bbox_extent'
  | 'mean_bbox_extent'
  | 'geometric_mean_bbox_extent'
  | 'bbox_diagonal';
export type MergeStrategy = 'nms' | 'wbf';
export type SlicingBackend = 'builtin' | 'sahi';

export interface DetectionOptions {
  confidence_threshold?: number;
  tile_size?: number;
  tile_overlap_ratio?: number;
  merge_strategy?: MergeStrategy;
  slicing_backend?: SlicingBackend;
}

export interface LandingOptionsPayload {
  pad_diameter?: number;
  unit?: 'm' | 'px';
  num_candidates?: number;
  ml_weight?: number;
  gemini_model?: string;
}

export interface LandingAdviceError {
  code: string;
  message: string;
  details?: Record<string, unknown>;
}

export interface JobCreateRequest {
  image_id: string;
  threshold_profile: ThresholdProfile;
  thresholds?: ThresholdConfig;
  confidence_threshold?: number;
  size_method?: SizeMethod;
  model_localization_error_px?: number;
  require_georeferencing?: boolean;
  detection_options?: DetectionOptions;
  include_landing_advice?: boolean;
  landing_options?: LandingOptionsPayload;
  gemini_api_key?: string;
}

export interface JobCreateResponse {
  job_id: string;
  image_id: string;
  status: JobStatus;
  threshold_profile?: ThresholdProfile;
}

export interface JobStatusResponse {
  job_id: string;
  image_id: string;
  status: JobStatus;
  stage?: string;
  threshold_profile?: ThresholdProfile;
  thresholds?: ThresholdConfig;
  model_status?: string;
  model_version?: string;
  status_message?: string;
  require_georeferencing?: boolean;
  created_at?: string;
  started_at?: string | null;
  completed_at?: string | null;
  updated_at?: string;
  error?: string | null;
  landing_advice_error?: LandingAdviceError | null;
}

export interface JobListResponse {
  jobs: JobStatusResponse[];
  count?: number;
}

export interface LandingCandidate {
  candidate_id: string;
  joint_rank: number;
  ml_rank: number;
  center_px: [number, number];
  center_lunar_m: [number, number] | null;
  radius_px_x: number;
  radius_px_y: number;
  boulders_inside: number;
  boulders_nearby_buffer: number;
  max_boulder_size_m: number | null;
  nearest_boulder_clearance_px?: number | null;
  cell_counts: Record<RiskClass, number>;
  ml_verdict: 'clear' | 'caution' | 'unsafe' | 'uncertain';
  ml_score: number;
  gemini_score: number;
  gemini_verdict: 'recommended' | 'conditional' | 'veto';
  terrain_type: string;
  slope_shadow_risk: 'low' | 'moderate' | 'high';
  crater_hazard: 'low' | 'moderate' | 'high';
  surface_roughness: 'smooth' | 'moderate' | 'rough';
  visual_hazards: string[];
  gemini_reasoning: string;
  ml_veto: boolean;
  gemini_veto: boolean;
  vetoed_by: 'ml' | 'gemini' | 'both' | null;
  joint_score: number;
  final_verdict: 'joint_recommended' | 'conditional' | 'unsafe';
}

export interface LandingAdvice {
  job_id?: string;
  image_id?: string;
  evaluated_at?: string;
  screening_only: true;
  consensus_status: 'joint_recommended' | 'conditional_consensus' | 'no_mutually_safe_zone';
  ml_weight: number;
  gemini_weight: number;
  gemini_model: string;
  pad_diameter: number;
  unit: 'm' | 'px';
  coordinate_frame: CoordinateFrame;
  ml_solo_winner_id: string | null;
  gemini_solo_winner_id: string | null;
  joint_winner_id: string | null;
  decision_changed_by_gemini: boolean;
  scene_terrain_summary: string;
  autonomous_action?:
    | 'NOMINAL'
    | 'AUTO_DIVERT_AND_THROTTLE_DOWN'
    | 'AUTO_THROTTLE_DOWN_HOVER_HOLD';
  engine_throttle_advisory?: string;
  auto_selected_safe_zone?: {
    candidate_id: string;
    center_px: [number, number];
    center_lunar_m: [number, number] | null;
    safe_pct?: number | null;
    joint_score: number;
    ml_score: number;
    final_verdict: 'joint_recommended' | 'conditional' | 'unsafe';
  } | null;
  candidates: LandingCandidate[];
  disclaimer?: string;
}

export interface GeminiStatus {
  configured: boolean;
  default_model: string;
  byok_supported: boolean;
  screening_only: true;
}

export interface JobResultsResponse {
  job_id?: string;
  image_id?: string;
  status?: 'completed';
  model_status?: string;
  model_version?: string;
  status_message?: string;
  thresholds?: ThresholdConfig;
  georeferencing_summary?: {
    status?: string;
    coordinate_frame?: CoordinateFrame;
    georeferencing_available?: boolean;
    uncertain_positions_count?: number;
    notice?: string | null;
  };
  screening_only?: true;
  detections: Detection[];
  risk_grid: RiskGrid;
  landing_advice?: LandingAdvice | null;
  landing_advice_error?: LandingAdviceError | null;
}

export interface ThresholdProfileSummary {
  profile: ThresholdProfile;
  label: string;
  description: string;
  illustrativeNote: string;
  defaults: ThresholdConfig;
}

/**
 * Unvalidated, illustrative defaults shown during workspace setup.
 * Screening-only aid; never a landing or traverse safety guarantee.
 */
export const ILLUSTRATIVE_PROFILES: Record<ThresholdProfile, ThresholdProfileSummary> = {
  lander: {
    profile: 'lander',
    label: 'Lander (Illustrative)',
    description: 'Coarser 10 m screening cells with illustrative boulder-size caution/unsafe cutoffs.',
    illustrativeNote: 'Unvalidated illustrative defaults — not flight landing certification.',
    defaults: {
      cell_size_m: 10.0,
      caution_boulder_size_m: 0.5,
      unsafe_boulder_size_m: 1.0,
      caution_boulder_count: 1,
      unsafe_boulder_count: 3,
      min_confidence: 0.25,
      min_cell_coverage: 0.8,
      require_lunar_transform_for_safe: false,
      illustrative_only: true,
      note: 'Illustrative unvalidated Lander profile; screening aid only.',
    },
  },
  rover: {
    profile: 'rover',
    label: 'Rover (Illustrative)',
    description: 'Finer 5 m screening cells for illustrative surface-mobility hazard screening.',
    illustrativeNote: 'Unvalidated illustrative defaults — not traverse clearance certification.',
    defaults: {
      cell_size_m: 5.0,
      caution_boulder_size_m: 0.3,
      unsafe_boulder_size_m: 0.6,
      caution_boulder_count: 2,
      unsafe_boulder_count: 5,
      min_confidence: 0.25,
      min_cell_coverage: 0.8,
      require_lunar_transform_for_safe: false,
      illustrative_only: true,
      note: 'Illustrative unvalidated Rover profile; screening aid only.',
    },
  },
  custom: {
    profile: 'custom',
    label: 'Custom Profile',
    description: 'User-configured screening thresholds starting from illustrative baseline values.',
    illustrativeNote: 'Unvalidated unless calibrated against mission-specific NAC imagery.',
    defaults: {
      cell_size_m: 20.0,
      caution_boulder_size_m: 0.5,
      unsafe_boulder_size_m: 1.0,
      caution_boulder_count: 3,
      unsafe_boulder_count: 8,
      min_confidence: 0.25,
      min_cell_coverage: 0.8,
      require_lunar_transform_for_safe: false,
      illustrative_only: true,
      note: 'Custom unvalidated screening thresholds; screening aid only.',
    },
  },
};
