import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Loader2,
  ShieldAlert,
  Sparkles,
  Target,
} from 'lucide-react';
import type {
  GeminiStatus,
  LandingAdvice,
  LandingCandidate,
} from '../../app/types/contracts';
import { clampFinite } from './coordinates';
import type { LandingAdvisoryPayload } from './types';

interface LandingAdvisorPanelProps {
  disabled: boolean;
  gsdKnown: boolean;
  defaultPadDiameter: number;
  geminiStatus: GeminiStatus | null;
  advice: LandingAdvice | null;
  selectedCandidateId: string | null;
  isLoading: boolean;
  error: string | null;
  onRunConsensus: (payload: LandingAdvisoryPayload) => void;
  onSelectCandidate: (candidate: LandingCandidate) => void;
}

const VERDICT_BADGE: Record<
  LandingCandidate['final_verdict'],
  { label: string; className: string }
> = {
  joint_recommended: {
    label: 'JOINT SAFE',
    className: 'text-[#65b995] border-[#5bb58b]/40 bg-[#5bb58b]/12',
  },
  conditional: {
    label: 'CONDITIONAL',
    className: 'text-[#e3b35c] border-[#dda84d]/40 bg-[#dda84d]/12',
  },
  unsafe: {
    label: 'VETO / UNSAFE',
    className: 'text-[#eb9d94] border-[#dc685c]/40 bg-[#dc685c]/12',
  },
};

export function LandingAdvisorPanel({
  disabled,
  gsdKnown,
  defaultPadDiameter,
  geminiStatus,
  advice,
  selectedCandidateId,
  isLoading,
  error,
  onRunConsensus,
  onSelectCandidate,
}: LandingAdvisorPanelProps) {
  const unit: 'm' | 'px' = gsdKnown ? 'm' : 'px';
  const [padDiameter, setPadDiameter] = useState<number>(defaultPadDiameter);
  const [mlWeight, setMlWeight] = useState<number>(0.55);

  useEffect(() => {
    setPadDiameter(defaultPadDiameter);
  }, [defaultPadDiameter]);

  const serverConfigured = geminiStatus?.configured ?? false;
  const geminiWeightPct = Math.round((1 - mlWeight) * 100);
  const mlWeightPct = Math.round(mlWeight * 100);

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    onRunConsensus({
      pad_diameter: padDiameter,
      unit,
      num_candidates: 3,
      ml_weight: Number(mlWeight.toFixed(2)),
    });
  }

  return (
    <div className="flex flex-col gap-3 text-xs">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-[#efece3] font-semibold">
          <Sparkles className="w-3.5 h-3.5 text-[var(--ms-accent)]" />
          <span>Joint ML + Gemini Landing AI</span>
        </div>
        <span
          className={`text-[10px] font-mono px-1.5 py-0.5 rounded border ${
            serverConfigured
              ? 'text-[#65b995] border-[#5bb58b]/35 bg-[#5bb58b]/10'
              : 'text-[#38bdf8] border-[#38bdf8]/35 bg-[#38bdf8]/10'
          }`}
        >
          {serverConfigured ? 'Auto ready · Gemini' : 'Auto · RiskGrid fallback'}
        </span>
      </div>

      <p className="text-[11px] text-[#a8a498] leading-relaxed">
        YOLOv8n + RiskGrid proposes top boulder-clear zones; Gemini reviews image cues such as
        crater rims and shadowed walls. It does not calculate slope angles; treat both votes as
        screening guidance. Either model can veto a candidate.
      </p>

      <form onSubmit={handleSubmit} className="ms-well p-3 flex flex-col gap-2.5">
        <label className="flex flex-col gap-1 text-[11px] text-[#a8a498]">
          <span>Pad Diameter ({unit})</span>
          <select
            value={padDiameter}
            onChange={(e) =>
              setPadDiameter(clampFinite(Number(e.target.value), 1, 1000, defaultPadDiameter))
            }
            disabled={disabled || isLoading}
            className="ms-input py-1 px-2 text-xs font-mono"
          >
            {gsdKnown ? (
              <>
                <option value={15}>Ø 15 m</option>
                <option value={25}>Ø 25 m</option>
                <option value={50}>Ø 50 m</option>
                <option value={100}>Ø 100 m</option>
              </>
            ) : (
              <>
                <option value={48}>Ø 48 px</option>
                <option value={96}>Ø 96 px</option>
                <option value={160}>Ø 160 px</option>
              </>
            )}
          </select>
        </label>

        <label className="flex flex-col gap-1 text-[11px] text-[#a8a498]">
          <div className="flex items-center justify-between font-mono tabular-nums">
            <span>ML Weight {mlWeightPct.toFixed(1)}%</span>
            <span className="text-[var(--ms-accent)]">
              Gemini Weight {geminiWeightPct.toFixed(1)}%
            </span>
          </div>
          <input
            type="range"
            min={0.2}
            max={0.8}
            step={0.05}
            value={mlWeight}
            onChange={(e) => setMlWeight(clampFinite(Number(e.target.value), 0.2, 0.8, 0.55))}
            disabled={disabled || isLoading}
            className="accent-[#d9905b]"
          />
        </label>

        <div className="flex items-center justify-end gap-2 pt-0.5">
          <button
            type="submit"
            disabled={disabled || isLoading}
            className="ms-btn-primary text-xs py-1.5 px-3"
          >
            {isLoading ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>Evaluating Terrain…</span>
              </>
            ) : (
              <>
                <Sparkles className="w-3.5 h-3.5" />
                <span>{advice ? 'Re-run Consensus' : 'Auto-Evaluate Landing AI'}</span>
              </>
            )}
          </button>
        </div>
      </form>

      {error && !advice && !/not\s*found|404|gemini_api_key/i.test(error) && (
        <div
          role="alert"
          className="rounded border border-[#dc685c]/40 bg-[#2a1513] p-2.5 text-[11px] text-[#f2b5ae] leading-relaxed flex items-start gap-2"
        >
          <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      {advice && (
        <div className="flex flex-col gap-2.5">
          {/* Joint Consensus Summary */}
          <div className="ms-well p-3 border-[var(--ms-accent)]/40 flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-[#efece3] inline-flex items-center gap-1.5">
                {advice.consensus_status === 'joint_recommended' ? (
                  <CheckCircle2 className="w-3.5 h-3.5 text-[#5bb58b]" />
                ) : (
                  <ShieldAlert className="w-3.5 h-3.5 text-[#e3b35c]" />
                )}
                <span>
                  {advice.consensus_status === 'joint_recommended'
                    ? `Joint Pick: ${advice.joint_winner_id}`
                    : advice.consensus_status === 'conditional_consensus'
                      ? `Conditional Pick: ${advice.joint_winner_id}`
                      : 'No Mutually Safe Zone'}
                </span>
              </span>
              <span className="font-mono text-[10px] text-[#737067]">{advice.gemini_model}</span>
            </div>

            {advice.decision_changed_by_gemini && (
              <div className="rounded bg-[#251f14] border border-[#dda84d]/35 px-2 py-1.5 text-[11px] text-[#ecd3a1]">
                Gemini changed ML&apos;s solo winner ({advice.ml_solo_winner_id} →{' '}
                {advice.joint_winner_id}) after macro-terrain inspection.
              </div>
            )}

            <div className="grid grid-cols-3 gap-1.5 text-[10px] font-mono tabular-nums pt-0.5">
              <div className="rounded bg-[var(--ms-bg-surface)] px-2 py-1">
                <div className="text-[#737067]">ML Solo</div>
                <div className="text-[#4cc9f0] font-semibold">{advice.ml_solo_winner_id ?? '—'}</div>
              </div>
              <div className="rounded bg-[var(--ms-bg-surface)] px-2 py-1">
                <div className="text-[#737067]">Gemini Solo</div>
                <div className="text-[#d9905b] font-semibold">
                  {advice.gemini_solo_winner_id ?? '—'}
                </div>
              </div>
              <div className="rounded bg-[var(--ms-bg-surface)] px-2 py-1">
                <div className="text-[#737067]">Joint Pick</div>
                <div className="text-[#65b995] font-semibold">{advice.joint_winner_id ?? '—'}</div>
              </div>
            </div>

            {advice.engine_throttle_advisory &&
              advice.autonomous_action &&
              advice.autonomous_action !== 'NOMINAL' && (
                <div
                  className={`rounded border px-2 py-1.5 text-[10.5px] font-mono ${
                    advice.autonomous_action === 'AUTO_THROTTLE_DOWN_HOVER_HOLD'
                      ? 'bg-rose-950/90 border-[#d83933] text-rose-100'
                      : 'bg-amber-950/80 border-amber-400/70 text-amber-100'
                  }`}
                >
                  <div className="font-bold">{advice.engine_throttle_advisory}</div>
                  {advice.auto_selected_safe_zone && (
                    <div className="text-[#10b981] mt-0.5">
                      Auto-Selected Safe Zone: {advice.auto_selected_safe_zone.candidate_id} (
                      {advice.auto_selected_safe_zone.safe_pct?.toFixed(0) ?? '--'}% safe)
                    </div>
                  )}
                </div>
              )}

            {advice.scene_terrain_summary && (
              <p className="text-[11px] text-[#c8c4b8] leading-relaxed">
                {advice.scene_terrain_summary}
              </p>
            )}
          </div>

          {/* Ranked Joint Candidate Cards */}
          <div className="flex flex-col gap-2">
            {advice.candidates.map((cand) => {
              const badge = VERDICT_BADGE[cand.final_verdict];
              const isSelected = selectedCandidateId === cand.candidate_id;
              return (
                <button
                  key={cand.candidate_id}
                  type="button"
                  onClick={() => onSelectCandidate(cand)}
                  className={`text-left ms-well p-2.5 transition-colors cursor-pointer flex flex-col gap-2 ${
                    isSelected
                      ? 'border-[var(--ms-accent)] bg-[var(--ms-bg-elevated)]'
                      : 'hover:border-[var(--ms-border-strong)]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 font-mono">
                      <Target className="w-3.5 h-3.5 text-[var(--ms-accent)]" />
                      <span className="font-semibold text-[#efece3]">
                        #{cand.joint_rank} {cand.candidate_id}
                      </span>
                      <span className="text-[10px] text-[#737067]">(ML #{cand.ml_rank})</span>
                    </div>
                    <span
                      className={`text-[10px] font-mono px-1.5 py-0.5 rounded border ${badge.className}`}
                    >
                      {cand.vetoed_by
                        ? `VETO: ${cand.vetoed_by.toUpperCase()}`
                        : badge.label}
                    </span>
                  </div>

                  {/* Dual Model Score Bars */}
                  <div className="grid grid-cols-3 gap-2 text-[10px] font-mono tabular-nums">
                    <div>
                      <div className="flex justify-between text-[#a8a498]">
                        <span>ML</span>
                        <span>{cand.ml_score.toFixed(0)}</span>
                      </div>
                      <div className="h-1.5 rounded-full bg-[var(--ms-bg-surface)] overflow-hidden mt-0.5">
                        <div
                          className="h-full bg-[#4cc9f0]"
                          style={{ width: `${Math.min(100, Math.max(0, cand.ml_score))}%` }}
                        />
                      </div>
                    </div>
                    <div>
                      <div className="flex justify-between text-[#a8a498]">
                        <span>Gemini</span>
                        <span>{cand.gemini_score.toFixed(0)}</span>
                      </div>
                      <div className="h-1.5 rounded-full bg-[var(--ms-bg-surface)] overflow-hidden mt-0.5">
                        <div
                          className="h-full bg-[#d9905b]"
                          style={{ width: `${Math.min(100, Math.max(0, cand.gemini_score))}%` }}
                        />
                      </div>
                    </div>
                    <div>
                      <div className="flex justify-between text-[#efece3] font-semibold">
                        <span>Joint</span>
                        <span>{cand.joint_score.toFixed(1)}</span>
                      </div>
                      <div className="h-1.5 rounded-full bg-[var(--ms-bg-surface)] overflow-hidden mt-0.5">
                        <div
                          className={`h-full ${
                            cand.final_verdict === 'joint_recommended'
                              ? 'bg-[#5bb58b]'
                              : cand.final_verdict === 'conditional'
                                ? 'bg-[#dda84d]'
                                : 'bg-[#dc685c]'
                          }`}
                          style={{ width: `${Math.min(100, Math.max(0, cand.joint_score))}%` }}
                        />
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap gap-x-3 gap-y-1 text-[10px] font-mono text-[#737067] tabular-nums">
                    <span>boulders:{cand.boulders_inside}</span>
                    <span>ring:{cand.boulders_nearby_buffer}</span>
                    <span>crater:{cand.crater_hazard}</span>
                    <span>slope:{cand.slope_shadow_risk}</span>
                    {cand.terrain_type && <span className="text-[#a8a498]">{cand.terrain_type}</span>}
                  </div>

                  {cand.visual_hazards.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {cand.visual_hazards.map((hz) => (
                        <span
                          key={hz}
                          className="px-1.5 py-0.5 rounded bg-[#dc685c]/10 border border-[#dc685c]/30 font-mono text-[10px] text-[#eb9d94]"
                        >
                          {hz}
                        </span>
                      ))}
                    </div>
                  )}

                  <p className="text-[11px] text-[#b7b3a8] leading-snug">{cand.gemini_reasoning}</p>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
