import { useState } from 'react';
import {
  ArrowRight,
  ChevronDown,
  Compass,
  Cpu,
  Globe,
  ShieldCheck,
  Sliders,
  Sparkles,
  X,
} from 'lucide-react';
import { HeroMoonBackdrop } from '../../features/map/HeroMoonBackdrop';

const BG_VIDEO =
  'https://d8j0ntlcm91z4.cloudfront.net/user_38xzZboKViGWJOttwIXH07lWA1P/hf_20260511_230229_7c9bc431-46cf-489a-948d-e8144d8eb5d4.mp4';

interface CoverHeroPageProps {
  apiConnected: boolean | null;
  geminiConfigured?: boolean;
  sceneCount?: number;
  onOpenOrbit: () => void;
  onOpenSurface: () => void;
  onOpenMap: () => void;
  onOpenInput: () => void;
  onOpenThresholds: () => void;
  onOpenGemini: () => void;
  onOpenRover?: () => void;
  onOpenApiModal: () => void;
}

export function CoverHeroPage({
  apiConnected,
  geminiConfigured = false,
  sceneCount = 0,
  onOpenOrbit,
  onOpenSurface,
  onOpenMap,
  onOpenInput,
  onOpenThresholds,
  onOpenGemini,
  onOpenRover,
  onOpenApiModal,
}: CoverHeroPageProps) {
  const [discoverOpen, setDiscoverOpen] = useState(false);
  const [modulesOpen, setModulesOpen] = useState(false);

  return (
    <main id="cover-hero" className="relative min-h-[100dvh] w-full overflow-hidden bg-[#03060c] text-white">
      <video
        autoPlay
        muted
        loop
        playsInline
        src={BG_VIDEO}
        className="absolute inset-0 h-full w-full object-cover brightness-90 contrast-110 saturate-[0.75]"
        aria-hidden="true"
      />
      <div
        className="pointer-events-none absolute inset-0 bg-gradient-to-r from-[#03060c]/95 via-[#03060c]/65 to-[#03060c]/10"
        aria-hidden="true"
      />
      <div
        className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#03060c]/80 via-transparent to-[#03060c]/30"
        aria-hidden="true"
      />
      <HeroMoonBackdrop />
      <div
        className="pointer-events-none absolute inset-0 z-[15] mix-blend-lighten"
        style={{
          WebkitMaskImage:
            'radial-gradient(ellipse 36% 52% at 49% 76%, rgba(0,0,0,1) 38%, rgba(0,0,0,0.85) 62%, transparent 88%)',
          maskImage:
            'radial-gradient(ellipse 36% 52% at 49% 76%, rgba(0,0,0,1) 38%, rgba(0,0,0,0.85) 62%, transparent 88%)',
        }}
        aria-hidden="true"
      >
        <video
          autoPlay
          muted
          loop
          playsInline
          src={BG_VIDEO}
          className="h-full w-full object-cover brightness-105 contrast-125 saturate-[0.8]"
        />
      </div>

      <header className="absolute inset-x-0 top-0 z-30 h-[70px] border-b border-white/10 bg-[#080b11]/90 backdrop-blur-md">
        <div className="mx-auto flex h-full max-w-[1800px] items-center justify-between gap-4 px-5 sm:px-8 lg:px-12">
          <button
            type="button"
            onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
            className="flex shrink-0 items-center gap-3 text-left"
            aria-label="MoonSafe home"
          >
            <span className="flex h-9 w-9 items-center justify-center rounded-lg border border-blue-400/45 bg-blue-500/15 text-blue-400">
              <Globe className="h-5 w-5" />
            </span>
            <span className="font-mono text-sm font-bold tracking-[0.16em] text-white sm:text-base">
              MOONSAFE <span className="px-1 text-slate-500">//</span>{' '}
              <span className="text-blue-400">LRO NAC</span>
            </span>
          </button>

          <nav aria-label="Cover navigation" className="hidden items-center gap-7 lg:flex">
            <button
              type="button"
              onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
              className="text-sm font-semibold text-white transition hover:text-blue-300"
            >
              Explore
            </button>
            <div className="relative">
              <button
                type="button"
                aria-expanded={modulesOpen}
                onClick={() => setModulesOpen((open) => !open)}
                className="inline-flex items-center gap-1.5 text-sm font-semibold text-slate-300 transition hover:text-white"
              >
                Modules <ChevronDown className={`h-4 w-4 transition-transform ${modulesOpen ? 'rotate-180' : ''}`} />
              </button>
              {modulesOpen && (
                <div className="absolute left-1/2 top-10 w-64 -translate-x-1/2 rounded-xl border border-white/15 bg-[#08101e]/95 p-2 shadow-2xl backdrop-blur-xl">
                  {[
                    { label: 'Upload NAC raster', action: onOpenInput },
                    { label: 'Threshold controls', action: onOpenThresholds },
                    { label: 'Landing consensus', action: onOpenGemini },
                    { label: '3D surface relief', action: onOpenSurface },
                  ].map((item) => (
                    <button
                      key={item.label}
                      type="button"
                      onClick={() => {
                        setModulesOpen(false);
                        item.action();
                      }}
                      className="block w-full rounded-lg px-3 py-2.5 text-left text-xs font-medium text-slate-200 transition hover:bg-white/10 hover:text-white"
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              )}
            </div>
            <button
              type="button"
              onClick={onOpenOrbit}
              className="text-sm font-semibold text-slate-300 transition hover:text-white"
            >
              3D Orbit
            </button>
            <button
              type="button"
              onClick={onOpenMap}
              className="text-sm font-semibold text-slate-300 transition hover:text-white"
            >
              Hazard Map
            </button>
            <button
              type="button"
              onClick={() => setDiscoverOpen(true)}
              className="text-sm font-semibold text-slate-300 transition hover:text-white"
            >
              Architecture
            </button>
          </nav>

          <div className="flex shrink-0 items-center gap-2.5">
            <button
              type="button"
              onClick={onOpenApiModal}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-700/80 bg-[#111722] px-3 py-2 font-mono text-[10px] text-slate-200 transition hover:border-sky-400/50 sm:text-xs"
            >
              <span className={`h-2 w-2 rounded-full ${apiConnected ? 'bg-emerald-400' : 'bg-amber-400'}`} />
              API {apiConnected ? 'LIVE' : 'SETUP'}
            </button>
            <button
              type="button"
              onClick={onOpenMap}
              className="hidden items-center gap-2 rounded-lg bg-[#2786f8] px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-[#4097ff] sm:inline-flex"
            >
              Open Mapper <ArrowRight className="h-4 w-4" />
            </button>
          </div>
        </div>
      </header>

      <section className="absolute inset-x-0 top-[17%] z-20 px-6 pb-8 sm:top-[18%] sm:px-10 lg:left-[4.2%] lg:right-auto lg:top-[23%] lg:w-[min(660px,58vw)] lg:px-0 xl:left-[4.2%]">
        <div className="flex flex-col items-start text-left">
          <div className="mb-6 inline-flex items-center gap-2.5 rounded-full border border-sky-500/40 bg-black/35 px-4 py-2 font-mono text-[10px] font-semibold uppercase tracking-[0.2em] text-sky-300 backdrop-blur-sm sm:text-xs">
            <span className="h-2 w-2 rounded-full bg-sky-400 shadow-[0_0_12px_rgba(56,189,248,0.8)]" />
            NASA LRO NAC // Planetary Surface Autonomy
          </div>

          <h1 className="max-w-[620px] text-[3.3rem] font-bold leading-[0.98] tracking-[-0.045em] text-white drop-shadow-[0_3px_24px_rgba(0,0,0,0.6)] sm:text-7xl lg:text-[4.7rem]">
            Lunar Hazard
            <br />
            Screening
          </h1>

          <p className="mt-5 max-w-[620px] text-base leading-relaxed text-slate-200 sm:text-xl lg:text-[21px]">
            Autonomous LRO NAC boulder detection, slope thresholds, and safe landing zone mapping.
          </p>

          <div className="mt-8 grid w-full max-w-[580px] grid-cols-3 gap-3 sm:mt-10 sm:gap-8">
            <div>
              <div className="font-mono text-3xl font-semibold tracking-tight text-[#328cff] sm:text-5xl">0.50</div>
              <div className="mt-1 text-[10px] font-semibold leading-tight text-white sm:text-sm">m/px NAC GSD</div>
            </div>
            <div>
              <div className="font-mono text-3xl font-semibold tracking-tight text-[#328cff] sm:text-5xl">512</div>
              <div className="mt-1 text-[10px] font-semibold leading-tight text-white sm:text-sm">px Sliced YOLO</div>
            </div>
            <div>
              <div className="font-mono text-3xl font-semibold tracking-tight text-[#328cff] sm:text-5xl">&lt;50%</div>
              <div className="mt-1 text-[10px] font-semibold leading-tight text-white sm:text-sm">Auto-Divert Failsafe</div>
            </div>
          </div>

          <div className="mt-8 flex w-full max-w-[620px] flex-col gap-3 sm:mt-10 sm:flex-row sm:items-center">
            <button
              type="button"
              onClick={onOpenMap}
              className="inline-flex min-h-14 flex-1 items-center justify-center gap-3 rounded-xl bg-[#2786f8] px-6 py-3 text-base font-semibold text-white shadow-[0_12px_38px_rgba(39,134,248,0.24)] transition hover:bg-[#4097ff] sm:min-h-16 sm:text-lg"
            >
              <span>Open Hazard Mapper</span>
              <ArrowRight className="h-5 w-5" />
            </button>
            {onOpenRover && (
              <button
                type="button"
                onClick={onOpenRover}
                className="inline-flex min-h-12 items-center justify-center gap-2 rounded-xl border border-white/20 bg-black/35 px-5 py-3 text-sm font-semibold text-slate-100 backdrop-blur-sm transition hover:border-sky-300/50 hover:bg-white/10 sm:min-h-14"
              >
                <Compass className="h-4 w-4 text-sky-400" />
                <span>Rover Guard</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setDiscoverOpen(true)}
              className="inline-flex min-h-12 items-center justify-center gap-2 rounded-xl border border-white/15 bg-black/25 px-5 py-3 text-sm font-semibold text-slate-200 backdrop-blur-sm transition hover:border-white/35 hover:bg-white/10 sm:min-h-14"
            >
              <Sparkles className="h-4 w-4 text-sky-400" />
              <span>How It Works</span>
            </button>
          </div>

          <p className="mt-6 max-w-xl font-mono text-[10px] leading-relaxed text-slate-400 sm:text-xs">
            Research prototype hazard screening system — not flight-certified landing guidance.
          </p>
        </div>
      </section>

      {discoverOpen && (
        <div
          className="fixed inset-0 z-40 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
          onClick={() => setDiscoverOpen(false)}
        >
          <div
            className="w-full max-w-3xl rounded-2xl border border-white/15 bg-[#08101e]/95 p-5 shadow-2xl sm:p-7"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-4">
              <div>
                <p className="font-mono text-[10px] uppercase tracking-[0.2em] text-sky-300">MoonSafe · Screening workflow</p>
                <h2 className="mt-1 text-xl font-semibold text-white sm:text-2xl">Lunar terrain screening</h2>
              </div>
              <button
                type="button"
                onClick={() => setDiscoverOpen(false)}
                aria-label="Close how it works"
                className="rounded-lg p-2 text-slate-400 transition hover:bg-white/10 hover:text-white"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="mt-5 grid gap-3 sm:grid-cols-3">
              <div className="rounded-xl border border-white/10 bg-white/[0.04] p-4">
                <Cpu className="h-5 w-5 text-sky-300" />
                <h3 className="mt-3 text-sm font-semibold text-white">Detect boulders</h3>
                <p className="mt-1 text-xs leading-relaxed text-slate-300">YOLO screening and RiskGrid summarize visible terrain hazards.</p>
              </div>
              <div className="rounded-xl border border-white/10 bg-white/[0.04] p-4">
                <Sliders className="h-5 w-5 text-sky-300" />
                <h3 className="mt-3 text-sm font-semibold text-white">Review thresholds</h3>
                <p className="mt-1 text-xs leading-relaxed text-slate-300">Adjust the screening profile and inspect mapped hazard layers.</p>
              </div>
              <div className="rounded-xl border border-white/10 bg-white/[0.04] p-4">
                <ShieldCheck className="h-5 w-5 text-emerald-300" />
                <h3 className="mt-3 text-sm font-semibold text-white">Review candidates</h3>
                <p className="mt-1 text-xs leading-relaxed text-slate-300">Optional Gemini advice can assess terrain context when configured.</p>
              </div>
            </div>

            <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-white/10 pt-4">
              <div className="flex flex-wrap gap-3 font-mono text-[11px] text-slate-400">
                <span>Scenes loaded: {sceneCount}</span>
                <span className={geminiConfigured ? 'text-emerald-300' : 'text-amber-300'}>
                  Gemini: {geminiConfigured ? 'Ready' : 'Not configured'}
                </span>
              </div>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setDiscoverOpen(false);
                    onOpenInput();
                  }}
                  className="rounded-lg border border-white/20 px-4 py-2 text-xs font-medium text-white transition hover:bg-white/10"
                >
                  Upload a scene
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setDiscoverOpen(false);
                    onOpenGemini();
                  }}
                  className="inline-flex items-center gap-2 rounded-lg bg-sky-500 px-4 py-2 text-xs font-semibold text-white transition hover:bg-sky-400"
                >
                  <span>Open landing consensus</span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}
