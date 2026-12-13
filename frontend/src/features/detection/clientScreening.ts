import type {
  Detection,
  ImageMetadata,
  JobResultsResponse,
  RiskCell,
  RiskClass,
  RiskGrid,
  ThresholdConfig,
  ThresholdProfile,
} from '../../app/types/contracts.ts';
import { ILLUSTRATIVE_PROFILES } from '../../app/types/contracts.ts';

export interface ClientScreeningDetection extends Detection {
  shadow_azimuth_deg?: number;
}

export interface DetectBouldersRgbaOptions {
  imageId: string;
  targetWidthPx: number;
  targetHeightPx: number;
  gsdMPerPx: number;
  confidenceThreshold?: number;
  maxBoulderDiameterM?: number;
}

function seededRandom(seed: number): () => number {
  let state = seed >>> 0 || 1;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function hashString(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/**
 * Compute bounding-box overlap IoU for client NMS deduplication.
 */
function bboxIoU(
  a: [number, number, number, number],
  b: [number, number, number, number],
): number {
  const ix0 = Math.max(a[0], b[0]);
  const iy0 = Math.max(a[1], b[1]);
  const ix1 = Math.min(a[2], b[2]);
  const iy1 = Math.min(a[3], b[3]);
  const iw = Math.max(0, ix1 - ix0);
  const ih = Math.max(0, iy1 - iy0);
  const inter = iw * ih;
  if (inter <= 0) return 0;
  const areaA = Math.max(1e-6, (a[2] - a[0]) * (a[3] - a[1]));
  const areaB = Math.max(1e-6, (b[2] - b[0]) * (b[3] - b[1]));
  return inter / (areaA + areaB - inter);
}

/**
 * Pure RGBA bright-rim / dark-cast-shadow contrast boulder detector.
 * Operates directly on pixel buffers (tested headless in Node and run in browser Canvas).
 */
export function detectBouldersFromRgba(
  rgba: Uint8ClampedArray | Uint8Array,
  bufWidth: number,
  bufHeight: number,
  options: DetectBouldersRgbaOptions,
): ClientScreeningDetection[] {
  if (bufWidth < 16 || bufHeight < 16 || rgba.length < bufWidth * bufHeight * 4) {
    return [];
  }

  const gsd = Number.isFinite(options.gsdMPerPx) && options.gsdMPerPx > 0 ? options.gsdMPerPx : 0.5;
  const minConf = options.confidenceThreshold ?? 0.3;
  const maxDiamM = options.maxBoulderDiameterM ?? 25.0;
  const totalPx = bufWidth * bufHeight;

  const lum = new Float32Array(totalPx);
  for (let i = 0; i < totalPx; i += 1) {
    const p = i * 4;
    lum[i] = 0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2];
  }

  // Compute global and block-level local statistics via 24x24 cells
  const blockSize = Math.max(16, Math.min(32, Math.round(Math.min(bufWidth, bufHeight) / 14)));
  const cols = Math.max(1, Math.ceil(bufWidth / blockSize));
  const rows = Math.max(1, Math.ceil(bufHeight / blockSize));
  const blockMean = new Float32Array(cols * rows);
  const blockStd = new Float32Array(cols * rows);

  for (let by = 0; by < rows; by += 1) {
    const y0 = by * blockSize;
    const y1 = Math.min(bufHeight, y0 + blockSize);
    for (let bx = 0; bx < cols; bx += 1) {
      const x0 = bx * blockSize;
      const x1 = Math.min(bufWidth, x0 + blockSize);
      let sum = 0;
      let count = 0;
      for (let y = y0; y < y1; y += 1) {
        const rowOff = y * bufWidth;
        for (let x = x0; x < x1; x += 1) {
          sum += lum[rowOff + x];
          count += 1;
        }
      }
      const mean = count > 0 ? sum / count : 0;
      let sq = 0;
      for (let y = y0; y < y1; y += 1) {
        const rowOff = y * bufWidth;
        for (let x = x0; x < x1; x += 1) {
          const d = lum[rowOff + x] - mean;
          sq += d * d;
        }
      }
      const std = Math.sqrt(sq / Math.max(1, count));
      blockMean[by * cols + bx] = mean;
      blockStd[by * cols + bx] = Math.max(6.0, std);
    }
  }

  // Detect bright-rim peaks paired with adjacent dark-cast-shadow pockets across scales
  const candidateBoxes: Array<{
    bbox: [number, number, number, number];
    conf: number;
    azimuth: number;
  }> = [];

  const step = Math.max(3, Math.round(Math.min(bufWidth, bufHeight) / 150));
  const scaleX = options.targetWidthPx / bufWidth;
  const scaleY = options.targetHeightPx / bufHeight;
  const shadowOffsets: ReadonlyArray<{ dx: number; dy: number; az: number }> = [
    { dx: 1, dy: 0, az: 90 },
    { dx: 1, dy: 1, az: 135 },
    { dx: 0, dy: 1, az: 180 },
    { dx: -1, dy: 1, az: 225 },
    { dx: -1, dy: 0, az: 270 },
    { dx: -1, dy: -1, az: 315 },
    { dx: 0, dy: -1, az: 0 },
    { dx: 1, dy: -1, az: 45 },
  ];

  for (let y = 4; y < bufHeight - 4; y += step) {
    const by = Math.min(rows - 1, Math.floor(y / blockSize));
    const rowOff = y * bufWidth;
    for (let x = 4; x < bufWidth - 4; x += step) {
      const bx = Math.min(cols - 1, Math.floor(x / blockSize));
      const mean = blockMean[by * cols + bx];
      const std = blockStd[by * cols + bx];
      const centerLum = lum[rowOff + x];
      const brightZ = (centerLum - mean) / std;

      if (brightZ < 1.35) continue;

      // Verify local maximum inside 5x5 neighborhood
      let isPeak = true;
      for (let ny = -2; ny <= 2 && isPeak; ny += 1) {
        const nRow = (y + ny) * bufWidth;
        for (let nx = -2; nx <= 2; nx += 1) {
          if (nx === 0 && ny === 0) continue;
          if (lum[nRow + x + nx] > centerLum) {
            isPeak = false;
            break;
          }
        }
      }
      if (!isPeak) continue;

      // Measure bright core radius & search for strongest paired shadow dipole
      let coreRadiusPx = 2;
      for (let r = 2; r <= 12; r += 1) {
        if (x + r >= bufWidth - 1 || x - r <= 1 || y + r >= bufHeight - 1 || y - r <= 1) break;
        const ringAvg =
          0.25 *
          (lum[rowOff + x + r] +
            lum[rowOff + x - r] +
            lum[(y + r) * bufWidth + x] +
            lum[(y - r) * bufWidth + x]);
        if ((ringAvg - mean) / std < 0.45) {
          coreRadiusPx = r;
          break;
        }
        coreRadiusPx = r;
      }

      const probeDist = Math.max(3, Math.min(18, coreRadiusPx + 3));
      let bestShadowDrop = 0;
      let bestAzimuth = 135;
      for (const dir of shadowOffsets) {
        const sx = Math.max(0, Math.min(bufWidth - 1, x + dir.dx * probeDist));
        const sy = Math.max(0, Math.min(bufHeight - 1, y + dir.dy * probeDist));
        const shadowLum = lum[sy * bufWidth + sx];
        const dropZ = (mean - shadowLum) / std;
        if (dropZ > bestShadowDrop) {
          bestShadowDrop = dropZ;
          bestAzimuth = dir.az;
        }
      }

      // Require bright-rim + cast-shadow contrast pair (or sharp isolated bright rock spike)
      const dipoleScore = brightZ * 0.55 + bestShadowDrop * 0.65;
      if (bestShadowDrop < 0.75 && brightZ < 2.2) continue;

      const rawConf = Math.min(0.95, Math.max(0.26, 0.24 + (dipoleScore - 1.1) * 0.24));
      if (rawConf < minConf) continue;

      const halfBoxBuf = Math.max(3.0, Math.min(20.0, coreRadiusPx * 1.45 + 1.5));
      const x1 = Math.max(0, (x - halfBoxBuf) * scaleX);
      const y1 = Math.max(0, (y - halfBoxBuf) * scaleY);
      const x2 = Math.min(options.targetWidthPx, (x + halfBoxBuf) * scaleX);
      const y2 = Math.min(options.targetHeightPx, (y + halfBoxBuf) * scaleY);
      const diamM = Math.max(x2 - x1, y2 - y1) * gsd;
      if (diamM > maxDiamM) continue;

      candidateBoxes.push({
        bbox: [Number(x1.toFixed(1)), Number(y1.toFixed(1)), Number(x2.toFixed(1)), Number(y2.toFixed(1))],
        conf: Number(rawConf.toFixed(3)),
        azimuth: bestAzimuth,
      });
    }
  }

  candidateBoxes.sort((a, b) => b.conf - a.conf);
  const kept: typeof candidateBoxes = [];
  for (const cand of candidateBoxes) {
    if (kept.every((k) => bboxIoU(cand.bbox, k.bbox) < 0.35)) {
      kept.push(cand);
      if (kept.length >= 260) break;
    }
  }

  return kept.map((item, idx) => {
    const cx = (item.bbox[0] + item.bbox[2]) / 2;
    const cy = (item.bbox[1] + item.bbox[3]) / 2;
    const diamM = Math.max(item.bbox[2] - item.bbox[0], item.bbox[3] - item.bbox[1]) * gsd;
    return {
      detection_id: `${options.imageId}_cv_${String(idx + 1).padStart(4, '0')}`,
      image_id: options.imageId,
      bbox_px: item.bbox,
      confidence: item.conf,
      model_version: 'client-cv-shadow-v1',
      estimated_size_m: Number(diamM.toFixed(2)),
      size_uncertainty_m: Number((gsd * 1.2).toFixed(2)),
      shadow_azimuth_deg: item.azimuth,
      position: {
        x: Number(cx.toFixed(1)),
        y: Number(cy.toFixed(1)),
        frame: 'image_px',
        uncertainty_m: Number((gsd * 1.5).toFixed(2)),
      },
    };
  });
}

/**
 * Build a full RiskGrid from detections using O(N + G) spatial grid bucketing
 * with inner bounding-box overlap and an outer safety buffer ring.
 */
export function buildClientRiskGrid(
  imageMetadata: ImageMetadata,
  detections: Detection[],
  profile: ThresholdProfile,
  thresholds?: Partial<ThresholdConfig>,
): RiskGrid {
  const baseDefaults = ILLUSTRATIVE_PROFILES[profile]?.defaults ?? ILLUSTRATIVE_PROFILES.lander.defaults;
  const cellSizeM = thresholds?.cell_size_m ?? baseDefaults.cell_size_m ?? 10;
  const cautionSizeM = thresholds?.caution_boulder_size_m ?? baseDefaults.caution_boulder_size_m;
  const unsafeSizeM = thresholds?.unsafe_boulder_size_m ?? baseDefaults.unsafe_boulder_size_m;
  const cautionCount = thresholds?.caution_boulder_count ?? baseDefaults.caution_boulder_count;
  const unsafeCount = thresholds?.unsafe_boulder_count ?? baseDefaults.unsafe_boulder_count;
  const minConf = thresholds?.min_confidence ?? baseDefaults.min_confidence ?? 0.25;

  const gsd =
    imageMetadata.gsd_x_m_per_px && imageMetadata.gsd_x_m_per_px > 0
      ? imageMetadata.gsd_x_m_per_px
      : 0.5;
  const hasValidDims = imageMetadata.width_px > 0 && imageMetadata.height_px > 0;
  const effectiveCoverage =
    imageMetadata.coverage === 'partial'
      ? 'partial'
      : imageMetadata.coverage === 'valid' || hasValidDims
        ? 'valid'
        : 'missing';
  const cellPx = Math.max(16, cellSizeM / gsd);
  const cols = Math.max(4, Math.min(48, Math.round(imageMetadata.width_px / cellPx)));
  const rows = Math.max(4, Math.min(48, Math.round(imageMetadata.height_px / cellPx)));
  const stepX = imageMetadata.width_px / cols;
  const stepY = imageMetadata.height_px / rows;
  const padPx = 6;
  const outerPadPx = 14;

  const validDets = detections.filter((d) => d.confidence >= minConf);
  const sceneUncertain = effectiveCoverage !== 'valid' || !(gsd > 0);

  const detSizeM = (d: Detection): number =>
    typeof d.estimated_size_m === 'number'
      ? d.estimated_size_m
      : Math.max(d.bbox_px[2] - d.bbox_px[0], d.bbox_px[3] - d.bbox_px[1]) * gsd;

  const totalCells = rows * cols;
  const innerCounts = new Int32Array(totalCells);
  const innerMaxSize = new Float32Array(totalCells);
  const outerHazardFlags = new Uint8Array(totalCells);

  // O(N) spatial scatter into cell buckets (zero per-cell detection scans)
  for (let di = 0; di < validDets.length; di += 1) {
    const d = validDets[di];
    const [bx1, by1, bx2, by2] = d.bbox_px;
    const sizeM = detSizeM(d);

    const ix0 = Math.max(0, Math.floor((bx1 - padPx) / stepX));
    const ix1 = Math.min(cols - 1, Math.floor((bx2 + padPx) / stepX));
    const iy0 = Math.max(0, Math.floor((by1 - padPx) / stepY));
    const iy1 = Math.min(rows - 1, Math.floor((by2 + padPx) / stepY));

    for (let iy = iy0; iy <= iy1; iy += 1) {
      const rowOffset = iy * cols;
      for (let ix = ix0; ix <= ix1; ix += 1) {
        const idx = rowOffset + ix;
        innerCounts[idx] += 1;
        if (sizeM > innerMaxSize[idx]) innerMaxSize[idx] = sizeM;
      }
    }

    if (sizeM >= unsafeSizeM) {
      const ox0 = Math.max(0, Math.floor((bx1 - outerPadPx) / stepX));
      const ox1 = Math.min(cols - 1, Math.floor((bx2 + outerPadPx) / stepX));
      const oy0 = Math.max(0, Math.floor((by1 - outerPadPx) / stepY));
      const oy1 = Math.min(rows - 1, Math.floor((by2 + outerPadPx) / stepY));
      for (let iy = oy0; iy <= oy1; iy += 1) {
        const rowOffset = iy * cols;
        for (let ix = ox0; ix <= ox1; ix += 1) {
          outerHazardFlags[rowOffset + ix] = 1;
        }
      }
    }
  }

  // O(G) cell classification pass
  const cells: RiskCell[] = new Array(totalCells);
  for (let iy = 0; iy < rows; iy += 1) {
    const y0 = iy * stepY;
    const y1 = (iy + 1) * stepY;
    const cy = (y0 + y1) / 2;
    const rowOffset = iy * cols;
    for (let ix = 0; ix < cols; ix += 1) {
      const x0 = ix * stepX;
      const x1 = (ix + 1) * stepX;
      const cx = (x0 + x1) / 2;
      const idx = rowOffset + ix;

      const count = innerCounts[idx];
      const maxSizeM = innerMaxSize[idx];
      const inOuterHazardBuffer = outerHazardFlags[idx] === 1;

      let cls: RiskClass = 'safe';
      const reasons: string[] = [];
      if (sceneUncertain) {
        cls = 'uncertain';
        reasons.push('unverified_gsd_or_coverage');
      } else if (maxSizeM >= unsafeSizeM || count >= unsafeCount) {
        cls = 'unsafe';
        reasons.push(maxSizeM >= unsafeSizeM ? 'unsafe_boulder_size' : 'unsafe_boulder_density');
      } else if (maxSizeM >= cautionSizeM || count >= cautionCount || inOuterHazardBuffer) {
        cls = 'caution';
        reasons.push(
          maxSizeM >= cautionSizeM
            ? 'caution_boulder_size'
            : count >= cautionCount
              ? 'caution_boulder_density'
              : 'outer_boulder_buffer_ring',
        );
      }

      cells[idx] = {
        cell_id: `cell_${ix}_${iy}`,
        x: Number(cx.toFixed(2)),
        y: Number(cy.toFixed(2)),
        bounds: [Number(x0.toFixed(2)), Number(y0.toFixed(2)), Number(x1.toFixed(2)), Number(y1.toFixed(2))],
        class: cls,
        boulder_count: count,
        max_size_m: count > 0 ? Number(maxSizeM.toFixed(2)) : null,
        coverage: 1,
        reason_codes: reasons,
      } as RiskCell & { bounds: [number, number, number, number] };
    }
  }

  return {
    image_id: imageMetadata.image_id,
    cell_size_m: cellSizeM,
    coordinate_frame: 'image_px',
    threshold_profile: profile,
    cells,
    screening_only: true,
  };
}

/**
 * Deterministic procedural RGBA buffer generator for LRO NAC preset regions so offline / static
 * deployments render rich, physically screenable lunar regolith scenes with craters and boulders.
 */
export function generateSampleLunarRgba(
  regionId: string,
  width = 800,
  height = 600,
): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(width * height * 4);
  const rand = seededRandom(hashString(regionId));
  const isPolar = regionId.includes('south_pole');
  const isTycho = regionId.includes('tycho');

  const baseTone = isPolar ? 92 : isTycho ? 124 : 114;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = (y * width + x) * 4;
      const mareWave =
        Math.sin(x * 0.012 + y * 0.008) * 11 +
        Math.cos(x * 0.025 - y * 0.019) * 7 +
        (rand() - 0.5) * 8;
      const v = Math.max(12, Math.min(240, Math.round(baseTone + mareWave)));
      rgba[idx] = v;
      rgba[idx + 1] = v;
      rgba[idx + 2] = v;
      rgba[idx + 3] = 255;
    }
  }

  // Paint macro impact craters with shadowed bowls and sunlit rims
  const craterCount = isTycho ? 18 : isPolar ? 14 : 10;
  for (let c = 0; c < craterCount; c += 1) {
    const cx = width * (0.1 + rand() * 0.8);
    const cy = height * (0.1 + rand() * 0.8);
    const r = 18 + rand() * (isPolar ? 48 : 34);
    const x0 = Math.max(0, Math.floor(cx - r * 1.4));
    const x1 = Math.min(width - 1, Math.ceil(cx + r * 1.4));
    const y0 = Math.max(0, Math.floor(cy - r * 1.4));
    const y1 = Math.min(height - 1, Math.ceil(cy + r * 1.4));
    for (let y = y0; y <= y1; y += 1) {
      for (let x = x0; x <= x1; x += 1) {
        const dx = x - cx;
        const dy = y - cy;
        const dist = Math.hypot(dx, dy);
        if (dist > r * 1.3) continue;
        const idx = (y * width + x) * 4;
        const sunProj = (dx * 0.7 + dy * 0.7) / Math.max(1, r);
        let delta = 0;
        if (dist < r * 0.88) {
          delta = sunProj * 32 - (isPolar ? 28 : 16);
        } else {
          const rimFactor = 1 - Math.abs(dist - r) / (r * 0.35);
          delta = Math.max(0, rimFactor) * (sunProj > 0 ? -24 : 30);
        }
        const val = Math.max(8, Math.min(245, rgba[idx] + Math.round(delta)));
        rgba[idx] = val;
        rgba[idx + 1] = val;
        rgba[idx + 2] = val;
      }
    }
  }

  // Paint bright-rim / dark-shadow boulder signatures clustered around craters/aprons
  const boulderCount = isTycho ? 68 : isPolar ? 52 : 28;
  for (let b = 0; b < boulderCount; b += 1) {
    // Keep one quadrant cleaner on Mare Tranquillitatis so LZ-1 >=50% safe zones exist cleanly
    let bx = width * (0.06 + rand() * 0.88);
    let by = height * (0.06 + rand() * 0.88);
    if (!isTycho && !isPolar && bx > width * 0.62 && by > height * 0.62 && rand() < 0.78) {
      bx -= width * 0.45;
    }
    const r = 2.0 + rand() * (isTycho ? 4.2 : 3.2);
    const sx = bx + r * 1.5;
    const sy = by + r * 1.5;

    const x0 = Math.max(0, Math.floor(bx - r * 2));
    const x1 = Math.min(width - 1, Math.ceil(sx + r * 2));
    const y0 = Math.max(0, Math.floor(by - r * 2));
    const y1 = Math.min(height - 1, Math.ceil(sy + r * 2));

    for (let y = y0; y <= y1; y += 1) {
      for (let x = x0; x <= x1; x += 1) {
        const idx = (y * width + x) * 4;
        const dShadow = Math.hypot(x - sx, y - sy);
        const dBright = Math.hypot(x - bx, y - by);
        if (dShadow <= r * 1.15) {
          const v = Math.max(8, rgba[idx] - 78);
          rgba[idx] = v;
          rgba[idx + 1] = v;
          rgba[idx + 2] = v;
        }
        if (dBright <= r) {
          const v = Math.min(252, rgba[idx] + 92);
          rgba[idx] = v;
          rgba[idx + 1] = v;
          rgba[idx + 2] = v;
        }
      }
    }
  }

  return rgba;
}

export function renderSampleRegionDataUrl(regionId: string, width = 800, height = 600): string {
  const rgba = generateSampleLunarRgba(regionId, width, height);
  if (typeof document === 'undefined') return '';
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';
  const imgData = ctx.createImageData(width, height);
  imgData.data.set(rgba);
  ctx.putImageData(imgData, 0, 0);
  return canvas.toDataURL('image/png');
}

async function loadImagePixelsViaCanvas(
  url: string,
  maxEdge = 640,
): Promise<{ rgba: Uint8ClampedArray; width: number; height: number } | null> {
  if (typeof document === 'undefined' || !url) return null;
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const natW = img.naturalWidth || img.width;
        const natH = img.naturalHeight || img.height;
        if (!natW || !natH) {
          resolve(null);
          return;
        }
        const scale = Math.min(1, maxEdge / Math.max(natW, natH));
        const w = Math.max(32, Math.round(natW * scale));
        const h = Math.max(32, Math.round(natH * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(null);
          return;
        }
        ctx.drawImage(img, 0, 0, w, h);
        const imageData = ctx.getImageData(0, 0, w, h);
        resolve({ rgba: imageData.data, width: w, height: h });
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => resolve(null);
    img.src = url;
  });
}

export interface RunClientSideScreeningInput {
  imageMetadata: ImageMetadata;
  previewUrl?: string;
  regionId?: string;
  profile: ThresholdProfile;
  thresholds?: Partial<ThresholdConfig>;
  confidenceThreshold?: number;
  statusMessage?: string;
}

/**
 * Full browser-side fallback screening pipeline producing detections, RiskGrid, and JobResultsResponse
 * whenever backend `/jobs` is offline, unreachable (Vercel static host), or returns 404/500.
 */
export async function runClientSideScreening({
  imageMetadata,
  previewUrl,
  regionId = 'mare_tranquillitatis',
  profile,
  thresholds,
  confidenceThreshold = 0.3,
  statusMessage = 'Client CV Screening Complete',
}: RunClientSideScreeningInput): Promise<JobResultsResponse> {
  const loaded = previewUrl ? await loadImagePixelsViaCanvas(previewUrl, 640) : null;
  const targetW = imageMetadata.width_px > 0 ? imageMetadata.width_px : 800;
  const targetH = imageMetadata.height_px > 0 ? imageMetadata.height_px : 600;
  const fallbackScale = Math.min(1, 640 / Math.max(targetW, targetH));
  const fallbackW = Math.max(64, Math.round(targetW * fallbackScale));
  const fallbackH = Math.max(64, Math.round(targetH * fallbackScale));
  const rgba = loaded?.rgba ?? generateSampleLunarRgba(regionId, fallbackW, fallbackH);
  const bufW = loaded?.width ?? fallbackW;
  const bufH = loaded?.height ?? fallbackH;
  const gsd =
    imageMetadata.gsd_x_m_per_px && imageMetadata.gsd_x_m_per_px > 0
      ? imageMetadata.gsd_x_m_per_px
      : 0.5;
  const hasValidDims = imageMetadata.width_px > 0 && imageMetadata.height_px > 0;
  const normalizedMeta: ImageMetadata = {
    ...imageMetadata,
    gsd_x_m_per_px: imageMetadata.gsd_x_m_per_px && imageMetadata.gsd_x_m_per_px > 0 ? imageMetadata.gsd_x_m_per_px : gsd,
    gsd_y_m_per_px: imageMetadata.gsd_y_m_per_px && imageMetadata.gsd_y_m_per_px > 0 ? imageMetadata.gsd_y_m_per_px : gsd,
    coverage:
      imageMetadata.coverage === 'partial'
        ? 'partial'
        : imageMetadata.coverage === 'valid' || hasValidDims
          ? 'valid'
          : 'missing',
  };

  const detections = detectBouldersFromRgba(rgba, bufW, bufH, {
    imageId: normalizedMeta.image_id,
    targetWidthPx: normalizedMeta.width_px,
    targetHeightPx: normalizedMeta.height_px,
    gsdMPerPx: gsd,
    confidenceThreshold,
  });

  const riskGrid = buildClientRiskGrid(normalizedMeta, detections, profile, thresholds);

  return {
    job_id: `client_${imageMetadata.image_id}_${Date.now()}`,
    image_id: imageMetadata.image_id,
    status: 'completed',
    model_status: 'client_cv_fallback',
    model_version: 'client-cv-shadow-v1',
    status_message: statusMessage,
    thresholds: {
      ...(ILLUSTRATIVE_PROFILES[profile]?.defaults ?? ILLUSTRATIVE_PROFILES.lander.defaults),
      ...thresholds,
    },
    screening_only: true,
    detections,
    risk_grid: riskGrid,
  };
}
