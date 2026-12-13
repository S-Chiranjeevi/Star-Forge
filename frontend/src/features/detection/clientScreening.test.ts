import assert from 'node:assert/strict';
import test from 'node:test';
import type { ImageMetadata } from '../../app/types/contracts';
import {
  buildClientRiskGrid,
  detectBouldersFromRgba,
  generateSampleLunarRgba,
  runClientSideScreening,
} from './clientScreening.ts';

const SAMPLE_META: ImageMetadata = {
  image_id: 'local_mare_sample',
  source_image_id: 'Mare Tranquillitatis',
  width_px: 800,
  height_px: 600,
  gsd_x_m_per_px: 0.5,
  gsd_y_m_per_px: 0.5,
  coverage: 'valid',
  coordinate_frame: 'image_px',
  image_to_lunar: null,
};

test('detectBouldersFromRgba detects bright-rim / dark-shadow boulder contrasts with NMS', () => {
  const rgba = generateSampleLunarRgba('tycho_ejecta', 400, 300);
  const dets = detectBouldersFromRgba(rgba, 400, 300, {
    imageId: 'tycho_test',
    targetWidthPx: 800,
    targetHeightPx: 600,
    gsdMPerPx: 0.5,
    confidenceThreshold: 0.3,
  });

  assert.ok(dets.length > 5, `Expected >5 boulders on ejecta field, got ${dets.length}`);
  for (const det of dets) {
    assert.ok(det.bbox_px[2] > det.bbox_px[0]);
    assert.ok(det.bbox_px[3] > det.bbox_px[1]);
    assert.ok(det.confidence >= 0.3 && det.confidence <= 1);
    assert.ok((det.estimated_size_m ?? 0) > 0);
  }
});

test('buildClientRiskGrid classifies boulder-overlapped cells and preserves safe zones', () => {
  const rgba = generateSampleLunarRgba('mare_tranquillitatis', 800, 600);
  const dets = detectBouldersFromRgba(rgba, 800, 600, {
    imageId: SAMPLE_META.image_id,
    targetWidthPx: 800,
    targetHeightPx: 600,
    gsdMPerPx: 0.5,
    confidenceThreshold: 0.3,
  });
  const grid = buildClientRiskGrid(SAMPLE_META, dets, 'lander');

  assert.ok(grid.cells.length > 0);
  assert.ok(grid.cells.some((c) => c.class === 'safe'));
  assert.ok(grid.cells.some((c) => c.class === 'unsafe' || c.class === 'caution'));
});

test('runClientSideScreening runs end-to-end offline and returns Client CV Screening Complete', async () => {
  const results = await runClientSideScreening({
    imageMetadata: SAMPLE_META,
    regionId: 'south_pole_rim',
    profile: 'lander',
    confidenceThreshold: 0.3,
  });

  assert.equal(results.status, 'completed');
  assert.equal(results.status_message, 'Client CV Screening Complete');
  assert.ok(results.detections.length > 0);
  assert.ok(results.risk_grid.cells.length > 0);
});

test('buildClientRiskGrid defaults missing coverage on valid rasters to valid safe/caution/unsafe cells while keeping partial uncertain', () => {
  const rgba = generateSampleLunarRgba('mare_tranquillitatis', 800, 600);
  const dets = detectBouldersFromRgba(rgba, 800, 600, {
    imageId: 'no_manifest_sample',
    targetWidthPx: 800,
    targetHeightPx: 600,
    gsdMPerPx: 0.5,
    confidenceThreshold: 0.3,
  });

  const missingMeta: ImageMetadata = {
    ...SAMPLE_META,
    image_id: 'no_manifest_sample',
    coverage: 'missing',
    gsd_x_m_per_px: null,
    gsd_y_m_per_px: null,
  };
  const validGrid = buildClientRiskGrid(missingMeta, dets, 'lander');
  assert.ok(validGrid.cells.some((c) => c.class === 'safe'));
  assert.ok(validGrid.cells.some((c) => c.class === 'caution'));
  assert.ok(validGrid.cells.some((c) => c.class === 'unsafe'));
  assert.equal(
    validGrid.cells.some((c) => c.class === 'uncertain'),
    false,
  );

  const partialGrid = buildClientRiskGrid({ ...SAMPLE_META, coverage: 'partial' }, dets, 'lander');
  assert.ok(partialGrid.cells.every((c) => c.class === 'uncertain'));
});
