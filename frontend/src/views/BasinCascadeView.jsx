import { useCallback, useEffect, useState } from 'react';
import { useToast } from '../components/ToastProvider';
import {
  fetchBasinCascade,
  fetchBasins,
  fetchGeeThumbnailsPack,
  isAbortError,
} from '../api';

const CASCADE_COLOR = {
  Extreme: '#f0433a',
  High: '#f5a524',
  Moderate: '#38bdf8',
  Low: '#2dd48e',
};

export default function BasinCascadeView({
  lakes = [],
  selectedBasinId: controlledBasinId,
  setSelectedBasinId: setControlledBasinId,
  onOpenLakeDetails,
  geeReady = false,
  pal,
  cardStyle,
  sectionTitle,
  eyebrow,
}) {
  const toast = useToast();
  const [cascadeData, setCascadeData] = useState(null);
  const [basinsData, setBasinsData] = useState(null);
  const [basinsLoading, setBasinsLoading] = useState(false);
  const [localBasinId, setLocalBasinId] = useState(null);
  const [basinThumbs, setBasinThumbs] = useState({ ndwi: null, rgb: null, sar: null });
  const [basinThumbLoading, setBasinThumbLoading] = useState(false);

  const selectedBasinId = controlledBasinId ?? localBasinId;
  const setSelectedBasinId = useCallback(
    (idOrUpdater) => {
      setLocalBasinId(idOrUpdater);
      setControlledBasinId?.(idOrUpdater);
    },
    [setControlledBasinId],
  );

  const loadBasinsCatalogue = useCallback(
    async (targetBasinId) => {
      setBasinsLoading(true);
      try {
        const [basinsRes, cascadeRes] = await Promise.all([
          fetchBasins(),
          fetchBasinCascade().catch(() => null),
        ]);
        setBasinsData(basinsRes);
        if (cascadeRes) setCascadeData(cascadeRes);
        const list = basinsRes?.basins || [];
        if (list.length > 0) {
          const chosenId =
            targetBasinId && list.some((b) => b.id === targetBasinId)
              ? targetBasinId
              : list.some((b) => b.id === selectedBasinId)
                ? selectedBasinId
                : list[0].id;
          setSelectedBasinId(chosenId);
        }
      } catch (err) {
        if (!isAbortError(err)) {
          toast.error(err?.detail || 'Failed to load GLOF basins', { title: 'GLOF Basins' });
        }
        setBasinsData(null);
      } finally {
        setBasinsLoading(false);
      }
    },
    [selectedBasinId, setSelectedBasinId, toast],
  );

  // Auto-load both Cascade Matrix & Basins Dossier once on mount
  useEffect(() => {
    const controller = new AbortController();
    fetchBasinCascade({ signal: controller.signal })
      .then((data) => setCascadeData(data))
      .catch(() => {});
    fetchBasins({ signal: controller.signal })
      .then((res) => {
        setBasinsData(res);
        const list = res?.basins || [];
        if (list.length > 0) {
          setSelectedBasinId((prev) => prev || list[0].id);
        }
      })
      .catch(() => {});
    return () => controller.abort();
  }, [setSelectedBasinId]);

  // Optional GEE satellite preview for selected basin when GEE is ready
  useEffect(() => {
    if (!geeReady || !basinsData?.basins?.length || !selectedBasinId) return undefined;
    const basin = basinsData.basins.find((b) => b.id === selectedBasinId);
    const lat = basin?.center?.lat ?? basin?.center?.latitude;
    const lon = basin?.center?.lon ?? basin?.center?.longitude;
    if (lat == null || lon == null) return undefined;
    let active = true;
    setBasinThumbLoading(true);
    fetchGeeThumbnailsPack(lat, lon, 12000)
      .then((pack) => {
        if (!active) return;
        const modes = pack?.modes || {};
        setBasinThumbs({
          ndwi: modes.ndwi?.url || null,
          rgb: modes.rgb?.url || null,
          sar: modes.sar?.url || null,
        });
      })
      .catch(() => {})
      .finally(() => {
        if (active) setBasinThumbLoading(false);
      });
    return () => {
      active = false;
    };
  }, [geeReady, basinsData, selectedBasinId]);

  const cascadeBasins = cascadeData?.basins || [];
  const basinsList = basinsData?.basins || [];
  const selectedBasin = basinsList.find((b) => b.id === selectedBasinId) || basinsList[0] || null;

  const assignedLakes = selectedBasin
    ? lakes.filter((lk) => {
        if (Array.isArray(selectedBasin.lake_ids) && selectedBasin.lake_ids.includes(lk.id)) return true;
        if (lk.basin_id && lk.basin_id === selectedBasin.id) return true;
        const cLat = selectedBasin.center?.lat ?? selectedBasin.center?.latitude;
        const cLon = selectedBasin.center?.lon ?? selectedBasin.center?.longitude;
        if (cLat != null && cLon != null && lk.latitude != null && lk.longitude != null) {
          const dist = Math.hypot(lk.latitude - cLat, lk.longitude - cLon);
          return dist < 0.55;
        }
        return false;
      })
    : [];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 22 }}>
      <div style={{ ...cardStyle, padding: 22 }}>
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'flex-start',
            gap: 16,
            flexWrap: 'wrap',
            marginBottom: 16,
          }}
        >
          <div>
            <div style={eyebrow}>Drainage Corridors &amp; Domino Cascade</div>
            <h3 style={sectionTitle}>9 Karakoram-Himalayan GLOF Basins &amp; Cascade Matrix</h3>
          </div>
          <button
            type="button"
            disabled={basinsLoading}
            onClick={() => loadBasinsCatalogue()}
            className="btn-3d"
            style={{
              padding: '10px 16px',
              borderRadius: 10,
              border: 'none',
              background: basinsLoading ? '#94a3b8' : 'linear-gradient(135deg,#5eead4,#38bdf8)',
              color: '#06131a',
              fontWeight: 800,
              fontSize: 13,
              cursor: 'pointer',
            }}
          >
            {basinsLoading ? 'Loading basins…' : basinsData ? 'Refresh Basins' : 'Load GLOF Basins'}
          </button>
        </div>

        {/* Domino Cascade Cards (click to inspect in Dossier) */}
        {cascadeBasins.length > 0 && (
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(230px, 1fr))',
              gap: 12,
              marginBottom: 18,
            }}
          >
            {cascadeBasins.map((b) => {
              const tierColor = CASCADE_COLOR[b.cascade_tier] || pal.signal;
              const active = b.basin_id === selectedBasin?.id;
              return (
                <button
                  key={b.basin_id}
                  type="button"
                  onClick={() => setSelectedBasinId(b.basin_id)}
                  className="btn-3d"
                  style={{
                    textAlign: 'left',
                    padding: 14,
                    borderRadius: 12,
                    background: pal.panelAlt,
                    border: active ? `1.5px solid ${tierColor}` : `1px solid ${pal.border}`,
                    borderLeft: `4px solid ${tierColor}`,
                    cursor: 'pointer',
                  }}
                >
                  <div style={{ fontWeight: 700, color: pal.hi, fontSize: 14 }}>{b.basin_name}</div>
                  <div
                    style={{
                      fontFamily: 'var(--font-mono)',
                      fontSize: 12.5,
                      color: tierColor,
                      fontWeight: 700,
                      marginTop: 4,
                    }}
                  >
                    Domino: {b.domino_risk_score} · Cascade Tier: {b.cascade_tier}
                  </div>
                  <div style={{ fontSize: 12, color: pal.mid, marginTop: 4 }}>
                    {b.lake_count} lakes ({b.high_risk_count} High) · {(Number(b.total_volume_m3 || 0) / 1e6).toFixed(1)} M m³
                  </div>
                  {b.chokepoints?.length > 0 && (
                    <div style={{ fontSize: 11.5, color: pal.lo, marginTop: 4 }}>
                      Chokepoints: {b.chokepoints.join(', ')}
                    </div>
                  )}
                </button>
              );
            })}
          </div>
        )}

        {/* Full Basin Dossier */}
        {selectedBasin && (
          <div style={{ padding: 18, borderRadius: 14, background: pal.panelAlt, border: `1px solid ${pal.border}` }}>
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: 10,
                marginBottom: 10,
              }}
            >
              <div>
                <div style={eyebrow}>Basin Dossier</div>
                <h4 style={{ margin: 0, fontSize: 16.5, color: pal.hi }}>{selectedBasin.name}</h4>
                <div style={{ fontSize: 12.5, color: pal.mid }}>{selectedBasin.river}</div>
              </div>
              <select
                aria-label="Select GLOF basin"
                value={selectedBasin.id}
                onChange={(e) => setSelectedBasinId(e.target.value)}
                style={{
                  padding: '8px 12px',
                  borderRadius: 8,
                  border: `1px solid ${pal.border}`,
                  background: pal.panel,
                  color: pal.hi,
                  fontWeight: 600,
                }}
              >
                {basinsList.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            </div>
            <p style={{ margin: '0 0 12px', fontSize: 13, color: pal.mid, lineHeight: 1.5 }}>
              {selectedBasin.cascade_notes}
            </p>
            {selectedBasin.at_risk_settlements?.length > 0 && (
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 12 }}>
                {selectedBasin.at_risk_settlements.map((s) => (
                  <span
                    key={s}
                    style={{
                      padding: '3px 9px',
                      borderRadius: 999,
                      background: 'rgba(240,67,58,0.12)',
                      color: '#f0433a',
                      fontSize: 11.5,
                      fontWeight: 600,
                    }}
                  >
                    {s}
                  </span>
                ))}
              </div>
            )}

            {assignedLakes.length > 0 && (
              <div style={{ marginTop: 10, marginBottom: 12 }}>
                <div className="mono-label" style={{ fontSize: 10, color: pal.mid, marginBottom: 8 }}>
                  Monitored Lakes in Basin Corridor ({assignedLakes.length})
                </div>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  {assignedLakes.map((lk) => (
                    <button
                      key={lk.id}
                      type="button"
                      onClick={() => onOpenLakeDetails?.(lk)}
                      className="btn-3d"
                      style={{
                        padding: '6px 11px',
                        borderRadius: 9,
                        border: `1px solid ${pal.border}`,
                        background: pal.panel,
                        color: pal.accent,
                        fontSize: 12,
                        fontWeight: 700,
                        cursor: 'pointer',
                      }}
                    >
                      {lk.name} ({lk.area_ha} ha)
                    </button>
                  ))}
                </div>
              </div>
            )}

            {geeReady && (basinThumbs.ndwi || basinThumbs.rgb || basinThumbs.sar || basinThumbLoading) && (
              <div className="grid-3" style={{ marginTop: 12 }}>
                {[
                  { label: 'NDWI', src: basinThumbs.ndwi },
                  { label: 'RGB', src: basinThumbs.rgb },
                  { label: 'SAR', src: basinThumbs.sar },
                ].map((im) => (
                  <div
                    key={im.label}
                    style={{ padding: 10, borderRadius: 10, background: pal.panel, border: `1px solid ${pal.border}` }}
                  >
                    <div style={{ fontSize: 12, fontWeight: 700, color: pal.hi, marginBottom: 6 }}>{im.label}</div>
                    {im.src ? (
                      <img src={im.src} alt={im.label} style={{ width: '100%', borderRadius: 8 }} />
                    ) : (
                      <div style={{ color: pal.mid, fontSize: 12 }}>Loading…</div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
