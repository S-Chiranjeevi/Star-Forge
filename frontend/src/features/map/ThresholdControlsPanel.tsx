import { useEffect, useRef, useState } from 'react';
import { Bot, CheckCircle2, Loader2, RefreshCw, Send, Sparkles } from 'lucide-react';
import {
  ILLUSTRATIVE_PROFILES,
  type ThresholdConfig,
  type ThresholdProfile,
} from '../../app/types/contracts';
import { recommendVehicleThresholds } from './api';
import { clampFinite } from './coordinates';
import type {
  ThresholdChatTurn,
  ThresholdRecalcPayload,
  ThresholdRecommendResponse,
} from './types';

interface ThresholdControlsPanelProps {
  activeProfile: ThresholdProfile;
  onProfileChange?: (profile: ThresholdProfile) => void;
  currentThresholds?: ThresholdConfig | null;
  disabled: boolean;
  isUpdating: boolean;
  updateError: string | null;
  updateSuccess?: boolean;
  confidenceCutoff?: number;
  onConfidenceCutoffChange?: (value: number) => void;
  onApply: (payload: ThresholdRecalcPayload) => void;
}

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  recommendation?: ThresholdRecommendResponse;
}

const VEHICLE_QUICK_PROMPTS = [
  'Chandrayaan-3 Vikram Lander',
  'Pragyan Rover',
  'Apollo 11 Lunar Module',
  'Starship HLS',
];

const OFFLINE_REFERENCE_PRESETS: Array<{
  keywords: string[];
  preset: Omit<ThresholdRecommendResponse, 'gemini_model'>;
}> = [
  {
    keywords: ['pragyan'],
    preset: {
      screening_only: true,
      validated: false,
      vehicle_name: 'Pragyan Rover (Chandrayaan-3)',
      vehicle_type: 'rover',
      ground_clearance_m: 0.12,
      max_density_per_100m2: 4.0,
      assistant_reply:
        'Offline reference preset (Gemini quota reached): Pragyan is a 26 kg, 6-wheel rover with ~0.12 m ground clearance; capping safe boulders at 0.25 m and unsafe at 0.50 m avoids high-centering (unvalidated estimate).',
      recommended_thresholds: {
        cell_size_m: 5.0,
        caution_boulder_size_m: 0.25,
        unsafe_boulder_size_m: 0.5,
        caution_boulder_count: 1,
        unsafe_boulder_count: 1,
        min_valid_coverage: 0.8,
        min_detection_confidence: 0.35,
      },
    },
  },
  {
    keywords: ['vikram', 'chandrayaan'],
    preset: {
      screening_only: true,
      validated: false,
      vehicle_name: 'Chandrayaan-3 Vikram Lander',
      vehicle_type: 'lander',
      ground_clearance_m: 0.5,
      max_density_per_100m2: 3.0,
      assistant_reply:
        'Offline reference preset (Gemini quota reached): Vikram has 4 landing legs with ~0.50 m belly clearance; boulders ≥ 0.80 m pose leg/nozzle tilt risks (unvalidated estimate).',
      recommended_thresholds: {
        cell_size_m: 10.0,
        caution_boulder_size_m: 0.4,
        unsafe_boulder_size_m: 0.8,
        caution_boulder_count: 2,
        unsafe_boulder_count: 3,
        min_valid_coverage: 0.8,
        min_detection_confidence: 0.35,
      },
    },
  },
  {
    keywords: ['apollo', 'lunar module', 'lm'],
    preset: {
      screening_only: true,
      validated: false,
      vehicle_name: 'Apollo 11 Lunar Module (Eagle)',
      vehicle_type: 'lander',
      ground_clearance_m: 0.65,
      max_density_per_100m2: 2.5,
      assistant_reply:
        'Offline reference preset (Gemini quota reached): Apollo LM engine skirt clearance is ~0.65 m; keeping safe boulders ≤ 0.50 m and unsafe ≥ 1.00 m limits descent engine/pad strike hazards (unvalidated estimate).',
      recommended_thresholds: {
        cell_size_m: 10.0,
        caution_boulder_size_m: 0.5,
        unsafe_boulder_size_m: 1.0,
        caution_boulder_count: 1,
        unsafe_boulder_count: 3,
        min_valid_coverage: 0.8,
        min_detection_confidence: 0.3,
      },
    },
  },
  {
    keywords: ['starship', 'hls'],
    preset: {
      screening_only: true,
      validated: false,
      vehicle_name: 'SpaceX Starship HLS',
      vehicle_type: 'lander',
      ground_clearance_m: 1.5,
      max_density_per_100m2: 2.0,
      assistant_reply:
        'Offline reference preset (Gemini quota reached): Starship HLS has wide landing leg span and high mass, tolerating larger scattered rocks but requiring low dense boulder clustering (unvalidated estimate).',
      recommended_thresholds: {
        cell_size_m: 10.0,
        caution_boulder_size_m: 1.2,
        unsafe_boulder_size_m: 2.2,
        caution_boulder_count: 1,
        unsafe_boulder_count: 2,
        min_valid_coverage: 0.8,
        min_detection_confidence: 0.3,
      },
    },
  },
  {
    keywords: ['sojourner', 'viper', 'rover', 'yutu', 'lunokhod'],
    preset: {
      screening_only: true,
      validated: false,
      vehicle_name: 'Compact Planetary Rover (Reference)',
      vehicle_type: 'rover',
      ground_clearance_m: 0.15,
      max_density_per_100m2: 4.5,
      assistant_reply:
        'Offline reference preset (Gemini quota reached): Small rocker-bogie rovers typically clear ~0.13–0.20 m obstacles cleanly; boulders ≥ 0.50 m require rerouting (unvalidated estimate).',
      recommended_thresholds: {
        cell_size_m: 5.0,
        caution_boulder_size_m: 0.3,
        unsafe_boulder_size_m: 0.5,
        caution_boulder_count: 1,
        unsafe_boulder_count: 1,
        min_valid_coverage: 0.8,
        min_detection_confidence: 0.35,
      },
    },
  },
];

function findOfflinePreset(query: string): ThresholdRecommendResponse | null {
  const lower = query.toLowerCase();
  const match = OFFLINE_REFERENCE_PRESETS.find((entry) =>
    entry.keywords.some((kw) => lower.includes(kw)),
  );
  if (!match) return null;
  return {
    ...match.preset,
    gemini_model: 'offline-reference-fallback',
  };
}

export function ThresholdControlsPanel({
  activeProfile,
  onProfileChange,
  currentThresholds,
  disabled,
  isUpdating,
  updateError,
  updateSuccess = false,
  confidenceCutoff = 0.25,
  onConfidenceCutoffChange,
  onApply,
}: ThresholdControlsPanelProps) {
  const seed = currentThresholds ?? ILLUSTRATIVE_PROFILES[activeProfile].defaults;
  const [profile, setProfile] = useState<ThresholdProfile>(activeProfile);
  const [cellSizeM, setCellSizeM] = useState<number>(seed.cell_size_m);
  const [cautionSizeM, setCautionSizeM] = useState<number>(seed.caution_boulder_size_m);
  const [unsafeSizeM, setUnsafeSizeM] = useState<number>(seed.unsafe_boulder_size_m);
  const [maxDensityPer100m2, setMaxDensityPer100m2] = useState<number>(() => {
    const areaRatio = Math.max(0.01, (seed.cell_size_m * seed.cell_size_m) / 100);
    return Math.max(0.5, Math.min(10, Number((seed.unsafe_boulder_count / areaRatio).toFixed(1))));
  });
  const [minCoverage, setMinCoverage] = useState<number>(
    (seed as { min_valid_coverage?: number }).min_valid_coverage ?? seed.min_cell_coverage ?? 0.8,
  );
  const [localConf, setLocalConf] = useState<number>(confidenceCutoff);

  function changeProfile(nextProfile: ThresholdProfile) {
    setProfile(nextProfile);
    onProfileChange?.(nextProfile);
  }

const VEHICLE_CACHE_STORAGE_KEY = 'moonsafe_vehicle_threshold_cache_v1';

function loadStoredVehicleCache(): Map<string, ThresholdRecommendResponse> {
  const map = new Map<string, ThresholdRecommendResponse>();
  if (typeof window === 'undefined') return map;
  try {
    const raw = window.localStorage.getItem(VEHICLE_CACHE_STORAGE_KEY);
    if (!raw) return map;
    const parsed = JSON.parse(raw) as Record<string, ThresholdRecommendResponse>;
    for (const [k, v] of Object.entries(parsed)) {
      if (v && v.recommended_thresholds) map.set(k, v);
    }
  } catch {
    // Ignore storage errors cleanly.
  }
  return map;
}

function saveStoredVehicleCache(cache: Map<string, ThresholdRecommendResponse>): void {
  if (typeof window === 'undefined') return;
  try {
    const entries = Array.from(cache.entries()).slice(-30);
    window.localStorage.setItem(VEHICLE_CACHE_STORAGE_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    // Ignore storage quota errors cleanly.
  }
}

  // Gemini vehicle threshold advisor chatbot state
  const [chatInput, setChatInput] = useState('');
  const [lastQuery, setLastQuery] = useState<string | null>(null);
  const [isAskingBot, setIsAskingBot] = useState(false);
  const [botError, setBotError] = useState<string | null>(null);
  const sessionCacheRef = useRef<Map<string, ThresholdRecommendResponse>>(loadStoredVehicleCache());
  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      id: 'welcome',
      role: 'assistant',
      content:
        'Enter any lunar lander or rover model (e.g. Vikram Lander, Pragyan Rover, Odysseus, VIPER) to get AI-estimated safe/unsafe boulder size, density, and confidence thresholds.',
    },
  ]);
  const chatEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, [messages, isAskingBot]);

  function applyRecommendationToSliders(rec: ThresholdRecommendResponse, recalcImmediately = false) {
    const t = rec.recommended_thresholds;
    const nextProfile: ThresholdProfile = 'custom';
    changeProfile(nextProfile);
    setCellSizeM(t.cell_size_m);
    setCautionSizeM(t.caution_boulder_size_m);
    setUnsafeSizeM(t.unsafe_boulder_size_m);
    setMaxDensityPer100m2(rec.max_density_per_100m2);
    setMinCoverage(t.min_valid_coverage);
    setLocalConf(t.min_detection_confidence);
    onConfidenceCutoffChange?.(t.min_detection_confidence);

    if (recalcImmediately && !disabled) {
      onApply({
        threshold_profile: nextProfile,
        thresholds: {
          cell_size_m: t.cell_size_m,
          caution_boulder_size_m: t.caution_boulder_size_m,
          unsafe_boulder_size_m: t.unsafe_boulder_size_m,
          caution_boulder_count: t.caution_boulder_count,
          unsafe_boulder_count: t.unsafe_boulder_count,
          caution_density_per_100m2: rec.max_density_per_100m2 * 0.4,
          unsafe_density_per_100m2: rec.max_density_per_100m2,
          min_valid_coverage: t.min_valid_coverage,
          min_detection_confidence: t.min_detection_confidence,
        },
      });
    }
  }

  async function handleAskVehicleBot(rawQuery: string) {
    const trimmed = rawQuery.trim();
    if (!trimmed || isAskingBot) return;

    setLastQuery(trimmed);
    const cacheKey = trimmed.toLowerCase();
    const userMsg: ChatMessage = {
      id: `u_${Date.now()}`,
      role: 'user',
      content: trimmed,
    };
    const cached = sessionCacheRef.current.get(cacheKey);
    if (cached) {
      setMessages((prev) => [
        ...prev,
        userMsg,
        {
          id: `a_${Date.now()}`,
          role: 'assistant',
          content: cached.assistant_reply,
          recommendation: cached,
        },
      ]);
      setChatInput('');
      setBotError(null);
      applyRecommendationToSliders(cached, false);
      return;
    }

    const historyTurns: ThresholdChatTurn[] = messages
      .filter((m) => m.id !== 'welcome')
      .slice(-6)
      .map((m) => ({ role: m.role, content: m.content }));

    setMessages((prev) => [...prev, userMsg]);
    setChatInput('');
    setBotError(null);
    setIsAskingBot(true);

    try {
      const response = await recommendVehicleThresholds({
        vehicle_query: trimmed,
        history: historyTurns,
      });
      sessionCacheRef.current.set(cacheKey, response);
      saveStoredVehicleCache(sessionCacheRef.current);
      const assistantMsg: ChatMessage = {
        id: `a_${Date.now()}`,
        role: 'assistant',
        content: response.assistant_reply,
        recommendation: response,
      };
      setMessages((prev) => [...prev, assistantMsg]);
      applyRecommendationToSliders(response, false);
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Unable to reach Gemini Vehicle Threshold Advisor.';
      setBotError(msg);
    } finally {
      setIsAskingBot(false);
    }
  }

  function handleUseOfflinePreset() {
    if (!lastQuery) return;
    const preset = findOfflinePreset(lastQuery);
    if (!preset) return;
    setBotError(null);
    setMessages((prev) => [
      ...prev,
      {
        id: `ref_${Date.now()}`,
        role: 'assistant',
        content: preset.assistant_reply,
        recommendation: preset,
      },
    ]);
    applyRecommendationToSliders(preset, false);
  }

  useEffect(() => {
    setLocalConf(confidenceCutoff);
  }, [confidenceCutoff]);

  useEffect(() => {
    setProfile(activeProfile);
    if (currentThresholds) {
      setCellSizeM(currentThresholds.cell_size_m);
      setCautionSizeM(currentThresholds.caution_boulder_size_m);
      setUnsafeSizeM(currentThresholds.unsafe_boulder_size_m);
      const areaRatio = Math.max(
        0.01,
        (currentThresholds.cell_size_m * currentThresholds.cell_size_m) / 100,
      );
      setMaxDensityPer100m2(
        Math.max(
          0.5,
          Math.min(10, Number((currentThresholds.unsafe_boulder_count / areaRatio).toFixed(1))),
        ),
      );
      setMinCoverage(
        (currentThresholds as { min_valid_coverage?: number }).min_valid_coverage ??
          currentThresholds.min_cell_coverage ??
          0.8,
      );
    } else {
      const defaults = ILLUSTRATIVE_PROFILES[activeProfile].defaults;
      setCellSizeM(defaults.cell_size_m);
      setCautionSizeM(defaults.caution_boulder_size_m);
      setUnsafeSizeM(defaults.unsafe_boulder_size_m);
      const areaRatio = Math.max(0.01, (defaults.cell_size_m * defaults.cell_size_m) / 100);
      setMaxDensityPer100m2(
        Math.max(
          0.5,
          Math.min(10, Number((defaults.unsafe_boulder_count / areaRatio).toFixed(1))),
        ),
      );
      setMinCoverage(defaults.min_cell_coverage);
    }
  }, [activeProfile, currentThresholds]);

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const safeUnsafeSize = Math.max(cautionSizeM, unsafeSizeM);
    const areaRatio = Math.max(0.01, (cellSizeM * cellSizeM) / 100);
    const unsafeCount = Math.max(1, Math.round(maxDensityPer100m2 * areaRatio));
    const cautionCount = Math.max(0, Math.min(unsafeCount, Math.ceil(unsafeCount * 0.4)));
    setUnsafeSizeM(safeUnsafeSize);
    onConfidenceCutoffChange?.(localConf);

    onApply({
      threshold_profile: profile,
      thresholds: {
        cell_size_m: cellSizeM,
        caution_boulder_size_m: cautionSizeM,
        unsafe_boulder_size_m: safeUnsafeSize,
        caution_boulder_count: cautionCount,
        unsafe_boulder_count: unsafeCount,
        caution_density_per_100m2: maxDensityPer100m2 * 0.4,
        unsafe_density_per_100m2: maxDensityPer100m2,
        min_valid_coverage: minCoverage,
        min_detection_confidence: localConf,
      },
    });
  }

  return (
    <div className="flex flex-col gap-4 lg:gap-3.5 text-sm lg:text-xs">
      <form onSubmit={handleSubmit} className="flex flex-col gap-3">
      <section className="ms-well flex flex-col gap-2 p-2.5">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h3 className="font-semibold text-slate-100">Screening profile</h3>
            <p className="mt-0.5 text-[10px] text-slate-400">Choose the vehicle thresholds to start from.</p>
          </div>
          <span className="font-mono text-[9px] px-1.5 py-0.5 rounded bg-amber-950/60 border border-amber-500/45 text-amber-300 uppercase">
            Unvalidated
          </span>
        </div>
        <div role="group" aria-label="Screening profile" className="grid grid-cols-3 gap-1 rounded-lg border border-slate-800 bg-[#090e20]/80 p-1">
          {(['lander', 'rover', 'custom'] as ThresholdProfile[]).map((option) => (
            <button
              key={option}
              type="button"
              aria-pressed={profile === option}
              onClick={() => changeProfile(option)}
              className={`min-h-9 rounded-md border px-2 py-1.5 capitalize transition-colors cursor-pointer ${
                profile === option
                  ? 'border-sky-400/45 bg-sky-500/15 text-sky-200 font-semibold'
                  : 'border-transparent text-slate-400 hover:bg-white/5 hover:text-slate-200'
              }`}
            >
              {option}
            </button>
          ))}
        </div>
      </section>

      <div className="flex items-center justify-between gap-2">
        <span className="font-mono text-xs lg:text-[10.5px] tracking-wider text-sky-300 uppercase">
          RiskGrid thresholds
        </span>
        <span className="font-mono text-[10px] text-slate-400 uppercase">{profile}</span>
      </div>

      <div className="ms-well p-4 lg:p-3.5 border-slate-700/70 rounded-xl lg:rounded-lg flex flex-col gap-4">
        {/* Max Safe Boulder Size */}
        <label className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between text-sm lg:text-xs">
            <span className="text-slate-100 lg:text-slate-200 font-medium">Max Safe Boulder Size</span>
            <span className="font-mono font-semibold text-emerald-400 tabular-nums">
              {cautionSizeM.toFixed(2)} m
            </span>
          </div>
          <input
            type="range"
            min={0.25}
            max={8.0}
            step={0.1}
            value={cautionSizeM}
            onChange={(e) => {
              const next = clampFinite(Number(e.target.value), 0.25, 8.0, 0.5);
              changeProfile('custom');
              setCautionSizeM(next);
              if (unsafeSizeM < next) setUnsafeSizeM(next);
            }}
            className="ms-slider w-full"
          />
        </label>

        {/* Unsafe Boulder Size */}
        <label className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between text-sm lg:text-xs">
            <span className="text-slate-100 lg:text-slate-200 font-medium">Unsafe Boulder Size</span>
            <span className="font-mono font-semibold text-rose-400 tabular-nums">
              {unsafeSizeM.toFixed(2)} m
            </span>
          </div>
          <input
            type="range"
            min={0.5}
            max={10.0}
            step={0.1}
            value={unsafeSizeM}
            onChange={(e) => {
              const next = clampFinite(Number(e.target.value), Math.max(cautionSizeM, 0.5), 10.0, Math.max(cautionSizeM, 1.0));
              changeProfile('custom');
              setUnsafeSizeM(next);
            }}
            className="ms-slider w-full"
          />
        </label>

        {/* Max Density (per 100 m²) */}
        <label className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between text-sm lg:text-xs">
            <span className="text-slate-100 lg:text-slate-200 font-medium">Max Density (per 100 m²)</span>
            <span className="font-mono font-semibold text-amber-300 tabular-nums">
              {maxDensityPer100m2.toFixed(1)} / 100 m²
            </span>
          </div>
          <input
            type="range"
            min={0.5}
            max={15.0}
            step={0.5}
            value={maxDensityPer100m2}
            onChange={(e) => {
              changeProfile('custom');
              setMaxDensityPer100m2(clampFinite(Number(e.target.value), 0.5, 15.0, 3.0));
            }}
            className="ms-slider w-full"
          />
        </label>

        {/* Confidence Cutoff */}
        <label className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between text-sm lg:text-xs">
            <span className="text-slate-100 lg:text-slate-200 font-medium">Confidence Cutoff</span>
            <span className="font-mono font-semibold text-sky-400 tabular-nums">
              {(localConf * 100).toFixed(1)}%
            </span>
          </div>
          <input
            type="range"
            min={0.1}
            max={0.9}
            step={0.05}
            value={localConf}
            onChange={(e) => {
              const next = clampFinite(Number(e.target.value), 0.1, 0.9, 0.25);
              setLocalConf(next);
              onConfidenceCutoffChange?.(next);
            }}
            className="ms-slider w-full"
          />
        </label>

        <button
          type="submit"
          disabled={disabled || isUpdating}
          className="w-full py-2 px-3 rounded-md border border-slate-600/80 bg-[#192642] hover:border-sky-400/70 hover:bg-[#101c31] text-slate-100 font-semibold text-xs inline-flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${isUpdating ? 'animate-spin' : ''}`} />
          <span>{isUpdating ? 'Recalculating RiskGrid…' : 'Apply & Recalculate RiskGrid'}</span>
        </button>
      </div>

      {updateError && (
        <p
          role="alert"
          className="text-[11px] text-rose-200 bg-rose-950/40 border border-rose-500/40 rounded px-2.5 py-2"
        >
          {updateError}
        </p>
      )}

      {updateSuccess && !updateError && (
        <p className="text-[11px] text-emerald-200 bg-emerald-950/35 border border-emerald-500/35 rounded px-2.5 py-2 flex items-center gap-1.5">
          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
          <span>RiskGrid recalculated from stored detections.</span>
        </p>
      )}
      </form>

      {/* Gemini Vehicle Threshold Chatbot */}
      <div className="ms-well p-3 border-slate-700/75 rounded-lg flex flex-col gap-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <Sparkles className="w-3.5 h-3.5 text-sky-400" />
            <span className="font-mono text-[10.5px] tracking-wider text-sky-300 uppercase">
              GEMINI VEHICLE ADVISOR
            </span>
          </div>
          <span className="font-mono text-[9.5px] px-1.5 py-0.5 rounded bg-sky-500/10 border border-sky-400/30 text-sky-300">
            AUTO · CACHED
          </span>
        </div>

        {/* Quick presets */}
        <div className="flex flex-wrap gap-1.5">
          {VEHICLE_QUICK_PROMPTS.map((preset) => (
            <button
              key={preset}
              type="button"
              disabled={isAskingBot}
              onClick={() => void handleAskVehicleBot(preset)}
              className="px-2 py-1 rounded border border-slate-700/80 bg-[#192642] hover:border-sky-400/60 hover:text-sky-200 text-[10.5px] text-slate-300 transition-colors cursor-pointer disabled:opacity-50"
            >
              {preset}
            </button>
          ))}
        </div>

        {/* Conversation thread */}
        <div className="max-h-56 overflow-y-auto flex flex-col gap-2 pr-1">
          {messages.map((msg) => (
            <div
              key={msg.id}
              className={`rounded-lg px-2.5 py-2 text-[11px] leading-relaxed ${
                msg.role === 'user'
                  ? 'bg-sky-500/15 border border-sky-400/30 text-sky-100 self-end max-w-[90%]'
                  : 'bg-[#08101e] border border-slate-700/70 text-slate-200'
              }`}
            >
              <div className="flex items-start gap-1.5">
                {msg.role === 'assistant' && (
                  <Bot className="w-3.5 h-3.5 text-sky-400 shrink-0 mt-0.5" />
                )}
                <div className="flex-1 min-w-0">
                  <p>{msg.content}</p>
                  {msg.recommendation && (
                    <div className="mt-2 pt-2 border-t border-slate-700/70 flex flex-col gap-1.5">
                      <div className="flex items-center justify-between gap-2 text-[10px] font-mono">
                        <span className="text-sky-300 font-semibold truncate">
                          {msg.recommendation.vehicle_name}
                        </span>
                        <span className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 uppercase shrink-0">
                          {msg.recommendation.vehicle_type} · {msg.recommendation.ground_clearance_m.toFixed(2)}m CLR
                        </span>
                      </div>
                      <div className="grid grid-cols-2 gap-1 text-[10px] font-mono">
                        <div className="px-2 py-1 rounded bg-emerald-500/10 border border-emerald-500/25 text-emerald-300 whitespace-nowrap truncate">
                          Safe ≤ {msg.recommendation.recommended_thresholds.caution_boulder_size_m.toFixed(2)} m
                        </div>
                        <div className="px-2 py-1 rounded bg-rose-500/10 border border-rose-500/25 text-rose-300 whitespace-nowrap truncate">
                          Unsafe ≥ {msg.recommendation.recommended_thresholds.unsafe_boulder_size_m.toFixed(2)} m
                        </div>
                        <div className="px-2 py-1 rounded bg-amber-500/10 border border-amber-500/25 text-amber-300 whitespace-nowrap truncate">
                          Density ≤ {msg.recommendation.max_density_per_100m2.toFixed(1)}/100m²
                        </div>
                        <div className="px-2 py-1 rounded bg-sky-500/10 border border-sky-500/25 text-sky-300 whitespace-nowrap truncate">
                          Conf ≥ {Math.round(msg.recommendation.recommended_thresholds.min_detection_confidence * 100)}%
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={disabled || isUpdating}
                        onClick={() => applyRecommendationToSliders(msg.recommendation!, true)}
                        className="mt-0.5 w-full py-1.5 px-2 rounded border border-sky-400/50 bg-sky-500/15 hover:bg-sky-500/25 text-sky-200 font-semibold text-[10.5px] transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                      >
                        {disabled
                          ? 'Loaded in Sliders (Run Scan First to Recalculate)'
                          : 'Apply Preset & Recalculate RiskGrid'}
                      </button>
                    </div>
                  )}
                </div>
              </div>
            </div>
          ))}

          {isAskingBot && (
            <div className="rounded-lg px-2.5 py-2 text-[11px] bg-[#08101e] border border-slate-700/70 text-slate-300 flex items-center gap-2">
              <Loader2 className="w-3.5 h-3.5 animate-spin text-sky-400" />
              <span>Querying Gemini for vehicle clearance &amp; hazard thresholds…</span>
            </div>
          )}
          <div ref={chatEndRef} />
        </div>

        {botError && (
          <div
            role="alert"
            className="text-[11px] text-rose-200 bg-rose-950/40 border border-rose-500/40 rounded px-2.5 py-2 flex flex-col gap-1.5 break-words overflow-hidden"
          >
            <p className="break-words">{botError}</p>
            {/429|quota/i.test(botError) && lastQuery && findOfflinePreset(lastQuery) && (
              <button
                type="button"
                onClick={handleUseOfflinePreset}
                className="self-start px-2 py-1 rounded border border-amber-400/50 bg-amber-500/15 hover:bg-amber-500/25 text-amber-200 font-mono text-[10px] cursor-pointer"
              >
                Load Offline Reference Preset ({lastQuery})
              </button>
            )}
          </div>
        )}

        {/* Chat prompt input */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleAskVehicleBot(chatInput);
          }}
          className="flex items-center gap-1.5"
        >
          <input
            type="text"
            value={chatInput}
            onChange={(e) => setChatInput(e.target.value)}
            placeholder="Enter rover or lander model…"
            disabled={isAskingBot}
            className="flex-1 min-w-0 px-2.5 py-1.5 rounded-md bg-[#10182d] border border-slate-700/80 text-slate-100 placeholder:text-slate-500 text-[11.5px] focus:outline-none focus:border-sky-400"
          />
          <button
            type="submit"
            disabled={isAskingBot || !chatInput.trim()}
            aria-label="Ask Gemini Vehicle Advisor"
            className="px-2.5 py-1.5 rounded-md bg-sky-500/20 border border-sky-400/50 hover:bg-sky-500/30 text-sky-200 transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed inline-flex items-center justify-center"
          >
            <Send className="w-3.5 h-3.5" />
          </button>
        </form>
      </div>
    </div>
  );
}
