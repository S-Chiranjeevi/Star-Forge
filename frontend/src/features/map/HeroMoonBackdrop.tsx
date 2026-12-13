import { useMemo, useRef } from 'react';
import { Canvas, useFrame } from '@react-three/fiber';
import * as THREE from 'three';

function hash2D(ix: number, iy: number): number {
  const n = Math.sin(ix * 127.1 + iy * 311.7) * 43758.5453123;
  return n - Math.floor(n);
}

function valueNoise(x: number, y: number, periodX: number): number {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const xf = x - xi;
  const yf = y - yi;
  const u = xf * xf * (3 - 2 * xf);
  const v = yf * yf * (3 - 2 * yf);

  const x0 = ((xi % periodX) + periodX) % periodX;
  const x1 = (x0 + 1) % periodX;

  const a = hash2D(x0, yi);
  const b = hash2D(x1, yi);
  const c = hash2D(x0, yi + 1);
  const d = hash2D(x1, yi + 1);

  return (a * (1 - u) + b * u) * (1 - v) + (c * (1 - u) + d * u) * v;
}

function fbm(x: number, y: number, basePeriodX: number): number {
  let sum = 0;
  let amp = 0.5;
  let freq = 1;
  for (let i = 0; i < 5; i += 1) {
    sum += amp * valueNoise(x * freq, y * freq, basePeriodX * freq);
    freq *= 2;
    amp *= 0.5;
  }
  return sum;
}

function buildLunarTextures(): {
  albedoMap: THREE.DataTexture;
  normalMap: THREE.DataTexture;
  roughnessMap: THREE.DataTexture;
} {
  const w = 1024;
  const h = 512;
  const heightField = new Float32Array(w * h);

  // 1. Multi-octave spherical-wrapping fBm lunar topography + basaltic maria
  for (let y = 0; y < h; y += 1) {
    const v = y / h;
    for (let x = 0; x < w; x += 1) {
      const u = x / w;
      const base = fbm(u * 12, v * 6, 12);
      const fine = fbm(u * 48, v * 24, 48);
      heightField[y * w + x] = base * 0.72 + fine * 0.28;
    }
  }

  let seed = 420691;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };

  // Carve broad depressed basaltic lunar maria
  const maria = new Float32Array(w * h);
  for (let i = 0; i < 18; i += 1) {
    const cx = rand() * w;
    const cy = h * (0.18 + rand() * 0.64);
    const rx = 55 + rand() * 135;
    const ry = rx * (0.55 + rand() * 0.45);
    const depth = 0.16 + rand() * 0.18;

    const minY = Math.max(0, Math.floor(cy - ry));
    const maxY = Math.min(h - 1, Math.ceil(cy + ry));
    for (let y = minY; y <= maxY; y += 1) {
      for (let dx = -Math.ceil(rx); dx <= Math.ceil(rx); dx += 1) {
        const x = ((Math.round(cx) + dx) % w + w) % w;
        const nx = dx / rx;
        const ny = (y - cy) / ry;
        const d2 = nx * nx + ny * ny;
        if (d2 < 1) {
          const smooth = Math.pow(1 - d2, 1.8);
          maria[y * w + x] = Math.min(1, maria[y * w + x] + smooth * 0.85);
          heightField[y * w + x] -= smooth * depth;
        }
      }
    }
  }

  // Stamp physically modeled multi-scale craters (bowl + raised sharp ejecta rim + central peak)
  const rayBoost = new Float32Array(w * h);
  const cratersCount = 460;
  for (let i = 0; i < cratersCount; i += 1) {
    const cx = rand() * w;
    const cy = h * (0.06 + rand() * 0.88);
    const r = 2.0 + Math.pow(rand(), 2.9) * 42;
    const depth = (0.08 + rand() * 0.16) * Math.min(1, r / 8 + 0.35);
    const hasRays = i < 10 && r > 12;

    const outer = Math.ceil(r * 1.45);
    const minY = Math.max(0, Math.floor(cy - outer));
    const maxY = Math.min(h - 1, Math.ceil(cy + outer));

    for (let y = minY; y <= maxY; y += 1) {
      for (let dx = -outer; dx <= outer; dx += 1) {
        const x = ((Math.round(cx) + dx) % w + w) % w;
        const distNorm = Math.hypot(dx, y - cy) / r;
        if (distNorm >= 1.45) continue;

        let delta = 0;
        if (distNorm < 0.82) {
          // Parabolic crater bowl + optional central peak on large craters
          const t = distNorm / 0.82;
          delta = -depth * (1 - t * t);
          if (r > 16 && distNorm < 0.22) {
            delta += depth * 0.42 * (1 - distNorm / 0.22);
          }
        } else {
          // Sharp raised crater rim & gentle outer ejecta slope
          const t = (distNorm - 0.82) / 0.63;
          delta = depth * 0.48 * Math.exp(-Math.pow((distNorm - 0.94) / 0.14, 2)) * (1 - t * 0.45);
          rayBoost[y * w + x] += Math.max(0, 1 - Math.abs(distNorm - 0.94) * 4.5) * 0.35;
        }
        heightField[y * w + x] += delta;
      }
    }

    // Bright icy Tycho-style radial ejecta streaks
    if (hasRays) {
      const rays = 18;
      for (let k = 0; k < rays; k += 1) {
        const ang = (k / rays) * Math.PI * 2 + (rand() - 0.5) * 0.2;
        const len = r * (3.0 + rand() * 4.2);
        const steps = Math.ceil(len);
        for (let s = Math.ceil(r * 0.9); s < steps; s += 1) {
          const px = ((Math.round(cx + Math.cos(ang) * s) % w) + w) % w;
          const py = Math.round(cy + Math.sin(ang) * s);
          if (py >= 0 && py < h) {
            const fade = (1 - s / steps) * 0.45;
            rayBoost[py * w + px] = Math.min(1, rayBoost[py * w + px] + fade);
          }
        }
      }
    }
  }

  // 2. Render Albedo (cool titanium-cobalt maria + silver highland regolith + crisp rays)
  const albedoData = new Uint8ClampedArray(w * h * 4);
  const normalData = new Uint8ClampedArray(w * h * 4);
  const roughData = new Uint8ClampedArray(w * h * 4);

  for (let y = 0; y < h; y += 1) {
    const ym1 = Math.max(0, y - 1);
    const yp1 = Math.min(h - 1, y + 1);
    for (let x = 0; x < w; x += 1) {
      const xm1 = (x - 1 + w) % w;
      const xp1 = (x + 1) % w;
      const idx = y * w + x;

      const hVal = heightField[idx];
      const mVal = maria[idx];
      const rVal = rayBoost[idx];

      // Highland silver-white vs cool basalt indigo-slate maria
      const highlandLum = Math.max(0.45, Math.min(1.0, 0.56 + hVal * 0.42));
      const mareR = 46 + hVal * 32;
      const mareG = 58 + hVal * 38;
      const mareB = 78 + hVal * 46;

      const highR = highlandLum * 208;
      const highG = highlandLum * 216;
      const highB = highlandLum * 230;

      const mix = mVal * 0.85;
      let r = highR * (1 - mix) + mareR * mix + rVal * 115;
      let g = highG * (1 - mix) + mareG * mix + rVal * 124;
      let b = highB * (1 - mix) + mareB * mix + rVal * 140;

      const p4 = idx * 4;
      albedoData[p4] = Math.max(0, Math.min(255, Math.round(r)));
      albedoData[p4 + 1] = Math.max(0, Math.min(255, Math.round(g)));
      albedoData[p4 + 2] = Math.max(0, Math.min(255, Math.round(b)));
      albedoData[p4 + 3] = 255;

      // Tangent-space normal map from height derivatives
      const dx = (heightField[y * w + xp1] - heightField[y * w + xm1]) * 6.5;
      const dy = (heightField[yp1 * w + x] - heightField[ym1 * w + x]) * 6.5;
      const nx = -dx;
      const ny = -dy;
      const nz = 1.0;
      const invLen = 1 / Math.hypot(nx, ny, nz);

      normalData[p4] = Math.round((nx * invLen * 0.5 + 0.5) * 255);
      normalData[p4 + 1] = Math.round((ny * invLen * 0.5 + 0.5) * 255);
      normalData[p4 + 2] = Math.round((nz * invLen * 0.5 + 0.5) * 255);
      normalData[p4 + 3] = 255;

      // Basalt maria catch slightly crisper sheen; highlands are chalky regolith
      const rough = Math.round(215 - mVal * 38 - rVal * 25);
      roughData[p4] = rough;
      roughData[p4 + 1] = rough;
      roughData[p4 + 2] = rough;
      roughData[p4 + 3] = 255;
    }
  }

  const albedoMap = new THREE.DataTexture(albedoData, w, h, THREE.RGBAFormat);
  albedoMap.colorSpace = THREE.SRGBColorSpace;
  albedoMap.wrapS = THREE.RepeatWrapping;
  albedoMap.magFilter = THREE.LinearFilter;
  albedoMap.minFilter = THREE.LinearMipmapLinearFilter;
  albedoMap.generateMipmaps = true;
  albedoMap.needsUpdate = true;

  const normalMap = new THREE.DataTexture(normalData, w, h, THREE.RGBAFormat);
  normalMap.wrapS = THREE.RepeatWrapping;
  normalMap.magFilter = THREE.LinearFilter;
  normalMap.minFilter = THREE.LinearMipmapLinearFilter;
  normalMap.generateMipmaps = true;
  normalMap.needsUpdate = true;

  const roughnessMap = new THREE.DataTexture(roughData, w, h, THREE.RGBAFormat);
  roughnessMap.wrapS = THREE.RepeatWrapping;
  roughnessMap.magFilter = THREE.LinearFilter;
  roughnessMap.minFilter = THREE.LinearMipmapLinearFilter;
  roughnessMap.generateMipmaps = true;
  roughnessMap.needsUpdate = true;

  return { albedoMap, normalMap, roughnessMap };
}

const FRESNEL_VERTEX = `
  varying vec3 vNormal;
  varying vec3 vViewPosition;
  void main() {
    vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
    vNormal = normalize(normalMatrix * normal);
    vViewPosition = -mvPosition.xyz;
    gl_Position = projectionMatrix * mvPosition;
  }
`;

const FRESNEL_FRAGMENT = `
  varying vec3 vNormal;
  varying vec3 vViewPosition;
  void main() {
    vec3 viewDir = normalize(vViewPosition);
    float rim = 1.0 - max(dot(vNormal, viewDir), 0.0);
    float glow = pow(rim, 3.2) * 0.92;
    vec3 color = mix(vec3(0.22, 0.74, 0.98), vec3(0.86, 0.95, 1.0), pow(rim, 1.6));
    gl_FragColor = vec4(color, glow);
  }
`;

function HeroMoonSphere() {
  const moonRef = useRef<THREE.Group>(null);
  const innerRingRef = useRef<THREE.Mesh>(null);
  const outerRingRef = useRef<THREE.Mesh>(null);
  const beaconRef = useRef<THREE.Mesh>(null);

  const { albedoMap, normalMap, roughnessMap } = useMemo(() => buildLunarTextures(), []);

  useFrame((state, delta) => {
    const t = state.clock.getElapsedTime();
    if (moonRef.current) {
      moonRef.current.rotation.y += delta * 0.055;
      moonRef.current.position.y = Math.sin(t * 0.65) * 0.03;
    }
    if (innerRingRef.current) {
      innerRingRef.current.rotation.z += delta * 0.12;
    }
    if (outerRingRef.current) {
      outerRingRef.current.rotation.z -= delta * 0.07;
    }
    if (beaconRef.current) {
      const a = t * 0.65;
      beaconRef.current.position.set(Math.cos(a) * 1.68, Math.sin(a) * 0.36, Math.sin(a) * 1.68);
    }
  });

  return (
    <>
      <ambientLight intensity={0.26} color="#9fc5f8" />
      {/* Brilliant white-silver solar terminator light */}
      <directionalLight position={[4.6, 2.5, 3.8]} intensity={3.4} color="#ffffff" />
      {/* Vibrant electric glacier-cyan rim backlight */}
      <directionalLight position={[-4.5, -1.8, -2.6]} intensity={1.35} color="#38bdf8" />
      {/* Subtle deep-indigo earthshine shadow fill */}
      <directionalLight position={[-2.8, 3.0, 1.2]} intensity={0.45} color="#818cf8" />

      <group ref={moonRef} rotation={[0.14, 0.45, -0.07]}>
        {/* Photoreal normal-mapped Moon sphere */}
        <mesh>
          <sphereGeometry args={[1.44, 128, 128]} />
          <meshStandardMaterial
            map={albedoMap}
            normalMap={normalMap}
            normalScale={new THREE.Vector2(1.45, 1.45)}
            roughnessMap={roughnessMap}
            roughness={0.88}
            metalness={0.05}
          />
        </mesh>

        {/* Crisp luminous Fresnel lunar atmosphere rim halo */}
        <mesh scale={1.032}>
          <sphereGeometry args={[1.44, 96, 96]} />
          <shaderMaterial
            vertexShader={FRESNEL_VERTEX}
            fragmentShader={FRESNEL_FRAGMENT}
            transparent
            blending={THREE.AdditiveBlending}
            depthWrite={false}
          />
        </mesh>

        {/* Inner icy-cyan orbital sweep ring */}
        <mesh ref={innerRingRef} rotation={[Math.PI / 2 - 0.3, 0.22, 0]}>
          <ringGeometry args={[1.66, 1.674, 160]} />
          <meshBasicMaterial color="#7dd3fc" transparent opacity={0.42} side={THREE.DoubleSide} />
        </mesh>

        {/* Outer tilted silver-violet orbital reference */}
        <mesh ref={outerRingRef} rotation={[0.45, -0.32, 0.2]}>
          <ringGeometry args={[1.79, 1.799, 160]} />
          <meshBasicMaterial color="#a5b4fc" transparent opacity={0.22} side={THREE.DoubleSide} />
        </mesh>

        {/* Orbiting LRO orbiter beacon */}
        <mesh ref={beaconRef}>
          <sphereGeometry args={[0.028, 16, 16]} />
          <meshBasicMaterial color="#e0f2fe" />
        </mesh>
      </group>
    </>
  );
}

export function HeroMoonBackdrop() {
  return (
    <div
      className="pointer-events-none absolute left-1/2 top-[35%] lg:top-[34%] -translate-x-1/2 -translate-y-1/2 z-10 w-[min(86vw,500px)] h-[min(86vw,500px)] lg:w-[min(62vw,440px)] lg:h-[min(62vw,440px)]"
      aria-hidden="true"
    >
      {/* Tight sapphire-silver eclipse mask only around the orb core so rising fingers remain visible */}
      <div
        className="absolute inset-1 rounded-full"
        style={{
          background:
            'radial-gradient(circle, rgba(5, 11, 24, 0.96) 44%, rgba(12, 26, 52, 0.72) 58%, rgba(56, 189, 248, 0.22) 68%, transparent 76%)',
        }}
      />
      <div className="relative w-full h-full">
        <Canvas
          camera={{ position: [0, 0.04, 4.3], fov: 40 }}
          gl={{ alpha: true, antialias: true }}
          dpr={[1, 2]}
          onCreated={({ gl }) => {
            gl.setClearColor(0x000000, 0);
          }}
        >
          <HeroMoonSphere />
        </Canvas>
      </div>
    </div>
  );
}
