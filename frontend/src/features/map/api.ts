import { getConfiguredApiOrigin } from '../../app/api/client';
import type { GeminiStatus, LandingAdvice } from '../../app/types/contracts';
import type {
  LandingAdvisoryPayload,
  ThresholdRecalcPayload,
  ThresholdRecalcResponse,
  ThresholdRecommendPayload,
  ThresholdRecommendResponse,
} from './types';

const DEFAULT_MAP_API_TIMEOUT_MS = 2500;
const LANDING_ADVICE_TIMEOUT_MS = 4500;

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs = DEFAULT_MAP_API_TIMEOUT_MS,
): Promise<Response> {
  const controller = new AbortController();
  const externalSignal = init.signal;
  if (externalSignal?.aborted) controller.abort(externalSignal.reason);
  const onAbort = () => controller.abort(externalSignal?.reason);
  externalSignal?.addEventListener('abort', onAbort, { once: true });
  const timer =
    typeof window !== 'undefined' ? window.setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    if (timer !== null) window.clearTimeout(timer);
    externalSignal?.removeEventListener('abort', onAbort);
  }
}

/**
 * Recalculate RiskGrid thresholds without rerunning YOLO detection.
 * Tries `/api/v1/jobs/{id}/thresholds` and `/api/jobs/{id}/thresholds`
 * so both versioned and root FastAPI deployments work seamlessly.
 */
async function requestWithPrefixFallback<T>(
  subpath: string,
  init: RequestInit,
  apiBase?: string,
  timeoutMs = DEFAULT_MAP_API_TIMEOUT_MS,
): Promise<T> {
  const origin = getConfiguredApiOrigin();
  const baseFromArg = apiBase ? apiBase.replace(/\/+$/, '') : '';
  const cleanSub = subpath.startsWith('/') ? subpath : `/${subpath}`;
  const candidates = [
    baseFromArg ? `${baseFromArg}${cleanSub}` : null,
    `${origin}/api/v1${cleanSub}`,
    `${origin}/api${cleanSub}`,
  ].filter((url, idx, arr): url is string => Boolean(url) && arr.indexOf(url) === idx);

  let lastMessage = 'API request failed';
  for (let i = 0; i < candidates.length; i += 1) {
    const response = await fetchWithTimeout(candidates[i], init, timeoutMs);
    const body = await response.json().catch(() => null);
    if (response.status === 404 && i < candidates.length - 1) {
      continue;
    }
    if (!response.ok) {
      lastMessage =
        body?.error?.message ||
        body?.detail ||
        `Request failed (${response.status} ${response.statusText})`;
      throw new Error(lastMessage);
    }
    return body as T;
  }
  throw new Error(lastMessage);
}

export async function updateJobThresholds(
  jobId: string,
  payload: ThresholdRecalcPayload,
  apiBase?: string,
  signal?: AbortSignal,
): Promise<ThresholdRecalcResponse> {
  return requestWithPrefixFallback<ThresholdRecalcResponse>(
    `/jobs/${encodeURIComponent(jobId)}/thresholds`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal,
    },
    apiBase,
  );
}

export async function computeStatelessRiskGrid(
  payload: {
    image_metadata: Record<string, unknown>;
    detections: unknown[];
    threshold_profile: ThresholdRecalcPayload['threshold_profile'];
    thresholds: ThresholdRecalcPayload['thresholds'];
  },
  apiBase?: string,
  signal?: AbortSignal,
): Promise<ThresholdRecalcResponse> {
  return requestWithPrefixFallback<ThresholdRecalcResponse>(
    '/risk-grid',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal,
    },
    apiBase,
  );
}

export async function fetchGeminiStatus(
  apiBase?: string,
  signal?: AbortSignal,
): Promise<GeminiStatus> {
  return requestWithPrefixFallback<GeminiStatus>('/gemini/status', { method: 'GET', signal }, apiBase);
}

export async function requestLandingAdvice(
  jobId: string,
  payload: LandingAdvisoryPayload,
  apiBase?: string,
  signal?: AbortSignal,
): Promise<LandingAdvice> {
  const { gemini_api_key, ...jsonBody } = payload;
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (gemini_api_key && gemini_api_key.trim()) {
    headers['X-Gemini-Api-Key'] = gemini_api_key.trim();
  }
  return requestWithPrefixFallback<LandingAdvice>(
    `/jobs/${encodeURIComponent(jobId)}/landing-advice`,
    {
      method: 'POST',
      headers,
      body: JSON.stringify(jsonBody),
      signal,
    },
    apiBase,
    LANDING_ADVICE_TIMEOUT_MS,
  );
}

export async function recommendVehicleThresholds(
  payload: ThresholdRecommendPayload,
  apiBase?: string,
  signal?: AbortSignal,
): Promise<ThresholdRecommendResponse> {
  const { gemini_api_key, ...jsonBody } = payload;
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (gemini_api_key && gemini_api_key.trim()) {
    headers['X-Gemini-Api-Key'] = gemini_api_key.trim();
  }
  return requestWithPrefixFallback<ThresholdRecommendResponse>(
    '/thresholds/recommend',
    {
      method: 'POST',
      headers,
      body: JSON.stringify(jsonBody),
      signal,
    },
    apiBase,
    LANDING_ADVICE_TIMEOUT_MS,
  );
}
