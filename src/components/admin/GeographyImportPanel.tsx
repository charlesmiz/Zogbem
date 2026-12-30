'use client';

import { useCallback, useEffect, useMemo, useState, type ChangeEvent } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  CloudDownload,
  FileUp,
  RefreshCw,
  ShieldAlert,
  Upload,
  X,
} from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { FormField } from '@/components/ui/FormField';
import { NoticeBanner } from '@/components/ui/NoticeBanner';
import { StatusTag } from '@/components/ui/StatusTag';
import { SurfaceCard } from '@/components/ui/SurfaceCard';
import {
  GRID3_WARDS_V4_DATASET_DEFAULTS,
  MAX_GEO_IMPORT_BYTES,
  type GeoImportCommitCounts,
  type GeoImportPreviewSummary,
} from '@/lib/admin/geography';
import type {
  Grid3AvailableState,
  Grid3ProviderCatalogResponse,
} from '@/lib/admin/grid3-source';

type ImportMethod = 'grid3_direct' | 'manual_geojson';

interface GeographyImportPanelProps {
  migrationReady: boolean;
  onClose: () => void;
  onImported: (result: GeoImportCommitCounts) => Promise<void> | void;
}

export function GeographyImportPanel({
  migrationReady,
  onClose,
  onImported,
}: GeographyImportPanelProps) {
  const [importMethod, setImportMethod] = useState<ImportMethod>('grid3_direct');

  // Direct GRID3 v4.0 state catalog
  const [grid3Catalog, setGrid3Catalog] =
    useState<Grid3ProviderCatalogResponse | null>(null);
  const [loadingCatalog, setLoadingCatalog] = useState(false);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [selectedStateCode, setSelectedStateCode] = useState<string>('KW');

  // Manual GeoJSON fallback state
  const [datasetKey, setDatasetKey] = useState<string>(
    GRID3_WARDS_V4_DATASET_DEFAULTS.datasetKey
  );
  const [datasetName, setDatasetName] = useState<string>(
    GRID3_WARDS_V4_DATASET_DEFAULTS.datasetName
  );
  const [datasetVersion, setDatasetVersion] = useState<string>(
    GRID3_WARDS_V4_DATASET_DEFAULTS.datasetVersion
  );
  const [sourceName, setSourceName] = useState<string>(
    GRID3_WARDS_V4_DATASET_DEFAULTS.sourceName
  );
  const [attribution, setAttribution] = useState<string>(
    GRID3_WARDS_V4_DATASET_DEFAULTS.attribution
  );
  const [fileName, setFileName] = useState<string | null>(null);
  const [parsedGeoJson, setParsedGeoJson] = useState<unknown | null>(null);

  // Shared preview / commit workflow state
  const [preview, setPreview] = useState<GeoImportPreviewSummary | null>(null);
  const [commitSummary, setCommitSummary] = useState<GeoImportCommitCounts | null>(null);
  const [confirmChecked, setConfirmChecked] = useState(false);
  const [busyMode, setBusyMode] = useState<'preview' | 'commit' | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const loadGrid3Catalog = useCallback(async () => {
    setLoadingCatalog(true);
    setCatalogError(null);
    try {
      const res = await fetch('/api/admin/geography/import', {
        method: 'GET',
        cache: 'no-store',
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data || !Array.isArray(data.states)) {
        setCatalogError(
          data?.error ||
            'Unable to fetch the live state list from the official GRID3 v4.0 service. You can retry or switch to Manual GeoJSON Upload.'
        );
        return;
      }
      const parsed = data as Grid3ProviderCatalogResponse;
      setGrid3Catalog(parsed);
      setSelectedStateCode((prev) => {
        if (prev && parsed.states.some((s) => s.stateCode === prev)) {
          return prev;
        }
        return parsed.defaultStateCode || parsed.states[0]?.stateCode || 'KW';
      });
    } catch {
      setCatalogError(
        'Network error while contacting the GRID3 v4.0 geography metadata endpoint. Retry or use Manual GeoJSON Upload.'
      );
    } finally {
      setLoadingCatalog(false);
    }
  }, []);

  useEffect(() => {
    void loadGrid3Catalog();
  }, [loadGrid3Catalog]);

  const selectedStateInfo: Grid3AvailableState | null = useMemo(() => {
    if (!grid3Catalog) return null;
    return (
      grid3Catalog.states.find((s) => s.stateCode === selectedStateCode) ?? null
    );
  }, [grid3Catalog, selectedStateCode]);

  const busy = busyMode !== null;

  function switchMethod(next: ImportMethod) {
    if (next === importMethod || busy) return;
    setImportMethod(next);
    setPreview(null);
    setCommitSummary(null);
    setConfirmChecked(false);
    setErrorMessage(null);
  }

  function resetForAnotherImport() {
    setPreview(null);
    setCommitSummary(null);
    setConfirmChecked(false);
    setErrorMessage(null);
  }

  async function handleFileChange(e: ChangeEvent<HTMLInputElement>) {
    setErrorMessage(null);
    setPreview(null);
    setCommitSummary(null);
    setConfirmChecked(false);
    setParsedGeoJson(null);
    setFileName(null);

    const file = e.target.files?.[0];
    if (!file) return;

    if (file.size > MAX_GEO_IMPORT_BYTES) {
      setErrorMessage(
        `File exceeds the ${Math.round(MAX_GEO_IMPORT_BYTES / (1024 * 1024))} MB limit. Filter the dataset to a single state (e.g. Kwara) before uploading, or use Direct GRID3 Import above.`
      );
      return;
    }

    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      setFileName(file.name);
      setParsedGeoJson(parsed);
    } catch {
      setErrorMessage(
        'Could not parse JSON. Upload a valid GeoJSON (.geojson or .json) FeatureCollection.'
      );
    }
  }

  function buildManualDatasetPayload() {
    return {
      datasetKey: datasetKey.trim().toLowerCase(),
      datasetName: datasetName.trim(),
      datasetVersion: datasetVersion.trim(),
      sourceName: sourceName.trim(),
      sourceUrl: GRID3_WARDS_V4_DATASET_DEFAULTS.sourceUrl,
      attribution: attribution.trim(),
      licenseOrDisclaimer: GRID3_WARDS_V4_DATASET_DEFAULTS.licenseOrDisclaimer,
    };
  }

  async function handleRunDirectPreview() {
    if (!selectedStateCode) {
      setErrorMessage('Select a Nigerian state before previewing from GRID3.');
      return;
    }
    setBusyMode('preview');
    setErrorMessage(null);
    setPreview(null);
    setCommitSummary(null);
    setConfirmChecked(false);
    try {
      const res = await fetch('/api/admin/geography/import', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'ZOGBEM',
        },
        body: JSON.stringify({
          source: 'grid3_arcgis_v4',
          mode: 'preview',
          stateCode: selectedStateCode,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        if (data?.preview) {
          setPreview(data.preview as GeoImportPreviewSummary);
        }
        setErrorMessage(
          data?.error ||
            'Unable to preview state wards from the official GRID3 v4.0 service.'
        );
        return;
      }
      setPreview(data.preview as GeoImportPreviewSummary);
    } catch {
      setErrorMessage(
        'Network error while fetching preview data from the GRID3 v4.0 service.'
      );
    } finally {
      setBusyMode(null);
    }
  }

  async function handleRunManualPreview() {
    if (!parsedGeoJson) {
      setErrorMessage('Select a GeoJSON FeatureCollection file first.');
      return;
    }
    setBusyMode('preview');
    setErrorMessage(null);
    setPreview(null);
    setCommitSummary(null);
    setConfirmChecked(false);
    try {
      const res = await fetch('/api/admin/geography/import', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'ZOGBEM',
        },
        body: JSON.stringify({
          source: 'manual_geojson',
          mode: 'preview',
          dataset: buildManualDatasetPayload(),
          geojson: parsedGeoJson,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        if (data?.preview) {
          setPreview(data.preview as GeoImportPreviewSummary);
        }
        setErrorMessage(
          data?.error || 'Validation failed for the uploaded GeoJSON dataset.'
        );
        return;
      }
      setPreview(data.preview as GeoImportPreviewSummary);
    } catch {
      setErrorMessage('Network error while validating GeoJSON dataset.');
    } finally {
      setBusyMode(null);
    }
  }

  async function handleCommitImport() {
    if (!preview?.valid || !confirmChecked) return;
    if (importMethod === 'manual_geojson' && !parsedGeoJson) return;

    setBusyMode('commit');
    setErrorMessage(null);
    try {
      const payload =
        importMethod === 'grid3_direct'
          ? {
              source: 'grid3_arcgis_v4',
              mode: 'commit',
              confirmImport: true,
              stateCode: selectedStateCode,
            }
          : {
              source: 'manual_geojson',
              mode: 'commit',
              confirmImport: true,
              dataset: buildManualDatasetPayload(),
              geojson: parsedGeoJson,
            };

      const res = await fetch('/api/admin/geography/import', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'ZOGBEM',
        },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.commitResult) {
        if (data?.preview) {
          setPreview(data.preview as GeoImportPreviewSummary);
        }
        setErrorMessage(
          data?.error || 'Could not import reference geography right now.'
        );
        return;
      }

      const result = data.commitResult as GeoImportCommitCounts;
      setCommitSummary(result);
      await onImported(result);
    } catch {
      setErrorMessage('Network error while committing reference geography.');
    } finally {
      setBusyMode(null);
    }
  }

  const validGeometries = preview
    ? (preview.validGeometryCount ?? preview.validFeatureCount)
    : 0;
  const invalidGeometries = preview
    ? (preview.invalidGeometryCount ?? preview.invalidFeatureCount)
    : 0;
  const duplicateSourceIds = preview?.duplicateSourceIdentifiers ?? [];
  const ambiguousRelationships = preview?.ambiguousRelationships ?? [];

  return (
    <SurfaceCard
      kicker="Reference Geography Importer"
      title="Import Nigerian States, LGAs & Operational Wards"
      description="Import state-level operational ward boundaries directly from the official GRID3 NGA Operational Wards v4.0 service (recommended), or upload a GeoJSON file manually. Imported wards are administrative reference context only and never create or activate GBEMIDEBE service zones."
      action={
        <Button type="button" size="sm" variant="ghost" onClick={onClose}>
          <X className="h-4 w-4" aria-hidden="true" />
          <span>Close</span>
        </Button>
      }
    >
      <div className="space-y-5">
        {!migrationReady && (
          <NoticeBanner tone="warning" title="Migration 0012 required before commit">
            You can preview and validate reference geography right now, but committing to the database requires applying Migration 0012 (`0012_geographic_catalogue_and_zone_ward_links.sql`) in Supabase first.
          </NoticeBanner>
        )}

        {/* Two-method segmented selector */}
        <div
          role="tablist"
          aria-label="Geography import method"
          className="grid grid-cols-1 gap-2 rounded-3xl border border-hairline bg-canvas/70 p-1.5 sm:grid-cols-2"
        >
          <button
            type="button"
            role="tab"
            aria-selected={importMethod === 'grid3_direct'}
            onClick={() => switchMethod('grid3_direct')}
            disabled={busy}
            className={`flex items-center justify-between gap-2 rounded-lg px-3.5 py-2.5 text-left transition ${
              importMethod === 'grid3_direct'
                ? 'bg-brand-navy text-white shadow-sm'
                : 'text-ink hover:bg-surface'
            }`}
          >
            <div className="flex items-center gap-2.5">
              <CloudDownload className="h-4 w-4 shrink-0" aria-hidden="true" />
              <div>
                <p className="text-xs font-semibold">Import directly from GRID3</p>
                <p
                  className={`text-[11px] ${
                    importMethod === 'grid3_direct'
                      ? 'text-white/80'
                      : 'text-ink-muted'
                  }`}
                >
                  Preferred · Live official v4.0 state query
                </p>
              </div>
            </div>
            <span
              className={`rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase ${
                importMethod === 'grid3_direct'
                  ? 'bg-white/20 text-white'
                  : 'bg-blue-50 text-blue-700'
              }`}
            >
              Preferred
            </span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={importMethod === 'manual_geojson'}
            onClick={() => switchMethod('manual_geojson')}
            disabled={busy}
            className={`flex items-center gap-2.5 rounded-lg px-3.5 py-2.5 text-left transition ${
              importMethod === 'manual_geojson'
                ? 'bg-brand-navy text-white shadow-sm'
                : 'text-ink hover:bg-surface'
            }`}
          >
            <FileUp className="h-4 w-4 shrink-0" aria-hidden="true" />
            <div>
              <p className="text-xs font-semibold">Upload GeoJSON manually</p>
              <p
                className={`text-[11px] ${
                  importMethod === 'manual_geojson'
                    ? 'text-white/80'
                    : 'text-ink-muted'
                }`}
              >
                Fallback · Local .geojson / .json file (up to 10 MB)
              </p>
            </div>
          </button>
        </div>

        {/* Post-import result summary */}
        {commitSummary && (
          <div className="space-y-4 rounded-xl border border-status-success/40 bg-status-success/5 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <CheckCircle2
                  className="h-5 w-5 text-status-success"
                  aria-hidden="true"
                />
                <div>
                  <p className="text-sm font-semibold text-ink">
                    Reference geography import complete
                    {commitSummary.selectedStateName
                      ? ` — ${commitSummary.selectedStateName} (${commitSummary.selectedStateCode})`
                      : ''}
                  </p>
                  <p className="text-xs text-ink-muted">
                    Dataset: {commitSummary.datasetKey}
                    {commitSummary.datasetVersion
                      ? ` · ${commitSummary.datasetVersion}`
                      : ''}
                    . No GBEMIDEBE service zones were created or activated automatically.
                  </p>
                </div>
              </div>
              <StatusTag tone="success">Audit logged</StatusTag>
            </div>

            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 text-xs">
              <div className="rounded-lg border border-hairline bg-surface p-2.5">
                <p className="text-ink-muted">States</p>
                <p className="mt-1 text-base font-bold text-ink tabular-nums">
                  {commitSummary.statesCreated} new · {commitSummary.statesUpdated} updated
                </p>
              </div>
              <div className="rounded-lg border border-hairline bg-surface p-2.5">
                <p className="text-ink-muted">LGAs</p>
                <p className="mt-1 text-base font-bold text-ink tabular-nums">
                  {commitSummary.lgasCreated} new · {commitSummary.lgasUpdated} updated
                </p>
              </div>
              <div className="rounded-lg border border-hairline bg-surface p-2.5">
                <p className="text-ink-muted">Wards</p>
                <p className="mt-1 text-base font-bold text-status-success tabular-nums">
                  {commitSummary.wardsCreated} new · {commitSummary.wardsUpdated} updated
                </p>
              </div>
              <div className="rounded-lg border border-hairline bg-surface p-2.5">
                <p className="text-ink-muted">Validation failures</p>
                <p className="mt-1 text-base font-bold text-ink tabular-nums">
                  {commitSummary.failures ?? 0}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={resetForAnotherImport}
              >
                Import another state
              </Button>
              <Button type="button" variant="accent" size="sm" onClick={onClose}>
                Done &amp; view catalogue
              </Button>
            </div>
          </div>
        )}

        {/* METHOD A: Direct GRID3 NGA Operational Wards v4.0 */}
        {importMethod === 'grid3_direct' && !commitSummary && (
          <div className="space-y-4">
            <NoticeBanner tone="info" title="Official GRID3 NGA Operational Wards v4.0">
              {grid3Catalog?.dataset.attribution ||
                GRID3_WARDS_V4_DATASET_DEFAULTS.attribution}{' '}
              Operational reference boundaries only — not legally certified cadastral boundaries.
              v4.0 updates 31 states and FCT;{' '}
              <strong>
                {(grid3Catalog?.carriedOverStates ?? []).length > 0
                  ? grid3Catalog!.carriedOverStates.map((s) => s.stateName).join(', ')
                  : 'Benue, Cross River, Ebonyi, Plateau, Taraba'}
              </strong>{' '}
              are included in v4.0 as carried-over boundaries without updates.
            </NoticeBanner>

            {catalogError && (
              <NoticeBanner tone="danger" title="Could not load live GRID3 state list">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span>{catalogError}</span>
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={() => void loadGrid3Catalog()}
                    disabled={loadingCatalog}
                  >
                    <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Retry</span>
                  </Button>
                </div>
              </NoticeBanner>
            )}

            <div className="rounded-3xl border border-hairline bg-canvas/50 p-4 space-y-3">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
                <div className="flex-1 space-y-1.5">
                  <label
                    htmlFor="grid3-direct-state-select"
                    className="block text-xs font-semibold text-ink"
                  >
                    Select Nigerian state to import from GRID3 v4.0
                  </label>
                  <select
                    id="grid3-direct-state-select"
                    value={selectedStateCode}
                    disabled={loadingCatalog || busy || !grid3Catalog}
                    onChange={(e) => {
                      setSelectedStateCode(e.target.value);
                      setPreview(null);
                      setConfirmChecked(false);
                      setErrorMessage(null);
                    }}
                    className="min-h-[44px] w-full rounded-3xl border border-hairline bg-surface shadow-[0_10px_28px_rgba(0,18,49,0.07)] px-3 text-sm text-ink"
                  >
                    {loadingCatalog && !grid3Catalog ? (
                      <option value="KW">Loading live Nigerian states from GRID3 v4.0...</option>
                    ) : grid3Catalog ? (
                      grid3Catalog.states.map((st) => (
                        <option key={st.stateCode} value={st.stateCode}>
                          {st.stateName} ({st.stateCode})
                          {!st.updatedInV4 ? ' — Carried over (not updated in v4.0)' : ''}
                          {st.stateCode === 'KW' ? ' — Recommended pilot state' : ''}
                        </option>
                      ))
                    ) : (
                      <option value="KW">Kwara (KW)</option>
                    )}
                  </select>
                </div>

                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => void loadGrid3Catalog()}
                  disabled={loadingCatalog || busy}
                >
                  <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{loadingCatalog ? 'Loading...' : 'Refresh states'}</span>
                </Button>
              </div>

              {selectedStateInfo && (
                <div className="flex flex-wrap items-center gap-2 text-xs text-ink-muted">
                  <StatusTag
                    tone={selectedStateInfo.updatedInV4 ? 'success' : 'warning'}
                  >
                    {selectedStateInfo.updatedInV4
                      ? 'Updated in v4.0'
                      : 'Carried over in v4.0'}
                  </StatusTag>
                  <span>{selectedStateInfo.releaseNote}</span>
                </div>
              )}

              {selectedStateInfo && !selectedStateInfo.updatedInV4 && (
                <div className="flex items-start gap-2 rounded-lg border border-status-warning/40 bg-status-warning/10 p-3 text-xs text-ink">
                  <AlertTriangle
                    className="mt-0.5 h-4 w-4 shrink-0 text-status-warning"
                    aria-hidden="true"
                  />
                  <p>
                    <strong>Carried-over state notice:</strong> Per GRID3 NGA Operational Wards v4.0 metadata,{' '}
                    <strong>{selectedStateInfo.stateName}</strong> is included in this service from an earlier release without boundary updates. You can still preview and import it safely.
                  </p>
                </div>
              )}

              <p className="text-[11px] text-ink-muted">
                Source layer:{' '}
                <span className="font-mono text-ink">
                  GRID3_NGA_operational_wards_v4_0 / FeatureServer/0
                </span>{' '}
                (EPSG:4326, server-side deterministic <span className="font-mono">OBJECTID ASC</span> pagination).
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <Button
                type="button"
                variant="accent"
                onClick={() => void handleRunDirectPreview()}
                disabled={busy || loadingCatalog || !grid3Catalog}
              >
                <CloudDownload className="h-4 w-4" aria-hidden="true" />
                <span>
                  {busyMode === 'preview'
                    ? `Fetching & validating ${selectedStateInfo?.stateName ?? selectedStateCode} from GRID3...`
                    : `1. Preview & validate ${selectedStateInfo?.stateName ?? selectedStateCode} from GRID3`}
                </span>
              </Button>
            </div>
          </div>
        )}

        {/* METHOD B: Existing Manual GeoJSON Upload Fallback */}
        {importMethod === 'manual_geojson' && !commitSummary && (
          <div className="space-y-4">
            <NoticeBanner tone="info" title="Manual GeoJSON upload fallback">
              Upload a GeoJSON FeatureCollection exported from GRID3 or a compatible Nigerian administrative ward source (max 10 MB / 2,000 features per upload). Re-importing updates reference records idempotently by stable codes without touching existing GBEMIDEBE service zones.
            </NoticeBanner>

            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              <FormField
                id="geo-import-dataset-name"
                label="Dataset name"
                required
                value={datasetName}
                onChange={(e) => setDatasetName(e.target.value)}
              />
              <FormField
                id="geo-import-dataset-version"
                label="Dataset version"
                required
                value={datasetVersion}
                onChange={(e) => setDatasetVersion(e.target.value)}
              />
              <FormField
                id="geo-import-dataset-key"
                label="Dataset key"
                required
                value={datasetKey}
                onChange={(e) => setDatasetKey(e.target.value.toLowerCase())}
                helperText="Stable lowercase key used for idempotent provenance updates."
              />
              <FormField
                id="geo-import-source-name"
                label="Source organisation"
                required
                value={sourceName}
                onChange={(e) => setSourceName(e.target.value)}
              />
            </div>

            <FormField
              id="geo-import-attribution"
              label="Attribution"
              required
              value={attribution}
              onChange={(e) => setAttribution(e.target.value)}
            />

            <div className="rounded-xl border border-dashed border-hairline bg-canvas/60 p-4">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex items-start gap-3">
                  <FileUp
                    className="mt-0.5 h-5 w-5 shrink-0 text-brand-navy"
                    aria-hidden="true"
                  />
                  <div>
                    <p className="text-sm font-semibold text-ink">
                      {fileName
                        ? `Loaded: ${fileName}`
                        : 'Choose a GeoJSON FeatureCollection (.geojson / .json)'}
                    </p>
                    <p className="mt-0.5 text-xs text-ink-muted">
                      Expected manual GeoJSON attributes per feature:{' '}
                      <span className="font-mono">statecode</span>,{' '}
                      <span className="font-mono">statename</span>,{' '}
                      <span className="font-mono">lgacode</span>,{' '}
                      <span className="font-mono">lganame</span>,{' '}
                      <span className="font-mono">wardcode</span>,{' '}
                      <span className="font-mono">wardname</span> (Polygon or MultiPolygon). Max 10 MB / 2,000 features per import.
                    </p>
                  </div>
                </div>
                <label className="inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 rounded-3xl border border-hairline bg-surface shadow-[0_10px_28px_rgba(0,18,49,0.07)] px-3.5 py-2 text-xs font-semibold text-ink hover:bg-canvas">
                  <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Select file</span>
                  <input
                    type="file"
                    accept=".geojson,.json,application/geo+json,application/json"
                    onChange={handleFileChange}
                    className="sr-only"
                  />
                </label>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <Button
                type="button"
                variant="secondary"
                onClick={() => void handleRunManualPreview()}
                disabled={!parsedGeoJson || busy}
              >
                <span>
                  {busyMode === 'preview'
                    ? 'Validating...'
                    : '1. Preview & validate file'}
                </span>
              </Button>
            </div>
          </div>
        )}

        {errorMessage && (
          <NoticeBanner tone="danger" title="Import validation error">
            {errorMessage}
          </NoticeBanner>
        )}

        {/* Validation Preview Summary (shared by Direct GRID3 and Manual GeoJSON) */}
        {preview && !commitSummary && (
          <div className="space-y-4 rounded-3xl border border-hairline bg-canvas/50 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                {preview.valid ? (
                  <CheckCircle2
                    className="h-4 w-4 text-status-success"
                    aria-hidden="true"
                  />
                ) : (
                  <ShieldAlert
                    className="h-4 w-4 text-status-danger"
                    aria-hidden="true"
                  />
                )}
                <p className="text-sm font-semibold text-ink">
                  {preview.valid
                    ? 'Validation passed — ready to import reference geography'
                    : `Validation found ${preview.errors.length} issue${preview.errors.length === 1 ? '' : 's'}`}
                </p>
              </div>
              <span className="font-mono text-xs text-ink-muted">
                {preview.validFeatureCount} / {preview.totalFeatures} valid wards
                {typeof preview.pagesFetched === 'number' && preview.pagesFetched > 0
                  ? ` · ${preview.pagesFetched} page${preview.pagesFetched === 1 ? '' : 's'}`
                  : ''}
              </span>
            </div>

            {preview.selectedState && (
              <div className="flex flex-wrap items-center gap-2 rounded-lg border border-hairline bg-surface px-3 py-2 text-xs">
                <span className="font-semibold text-ink">
                  {preview.selectedState.stateName} ({preview.selectedState.stateCode})
                </span>
                <span className="text-ink-muted">·</span>
                <span className="text-ink-muted">
                  {preview.datasetVersion || GRID3_WARDS_V4_DATASET_DEFAULTS.datasetVersion}
                </span>
                <StatusTag
                  tone={preview.selectedState.updatedInV4 ? 'success' : 'warning'}
                >
                  {preview.selectedState.updatedInV4
                    ? 'Updated in v4.0'
                    : 'Carried over in v4.0'}
                </StatusTag>
              </div>
            )}

            <div className="grid grid-cols-2 gap-3 sm:grid-cols-5 text-xs">
              <div className="rounded-lg border border-hairline bg-surface p-2.5">
                <p className="text-ink-muted">Wards retrieved</p>
                <p className="mt-1 text-base font-bold text-ink tabular-nums">
                  {preview.totalFeatures}
                </p>
                <p className="mt-0.5 truncate text-[11px] text-ink-muted">
                  {preview.states.map((s) => s.name).join(', ') || '—'}
                </p>
              </div>
              <div className="rounded-lg border border-hairline bg-surface p-2.5">
                <p className="text-ink-muted">LGAs detected</p>
                <p className="mt-1 text-base font-bold text-ink tabular-nums">
                  {preview.lgas.length}
                </p>
              </div>
              <div className="rounded-lg border border-hairline bg-surface p-2.5">
                <p className="text-ink-muted">Valid geometries</p>
                <p className="mt-1 text-base font-bold text-status-success tabular-nums">
                  {validGeometries}
                </p>
              </div>
              <div className="rounded-lg border border-hairline bg-surface p-2.5">
                <p className="text-ink-muted">Invalid geometries</p>
                <p
                  className={`mt-1 text-base font-bold tabular-nums ${
                    invalidGeometries > 0 ? 'text-status-danger' : 'text-ink'
                  }`}
                >
                  {invalidGeometries}
                </p>
              </div>
              <div className="rounded-lg border border-hairline bg-surface p-2.5">
                <p className="text-ink-muted">Duplicates / Issues</p>
                <p
                  className={`mt-1 text-base font-bold tabular-nums ${
                    duplicateSourceIds.length +
                      preview.duplicateWardCodes.length +
                      ambiguousRelationships.length >
                    0
                      ? 'text-status-danger'
                      : 'text-ink'
                  }`}
                >
                  {duplicateSourceIds.length +
                    preview.duplicateWardCodes.length +
                    ambiguousRelationships.length}
                </p>
              </div>
            </div>

            {preview.importSource === 'grid3_arcgis_v4' && (
              <div className="rounded-lg border border-blue-200 bg-blue-50/50 p-3 text-xs text-ink-muted">
                <p className="font-semibold text-ink">
                  Internal identifier scheme (GRID3 v4.0)
                </p>
                <p className="mt-0.5">
                  GRID3 v4.0 does not publish official INEC or GRID3 ward/LGA codes. GBEMIDEBE stores deterministic internal keys (
                  <span className="font-mono text-ink">INT-LGA-&lt;STATE&gt;-...</span> and{' '}
                  <span className="font-mono text-ink">INT-G3V4-&lt;STATE&gt;-OID-&lt;OBJECTID&gt;</span>
                  ), preserves the source <span className="font-mono text-ink">OBJECTID</span> in{' '}
                  <span className="font-mono text-ink">source_identifier</span>, stores alternate names and source attributes in{' '}
                  <span className="font-mono text-ink">source_properties</span>, and leaves{' '}
                  <span className="font-mono text-ink">inec_ward_code</span> empty.
                </p>
              </div>
            )}

            {preview.errors.length > 0 && (
              <div className="max-h-44 space-y-1 overflow-y-auto rounded-lg border border-status-danger/30 bg-surface p-3 text-xs text-status-danger">
                {preview.errors.slice(0, 20).map((err, idx) => (
                  <p key={idx}>• {err.message}</p>
                ))}
                {preview.errors.length > 20 && (
                  <p className="font-semibold">
                    ...and {preview.errors.length - 20} more errors.
                  </p>
                )}
              </div>
            )}

            {preview.valid && (
              <div className="space-y-3 border-t border-hairline pt-3">
                <label className="flex items-start gap-2.5 text-xs text-ink">
                  <input
                    type="checkbox"
                    checked={confirmChecked}
                    onChange={(e) => setConfirmChecked(e.target.checked)}
                    className="mt-0.5 h-4 w-4 rounded border-hairline"
                  />
                  <span>
                    I confirm this dataset contains reference Nigerian administrative boundaries. Importing will idempotently upsert states, LGAs, and wards into the reference catalogue and will <strong>not</strong> create or activate any GBEMIDEBE service zones.
                  </span>
                </label>

                <Button
                  type="button"
                  variant="accent"
                  onClick={() => void handleCommitImport()}
                  disabled={!confirmChecked || !migrationReady || busy}
                >
                  <Upload className="h-4 w-4" aria-hidden="true" />
                  <span>
                    {busyMode === 'commit'
                      ? 'Importing reference geography...'
                      : '2. Confirm & import into catalogue'}
                  </span>
                </Button>
              </div>
            )}
          </div>
        )}
      </div>
    </SurfaceCard>
  );
}
