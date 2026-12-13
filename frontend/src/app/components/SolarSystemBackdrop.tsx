import { useEffect, useRef, useState } from 'react';
import { Orbit, Pause, Play, Sparkles } from 'lucide-react';

interface PlanetSpec {
  id: string;
  name: string;
  au: number;
  auLabel: string;
  orbitFactor: number;
  radiusPx: number;
  speedRadPerSec: number;
  phase: number;
  color: string;
  glowColor: string;
  note: string;
  hasRings?: boolean;
  isEarth?: boolean;
}

const SOLAR_PLANETS: ReadonlyArray<PlanetSpec> = [
  {
    id: 'mercury',
    name: 'Mercury',
    au: 0.39,
    auLabel: '0.39 AU',
    orbitFactor: 0.14,
    radiusPx: 3.4,
    speedRadPerSec: 0.42,
    phase: 0.8,
    color: '#b8aa99',
    glowColor: 'rgba(184, 170, 153, 0.35)',
    note: 'Innermost rocky orbit · 88d period',
  },
  {
    id: 'venus',
    name: 'Venus',
    au: 0.72,
    auLabel: '0.72 AU',
    orbitFactor: 0.21,
    radiusPx: 5.0,
    speedRadPerSec: 0.26,
    phase: 2.35,
    color: '#ebd39e',
    glowColor: 'rgba(235, 211, 158, 0.4)',
    note: 'Dense CO₂ shroud · 225d period',
  },
  {
    id: 'earth',
    name: 'Earth & Luna',
    au: 1.0,
    auLabel: '1.00 AU',
    orbitFactor: 0.3,
    radiusPx: 6.2,
    speedRadPerSec: 0.17,
    phase: 5.55,
    color: '#38bdf8',
    glowColor: 'rgba(56, 189, 248, 0.7)',
    note: 'Artemis / LRO NAC Orbital Corridor · 0.50 m/px target',
    isEarth: true,
  },
  {
    id: 'mars',
    name: 'Mars',
    au: 1.52,
    auLabel: '1.52 AU',
    orbitFactor: 0.39,
    radiusPx: 4.5,
    speedRadPerSec: 0.11,
    phase: 3.7,
    color: '#d83933',
    glowColor: 'rgba(216, 57, 51, 0.55)',
    note: 'Basalt-regolith analog · 687d period',
  },
  {
    id: 'jupiter',
    name: 'Jupiter',
    au: 5.2,
    auLabel: '5.20 AU',
    orbitFactor: 0.57,
    radiusPx: 11.2,
    speedRadPerSec: 0.055,
    phase: 1.15,
    color: '#d8a675',
    glowColor: 'rgba(216, 166, 117, 0.42)',
    note: 'Gas giant · 11.86y period',
  },
  {
    id: 'saturn',
    name: 'Saturn',
    au: 9.58,
    auLabel: '9.58 AU',
    orbitFactor: 0.71,
    radiusPx: 9.2,
    speedRadPerSec: 0.036,
    phase: 4.55,
    color: '#e5ca91',
    glowColor: 'rgba(229, 202, 145, 0.45)',
    note: 'Ringed giant · 29.4y period',
    hasRings: true,
  },
  {
    id: 'uranus',
    name: 'Uranus',
    au: 19.2,
    auLabel: '19.2 AU',
    orbitFactor: 0.84,
    radiusPx: 6.4,
    speedRadPerSec: 0.022,
    phase: 2.05,
    color: '#7dd3fc',
    glowColor: 'rgba(125, 211, 252, 0.4)',
    note: 'Ice giant · 84y period',
  },
  {
    id: 'neptune',
    name: 'Neptune',
    au: 30.1,
    auLabel: '30.1 AU',
    orbitFactor: 0.96,
    radiusPx: 6.1,
    speedRadPerSec: 0.015,
    phase: 0.25,
    color: '#3b82f6',
    glowColor: 'rgba(59, 130, 246, 0.48)',
    note: 'Outer heliosphere · 165y period',
  },
];

interface StarPoint {
  nx: number;
  ny: number;
  size: number;
  alpha: number;
  twinkleSpeed: number;
  phase: number;
}

interface AsteroidParticle {
  orbitRatio: number;
  angle: number;
  speed: number;
  size: number;
  alpha: number;
}

interface HoveredPlanetState {
  planet: PlanetSpec;
  x: number;
  y: number;
}

export interface SolarSystemBackdropProps {
  /** Enable full standalone interactive mode controls (pause, Earth-Luna shortcut CTA). */
  interactive?: boolean;
  /** Show top-right floating telemetry HUD chips. */
  showHud?: boolean;
  /** Optional callback to launch sample lunar screening or switch to 2D Hazard Map. */
  onEnterLunarScreening?: () => void;
  /** Optional indicator when a raster scene is currently loaded in 2D map. */
  hasActiveScene?: boolean;
}

function buildStarfield(count: number): StarPoint[] {
  let seed = 133742;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  return Array.from({ length: count }, () => ({
    nx: rand(),
    ny: rand(),
    size: 0.55 + rand() * 1.45,
    alpha: 0.22 + rand() * 0.65,
    twinkleSpeed: 0.7 + rand() * 1.8,
    phase: rand() * Math.PI * 2,
  }));
}

function buildAsteroidBelt(count: number): AsteroidParticle[] {
  let seed = 902107;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  return Array.from({ length: count }, () => ({
    orbitRatio: 0.44 + rand() * 0.085,
    angle: rand() * Math.PI * 2,
    speed: 0.04 + rand() * 0.035,
    size: 0.65 + rand() * 1.2,
    alpha: 0.22 + rand() * 0.45,
  }));
}

const STARS = buildStarfield(240);
const ASTEROIDS = buildAsteroidBelt(320);
const ORBIT_TILT_Y = 0.6;

/**
 * Interactive 2D/2.5D Solar System Orbital Canvas serving both as the rich space backdrop
 * on the unscreened 2D Hazard Map stage and as the standalone SOLAR SYSTEM view mode.
 */
export function SolarSystemBackdrop({
  interactive = false,
  showHud = true,
  onEnterLunarScreening,
  hasActiveScene = false,
}: SolarSystemBackdropProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [paused, setPaused] = useState(false);
  const [hovered, setHovered] = useState<HoveredPlanetState | null>(null);
  const planetScreenPosRef = useRef<Array<{ planet: PlanetSpec; x: number; y: number; r: number }>>(
    [],
  );
  const elapsedRef = useRef(0);
  const pausedRef = useRef(paused);

  useEffect(() => {
    pausedRef.current = paused;
  }, [paused]);

  useEffect(() => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let width = container.clientWidth || 1200;
    let height = container.clientHeight || 720;
    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = Math.max(320, container.clientWidth || 1200);
      height = Math.max(240, container.clientHeight || 720);
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();

    const observer =
      typeof ResizeObserver !== 'undefined' ? new ResizeObserver(resize) : null;
    observer?.observe(container);

    let rafId = 0;
    let lastTs = performance.now();

    const drawFrame = (now: number) => {
      const dt = Math.min(0.05, Math.max(0, (now - lastTs) / 1000));
      lastTs = now;
      if (!pausedRef.current) {
        elapsedRef.current += dt;
      }
      const t = elapsedRef.current;

      // 1. Deep space starfield background (#03060d)
      ctx.fillStyle = '#03060d';
      ctx.fillRect(0, 0, width, height);

      const cx = width * 0.5;
      const cy = height * 0.52;
      const maxRx = Math.min(width * 0.47, (height * 0.45) / ORBIT_TILT_Y);

      // Faint galactic core haze
      const nebula = ctx.createRadialGradient(cx, cy, maxRx * 0.04, cx, cy, maxRx * 1.15);
      nebula.addColorStop(0, 'rgba(251, 146, 60, 0.09)');
      nebula.addColorStop(0.28, 'rgba(14, 116, 144, 0.07)');
      nebula.addColorStop(0.7, 'rgba(15, 23, 42, 0.04)');
      nebula.addColorStop(1, 'rgba(3, 6, 13, 0)');
      ctx.fillStyle = nebula;
      ctx.fillRect(0, 0, width, height);

      for (let i = 0; i < STARS.length; i += 1) {
        const s = STARS[i];
        const twinkle = 0.7 + 0.3 * Math.sin(t * s.twinkleSpeed + s.phase);
        ctx.fillStyle = `rgba(226, 232, 240, ${(s.alpha * twinkle).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(s.nx * width, s.ny * height, s.size, 0, Math.PI * 2);
        ctx.fill();
      }

      // 2. Dashed AU orbital rings
      ctx.save();
      for (let i = 0; i < SOLAR_PLANETS.length; i += 1) {
        const p = SOLAR_PLANETS[i];
        const rx = maxRx * p.orbitFactor;
        const ry = rx * ORBIT_TILT_Y;
        const isCorridor = Boolean(p.isEarth);

        ctx.beginPath();
        ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
        if (isCorridor) {
          ctx.setLineDash([7, 5]);
          ctx.strokeStyle = 'rgba(56, 189, 248, 0.52)';
          ctx.lineWidth = 1.45;
        } else {
          ctx.setLineDash([4, 6]);
          ctx.strokeStyle = 'rgba(148, 163, 184, 0.2)';
          ctx.lineWidth = 1;
        }
        ctx.stroke();

        // Subtle AU ring tick label on upper-right quadrant
        if (rx > 54) {
          ctx.setLineDash([]);
          ctx.font = '500 9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
          ctx.fillStyle = isCorridor ? 'rgba(125, 211, 252, 0.82)' : 'rgba(148, 163, 184, 0.5)';
          const labelAngle = -Math.PI * 0.22;
          const lx = cx + Math.cos(labelAngle) * rx + 4;
          const ly = cy + Math.sin(labelAngle) * ry - 3;
          ctx.fillText(p.auLabel, lx, ly);
        }
      }
      ctx.restore();

      // 3. Highlighted Earth–Luna Artemis/LRO orbital corridor arc
      const earthSpec = SOLAR_PLANETS[2];
      const earthRx = maxRx * earthSpec.orbitFactor;
      const earthRy = earthRx * ORBIT_TILT_Y;
      const earthAngle = earthSpec.phase + t * earthSpec.speedRadPerSec;

      ctx.save();
      ctx.beginPath();
      ctx.ellipse(cx, cy, earthRx, earthRy, 0, earthAngle - 0.65, earthAngle + 0.35);
      const corridorGrad = ctx.createLinearGradient(
        cx + Math.cos(earthAngle - 0.65) * earthRx,
        cy + Math.sin(earthAngle - 0.65) * earthRy,
        cx + Math.cos(earthAngle) * earthRx,
        cy + Math.sin(earthAngle) * earthRy,
      );
      corridorGrad.addColorStop(0, 'rgba(56, 189, 248, 0)');
      corridorGrad.addColorStop(0.65, 'rgba(56, 189, 248, 0.65)');
      corridorGrad.addColorStop(1, 'rgba(216, 57, 51, 0.9)');
      ctx.strokeStyle = corridorGrad;
      ctx.lineWidth = 2.6;
      ctx.stroke();
      ctx.restore();

      // 4. Asteroid belt particles (2.2 AU – 3.3 AU)
      for (let i = 0; i < ASTEROIDS.length; i += 1) {
        const a = ASTEROIDS[i];
        const ang = a.angle + t * a.speed;
        const rx = maxRx * a.orbitRatio;
        const ry = rx * ORBIT_TILT_Y;
        const ax = cx + Math.cos(ang) * rx;
        const ay = cy + Math.sin(ang) * ry;
        ctx.fillStyle = `rgba(148, 163, 184, ${a.alpha.toFixed(2)})`;
        ctx.fillRect(ax, ay, a.size, a.size);
      }

      // 5. Glowing Radial Sun at heliocentric origin
      const sunR = Math.max(14, Math.min(24, maxRx * 0.055));
      const corona = ctx.createRadialGradient(cx, cy, sunR * 0.15, cx, cy, sunR * 4.4);
      corona.addColorStop(0, 'rgba(255, 251, 235, 0.98)');
      corona.addColorStop(0.22, 'rgba(251, 191, 36, 0.72)');
      corona.addColorStop(0.5, 'rgba(234, 88, 12, 0.24)');
      corona.addColorStop(1, 'rgba(234, 88, 12, 0)');
      ctx.fillStyle = corona;
      ctx.beginPath();
      ctx.arc(cx, cy, sunR * 4.4, 0, Math.PI * 2);
      ctx.fill();

      const sunCore = ctx.createRadialGradient(cx - sunR * 0.2, cy - sunR * 0.2, 1, cx, cy, sunR);
      sunCore.addColorStop(0, '#fffbeb');
      sunCore.addColorStop(0.6, '#fbbf24');
      sunCore.addColorStop(1, '#ea580c');
      ctx.fillStyle = sunCore;
      ctx.beginPath();
      ctx.arc(cx, cy, sunR, 0, Math.PI * 2);
      ctx.fill();

      // 6. Planets + Saturn rings + Earth–Luna corridor marker
      const screenCoords: Array<{ planet: PlanetSpec; x: number; y: number; r: number }> = [];

      for (let i = 0; i < SOLAR_PLANETS.length; i += 1) {
        const p = SOLAR_PLANETS[i];
        const ang = p.phase + t * p.speedRadPerSec;
        const rx = maxRx * p.orbitFactor;
        const ry = rx * ORBIT_TILT_Y;
        const px = cx + Math.cos(ang) * rx;
        const py = cy + Math.sin(ang) * ry;
        screenCoords.push({ planet: p, x: px, y: py, r: p.radiusPx });

        // Glow halo
        const glow = ctx.createRadialGradient(px, py, 0, px, py, p.radiusPx * 3.1);
        glow.addColorStop(0, p.glowColor);
        glow.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = glow;
        ctx.beginPath();
        ctx.arc(px, py, p.radiusPx * 3.1, 0, Math.PI * 2);
        ctx.fill();

        // Saturn rings behind/around disc
        if (p.hasRings) {
          ctx.save();
          ctx.translate(px, py);
          ctx.rotate(-0.34);
          ctx.beginPath();
          ctx.ellipse(0, 0, p.radiusPx * 2.35, p.radiusPx * 0.68, 0, 0, Math.PI * 2);
          ctx.strokeStyle = 'rgba(229, 202, 145, 0.65)';
          ctx.lineWidth = 2.4;
          ctx.stroke();
          ctx.beginPath();
          ctx.ellipse(0, 0, p.radiusPx * 1.82, p.radiusPx * 0.5, 0, 0, Math.PI * 2);
          ctx.strokeStyle = 'rgba(254, 243, 199, 0.45)';
          ctx.lineWidth = 1.2;
          ctx.stroke();
          ctx.restore();
        }

        // Planet sphere shaded toward Sun
        const lightAngle = Math.atan2(cy - py, cx - px);
        const shade = ctx.createRadialGradient(
          px + Math.cos(lightAngle) * p.radiusPx * 0.35,
          py + Math.sin(lightAngle) * p.radiusPx * 0.35,
          p.radiusPx * 0.1,
          px,
          py,
          p.radiusPx,
        );
        shade.addColorStop(0, '#ffffff');
        shade.addColorStop(0.28, p.color);
        shade.addColorStop(1, '#0b1222');
        ctx.fillStyle = shade;
        ctx.beginPath();
        ctx.arc(px, py, p.radiusPx, 0, Math.PI * 2);
        ctx.fill();

        // Earth & Luna + LRO NAC / Artemis corridor callout
        if (p.isEarth) {
          const lunarOrbitR = 16;
          const lunarAng = t * 1.65;
          const lx = px + Math.cos(lunarAng) * lunarOrbitR;
          const ly = py + Math.sin(lunarAng) * lunarOrbitR * 0.72;

          // Luna micro-orbit dashed ring
          ctx.save();
          ctx.beginPath();
          ctx.ellipse(px, py, lunarOrbitR, lunarOrbitR * 0.72, 0, 0, Math.PI * 2);
          ctx.setLineDash([2, 2.5]);
          ctx.strokeStyle = 'rgba(186, 230, 253, 0.6)';
          ctx.lineWidth = 1;
          ctx.stroke();
          ctx.restore();

          // Luna body
          ctx.fillStyle = '#e2e8f0';
          ctx.beginPath();
          ctx.arc(lx, ly, 2.6, 0, Math.PI * 2);
          ctx.fill();

          // Pulsing target reticle around Earth-Luna
          const pulseR = 21 + Math.sin(t * 2.8) * 2.5;
          ctx.strokeStyle = 'rgba(56, 189, 248, 0.75)';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.arc(px, py, pulseR, 0, Math.PI * 2);
          ctx.stroke();

          // Corridor leader badge
          const labelX = px + 24;
          const labelY = py - 20;
          ctx.strokeStyle = 'rgba(56, 189, 248, 0.55)';
          ctx.beginPath();
          ctx.moveTo(px + 14, py - 10);
          ctx.lineTo(labelX, labelY);
          ctx.stroke();

          ctx.font = '600 10px ui-monospace, SFMono-Regular, Menlo, monospace';
          ctx.fillStyle = '#7dd3fc';
          ctx.fillText('EARTH · LUNA (LRO NAC)', labelX + 4, labelY + 3);
        }
      }

      planetScreenPosRef.current = screenCoords;
      rafId = window.requestAnimationFrame(drawFrame);
    };

    rafId = window.requestAnimationFrame(drawFrame);
    return () => {
      window.cancelAnimationFrame(rafId);
      observer?.disconnect();
    };
  }, []);

  function handlePointerMove(e: React.PointerEvent<HTMLDivElement>) {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const hit = planetScreenPosRef.current.find(
      (item) => Math.hypot(item.x - x, item.y - y) <= Math.max(18, item.r * 2.4),
    );
    setHovered(hit ? { planet: hit.planet, x: hit.x, y: hit.y } : null);
  }

  function handleClick() {
    if (hovered?.planet.isEarth && onEnterLunarScreening) {
      onEnterLunarScreening();
    }
  }

  return (
    <div
      ref={containerRef}
      onPointerMove={handlePointerMove}
      onPointerLeave={() => setHovered(null)}
      onClick={handleClick}
      className="relative w-full h-full overflow-hidden bg-[#03060d] select-none"
    >
      <canvas ref={canvasRef} className="block w-full h-full" />

      {/* Top-Right Telemetry HUD Chips */}
      {showHud && (
        <div className="pointer-events-none absolute top-3 right-3 z-10 hidden sm:flex flex-col items-end gap-2">
          <div className="rounded-xl bg-[#0a101d]/80 backdrop-blur-md border border-cyan-400/25 px-3 py-2 shadow-lg font-mono text-[10px] text-slate-200 flex items-center gap-2.5">
            <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
            <div className="text-right">
              <div className="text-cyan-300 font-semibold tracking-wider">PLANETARY ORBIT STATUS</div>
              <div className="text-slate-400">8 BODIES + BELT · HELIOCENTRIC J2000</div>
            </div>
          </div>
          <div className="rounded-xl bg-[#0a101d]/80 backdrop-blur-md border border-[#d83933]/35 px-3 py-2 shadow-lg font-mono text-[10px] text-slate-200 flex items-center gap-2.5">
            <Orbit className="w-3.5 h-3.5 text-[#ff8b86]" />
            <div className="text-right">
              <div className="text-white font-semibold tracking-wider">ARTEMIS / LRO ORBITAL CORRIDOR</div>
              <div className="text-sky-300">1.00 AU · CISLUNAR SCREENING LOCK</div>
            </div>
          </div>
        </div>
      )}

      {/* Interactive Hovered Planet Callout */}
      {hovered && (
        <div
          className="pointer-events-none absolute z-20 rounded-xl bg-[#0a101d]/90 backdrop-blur-md border border-cyan-400/35 px-3 py-2 shadow-xl text-xs"
          style={{
            left: Math.min(Math.max(12, hovered.x + 16), Math.max(12, (containerRef.current?.clientWidth ?? 600) - 240)),
            top: Math.max(12, hovered.y - 44),
          }}
        >
          <div className="flex items-center gap-2 font-semibold text-white">
            <span
              className="w-2.5 h-2.5 rounded-full"
              style={{ backgroundColor: hovered.planet.color }}
            />
            <span>{hovered.planet.name}</span>
            <span className="font-mono text-[10px] text-cyan-300">{hovered.planet.auLabel}</span>
          </div>
          <div className="mt-0.5 text-[11px] text-slate-300">{hovered.planet.note}</div>
        </div>
      )}

      {/* Standalone Interactive Mode Controls (when user selects SOLAR SYSTEM mode tab) */}
      {interactive && (
        <div className="absolute bottom-4 left-1/2 -translate-x-1/2 z-20 flex flex-wrap items-center justify-center gap-2.5 rounded-2xl bg-[#0a101d]/85 backdrop-blur-xl border border-cyan-400/25 px-4 py-2.5 shadow-2xl">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setPaused((p) => !p);
            }}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900/80 px-3 py-1.5 text-xs font-mono text-slate-200 hover:border-cyan-400/50 cursor-pointer"
          >
            {paused ? <Play className="w-3.5 h-3.5 text-sky-400" /> : <Pause className="w-3.5 h-3.5 text-sky-400" />}
            <span>{paused ? 'Resume Orbits' : 'Pause Orbits'}</span>
          </button>
          {onEnterLunarScreening && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onEnterLunarScreening();
              }}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#d83933] hover:bg-[#c3312b] px-3.5 py-1.5 text-xs font-semibold text-white cursor-pointer shadow-lg"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>{hasActiveScene ? 'Open 2D Hazard Map' : 'Run Sample Screening'}</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}
