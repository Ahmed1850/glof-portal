import { useEffect, useRef, useState } from 'react';
import { apiUrl, fetchSentinelCompare, getSentinelCompareImageUrl, isAbortError } from '../api';

const PAST_YEARS = [2015, 2016, 2017, 2018, 2019, 2020, 2021, 2022, 2023, 2024];
const LATEST_YEARS = [2016, 2017, 2018, 2019, 2020, 2021, 2022, 2023, 2024, 2025];
const SENSORS = [
  { value: 's2_ndwi', label: 'Sentinel-2 NDWI' },
  { value: 's2_rgb', label: 'Sentinel-2 RGB' },
  { value: 's1_sar', label: 'Sentinel-1 SAR' },
];

export default function LayerSwipeControl({ lake, isDark = true }) {
  const [pastYear, setPastYear] = useState(2018);
  const [latestYear, setLatestYear] = useState(2025);
  const [sensor, setSensor] = useState('s2_ndwi');
  const [swipePct, setSwipePct] = useState(50);
  const [compareData, setCompareData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [useWmsFallback, setUseWmsFallback] = useState(false);
  const [loadedSrcs, setLoadedSrcs] = useState({});
  const latestImgRef = useRef(null);
  const pastImgRef = useRef(null);

  const lakeId = lake?.id;
  const effectivePastYear = Math.min(pastYear, latestYear);
  const effectiveLatestYear = Math.max(pastYear, latestYear);

  useEffect(() => {
    if (!lakeId) return undefined;
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    setUseWmsFallback(false);

    fetchSentinelCompare(
      lakeId,
      {
        past_year: effectivePastYear,
        latest_year: effectiveLatestYear,
        sensor,
      },
      { signal: controller.signal },
    )
      .then((data) => {
        setCompareData(data);
      })
      .catch((err) => {
        if (isAbortError(err)) return;
        setError(err?.detail || err?.message || 'Failed to load Sentinel comparison');
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      });

    return () => controller.abort();
  }, [lakeId, effectivePastYear, effectiveLatestYear, sensor]);

  const panelBg = isDark ? '#0c1826' : '#ffffff';
  const panelAlt = isDark ? '#101d2c' : '#f6f9fb';
  const border = isDark ? 'rgba(103,232,249,0.14)' : '#dde5ec';
  const hi = isDark ? '#eaf4f8' : '#0c1826';
  const mid = isDark ? '#8ea3ba' : '#5b7690';
  const accent = isDark ? '#5eead4' : '#0d9488';

  const pastMeta = compareData?.lake_id === lakeId ? compareData?.past : null;
  const latestMeta = compareData?.lake_id === lakeId ? compareData?.latest : null;
  const delta = compareData?.lake_id === lakeId ? compareData?.delta : null;

  const deterministicPastUrl = lakeId
    ? getSentinelCompareImageUrl(lakeId, { year: effectivePastYear, sensor })
    : '';
  const deterministicLatestUrl = lakeId
    ? getSentinelCompareImageUrl(lakeId, { year: effectiveLatestYear, sensor })
    : '';

  const pastSrc = lakeId
    ? (useWmsFallback && pastMeta?.wms_url
        ? apiUrl(pastMeta.wms_url)
        : (pastMeta?.image_url && apiUrl(pastMeta.image_url) !== deterministicPastUrl
            ? apiUrl(pastMeta.image_url)
            : deterministicPastUrl))
    : '';
  const latestSrc = lakeId
    ? (useWmsFallback && latestMeta?.wms_url
        ? apiUrl(latestMeta.wms_url)
        : (latestMeta?.image_url && apiUrl(latestMeta.image_url) !== deterministicLatestUrl
            ? apiUrl(latestMeta.image_url)
            : deterministicLatestUrl))
    : '';

  useEffect(() => {
    const checkComplete = (el, src) => {
      if (el && src && el.complete && el.naturalWidth > 0) {
        setLoadedSrcs((prev) => (prev[src] ? prev : { ...prev, [src]: true }));
      }
    };
    checkComplete(latestImgRef.current, latestSrc);
    checkComplete(pastImgRef.current, pastSrc);
  }, [latestSrc, pastSrc]);

  if (!lakeId) {
    return (
      <div style={{ background: panelBg, border: `1px solid ${border}`, borderRadius: 18, padding: 24, color: mid }}>
        Select a glacial lake to compare historical vs. latest Sentinel imagery.
      </div>
    );
  }

  const pastLoaded = Boolean(pastSrc && loadedSrcs[pastSrc]);
  const latestLoaded = Boolean(latestSrc && loadedSrcs[latestSrc]);
  const imagesLoadedCount = (pastLoaded ? 1 : 0) + (latestLoaded ? 1 : 0);

  const deltaHa = Number(delta?.area_ha_change ?? 0);
  const deltaPct = Number(delta?.pct_change ?? 0);
  const deltaPositive = deltaHa >= 0;

  return (
    <section
      aria-label="Sentinel Imagery Layer Swipe Comparator"
      className="hud-frame"
      style={{
        background: panelBg,
        border: `1px solid ${border}`,
        borderRadius: 18,
        padding: 22,
        boxShadow: isDark ? '0 4px 24px rgba(0,0,0,0.35)' : '0 4px 20px rgba(15,23,42,0.05)',
      }}
    >
      {/* Header & Controls */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'flex-start',
          gap: 14,
          flexWrap: 'wrap',
          marginBottom: 16,
        }}
      >
        <div>
          <div
            className="mono-label"
            style={{ fontSize: 10.5, color: accent, fontWeight: 700, marginBottom: 4 }}
          >
            MULTI-TEMPORAL SENTINEL IMAGERY SWIPE
          </div>
          <h3
            style={{
              margin: 0,
              fontFamily: 'var(--font-display)',
              fontSize: 18,
              fontWeight: 700,
              color: hi,
            }}
          >
            {compareData?.lake_name || lake?.name || `Lake #${lakeId}`} · {pastYear} vs {latestYear}
          </h3>
          <div style={{ fontSize: 12.5, color: mid, marginTop: 3 }}>
            Drag the divider across the frame to inspect glacial lake expansion between epochs
            {loading ? ' · Syncing tiles…' : ''}
          </div>
        </div>

        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11, color: mid }}>
            <span className="mono-label" style={{ fontSize: 9.5 }}>Past Epoch</span>
            <select
              aria-label="Past epoch year"
              value={pastYear}
              onChange={(e) => {
                const yr = Number(e.target.value);
                setPastYear(yr);
                if (yr > latestYear) setLatestYear(yr);
              }}
              style={{
                padding: '7px 10px',
                borderRadius: 8,
                border: `1px solid ${border}`,
                background: panelAlt,
                color: hi,
                fontSize: 12.5,
                fontWeight: 600,
              }}
            >
              {PAST_YEARS.map((y) => (
                <option key={y} value={y}>
                  {y}
                </option>
              ))}
            </select>
          </label>

          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11, color: mid }}>
            <span className="mono-label" style={{ fontSize: 9.5 }}>Latest Epoch</span>
            <select
              aria-label="Latest epoch year"
              value={latestYear}
              onChange={(e) => {
                const yr = Number(e.target.value);
                setLatestYear(yr);
                if (yr < pastYear) setPastYear(yr);
              }}
              style={{
                padding: '7px 10px',
                borderRadius: 8,
                border: `1px solid ${border}`,
                background: panelAlt,
                color: hi,
                fontSize: 12.5,
                fontWeight: 600,
              }}
            >
              {LATEST_YEARS.map((y) => (
                <option key={y} value={y}>
                  {y}
                </option>
              ))}
            </select>
          </label>

          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11, color: mid }}>
            <span className="mono-label" style={{ fontSize: 9.5 }}>Sensor Band</span>
            <select
              aria-label="Sentinel sensor mode"
              value={sensor}
              onChange={(e) => setSensor(e.target.value)}
              style={{
                padding: '7px 10px',
                borderRadius: 8,
                border: `1px solid ${border}`,
                background: panelAlt,
                color: hi,
                fontSize: 12.5,
                fontWeight: 600,
              }}
            >
              {SENSORS.map((s) => (
                <option key={s.value} value={s.value}>
                  {s.label}
                </option>
              ))}
            </select>
          </label>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          style={{
            marginBottom: 14,
            padding: '10px 14px',
            borderRadius: 10,
            background: 'rgba(240,67,58,0.12)',
            border: '1px solid rgba(240,67,58,0.35)',
            color: '#fca5a5',
            fontSize: 13,
          }}
        >
          {error}
        </div>
      )}

      {/* Interactive Swipe Viewport */}
      <div
        data-testid="sentinel-swipe-container"
        data-images-loaded={imagesLoadedCount}
        style={{
          position: 'relative',
          width: '100%',
          height: 360,
          borderRadius: 14,
          overflow: 'hidden',
          border: `1px solid ${border}`,
          background: '#06101a',
          userSelect: 'none',
        }}
      >
        {/* Base Layer: Latest Epoch (Right Side) */}
        <img
          ref={latestImgRef}
          src={latestSrc}
          alt={latestMeta?.label || `${latestYear} Sentinel imagery`}
          loading="eager"
          decoding="sync"
          onLoad={() => setLoadedSrcs((prev) => (prev[latestSrc] ? prev : { ...prev, [latestSrc]: true }))}
          onError={() => {
            if (!useWmsFallback && latestMeta?.wms_url) {
              setUseWmsFallback(true);
            }
          }}
          style={{
            position: 'absolute',
            inset: 0,
            width: '100%',
            height: '100%',
            objectFit: 'cover',
            display: 'block',
            opacity: latestLoaded ? 1 : 0.65,
            transition: 'opacity 0.15s ease',
            pointerEvents: 'none',
          }}
        />

        {/* Clipped Overlay: Past Epoch (Left Side) */}
        <div
          style={{
            position: 'absolute',
            inset: 0,
            clipPath: `inset(0 ${100 - swipePct}% 0 0)`,
            pointerEvents: 'none',
          }}
        >
          <img
            ref={pastImgRef}
            src={pastSrc}
            alt={pastMeta?.label || `${pastYear} Sentinel imagery`}
            loading="eager"
            decoding="sync"
            onLoad={() => setLoadedSrcs((prev) => (prev[pastSrc] ? prev : { ...prev, [pastSrc]: true }))}
            onError={() => {
              if (!useWmsFallback && pastMeta?.wms_url) {
                setUseWmsFallback(true);
              }
            }}
            style={{
              width: '100%',
              height: '100%',
              objectFit: 'cover',
              display: 'block',
              opacity: pastLoaded ? 1 : 0.65,
              transition: 'opacity 0.15s ease',
              pointerEvents: 'none',
            }}
          />
        </div>

        {imagesLoadedCount < 2 && (
          <div
            style={{
              position: 'absolute',
              bottom: 12,
              right: 12,
              zIndex: 7,
              padding: '4px 10px',
              borderRadius: 999,
              background: 'rgba(6,16,26,0.86)',
              border: '1px solid rgba(56,189,248,0.35)',
              color: '#38bdf8',
              fontFamily: 'var(--font-mono)',
              fontSize: 10,
              fontWeight: 700,
              pointerEvents: 'none',
            }}
          >
            Syncing {imagesLoadedCount}/2
          </div>
        )}

        {/* Vertical Split Line & Handle */}
        <div
          style={{
            position: 'absolute',
            top: 0,
            bottom: 0,
            left: `${swipePct}%`,
            width: 2,
            background: '#5eead4',
            boxShadow: '0 0 12px rgba(94, 234, 212, 0.85)',
            pointerEvents: 'none',
            zIndex: 5,
          }}
        >
          <div
            style={{
              position: 'absolute',
              top: '50%',
              left: '50%',
              transform: 'translate(-50%, -50%)',
              width: 34,
              height: 34,
              borderRadius: '50%',
              background: '#0c1826',
              border: '2px solid #5eead4',
              color: '#5eead4',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: 13,
              fontWeight: 800,
              boxShadow: '0 4px 14px rgba(0,0,0,0.45)',
            }}
          >
            ⇄
          </div>
        </div>

        {/* Corner Badges */}
        <div
          style={{
            position: 'absolute',
            top: 12,
            left: 12,
            zIndex: 6,
            padding: '6px 10px',
            borderRadius: 8,
            background: 'rgba(6,16,26,0.84)',
            border: '1px solid rgba(56,189,248,0.35)',
            color: '#eaf4f8',
            fontFamily: 'var(--font-mono)',
            fontSize: 11,
            fontWeight: 700,
            pointerEvents: 'none',
          }}
        >
          PAST · {pastYear} {pastMeta?.area_ha != null ? `(${pastMeta.area_ha} ha)` : ''}
        </div>

        <div
          style={{
            position: 'absolute',
            top: 12,
            right: 12,
            zIndex: 6,
            padding: '6px 10px',
            borderRadius: 8,
            background: 'rgba(6,16,26,0.84)',
            border: '1px solid rgba(94,234,212,0.38)',
            color: '#5eead4',
            fontFamily: 'var(--font-mono)',
            fontSize: 11,
            fontWeight: 700,
            pointerEvents: 'none',
          }}
        >
          LATEST · {latestYear} {latestMeta?.area_ha != null ? `(${latestMeta.area_ha} ha)` : ''}
        </div>

        <div
          style={{
            position: 'absolute',
            bottom: 12,
            left: '50%',
            transform: 'translateX(-50%)',
            zIndex: 6,
            padding: '4px 10px',
            borderRadius: 999,
            background: 'rgba(6,16,26,0.86)',
            border: '1px solid rgba(94,234,212,0.3)',
            color: '#eaf4f8',
            fontFamily: 'var(--font-mono)',
            fontSize: 10.5,
            fontWeight: 700,
            pointerEvents: 'none',
          }}
        >
          SPLIT {swipePct}%
        </div>

        {/* Accessible Full-Overlay Range Slider */}
        <input
          type="range"
          min={0}
          max={100}
          step={1}
          value={swipePct}
          aria-label="Sentinel imagery swipe comparator"
          aria-valuenow={swipePct}
          data-testid="sentinel-swipe-slider"
          onInput={(e) => setSwipePct(Number(e.target.value))}
          onChange={(e) => setSwipePct(Number(e.target.value))}
          style={{
            position: 'absolute',
            inset: 0,
            width: '100%',
            height: '100%',
            opacity: 0,
            cursor: 'ew-resize',
            margin: 0,
            zIndex: 10,
          }}
        />
      </div>

      {/* Telemetry Footer */}
      <div
        style={{
          marginTop: 14,
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
          gap: 10,
        }}
      >
        <div style={{ padding: '10px 12px', borderRadius: 10, background: panelAlt, border: `1px solid ${border}` }}>
          <div className="mono-label" style={{ fontSize: 9.5, color: mid }}>Surface Change</div>
          <div style={{ fontFamily: 'var(--font-mono)', fontSize: 15, fontWeight: 700, color: deltaPositive ? '#f0433a' : '#2dd48e' }}>
            {delta ? `${deltaPositive ? '+' : ''}${deltaHa} ha (${deltaPositive ? '+' : ''}${deltaPct}%)` : '—'}
          </div>
        </div>
        <div style={{ padding: '10px 12px', borderRadius: 10, background: panelAlt, border: `1px solid ${border}` }}>
          <div className="mono-label" style={{ fontSize: 9.5, color: mid }}>Area Delta (km²)</div>
          <div style={{ fontFamily: 'var(--font-mono)', fontSize: 15, fontWeight: 700, color: hi }}>
            {delta ? `${deltaPositive ? '+' : ''}${delta.area_km2_change} km²` : '—'}
          </div>
        </div>
        <div style={{ padding: '10px 12px', borderRadius: 10, background: panelAlt, border: `1px solid ${border}` }}>
          <div className="mono-label" style={{ fontSize: 9.5, color: mid }}>NDWI Mean (Past → Now)</div>
          <div style={{ fontFamily: 'var(--font-mono)', fontSize: 14, fontWeight: 700, color: '#38bdf8' }}>
            {pastMeta?.ndwi_mean != null && latestMeta?.ndwi_mean != null
              ? `${pastMeta.ndwi_mean} → ${latestMeta.ndwi_mean}`
              : '—'}
          </div>
        </div>
        <div style={{ padding: '10px 12px', borderRadius: 10, background: panelAlt, border: `1px solid ${border}` }}>
          <div className="mono-label" style={{ fontSize: 9.5, color: mid }}>Epoch Span &amp; Source</div>
          <div style={{ fontSize: 12.5, fontWeight: 700, color: mid }}>
            {delta?.years_span != null ? `${delta.years_span} yrs` : `${latestYear - pastYear} yrs`} ·{' '}
            {compareData?.source || 'Sentinel Baseline'}
          </div>
        </div>
      </div>
    </section>
  );
}
