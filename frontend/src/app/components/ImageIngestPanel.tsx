import { useEffect, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Eye,
  ExternalLink,
  FileImage,
  FileJson,
  Loader2,
  Upload,
} from 'lucide-react';
import { ApiError, uploadImage } from '../api/client';
import type { CoverageState, ImageMetadata, ImageUploadResponse } from '../types/contracts';

interface ImageIngestPanelProps {
  apiConnected: boolean | null;
  onUploaded: (response: ImageUploadResponse) => void;
  onLocalPreview: (metadata: ImageMetadata, previewUrl: string) => void;
}

type IngestMode = 'raster' | 'lroc-sample';

const ACCEPTED_IMAGE_TYPES = '.png,.jpg,.jpeg,.tif,.tiff,image/png,image/jpeg,image/tiff';
const LROC_THUMBNAIL_BROWSER = 'https://data.lroc.im-ldi.com/lroc/thumbnails';
const DEFAULT_MANIFEST_NAME = 'standard_manifest.json';

const DEFAULT_STANDARD_MANIFEST = {
  gsd_x_m_per_px: 0.5,
  gsd_y_m_per_px: 0.5,
  coverage: 'valid' as CoverageState,
  coordinate_frame: 'image_px',
  image_to_lunar: null,
};

function createDefaultManifestFile(): File {
  return new File([JSON.stringify(DEFAULT_STANDARD_MANIFEST, null, 2)], DEFAULT_MANIFEST_NAME, {
    type: 'application/json',
  });
}

function measureBrowserImage(url: string): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight });
    img.onerror = () => reject(new Error('Browser could not decode this image for local preview.'));
    img.src = url;
  });
}

export function ImageIngestPanel({
  apiConnected,
  onUploaded,
  onLocalPreview,
}: ImageIngestPanelProps) {
  const [mode, setMode] = useState<IngestMode>('raster');

  // Raster upload state
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const manifestInputRef = useRef<HTMLInputElement | null>(null);
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [previewObjectUrl, setPreviewObjectUrl] = useState<string | null>(null);
  const [manifestFile, setManifestFile] = useState<File | null>(() => createDefaultManifestFile());
  const [isDragging, setIsDragging] = useState(false);

  const [showMetadataFields, setShowMetadataFields] = useState(false);
  const [sourceImageId, setSourceImageId] = useState('');
  const [gsdX, setGsdX] = useState('');
  const [gsdY, setGsdY] = useState('');
  const [coverage, setCoverage] = useState<CoverageState | ''>('');

  // LROC browse sample state
  const sampleInputRef = useRef<HTMLInputElement | null>(null);
  const [sampleFile, setSampleFile] = useState<File | null>(null);
  const [sampleProductId, setSampleProductId] = useState('');

  const [isUploading, setIsUploading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successNotice, setSuccessNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!imageFile) {
      setPreviewObjectUrl(null);
      return;
    }
    const ext = imageFile.name.toLowerCase().split('.').pop() ?? '';
    if (!['png', 'jpg', 'jpeg'].includes(ext)) {
      setPreviewObjectUrl(null);
      return;
    }
    const url = URL.createObjectURL(imageFile);
    setPreviewObjectUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [imageFile]);

  function switchMode(next: IngestMode) {
    setMode(next);
    setErrorMessage(null);
    setSuccessNotice(null);
  }

  function validateSelectedImage(file: File | null): file is File {
    if (!file) return false;
    const ext = file.name.toLowerCase().split('.').pop() ?? '';
    if (!['png', 'jpg', 'jpeg', 'tif', 'tiff'].includes(ext)) {
      setErrorMessage(
        `Unsupported file "${file.name}". Upload a PNG, JPEG, or TIFF LRO NAC image.`,
      );
      return false;
    }
    setErrorMessage(null);
    return true;
  }

  function handleFileSelection(file: File | null) {
    if (validateSelectedImage(file)) {
      setImageFile(file);
      setSuccessNotice(null);
    }
  }

  function handleSampleSelection(file: File | null) {
    setErrorMessage(null);
    setSuccessNotice(null);
    if (!file) {
      setSampleFile(null);
      return;
    }
    if (!file.name.toLowerCase().endsWith('.png') && file.type !== 'image/png') {
      setSampleFile(null);
      setErrorMessage('Select a PNG browse image from the LROC thumbnail browser.');
      return;
    }
    setSampleFile(file);
  }

  async function handleLocalPreview(file: File, customSourceId?: string) {
    const ext = file.name.toLowerCase().split('.').pop() ?? '';
    if (!['png', 'jpg', 'jpeg'].includes(ext)) {
      setErrorMessage(
        'TIFF files require the FastAPI backend to stretch 16-bit/float pixels into a browser PNG.',
      );
      return;
    }
    setErrorMessage(null);
    const url = URL.createObjectURL(file);
    try {
      const dims = await measureBrowserImage(url);
      let manifestDefaults: Partial<typeof DEFAULT_STANDARD_MANIFEST> = {};
      if (manifestFile) {
        try {
          manifestDefaults = JSON.parse(await manifestFile.text()) as Partial<
            typeof DEFAULT_STANDARD_MANIFEST
          >;
        } catch {
          manifestDefaults = {};
        }
      }
      const parsedGsdX =
        gsdX.trim() && Number(gsdX) > 0
          ? Number(gsdX)
          : typeof manifestDefaults.gsd_x_m_per_px === 'number' &&
              manifestDefaults.gsd_x_m_per_px > 0
            ? manifestDefaults.gsd_x_m_per_px
            : null;
      const parsedGsdY =
        gsdY.trim() && Number(gsdY) > 0
          ? Number(gsdY)
          : typeof manifestDefaults.gsd_y_m_per_px === 'number' &&
              manifestDefaults.gsd_y_m_per_px > 0
            ? manifestDefaults.gsd_y_m_per_px
            : null;
      const hasValidDims = dims.width > 0 && dims.height > 0;
      const resolvedCoverage = (
        coverage === 'partial'
          ? 'partial'
          : coverage === 'valid' || hasValidDims
            ? 'valid'
            : manifestDefaults.coverage || 'missing'
      ) as CoverageState;
      const id = `local_${Date.now().toString(36)}`;
      const srcId = (customSourceId || sourceImageId).trim() || file.name.replace(/\.[^.]+$/, '');
      const meta: ImageMetadata = {
        image_id: id,
        source_image_id: srcId,
        width_px: dims.width,
        height_px: dims.height,
        gsd_x_m_per_px: parsedGsdX,
        gsd_y_m_per_px: parsedGsdY,
        coverage: resolvedCoverage,
        coordinate_frame: 'image_px',
        image_to_lunar: null,
      };
      onLocalPreview(meta, url);
    } catch (err) {
      URL.revokeObjectURL(url);
      setErrorMessage(err instanceof Error ? err.message : 'Unable to open local preview.');
    }
  }

  async function handleRasterSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!imageFile) {
      setErrorMessage('Select a PNG, JPEG, or TIFF image before uploading.');
      return;
    }

    if (gsdX.trim() && (Number.isNaN(Number(gsdX)) || Number(gsdX) <= 0)) {
      setErrorMessage('GSD X must be a positive number in m/px.');
      return;
    }
    if (gsdY.trim() && (Number.isNaN(Number(gsdY)) || Number(gsdY) <= 0)) {
      setErrorMessage('GSD Y must be a positive number in m/px.');
      return;
    }

    setIsUploading(true);
    setErrorMessage(null);
    setSuccessNotice(null);

    try {
      const response = await uploadImage({
        file: imageFile,
        manifest: manifestFile,
        sourceImageId,
        gsdXMPerPx: gsdX,
        gsdYMPerPx: gsdY,
        coverage,
      });

      setSuccessNotice(
        `Ingested ${response.metadata.source_image_id} (${response.metadata.width_px} × ${response.metadata.height_px} px, ${response.metadata.coordinate_frame}).`,
      );
      setImageFile(null);
      setManifestFile(createDefaultManifestFile());
      if (imageInputRef.current) imageInputRef.current.value = '';
      if (manifestInputRef.current) manifestInputRef.current.value = '';
      onUploaded(response);
    } catch (err) {
      setErrorMessage(
        err instanceof ApiError
          ? err.message
          : 'Upload failed. Verify the FastAPI backend is reachable.',
      );
    } finally {
      setIsUploading(false);
    }
  }

  async function handleSampleSubmit(event: React.FormEvent) {
    event.preventDefault();
    const normalizedId = sampleProductId.trim();
    if (!sampleFile) {
      setErrorMessage('Choose an LROC browse PNG first.');
      return;
    }
    if (!normalizedId) {
      setErrorMessage('Enter the NAC product ID from the LROC page.');
      return;
    }

    setIsUploading(true);
    setErrorMessage(null);
    setSuccessNotice(null);

    try {
      const response = await uploadImage({
        file: sampleFile,
        sourceImageId: normalizedId,
        coverage: 'valid',
      });
      onUploaded(response);
      setSuccessNotice(
        `${normalizedId} added (${response.metadata.width_px} × ${response.metadata.height_px} px, coverage ${response.metadata.coverage}).`,
      );
      setSampleFile(null);
      if (sampleInputRef.current) sampleInputRef.current.value = '';
    } catch (err) {
      setErrorMessage(
        err instanceof ApiError
          ? err.message
          : 'Unable to upload browse PNG. Check the backend connection.',
      );
    } finally {
      setIsUploading(false);
    }
  }

  const isTiff = imageFile ? /\.tiff?$/i.test(imageFile.name) : false;
  const canLocalPreviewRaster = Boolean(imageFile) && !isTiff;

  return (
    <section className="ms-panel flex flex-col" aria-labelledby="ingest-heading">
      {/* Header + Mode Switch */}
      <div className="px-4 py-3 border-b border-[var(--ms-border-subtle)] flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 id="ingest-heading" className="text-sm font-semibold text-[#efece3]">
            Scene Ingest
          </h2>
          <p className="text-xs text-[#a8a498]">
            Upload LRO NAC imagery or inspect a raster locally in browser.
          </p>
        </div>

        <div
          className="inline-flex p-0.5 rounded bg-[var(--ms-bg-well)] border border-[var(--ms-border-subtle)]"
          role="tablist"
          aria-label="Ingest source"
        >
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'raster'}
            onClick={() => switchMode('raster')}
            className={`px-2.5 py-1 text-xs font-medium rounded-[3px] transition-colors cursor-pointer ${
              mode === 'raster'
                ? 'bg-[var(--ms-bg-elevated)] text-[#efece3] border border-[var(--ms-border-strong)]'
                : 'text-[#a8a498] hover:text-[#efece3] border border-transparent'
            }`}
          >
            Local Raster
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'lroc-sample'}
            onClick={() => switchMode('lroc-sample')}
            className={`px-2.5 py-1 text-xs font-medium rounded-[3px] transition-colors cursor-pointer ${
              mode === 'lroc-sample'
                ? 'bg-[var(--ms-bg-elevated)] text-[#efece3] border border-[var(--ms-border-strong)]'
                : 'text-[#a8a498] hover:text-[#efece3] border border-transparent'
            }`}
          >
            LROC Browse PNG
          </button>
        </div>
      </div>

      {mode === 'raster' ? (
        <form onSubmit={handleRasterSubmit} className="p-4 flex flex-col gap-3.5">
          {/* File Dropzone */}
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setIsDragging(false);
              handleFileSelection(e.dataTransfer.files?.[0] ?? null);
            }}
            className={`border border-dashed rounded p-4 transition-colors ${
              isDragging
                ? 'border-[var(--ms-accent)] bg-[var(--ms-accent-soft)]'
                : imageFile
                  ? 'border-[var(--ms-border-strong)] bg-[var(--ms-bg-well)]'
                  : 'border-[var(--ms-border-strong)] bg-[var(--ms-bg-well)] hover:border-[#a8a498]/50'
            }`}
          >
            <input
              ref={imageInputRef}
              id="nac-image-input"
              type="file"
              accept={ACCEPTED_IMAGE_TYPES}
              className="sr-only"
              onChange={(e) => handleFileSelection(e.target.files?.[0] ?? null)}
            />

            {previewObjectUrl ? (
              <div className="flex items-center gap-3">
                <img
                  src={previewObjectUrl}
                  alt="Selected NAC preview"
                  className="w-16 h-16 rounded border border-[var(--ms-border-strong)] object-cover bg-black shrink-0"
                />
                <div className="min-w-0 flex-1">
                  <p className="text-xs font-medium text-[#efece3] truncate">{imageFile?.name}</p>
                  <p className="text-[11px] font-mono text-[#a8a498] mt-0.5 tabular-nums">
                    {imageFile ? `${(imageFile.size / (1024 * 1024)).toFixed(2)} MB` : ''}
                  </p>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => imageInputRef.current?.click()}
                    className="ms-btn-secondary text-xs py-1 px-2.5"
                  >
                    Change
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setImageFile(null);
                      if (imageInputRef.current) imageInputRef.current.value = '';
                    }}
                    className="ms-btn-ghost"
                  >
                    Clear
                  </button>
                </div>
              </div>
            ) : isTiff && imageFile ? (
              <div className="flex items-center gap-3">
                <FileImage className="w-5 h-5 text-[var(--ms-accent)] shrink-0" />
                <div className="min-w-0 flex-1">
                  <p className="text-xs font-medium text-[#efece3] truncate">{imageFile.name}</p>
                  <p className="text-[11px] text-[#a8a498] mt-0.5">
                    {(imageFile.size / (1024 * 1024)).toFixed(2)} MB · Server normalizes 16-bit/float TIFF preview
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setImageFile(null);
                    if (imageInputRef.current) imageInputRef.current.value = '';
                  }}
                  className="ms-btn-ghost shrink-0"
                >
                  Clear
                </button>
              </div>
            ) : (
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="text-left">
                  <p className="text-xs font-medium text-[#efece3]">
                    Drop NAC raster here or select a file
                  </p>
                  <p className="text-[11px] text-[#737067] mt-0.5 font-mono">
                    .png · .jpg · .tif / .tiff
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => imageInputRef.current?.click()}
                  className="ms-btn-secondary text-xs shrink-0"
                >
                  Select File
                </button>
              </div>
            )}
          </div>

          {/* Standard / Custom manifest file */}
          <div className="ms-well px-3 py-2.5 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2 min-w-0">
              <FileJson className="w-4 h-4 text-[#a8a498] shrink-0" />
              <div className="min-w-0">
                <p className="text-xs font-medium text-[#efece3]">Sidecar Manifest (.json)</p>
                <p className="text-[11px] text-[#737067] truncate">
                  {manifestFile
                    ? manifestFile.name === DEFAULT_MANIFEST_NAME
                      ? `${manifestFile.name} (default · 0.5 m/px, valid)`
                      : manifestFile.name
                    : 'No manifest attached (GSD/coverage will be missing)'}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <input
                ref={manifestInputRef}
                id="nac-manifest-input"
                type="file"
                accept=".json,application/json"
                className="sr-only"
                onChange={(e) => setManifestFile(e.target.files?.[0] ?? null)}
              />
              <button
                type="button"
                onClick={() => manifestInputRef.current?.click()}
                className="ms-btn-secondary text-xs py-1 px-2.5"
              >
                {manifestFile ? 'Replace' : 'Attach'}
              </button>
              {!manifestFile && (
                <button
                  type="button"
                  onClick={() => setManifestFile(createDefaultManifestFile())}
                  className="ms-btn-ghost text-xs"
                >
                  Use Default
                </button>
              )}
              {manifestFile && (
                <button
                  type="button"
                  onClick={() => {
                    setManifestFile(null);
                    if (manifestInputRef.current) manifestInputRef.current.value = '';
                  }}
                  className="ms-btn-ghost"
                >
                  Remove
                </button>
              )}
            </div>
          </div>

          {/* Collapsible manual overrides */}
          <div>
            <button
              type="button"
              onClick={() => setShowMetadataFields((prev) => !prev)}
              className="inline-flex items-center gap-1.5 text-xs text-[#a8a498] hover:text-[#efece3] font-medium cursor-pointer"
            >
              {showMetadataFields ? (
                <ChevronUp className="w-3.5 h-3.5" />
              ) : (
                <ChevronDown className="w-3.5 h-3.5" />
              )}
              <span>Manual scale &amp; coverage overrides</span>
            </button>

            {showMetadataFields && (
              <div className="mt-2.5 ms-well p-3 grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <p className="sm:col-span-2 text-[11px] text-[#a8a498] leading-relaxed">
                  Enter verified product values only. Missing GSD or non-valid coverage keeps cells
                  in <code className="text-[#efece3]">uncertain</code>; lunar coordinates require a
                  manifest transform.
                </p>

                <label className="flex flex-col gap-1 text-[11px] text-[#a8a498]">
                  <span>NAC Product ID</span>
                  <input
                    type="text"
                    value={sourceImageId}
                    onChange={(e) => setSourceImageId(e.target.value)}
                    placeholder="M1234567890L"
                    className="ms-input font-mono text-xs"
                  />
                </label>

                <label className="flex flex-col gap-1 text-[11px] text-[#a8a498]">
                  <span>Coverage</span>
                  <select
                    value={coverage}
                    onChange={(e) => setCoverage(e.target.value as CoverageState | '')}
                    className="ms-input text-xs"
                  >
                    <option value="">From manifest (or missing)</option>
                    <option value="valid">valid</option>
                    <option value="partial">partial</option>
                    <option value="missing">missing</option>
                  </select>
                </label>

                <label className="flex flex-col gap-1 text-[11px] text-[#a8a498]">
                  <span>GSD X (m/px)</span>
                  <input
                    type="number"
                    step="any"
                    min="0.001"
                    value={gsdX}
                    onChange={(e) => setGsdX(e.target.value)}
                    placeholder="0.50"
                    className="ms-input font-mono text-xs tabular-nums"
                  />
                </label>

                <label className="flex flex-col gap-1 text-[11px] text-[#a8a498]">
                  <span>GSD Y (m/px)</span>
                  <input
                    type="number"
                    step="any"
                    min="0.001"
                    value={gsdY}
                    onChange={(e) => setGsdY(e.target.value)}
                    placeholder="0.50"
                    className="ms-input font-mono text-xs tabular-nums"
                  />
                </label>
              </div>
            )}
          </div>

          {errorMessage && (
            <div
              role="alert"
              className="text-xs text-[#f2b5ae] bg-[#2a1513] border border-[#dc685c]/40 rounded px-3 py-2"
            >
              {errorMessage}
            </div>
          )}

          {successNotice && (
            <div
              role="status"
              className="text-xs text-[#b5dec9] bg-[#13241c] border border-[#5bb58b]/40 rounded px-3 py-2"
            >
              {successNotice}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="submit"
              disabled={!imageFile || isUploading}
              className="ms-btn-primary flex-1"
            >
              {isUploading ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Uploading &amp; Inspecting…</span>
                </>
              ) : (
                <>
                  <Upload className="w-3.5 h-3.5" />
                  <span>{apiConnected === false ? 'Upload (Requires API)' : 'Upload to Backend'}</span>
                </>
              )}
            </button>

            {canLocalPreviewRaster && imageFile && (
              <button
                type="button"
                onClick={() => void handleLocalPreview(imageFile)}
                className="ms-btn-secondary shrink-0"
                title="Open image immediately in the browser 2D/3D workbench without uploading"
              >
                <Eye className="w-3.5 h-3.5" />
                <span>Local Preview</span>
              </button>
            )}
          </div>
        </form>
      ) : (
        <form onSubmit={handleSampleSubmit} className="p-4 flex flex-col gap-3.5">
          <div className="ms-well p-3 flex items-start justify-between gap-3">
            <div className="text-xs">
              <p className="font-medium text-[#efece3]">1. Download a browse PNG from LROC</p>
              <p className="text-[11px] text-[#a8a498] mt-0.5 leading-relaxed">
                Pick any NAC product from the official thumbnail index and note its product ID.
                Browse PNGs carry no GSD or coverage, so risk cells remain uncertain.
              </p>
            </div>
            <a
              href={LROC_THUMBNAIL_BROWSER}
              target="_blank"
              rel="noreferrer"
              className="ms-btn-secondary text-xs py-1 px-2.5 shrink-0"
            >
              <span>LROC Index</span>
              <ExternalLink className="w-3 h-3" />
            </a>
          </div>

          <div className="ms-well p-3 flex flex-col gap-2.5">
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-xs font-medium text-[#efece3]">2. Select downloaded PNG</p>
                <p className="text-[11px] text-[#737067] truncate mt-0.5">
                  {sampleFile ? sampleFile.name : 'No file chosen'}
                </p>
              </div>
              <input
                ref={sampleInputRef}
                type="file"
                accept=".png,image/png"
                className="sr-only"
                onChange={(e) => handleSampleSelection(e.target.files?.[0] ?? null)}
              />
              <button
                type="button"
                onClick={() => sampleInputRef.current?.click()}
                className="ms-btn-secondary text-xs py-1 px-2.5 shrink-0"
              >
                {sampleFile ? 'Change' : 'Choose PNG'}
              </button>
            </div>

            <label className="flex flex-col gap-1 text-[11px] text-[#a8a498]">
              <span>NAC Product ID</span>
              <input
                type="text"
                value={sampleProductId}
                onChange={(e) => setSampleProductId(e.target.value)}
                placeholder="e.g. M1234567890L"
                className="ms-input font-mono text-xs"
              />
            </label>
          </div>

          {errorMessage && (
            <div
              role="alert"
              className="text-xs text-[#f2b5ae] bg-[#2a1513] border border-[#dc685c]/40 rounded px-3 py-2"
            >
              {errorMessage}
            </div>
          )}

          {successNotice && (
            <div
              role="status"
              className="text-xs text-[#b5dec9] bg-[#13241c] border border-[#5bb58b]/40 rounded px-3 py-2"
            >
              {successNotice}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="submit"
              disabled={isUploading || !sampleFile || !sampleProductId.trim()}
              className="ms-btn-primary flex-1"
            >
              {isUploading ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Uploading…</span>
                </>
              ) : (
                <>
                  <Upload className="w-3.5 h-3.5" />
                  <span>Add LROC Sample</span>
                </>
              )}
            </button>
            {sampleFile && (
              <button
                type="button"
                onClick={() => void handleLocalPreview(sampleFile, sampleProductId)}
                className="ms-btn-secondary shrink-0"
              >
                <Eye className="w-3.5 h-3.5" />
                <span>Local Preview</span>
              </button>
            )}
          </div>
        </form>
      )}
    </section>
  );
}
