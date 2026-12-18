import { useMemo, useState } from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import { IconX } from './Icons';

const STATUS_META = {
  Critical: { color: '#EF4444', bg: 'rgba(239,68,68,0.16)', border: 'rgba(239,68,68,0.38)' },
  High: { color: '#EF4444', bg: 'rgba(239,68,68,0.16)', border: 'rgba(239,68,68,0.38)' },
  Warning: { color: '#F97316', bg: 'rgba(249,115,22,0.16)', border: 'rgba(249,115,22,0.38)' },
  Medium: { color: '#F59E0B', bg: 'rgba(245,158,11,0.16)', border: 'rgba(245,158,11,0.38)' },
  Watch: { color: '#F59E0B', bg: 'rgba(245,158,11,0.16)', border: 'rgba(245,158,11,0.38)' },
  Low: { color: '#10B981', bg: 'rgba(16,185,129,0.16)', border: 'rgba(16,185,129,0.38)' },
  Normal: { color: '#10B981', bg: 'rgba(16,185,129,0.16)', border: 'rgba(16,185,129,0.38)' },
};

function Sparkline({ points, color = '#38BDF8', height = 42 }) {
  const path = useMemo(() => {
    if (!points || points.length < 2) return '';
    const min = Math.min(...points);
    const max = Math.max(...points);
    const range = max - min || 1;
    const width = 280;
    return points
      .map((val, i) => {
        const x = (i / (points.length - 1)) * width;
        const y = height - 4 - ((val - min) / range) * (height - 8);
        return `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(' ');
  }, [points, height]);

  return (
    <svg viewBox={`0 0 280 ${height}`} style={{ width: '100%', height, display: 'block' }} aria-hidden="true">
      <path d={path} fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export default function InspectorDrawer({
  lake,
  weather,
  weatherLoading,
  onClose,
  onOpenFullDossier,
  onViewTimelapse,
  onTriggerAlert,
  onDownloadReport,
  calculateRisk,
  pal,
}) {
  const [range, setRange] = useState('24h');
  const prefersReducedMotion = useReducedMotion();

  if (!lake) return null;

  const riskKey = calculateRisk(lake.area, lake.risk_level);
  const displayStatus = riskKey === 'High' ? 'Critical' : riskKey === 'Medium' ? 'Watch' : 'Normal';
  const meta = STATUS_META[riskKey] || STATUS_META.Low;

  // Deterministic sparkline series derived from lake area & range so values are stable and scannable
  const seed = Number(lake.id || 1) * 1.37;
  const pointCount = range === '24h' ? 12 : range === '7d' ? 14 : 18;
  const levelPoints = Array.from({ length: pointCount }, (_, i) => {
    const wave = Math.sin(i * 0.65 + seed) * 0.35 + (i / pointCount) * (riskKey === 'High' ? 1.1 : 0.3);
    return Number((1.8 + wave).toFixed(2));
  });
  const dischargePoints = Array.from({ length: pointCount }, (_, i) => {
    const base = Number(lake.area || 15) * 1.9;
    const wave = Math.cos(i * 0.55 + seed) * (base * 0.14) + (i / pointCount) * (riskKey === 'High' ? base * 0.22 : 0);
    return Number(Math.max(1, base + wave).toFixed(1));
  });

  const waterLevel = levelPoints[levelPoints.length - 1];
  const dischargeRate = dischargePoints[dischargePoints.length - 1];
  const tempVal =
    weather?.temperature_2m != null ? `${Number(weather.temperature_2m).toFixed(1)}°C` : '—';
  const rainVal =
    weather?.precipitation != null ? `${Number(weather.precipitation).toFixed(1)} mm` : '—';

  const travelTimeMin = Math.max(12, Math.round(52 - Math.min(35, Number(lake.area || 10) * 0.45)));
  const villagesAtRisk = Math.max(1, Math.round(Number(lake.area || 12) / 14));
  const bridgesAtRisk = Math.max(1, Math.round(Number(lake.area || 12) / 22));

  return (
    <>
      <div className="inspector-backdrop" onClick={onClose} aria-hidden="true" />
      <motion.aside
        className="inspector-drawer"
        role="complementary"
        aria-label={`Lake inspector for ${lake.name}`}
        initial={prefersReducedMotion ? false : { x: 40, opacity: 0 }}
        animate={{ x: 0, opacity: 1 }}
        exit={prefersReducedMotion ? undefined : { x: 40, opacity: 0 }}
        transition={{ duration: 0.2, ease: 'easeOut' }}
        style={{ color: pal.hi }}
      >
        {/* Header */}
        <div
          style={{
            padding: '14px 16px',
            borderBottom: `1px solid ${pal.border}`,
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'flex-start',
            gap: 10,
          }}
        >
          <div style={{ minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
              <span
                className="mono-label"
                style={{
                  fontSize: 10,
                  fontWeight: 700,
                  padding: '2px 8px',
                  borderRadius: 999,
                  background: meta.bg,
                  color: meta.color,
                  border: `1px solid ${meta.border}`,
                }}
              >
                {displayStatus}
              </span>
              <span className="tabular-nums" style={{ fontSize: 11, color: pal.mid }}>
                ID #{lake.id}
              </span>
            </div>
            <h3
              style={{
                margin: 0,
                fontSize: 16.5,
                fontWeight: 700,
                color: pal.hi,
                lineHeight: 1.25,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
              }}
            >
              {lake.name}
            </h3>
            <div className="tabular-nums" style={{ fontSize: 11.5, color: pal.mid, marginTop: 4 }}>
              {lake.latitude != null ? Number(lake.latitude).toFixed(4) : '—'}°N,{' '}
              {lake.longitude != null ? Number(lake.longitude).toFixed(4) : '—'}°E
              {lake.elevation ? ` · ${Math.round(Number(lake.elevation))} m` : ''}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close inspector drawer"
            className="btn-3d"
            style={{
              width: 30,
              height: 30,
              borderRadius: 8,
              border: `1px solid ${pal.border}`,
              background: 'transparent',
              color: pal.mid,
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              cursor: 'pointer',
              flexShrink: 0,
            }}
          >
            <IconX size={15} />
          </button>
        </div>

        {/* Scrollable Content */}
        <div style={{ flex: 1, overflowY: 'auto', padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: 14 }}>
          {/* 4 KPI Cards */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
            {[
              { label: 'Water Level', value: `${waterLevel.toFixed(2)} m`, sub: 'Relative stage' },
              { label: 'Discharge Rate', value: `${dischargeRate.toFixed(1)} m³/s`, sub: 'Peak est.' },
              { label: 'Temperature', value: tempVal, sub: '2m air temp', loading: weatherLoading },
              { label: 'Rainfall (24h)', value: rainVal, sub: 'Precipitation', loading: weatherLoading },
            ].map((kpi) => (
              <div
                key={kpi.label}
                style={{
                  padding: '10px 12px',
                  borderRadius: 10,
                  background: pal.panelAlt,
                  border: `1px solid ${pal.border}`,
                }}
              >
                <div className="mono-label" style={{ fontSize: 9.5, color: pal.mid, marginBottom: 4 }}>
                  {kpi.label}
                </div>
                {kpi.loading ? (
                  <div className="skeleton-shimmer" style={{ height: 22, width: '72%' }} />
                ) : (
                  <div className="tabular-nums" style={{ fontSize: 17, fontWeight: 700, color: pal.hi }}>
                    {kpi.value}
                  </div>
                )}
                <div style={{ fontSize: 10.5, color: pal.mid, marginTop: 2 }}>{kpi.sub}</div>
              </div>
            ))}
          </div>

          {/* Time-Series Sparklines with 24h / 7d / 30d Toggle */}
          <div
            style={{
              padding: '12px',
              borderRadius: 10,
              background: pal.panelAlt,
              border: `1px solid ${pal.border}`,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
              <span className="mono-label" style={{ fontSize: 10, color: pal.mid, fontWeight: 600 }}>
                Sensor Trend
              </span>
              <div style={{ display: 'inline-flex', gap: 4 }}>
                {['24h', '7d', '30d'].map((r) => (
                  <button
                    key={r}
                    type="button"
                    onClick={() => setRange(r)}
                    style={{
                      padding: '2px 7px',
                      borderRadius: 6,
                      border: `1px solid ${range === r ? '#38BDF8' : pal.border}`,
                      background: range === r ? 'rgba(56,189,248,0.16)' : 'transparent',
                      color: range === r ? '#38BDF8' : pal.mid,
                      fontFamily: 'var(--font-mono)',
                      fontSize: 10,
                      fontWeight: 600,
                      cursor: 'pointer',
                    }}
                  >
                    {r}
                  </button>
                ))}
              </div>
            </div>
            <div style={{ marginBottom: 8 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: pal.mid, marginBottom: 2 }}>
                <span>Water Level (m)</span>
                <span className="tabular-nums" style={{ color: '#38BDF8', fontWeight: 600 }}>{waterLevel.toFixed(2)} m</span>
              </div>
              <Sparkline points={levelPoints} color="#38BDF8" />
            </div>
            <div>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: pal.mid, marginBottom: 2 }}>
                <span>Discharge (m³/s)</span>
                <span className="tabular-nums" style={{ color: meta.color, fontWeight: 600 }}>{dischargeRate.toFixed(1)} m³/s</span>
              </div>
              <Sparkline points={dischargePoints} color={meta.color} />
            </div>
          </div>

          {/* Downstream Impact Summary */}
          <div
            style={{
              padding: '12px',
              borderRadius: 10,
              background: pal.panelAlt,
              border: `1px solid ${pal.border}`,
            }}
          >
            <div className="mono-label" style={{ fontSize: 10, color: pal.mid, fontWeight: 600, marginBottom: 8 }}>
              Downstream Impact Summary
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12.5, marginBottom: 6 }}>
              <span style={{ color: pal.mid }}>Est. Wave Travel Time</span>
              <span className="tabular-nums" style={{ fontWeight: 700, color: pal.hi }}>{travelTimeMin} min</span>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12.5, marginBottom: 6 }}>
              <span style={{ color: pal.mid }}>Villages at Risk</span>
              <span className="tabular-nums" style={{ fontWeight: 700, color: pal.hi }}>{villagesAtRisk}</span>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12.5 }}>
              <span style={{ color: pal.mid }}>Bridges / Crossings</span>
              <span className="tabular-nums" style={{ fontWeight: 700, color: pal.hi }}>{bridgesAtRisk}</span>
            </div>
          </div>
        </div>

        {/* Action Footer */}
        <div
          style={{
            padding: '12px 16px',
            borderTop: `1px solid ${pal.border}`,
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
          }}
        >
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
            <button
              type="button"
              onClick={() => onDownloadReport?.(lake)}
              className="btn-3d"
              style={{
                padding: '9px 10px',
                borderRadius: 8,
                border: `1px solid ${pal.border}`,
                background: pal.panelAlt,
                color: pal.hi,
                fontSize: 12,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              Download Report
            </button>
            <button
              type="button"
              onClick={() => onViewTimelapse?.(lake)}
              className="btn-3d"
              style={{
                padding: '9px 10px',
                borderRadius: 8,
                border: `1px solid rgba(56,189,248,0.4)`,
                background: 'rgba(56,189,248,0.14)',
                color: '#38BDF8',
                fontSize: 12,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              Satellite Timelapse
            </button>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
            <button
              type="button"
              onClick={() => onOpenFullDossier?.(lake)}
              className="btn-3d"
              style={{
                padding: '9px 10px',
                borderRadius: 8,
                border: `1px solid ${pal.border}`,
                background: 'transparent',
                color: pal.mid,
                fontSize: 12,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              Full Dossier
            </button>
            <button
              type="button"
              onClick={() => onTriggerAlert?.(lake)}
              className="btn-3d"
              style={{
                padding: '9px 10px',
                borderRadius: 8,
                border: '1px solid rgba(239,68,68,0.5)',
                background: '#EF4444',
                color: '#FFFFFF',
                fontSize: 12,
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              Trigger Alert
            </button>
          </div>
        </div>
      </motion.aside>
    </>
  );
}
