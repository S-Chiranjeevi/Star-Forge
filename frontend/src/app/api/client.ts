import type {
  ImageListResponse,
  ImageMetadata,
  ImageUploadResponse,
  JobCreateRequest,
  JobCreateResponse,
  JobResultsResponse,
  JobStatusResponse,
} from '../types/contracts';

const STORAGE_KEY = 'moonsafe_api_origin';
const ENV_API_BASE_URL = import.meta.env.VITE_API_BASE_URL?.replace(/\/+$/, '') ?? '';
const DEFAULT_API_TIMEOUT_MS = 2500;

let detectedApiPrefix: '/api/v1' | '/api' | null = null;

async function fetchWithTimeout(
  url: string,
  init: RequestInit | undefined,
  timeoutMs = DEFAULT_API_TIMEOUT_MS,
): Promise<Response> {
  const controller = new AbortController();
  const externalSignal = init?.signal;
  if (externalSignal?.aborted) {
    controller.abort(externalSignal.reason);
  }
  const onExternalAbort = () => controller.abort(externalSignal?.reason);
  externalSignal?.addEventListener('abort', onExternalAbort, { once: true });
  const timeoutId =
    typeof window !== 'undefined'
      ? window.setTimeout(() => controller.abort(new Error(`API request timed out (${timeoutMs}ms)`)), timeoutMs)
      : null;

  try {
    return await fetch(url, {
      ...init,
      signal: controller.signal,
    });
  } finally {
    if (timeoutId !== null) window.clearTimeout(timeoutId);
    externalSignal?.removeEventListener('abort', onExternalAbort);
  }
}

function sanitizeOrigin(raw: string): string {
  return raw.trim().replace(/\/+(api(\/v1)?)?\/?$/i, '').replace(/\/+$/, '');
}

export function getConfiguredApiOrigin(): string {
  if (typeof window !== 'undefined') {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    if (stored !== null && stored.trim() !== '') {
      return sanitizeOrigin(stored);
    }
  }
  return sanitizeOrigin(ENV_API_BASE_URL);
}

export function setConfiguredApiOrigin(origin: string): string {
  const cleaned = sanitizeOrigin(origin);
  detectedApiPrefix = null;
  if (typeof window !== 'undefined') {
    if (cleaned) {
      window.localStorage.setItem(STORAGE_KEY, cleaned);
    } else {
      window.localStorage.removeItem(STORAGE_KEY);
    }
  }
  return getConfiguredApiOrigin();
}

export function hasCustomApiOriginOverride(): boolean {
  if (typeof window === 'undefined') return false;
  const stored = window.localStorage.getItem(STORAGE_KEY);
  return stored !== null && stored.trim() !== '';
}

export function getEnvApiOrigin(): string {
  return sanitizeOrigin(ENV_API_BASE_URL);
}

export function getApiBaseUrl(): string {
  const origin = getConfiguredApiOrigin();
  const prefix = detectedApiPrefix ?? '/api/v1';
  return `${origin}${prefix}`;
}

function buildUrl(prefix: '/api/v1' | '/api', path: string): string {
  return `${getConfiguredApiOrigin()}${prefix}${path}`;
}

export class ApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

export interface UploadImagePayload {
  file: File;
  manifest?: File | null;
  sourceImageId?: string;
  gsdXMPerPx?: string;
  gsdYMPerPx?: string;
  coverage?: 'valid' | 'partial' | 'missing' | '';
  overwrite?: boolean;
  skipDownscale?: boolean;
}

export interface DownscaledRasterResult {
  file: File;
  originalWidth: number;
  originalHeight: number;
  resizedWidth: number;
  resizedHeight: number;
  scaleX: number;
  scaleY: number;
  wasResized: boolean;
}

async function decodeRasterDimensionsAndDraw(
  file: File,
  maxEdge: number,
  quality: number,
  triggerAboveEdge: number,
): Promise<DownscaledRasterResult | null> {
  if (typeof document === 'undefined' || /\.tiff?$/i.test(file.name)) return null;

  let width = 0;
  let height = 0;
  let drawSource: CanvasImageSource | null = null;
  let cleanup: (() => void) | null = null;

  try {
    if (typeof createImageBitmap === 'function') {
      const bitmap = await createImageBitmap(file);
      width = bitmap.width;
      height = bitmap.height;
      drawSource = bitmap;
      cleanup = () => bitmap.close();
    } else {
      const objectUrl = URL.createObjectURL(file);
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('Image decode failed'));
        el.src = objectUrl;
      });
      width = img.naturalWidth || img.width;
      height = img.naturalHeight || img.height;
      drawSource = img;
      cleanup = () => URL.revokeObjectURL(objectUrl);
    }

    if (!drawSource || width <= 0 || height <= 0) {
      return null;
    }

    const maxDim = Math.max(width, height);
    if (maxDim <= triggerAboveEdge) {
      return {
        file,
        originalWidth: width,
        originalHeight: height,
        resizedWidth: width,
        resizedHeight: height,
        scaleX: 1,
        scaleY: 1,
        wasResized: false,
      };
    }

    const scale = maxDim > maxEdge ? maxEdge / maxDim : 1;
    const resizedWidth = Math.max(1, Math.round(width * scale));
    const resizedHeight = Math.max(1, Math.round(height * scale));
    const wasResized = resizedWidth !== width || resizedHeight !== height;

    const canvas = document.createElement('canvas');
    canvas.width = resizedWidth;
    canvas.height = resizedHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(drawSource, 0, 0, resizedWidth, resizedHeight);

    const blob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob((out) => resolve(out), 'image/jpeg', quality);
    });
    if (!blob) return null;

    const stem = file.name.replace(/\.[^.]+$/, '') || 'nac_scene';
    const resizedFile = new File([blob], `${stem}.jpg`, {
      type: 'image/jpeg',
      lastModified: file.lastModified,
    });

    return {
      file: resizedFile,
      originalWidth: width,
      originalHeight: height,
      resizedWidth,
      resizedHeight,
      scaleX: width / resizedWidth,
      scaleY: height / resizedHeight,
      wasResized,
    };
  } catch {
    return null;
  } finally {
    cleanup?.();
  }
}

/**
 * Downscale oversized camera rasters (>1600px) client-side via offscreen <canvas>
 * capped at `maxEdge` (default 1024px) as JPEG (0.88 quality), while preserving native
 * NAC crops up to 1536px/1600px uncompressed and returning proportional GSD scale factors.
 */
export async function downscaleRasterFile(
  file: File,
  maxEdge = 1024,
  quality = 0.88,
  triggerAboveEdge = 1600,
): Promise<DownscaledRasterResult> {
  const decoded = await decodeRasterDimensionsAndDraw(file, maxEdge, quality, triggerAboveEdge);
  if (decoded) {
    return decoded;
  }
  return {
    file,
    originalWidth: 0,
    originalHeight: 0,
    resizedWidth: 0,
    resizedHeight: 0,
    scaleX: 1,
    scaleY: 1,
    wasResized: false,
  };
}

export interface ApiHealthStatus {
  ok: boolean;
  origin: string;
  prefix: '/api/v1' | '/api';
  message: string;
}

function extractErrorMessage(body: unknown, response: Response): string {
  if (body && typeof body === 'object') {
    if ('detail' in body && typeof body.detail === 'string') {
      return body.detail;
    }
    if (
      'error' in body &&
      body.error &&
      typeof body.error === 'object' &&
      'message' in body.error &&
      typeof body.error.message === 'string'
    ) {
      return body.error.message;
    }
    if ('message' in body && typeof body.message === 'string') {
      return body.message;
    }
  }
  return `API request failed (${response.status} ${response.statusText})`;
}

async function requestJsonWithFallback<T>(
  path: string,
  init?: RequestInit,
  timeoutMs = DEFAULT_API_TIMEOUT_MS,
): Promise<T> {
  const order: Array<'/api/v1' | '/api'> =
    detectedApiPrefix === '/api' ? ['/api', '/api/v1'] : ['/api/v1', '/api'];

  let lastError: ApiError | null = null;

  for (let i = 0; i < order.length; i += 1) {
    const prefix = order[i];
    const url = buildUrl(prefix, path);

    let response: Response;
    try {
      response = await fetchWithTimeout(url, init, timeoutMs);
    } catch (err) {
      const origin = getConfiguredApiOrigin();
      const timedOut = err instanceof Error && err.name === 'AbortError';
      const isLocalDev =
        !timedOut &&
        !origin &&
        typeof window !== 'undefined' &&
        (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1');
      if (isLocalDev && prefix === '/api/v1') {
        try {
          response = await fetchWithTimeout(`http://127.0.0.1:8000${prefix}${path}`, init, timeoutMs);
        } catch {
          const detail = err instanceof Error ? err.message : 'Network error';
          throw new ApiError(
            `Unable to reach MoonSafe API at same-origin (/api/v1) (${detail}). Connect a FastAPI backend URL in "API Setup" or set VITE_API_BASE_URL.`,
            0,
          );
        }
      } else {
        const detail = timedOut
          ? `Request timed out after ${timeoutMs}ms`
          : err instanceof Error
            ? err.message
            : 'Network error';
        const targetHint = origin || 'same-origin (/api/v1)';
        throw new ApiError(
          `Unable to reach MoonSafe API at ${targetHint} (${detail}). Connect a FastAPI backend URL in "API Setup" or set VITE_API_BASE_URL.`,
          0,
        );
      }
    }

    const contentType = response.headers.get('content-type') ?? '';
    if (response.ok && !contentType.toLowerCase().includes('application/json')) {
      lastError = new ApiError(
        `MoonSafe API route ${prefix}${path} returned ${contentType || 'a non-JSON response'}. The configured host may serve the website without a FastAPI backend.`,
        502,
      );
      if (i < order.length - 1) continue;
      throw lastError;
    }
    const body = contentType.includes('application/json')
      ? await response.json().catch(() => null)
      : null;

    if (response.status === 404 && i < order.length - 1) {
      lastError = new ApiError(extractErrorMessage(body, response), response.status);
      continue;
    }

    if (!response.ok) {
      throw new ApiError(extractErrorMessage(body, response), response.status);
    }

    if (body === null) {
      lastError = new ApiError(`MoonSafe API route ${prefix}${path} returned invalid JSON.`, 502);
      if (i < order.length - 1) continue;
      throw lastError;
    }

    detectedApiPrefix = prefix;
    return body as T;
  }

  throw lastError ?? new ApiError('MoonSafe API endpoint not found (404)', 404);
}

export async function testApiConnection(signal?: AbortSignal): Promise<ApiHealthStatus> {
  const origin = getConfiguredApiOrigin();
  const candidates: Array<{ url: string; prefix: '/api/v1' | '/api' }> = [
    { url: `${origin}/api/v1/images`, prefix: '/api/v1' },
    { url: `${origin}/api/images`, prefix: '/api' },
  ];

  const probeController = new AbortController();
  if (signal?.aborted) probeController.abort(signal.reason);
  const onExternalAbort = () => probeController.abort(signal?.reason);
  signal?.addEventListener('abort', onExternalAbort, { once: true });
  const timeoutId =
    typeof window !== 'undefined'
      ? window.setTimeout(() => probeController.abort(), DEFAULT_API_TIMEOUT_MS)
      : null;

  try {
    for (const candidate of candidates) {
      try {
        const res = await fetch(candidate.url, { method: 'GET', signal: probeController.signal });
        const contentType = res.headers.get('content-type') ?? '';
        if (res.ok && contentType.toLowerCase().includes('application/json')) {
          const payload: unknown = await res.json().catch(() => null);
          const isImageList =
            Array.isArray(payload) ||
            (payload !== null &&
              typeof payload === 'object' &&
              'images' in payload &&
              Array.isArray((payload as { images?: unknown }).images));
          if (!isImageList) continue;
          detectedApiPrefix = candidate.prefix;
          return {
            ok: true,
            origin: origin || window.location.origin,
            prefix: candidate.prefix,
            message: `Connected (${candidate.prefix})`,
          };
        }
      } catch {
        return {
          ok: false,
          origin: origin || window.location.origin,
          prefix: '/api/v1',
          message: 'Could not reach backend within 2.5s (using instant client CV screening).',
        };
      }
    }
  } finally {
    if (timeoutId !== null) window.clearTimeout(timeoutId);
    signal?.removeEventListener('abort', onExternalAbort);
  }

  return {
    ok: false,
    origin: origin || window.location.origin,
    prefix: '/api/v1',
    message: origin
      ? 'No MoonSafe FastAPI image endpoint was found at this origin.'
      : 'This Vercel deployment serves the website only. Deploy the FastAPI backend separately, then enter its URL here or set VITE_API_BASE_URL.',
  };
}

export function getImagePreviewUrl(imageId: string): string {
  const prefix = detectedApiPrefix ?? '/api/v1';
  return buildUrl(prefix, `/images/${encodeURIComponent(imageId)}/preview`);
}

function normalizeImageMetadata(raw: Record<string, unknown>): ImageMetadata {
  const widthPx = Number(raw.width_px ?? 0);
  const heightPx = Number(raw.height_px ?? 0);
  const hasValidDims =
    Number.isFinite(widthPx) && widthPx > 0 && Number.isFinite(heightPx) && heightPx > 0;
  const rawGsdX =
    typeof raw.gsd_x_m_per_px === 'number' && raw.gsd_x_m_per_px > 0
      ? raw.gsd_x_m_per_px
      : hasValidDims
        ? 0.5
        : null;
  const rawGsdY =
    typeof raw.gsd_y_m_per_px === 'number' && raw.gsd_y_m_per_px > 0
      ? raw.gsd_y_m_per_px
      : rawGsdX;
  const rawCoverage = raw.coverage as ImageMetadata['coverage'] | undefined;
  const normalizedCoverage: ImageMetadata['coverage'] =
    rawCoverage === 'partial'
      ? 'partial'
      : rawCoverage === 'valid' || hasValidDims
        ? 'valid'
        : 'missing';

  return {
    image_id: String(raw.image_id ?? ''),
    source_image_id: String(raw.source_image_id ?? raw.image_id ?? ''),
    width_px: widthPx,
    height_px: heightPx,
    gsd_x_m_per_px: rawGsdX,
    gsd_y_m_per_px: rawGsdY,
    coverage: normalizedCoverage,
    coordinate_frame:
      (raw.coordinate_frame as ImageMetadata['coordinate_frame']) ?? 'image_px',
    image_to_lunar:
      raw.image_to_lunar && typeof raw.image_to_lunar === 'object'
        ? (raw.image_to_lunar as Record<string, unknown>)
        : null,
  };
}

export async function listImages(signal?: AbortSignal): Promise<ImageMetadata[]> {
  const payload = await requestJsonWithFallback<ImageListResponse | Record<string, unknown>[]>(
    '/images',
    {
      method: 'GET',
      signal,
    },
  );
  if (Array.isArray(payload)) {
    return payload.map((item) => normalizeImageMetadata(item));
  }
  if (!payload || typeof payload !== 'object' || !Array.isArray(payload.images)) {
    throw new ApiError('MoonSafe API returned an invalid image library response.', 502);
  }
  const list = Array.isArray(payload?.images) ? payload.images : [];
  return list.map((item) => normalizeImageMetadata(item as unknown as Record<string, unknown>));
}

export async function uploadImage(
  payload: UploadImagePayload,
  signal?: AbortSignal,
): Promise<ImageUploadResponse> {
  let uploadFileObj = payload.file;
  let effectiveGsdX = payload.gsdXMPerPx?.trim() ?? '';
  let effectiveGsdY = payload.gsdYMPerPx?.trim() ?? '';

  if (!payload.skipDownscale) {
    const downscaled = await downscaleRasterFile(payload.file, 1024, 0.88, 1600);
    uploadFileObj = downscaled.file;
    if (downscaled.wasResized) {
      if (effectiveGsdX && Number.isFinite(Number(effectiveGsdX))) {
        effectiveGsdX = String(Number(effectiveGsdX) * downscaled.scaleX);
      }
      if (effectiveGsdY && Number.isFinite(Number(effectiveGsdY))) {
        effectiveGsdY = String(Number(effectiveGsdY) * downscaled.scaleY);
      }
    }
  }

  const form = new FormData();
  const safeFileBlob = new Blob([await uploadFileObj.arrayBuffer()], {
    type: uploadFileObj.type || 'application/octet-stream',
  });
  form.append('file', safeFileBlob, uploadFileObj.name);
  if (payload.manifest) {
    const safeManifestBlob = new Blob([await payload.manifest.arrayBuffer()], {
      type: payload.manifest.type || 'application/json',
    });
    form.append('manifest', safeManifestBlob, payload.manifest.name);
  }
  form.append('overwrite', String(payload.overwrite ?? true));

  const inlineMeta: Record<string, unknown> = {};
  if (payload.sourceImageId?.trim()) {
    form.append('source_image_id', payload.sourceImageId.trim());
    inlineMeta.source_image_id = payload.sourceImageId.trim();
  }
  if (effectiveGsdX) {
    form.append('gsd_x_m_per_px', effectiveGsdX);
    inlineMeta.gsd_x_m_per_px = Number(effectiveGsdX);
  }
  if (effectiveGsdY) {
    form.append('gsd_y_m_per_px', effectiveGsdY);
    inlineMeta.gsd_y_m_per_px = Number(effectiveGsdY);
  }
  if (payload.coverage) {
    form.append('coverage', payload.coverage);
    inlineMeta.coverage = payload.coverage;
  }
  if (Object.keys(inlineMeta).length > 0) {
    form.append('metadata_json', JSON.stringify(inlineMeta));
  }

  const raw = await requestJsonWithFallback<Record<string, unknown>>('/images', {
    method: 'POST',
    body: form,
    signal,
  });

  if (raw && typeof raw === 'object' && 'metadata' in raw && raw.metadata && typeof raw.metadata === 'object') {
    const metadata = normalizeImageMetadata(raw.metadata as Record<string, unknown>);
    return {
      image_id: String(raw.image_id ?? metadata.image_id),
      metadata,
      has_elevation_data: Boolean(raw.has_elevation_data),
      preview_url: typeof raw.preview_url === 'string' ? raw.preview_url : getImagePreviewUrl(metadata.image_id),
    };
  }

  const metadata = normalizeImageMetadata(raw);
  return {
    image_id: metadata.image_id,
    metadata,
    has_elevation_data: Boolean(raw.has_elevation_data),
    preview_url: typeof raw.preview_url === 'string' ? raw.preview_url : getImagePreviewUrl(metadata.image_id),
  };
}

export async function startProcessingJob(
  payload: JobCreateRequest,
  signal?: AbortSignal,
): Promise<JobCreateResponse> {
  const { gemini_api_key, ...bodyPayload } = payload;
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (gemini_api_key && gemini_api_key.trim()) {
    headers['X-Gemini-Api-Key'] = gemini_api_key.trim();
  }
  return requestJsonWithFallback<JobCreateResponse>('/jobs', {
    method: 'POST',
    headers,
    body: JSON.stringify(bodyPayload),
    signal,
  });
}

function normalizeJobStatus(raw: Record<string, unknown>, fallbackJobId = ''): JobStatusResponse {
  const rawErr = raw.error;
  const normalizedError =
    typeof rawErr === 'string'
      ? rawErr
      : rawErr && typeof rawErr === 'object' && 'message' in rawErr && typeof rawErr.message === 'string'
        ? rawErr.message
        : null;

  const thresholdCfg =
    (raw.thresholds as JobStatusResponse['thresholds']) ??
    (raw.threshold_config as JobStatusResponse['thresholds']);
  const cfgProfile =
    raw.threshold_config && typeof raw.threshold_config === 'object' && 'threshold_profile' in raw.threshold_config
      ? (raw.threshold_config.threshold_profile as JobStatusResponse['threshold_profile'])
      : undefined;

  return {
    job_id: String(raw.job_id ?? fallbackJobId),
    image_id: String(raw.image_id ?? ''),
    status: (raw.status as JobStatusResponse['status']) ?? 'queued',
    stage: typeof raw.stage === 'string' ? raw.stage : undefined,
    threshold_profile:
      (raw.threshold_profile as JobStatusResponse['threshold_profile']) ?? cfgProfile,
    thresholds: thresholdCfg,
    model_status: typeof raw.model_status === 'string' ? raw.model_status : undefined,
    model_version: typeof raw.model_version === 'string' ? raw.model_version : undefined,
    status_message: typeof raw.status_message === 'string' ? raw.status_message : undefined,
    require_georeferencing:
      typeof raw.require_georeferencing === 'boolean' ? raw.require_georeferencing : undefined,
    created_at: typeof raw.created_at === 'string' ? raw.created_at : undefined,
    started_at: typeof raw.started_at === 'string' ? raw.started_at : null,
    completed_at: typeof raw.completed_at === 'string' ? raw.completed_at : null,
    updated_at: typeof raw.updated_at === 'string' ? raw.updated_at : undefined,
    error: normalizedError,
    landing_advice_error:
      raw.landing_advice_error &&
      typeof raw.landing_advice_error === 'object' &&
      'message' in raw.landing_advice_error
        ? (raw.landing_advice_error as JobStatusResponse['landing_advice_error'])
        : null,
  };
}

export async function listJobs(signal?: AbortSignal): Promise<JobStatusResponse[]> {
  const raw = await requestJsonWithFallback<Record<string, unknown> | Record<string, unknown>[]>(
    '/jobs',
    { method: 'GET', signal },
  );
  const items = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object' && Array.isArray(raw.jobs)
      ? (raw.jobs as Record<string, unknown>[])
      : [];
  return items.map((item) => normalizeJobStatus(item));
}

export async function getJobStatus(
  jobId: string,
  signal?: AbortSignal,
): Promise<JobStatusResponse> {
  const raw = await requestJsonWithFallback<Record<string, unknown>>(
    `/jobs/${encodeURIComponent(jobId)}`,
    {
      method: 'GET',
      signal,
    },
    DEFAULT_API_TIMEOUT_MS,
  );
  return normalizeJobStatus(raw, jobId);
}

export async function cancelJob(
  jobId: string,
  signal?: AbortSignal,
): Promise<JobStatusResponse> {
  const raw = await requestJsonWithFallback<Record<string, unknown>>(
    `/jobs/${encodeURIComponent(jobId)}/cancel`,
    {
      method: 'POST',
      signal,
    },
  );
  return normalizeJobStatus(raw, jobId);
}

export async function getJobResults(
  jobId: string,
  signal?: AbortSignal,
): Promise<JobResultsResponse> {
  const raw = await requestJsonWithFallback<
    JobResultsResponse & { threshold_config?: JobResultsResponse['thresholds'] }
  >(`/jobs/${encodeURIComponent(jobId)}/results`, {
    method: 'GET',
    signal,
  });
  return {
    ...raw,
    thresholds: raw.thresholds ?? raw.threshold_config,
  };
}
