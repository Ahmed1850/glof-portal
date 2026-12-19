import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as maplibregl from 'maplibre-gl';
import maplibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import 'maplibre-gl/dist/maplibre-gl.css';
import { AttributionControl, BasemapStyle } from '@esri/maplibre-arcgis';
import {
  fetchArcgisAssets,
  fetchArcgisLayerGeoJson,
  fetchGeeTileLayer,
  isAbortError,
} from '../api';

const BASEMAP_MODES = [
  {
    id: 'imagery',
    arcgisStyle: 'arcgis/imagery',
    label: 'Google Hybrid 3D',
    url: 'https://mt1.google.com/vt/lyrs=s,h&x={x}&y={y}&z={z}',
    attribution: 'Imagery © Google · Terrain AWS Terrarium DEM',
  },
  {
    id: 'esri-imagery',
    arcgisStyle: 'arcgis/imagery',
    label: 'Esri World Imagery',
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    attribution: 'Powered by Esri · Esri, Maxar, Earthstar Geographics',
  },
  {
    id: 'topo',
    arcgisStyle: 'arcgis/topographic',
    label: 'Esri Topographic',
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}',
    attribution: 'Powered by Esri · USGS, NOAA, Esri Community Maps',
  },
  {
    id: 'hillshade',
    arcgisStyle: 'arcgis/terrain',
    label: 'Esri Terrain Hillshade',
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/Elevation/World_Hillshade/MapServer/tile/{z}/{y}/{x}',
    attribution: 'Powered by Esri · Airbus DS, USGS, NGA, NASA, CGIAR',
  },
];

const GEE_OVERLAY_OPTIONS = [
  { id: 'none', label: 'None' },
  { id: 's2_ndwi', label: 'S2 NDWI Water' },
  { id: 's2_rgb', label: 'S2 True Color' },
  { id: 's1_sar', label: 'S1 SAR Radar' },
  { id: 'srtm_slope', label: 'SRTM Slope' },
  { id: 'srtm_hillshade', label: 'SRTM Hillshade' },
  { id: 'lst_summer', label: 'Summer LST' },
];

const RISK_HEX = {
  High: '#f0433a',
  Medium: '#f5a524',
  Low: '#2dd48e',
};

function detectWebGLSupport() {
  if (typeof document === 'undefined') {
    return { supported: false, reason: 'No DOM environment' };
  }
  try {
    const canvas = document.createElement('canvas');
    const gl =
      canvas.getContext('webgl2', { failIfMajorPerformanceCaveat: false }) ||
      canvas.getContext('webgl', { failIfMajorPerformanceCaveat: false }) ||
      canvas.getContext('experimental-webgl');
    if (!gl) {
      return { supported: false, reason: 'WebGL context unavailable in this browser' };
    }
    let renderer = 'WebGL';
    try {
      renderer = gl.getParameter(gl.RENDERER) || 'WebGL';
    } catch {
      renderer = 'WebGL';
    }
    return { supported: true, renderer };
  } catch (err) {
    return { supported: false, reason: err?.message || 'WebGL initialization blocked' };
  }
}

function makeOctagonCoords(lon, lat, radiusMeters) {
  const latRad = (lat * Math.PI) / 180;
  const dLat = radiusMeters / 111320;
  const dLon = radiusMeters / Math.max(1e-5, 111320 * Math.cos(latRad));
  const ring = [];
  for (let i = 0; i <= 8; i += 1) {
    const angle = (i / 8) * Math.PI * 2;
    ring.push([
      +(lon + Math.cos(angle) * dLon).toFixed(6),
      +(lat + Math.sin(angle) * dLat).toFixed(6),
    ]);
  }
  return [ring];
}

function buildLakesGeoJson(lakes, calculateRisk) {
  const polygonFeatures = [];
  const labelFeatures = [];

  for (const lk of lakes || []) {
    if (lk.latitude == null || lk.longitude == null) continue;
    const lat = Number(lk.latitude);
    const lon = Number(lk.longitude);
    const area = Math.max(1, Number(lk.area_ha || 8));
    const risk = calculateRisk(area, lk.risk_level);
    const radiusM = Math.max(320, Math.min(1800, 260 * Math.sqrt(area / 5)));
    const heightM =
      risk === 'High'
        ? Math.round(480 + area * 2.2)
        : risk === 'Medium'
          ? Math.round(260 + area * 1.6)
          : Math.round(130 + area * 1.1);
    const color = RISK_HEX[risk] || '#38bdf8';

    polygonFeatures.push({
      type: 'Feature',
      geometry: {
        type: 'Polygon',
        coordinates: makeOctagonCoords(lon, lat, radiusM),
      },
      properties: {
        id: lk.id,
        name: lk.name || `Lake #${lk.id}`,
        area_ha: area,
        risk_level: risk,
        height_m: heightM,
        color,
        latitude: lat,
        longitude: lon,
      },
    });

    labelFeatures.push({
      type: 'Feature',
      geometry: {
        type: 'Point',
        coordinates: [lon, lat],
      },
      properties: {
        id: lk.id,
        name: lk.name || `Lake #${lk.id}`,
        area_ha: area,
        risk_level: risk,
        color,
      },
    });
  }

  return {
    polygons: { type: 'FeatureCollection', features: polygonFeatures },
    labels: { type: 'FeatureCollection', features: labelFeatures },
  };
}

const TERRARIUM_DEM_URL = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';
const ESRI_CONTOURS_URL = 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}';
const ESRI_HILLSHADE_URL = 'https://server.arcgisonline.com/ArcGIS/rest/services/Elevation/World_Hillshade/MapServer/tile/{z}/{y}/{x}';
const MAPLIBRE_GLYPHS_URL = 'https://demotiles.maplibre.org/font/{fontstack}/{range}.pbf';

function buildKeylessStyle(basemapMode) {
  const bm = BASEMAP_MODES.find((b) => b.id === basemapMode) || BASEMAP_MODES[0];
  return {
    version: 8,
    glyphs: MAPLIBRE_GLYPHS_URL,
    sources: {
      'esri-basemap': {
        type: 'raster',
        tiles: [bm.url],
        tileSize: 256,
        maxzoom: 17,
        attribution: bm.attribution,
      },
      'terrain-dem': {
        type: 'raster-dem',
        tiles: [TERRARIUM_DEM_URL],
        encoding: 'terrarium',
        tileSize: 256,
        maxzoom: 14,
        attribution: 'Mapzen / AWS Open Data Terrarium DEM',
      },
      'hillshade-dem': {
        type: 'raster-dem',
        tiles: [TERRARIUM_DEM_URL],
        encoding: 'terrarium',
        tileSize: 256,
        maxzoom: 14,
        attribution: 'Mapzen / AWS Open Data Terrarium DEM',
      },
      'elevation-contours': {
        type: 'raster',
        tiles: [ESRI_CONTOURS_URL],
        tileSize: 256,
        maxzoom: 17,
        attribution: 'Esri Topographic Contours & Elevation',
      },
    },
    layers: [
      {
        id: 'esri-basemap-layer',
        type: 'raster',
        source: 'esri-basemap',
      },
      {
        id: 'elevation-contours-layer',
        type: 'raster',
        source: 'elevation-contours',
        paint: {
          'raster-opacity': 0.32,
          'raster-contrast': 0.15,
        },
      },
      {
        id: 'terrain-hillshade',
        type: 'hillshade',
        source: 'hillshade-dem',
        paint: {
          'hillshade-exaggeration': 0.42,
          'hillshade-shadow-color': '#060b13',
          'hillshade-highlight-color': '#e0f2fe',
          'hillshade-accent-color': '#38bdf8',
        },
      },
    ],
    terrain: {
      source: 'terrain-dem',
      exaggeration: 1.6,
    },
  };
}

export default function Terrain3DView({
  lakes = [],
  selectedLakeId,
  setSelectedLakeId,
  selectedLake,
  onOpenLakeDetails,
  onNavigateTab,
  pal,
  cardStyle,
  sectionTitle,
  eyebrow,
  calculateRisk,
}) {
  const containerRef = useRef(null);
  const mapRef = useRef(null);
  const popupRef = useRef(null);
  const basemapStyleRef = useRef(null);

  const [webglInfo] = useState(() => detectWebGLSupport());
  const [webglFailedRuntime, setWebglFailedRuntime] = useState(false);
  const [mapReady, setMapReady] = useState(false);
  const mapReadyRef = useRef(false);
  mapReadyRef.current = mapReady;
  const [tileNotice, setTileNotice] = useState(null);

  const [basemapMode, setBasemapMode] = useState('imagery');
  const [terrainExaggeration, setTerrainExaggeration] = useState(1.6);
  const [showDemTerrain, setShowDemTerrain] = useState(true);
  const [showHillshade, setShowHillshade] = useState(true);
  const [showContours, setShowContours] = useState(true);
  const [showLakes3D, setShowLakes3D] = useState(true);

  const [arcgisManifest, setArcgisManifest] = useState({ available: false, assets: [] });
  const [arcgisEnabled, setArcgisEnabled] = useState({});
  const [arcgisDataMap, setArcgisDataMap] = useState({});

  const [geeLayer, setGeeLayer] = useState('none');
  const [geeOpacity, setGeeOpacity] = useState(0.75);
  const [geeTileMeta, setGeeTileMeta] = useState(null);

  const geoData = useMemo(() => buildLakesGeoJson(lakes, calculateRisk), [lakes, calculateRisk]);
  const geoDataRef = useRef(geoData);
  geoDataRef.current = geoData;

  const setSelectedLakeIdRef = useRef(setSelectedLakeId);
  setSelectedLakeIdRef.current = setSelectedLakeId;
  const onOpenLakeDetailsRef = useRef(onOpenLakeDetails);
  onOpenLakeDetailsRef.current = onOpenLakeDetails;
  const lakesRef = useRef(lakes);
  lakesRef.current = lakes;
  const initialLakeRef = useRef(selectedLake);
  const geeOpacityRef = useRef(geeOpacity);
  geeOpacityRef.current = geeOpacity;
  const basemapModeRef = useRef(basemapMode);
  basemapModeRef.current = basemapMode;
  const terrainExaggerationRef = useRef(terrainExaggeration);
  terrainExaggerationRef.current = terrainExaggeration;
  const showDemTerrainRef = useRef(showDemTerrain);
  showDemTerrainRef.current = showDemTerrain;
  const showHillshadeRef = useRef(showHillshade);
  showHillshadeRef.current = showHillshade;
  const showContoursRef = useRef(showContours);
  showContoursRef.current = showContours;
  const showLakes3DRef = useRef(showLakes3D);
  showLakes3DRef.current = showLakes3D;
  const arcgisEnabledRef = useRef(arcgisEnabled);
  arcgisEnabledRef.current = arcgisEnabled;
  const arcgisDataMapRef = useRef(arcgisDataMap);
  arcgisDataMapRef.current = arcgisDataMap;
  const arcgisManifestRef = useRef(arcgisManifest);
  arcgisManifestRef.current = arcgisManifest;
  const geeLayerRef = useRef(geeLayer);
  geeLayerRef.current = geeLayer;
  const geeTileMetaRef = useRef(geeTileMeta);
  geeTileMetaRef.current = geeTileMeta;

  // Listen for Gemini Copilot layer toggle commands without lifting 3D state to App.jsx
  useEffect(() => {
    const onCopilotAction = (evt) => {
      const detail = evt?.detail;
      if (!detail || detail.type !== 'toggle_map_layer') return;
      const on = Boolean(detail.enabled);
      if (detail.layer_name === '3d_dem') setShowDemTerrain(on);
      else if (detail.layer_name === 'hillshade') setShowHillshade(on);
      else if (detail.layer_name === 'contours') setShowContours(on);
      else if (detail.layer_name === 'lakes_3d') setShowLakes3D(on);
    };
    window.addEventListener('glof:copilot-action', onCopilotAction);
    return () => window.removeEventListener('glof:copilot-action', onCopilotAction);
  }, []);

  // Fetch ArcGIS Pro asset manifest once
  useEffect(() => {
    const controller = new AbortController();
    fetchArcgisAssets({ signal: controller.signal })
      .then((res) => {
        if (res) setArcgisManifest(res);
      })
      .catch(() => {});
    return () => controller.abort();
  }, []);

  const ensureLakesLayers = useCallback((map) => {
    if (!map) return;
    const data = geoDataRef.current;

    if (!map.getSource('glof-lakes-3d')) {
      map.addSource('glof-lakes-3d', {
        type: 'geojson',
        data: data.polygons,
      });
    } else {
      map.getSource('glof-lakes-3d').setData(data.polygons);
    }

    if (!map.getLayer('glof-lakes-extrusion')) {
      map.addLayer({
        id: 'glof-lakes-extrusion',
        type: 'fill-extrusion',
        source: 'glof-lakes-3d',
        paint: {
          'fill-extrusion-color': ['get', 'color'],
          'fill-extrusion-height': ['get', 'height_m'],
          'fill-extrusion-base': 0,
          'fill-extrusion-opacity': 0.86,
        },
      });
    }

    if (!map.getSource('glof-lakes-points')) {
      map.addSource('glof-lakes-points', {
        type: 'geojson',
        data: data.labels,
      });
    } else {
      map.getSource('glof-lakes-points').setData(data.labels);
    }

    if (!map.getLayer('glof-lakes-circles')) {
      map.addLayer({
        id: 'glof-lakes-circles',
        type: 'circle',
        source: 'glof-lakes-points',
        paint: {
          'circle-radius': 6,
          'circle-color': ['get', 'color'],
          'circle-stroke-width': 1.8,
          'circle-stroke-color': '#ffffff',
        },
      });
    }

    if (!map.getLayer('glof-lakes-labels')) {
      map.addLayer({
        id: 'glof-lakes-labels',
        type: 'symbol',
        source: 'glof-lakes-points',
        layout: {
          'text-field': ['get', 'name'],
          'text-size': 11.5,
          'text-offset': [0, 1.4],
          'text-anchor': 'top',
          'text-optional': true,
        },
        paint: {
          'text-color': '#eaf4f8',
          'text-halo-color': '#060b13',
          'text-halo-width': 1.5,
        },
      });
    }
  }, []);

  const addArcgisLayersToMap = useCallback((map, asset, geo) => {
    if (!map || !asset || !geo) return;
    const srcId = `arcgis-src-${asset.id}`;
    const fillId = `arcgis-fill-${asset.id}`;
    const lineId = `arcgis-line-${asset.id}`;
    const circleId = `arcgis-circle-${asset.id}`;

    if (!map.getSource(srcId)) {
      map.addSource(srcId, { type: 'geojson', data: geo });
    }
    const beforeId = map.getLayer('glof-lakes-extrusion') ? 'glof-lakes-extrusion' : undefined;
    const isHotspot = /hotspot|gi/i.test(`${asset.id} ${asset.name} ${asset.style_hint || ''}`);

    if (!map.getLayer(fillId)) {
      map.addLayer(
        {
          id: fillId,
          type: 'fill',
          source: srcId,
          filter: ['in', ['geometry-type'], ['literal', ['Polygon', 'MultiPolygon']]],
          paint: {
            'fill-color': isHotspot ? '#f0433a' : '#f5a524',
            'fill-opacity': 0.28,
          },
        },
        beforeId,
      );
    }
    if (!map.getLayer(lineId)) {
      map.addLayer(
        {
          id: lineId,
          type: 'line',
          source: srcId,
          filter: ['in', ['geometry-type'], ['literal', ['Polygon', 'MultiPolygon', 'LineString', 'MultiLineString']]],
          paint: {
            'line-color': isHotspot ? '#fca5a5' : '#fbbf24',
            'line-width': 2,
          },
        },
        beforeId,
      );
    }
    if (!map.getLayer(circleId)) {
      map.addLayer(
        {
          id: circleId,
          type: 'circle',
          source: srcId,
          filter: ['in', ['geometry-type'], ['literal', ['Point', 'MultiPoint']]],
          paint: {
            'circle-radius': 6,
            'circle-color': isHotspot ? '#f0433a' : '#38bdf8',
            'circle-stroke-width': 1.5,
            'circle-stroke-color': '#ffffff',
            'circle-opacity': 0.9,
          },
        },
        beforeId,
      );
    }
  }, []);

  const applyTerrainAndLayers = useCallback(
    (map) => {
      if (!map) return;
      try {
        if (!map.getSource('terrain-dem')) {
          map.addSource('terrain-dem', {
            type: 'raster-dem',
            tiles: [TERRARIUM_DEM_URL],
            encoding: 'terrarium',
            tileSize: 256,
            maxzoom: 14,
            attribution: 'Mapzen / AWS Open Data Terrarium DEM',
          });
        }
        if (!map.getSource('hillshade-dem')) {
          map.addSource('hillshade-dem', {
            type: 'raster-dem',
            tiles: [TERRARIUM_DEM_URL],
            encoding: 'terrarium',
            tileSize: 256,
            maxzoom: 14,
            attribution: 'Mapzen / AWS Open Data Terrarium DEM',
          });
        }
        if (!map.getSource('elevation-contours')) {
          map.addSource('elevation-contours', {
            type: 'raster',
            tiles: [ESRI_CONTOURS_URL],
            tileSize: 256,
            maxzoom: 17,
            attribution: 'Esri Topographic Contours & Elevation',
          });
        }
        const beforeId = map.getLayer('glof-lakes-extrusion') ? 'glof-lakes-extrusion' : undefined;
        if (!map.getLayer('elevation-contours-layer')) {
          map.addLayer(
            {
              id: 'elevation-contours-layer',
              type: 'raster',
              source: 'elevation-contours',
              layout: { visibility: showContoursRef.current ? 'visible' : 'none' },
              paint: {
                'raster-opacity': 0.32,
                'raster-contrast': 0.15,
              },
            },
            beforeId,
          );
        } else {
          map.setLayoutProperty(
            'elevation-contours-layer',
            'visibility',
            showContoursRef.current ? 'visible' : 'none',
          );
        }
        if (!map.getLayer('terrain-hillshade')) {
          map.addLayer(
            {
              id: 'terrain-hillshade',
              type: 'hillshade',
              source: 'hillshade-dem',
              layout: { visibility: showHillshadeRef.current ? 'visible' : 'none' },
              paint: {
                'hillshade-exaggeration': 0.42,
                'hillshade-shadow-color': '#060b13',
                'hillshade-highlight-color': '#e0f2fe',
                'hillshade-accent-color': '#38bdf8',
              },
            },
            beforeId,
          );
        } else {
          map.setLayoutProperty(
            'terrain-hillshade',
            'visibility',
            showHillshadeRef.current ? 'visible' : 'none',
          );
        }
        if (showDemTerrainRef.current) {
          map.setTerrain({ source: 'terrain-dem', exaggeration: terrainExaggerationRef.current });
        } else {
          map.setTerrain(null);
        }
      } catch {
        // Fallback to Esri World Hillshade raster if DEM terrain fails
        try {
          if (!map.getSource('esri-hillshade-fallback')) {
            map.addSource('esri-hillshade-fallback', {
              type: 'raster',
              tiles: [ESRI_HILLSHADE_URL],
              tileSize: 256,
              maxzoom: 16,
            });
          }
          if (!map.getLayer('esri-hillshade-fallback-layer')) {
            map.addLayer({
              id: 'esri-hillshade-fallback-layer',
              type: 'raster',
              source: 'esri-hillshade-fallback',
              paint: { 'raster-opacity': 0.45 },
            });
          }
        } catch {
          // graceful no-op
        }
      }
      try {
        map.setSky?.({
          'sky-color': '#0b192c',
          'horizon-color': '#38bdf8',
          'fog-color': '#060b13',
          'sky-horizon-blend': 0.5,
          'fog-ground-blend': 0.35,
        });
      } catch {
        // graceful no-op if style sky unsupported
      }

      ensureLakesLayers(map);

      // Re-attach GEE XYZ overlay if active prior to style reload
      if (geeLayerRef.current !== 'none' && geeTileMetaRef.current?.tile_url) {
        if (!map.getSource('gee-xyz-source')) {
          map.addSource('gee-xyz-source', {
            type: 'raster',
            tiles: [geeTileMetaRef.current.tile_url],
            tileSize: 256,
          });
        }
        if (!map.getLayer('gee-xyz-overlay')) {
          const beforeLayer = map.getLayer('glof-lakes-extrusion') ? 'glof-lakes-extrusion' : undefined;
          map.addLayer(
            {
              id: 'gee-xyz-overlay',
              type: 'raster',
              source: 'gee-xyz-source',
              paint: { 'raster-opacity': geeOpacityRef.current },
            },
            beforeLayer,
          );
        }
      }

      // Re-attach enabled ArcGIS Pro GeoJSON overlays if cleared by style reload
      for (const asset of arcgisManifestRef.current?.assets || []) {
        if (arcgisEnabledRef.current[asset.id] && arcgisDataMapRef.current[asset.id]) {
          addArcgisLayersToMap(map, asset, arcgisDataMapRef.current[asset.id]);
        }
      }
    },
    [ensureLakesLayers, addArcgisLayersToMap],
  );

  // Initialize MapLibre + @esri/maplibre-arcgis 3D Scene
  useEffect(() => {
    if (!webglInfo.supported || webglFailedRuntime || !containerRef.current) return undefined;

    let disposed = false;
    let map = null;
    const arcgisApiKey = import.meta.env.VITE_ARCGIS_API_KEY;
    const initLake = initialLakeRef.current;
    const initialCenter =
      initLake?.longitude != null && initLake?.latitude != null
        ? [Number(initLake.longitude), Number(initLake.latitude)]
        : [74.7, 36.15];
    const initialMode = basemapModeRef.current || 'imagery';
    const initialBm = BASEMAP_MODES.find((b) => b.id === initialMode) || BASEMAP_MODES[0];

    try {
      if (typeof maplibregl.setWorkerUrl === 'function' && maplibreWorkerUrl) {
        maplibregl.setWorkerUrl(maplibreWorkerUrl);
      }

      const mapOptions = {
        container: containerRef.current,
        center: initialCenter,
        zoom: initLake ? 9.5 : 7.6,
        pitch: 56,
        bearing: -12,
        maxPitch: 78,
        attributionControl: false,
      };

      if (arcgisApiKey) {
        map = new maplibregl.Map(mapOptions);
        const basemapStyle = BasemapStyle.applyStyle(map, {
          style: initialBm.arcgisStyle,
          token: arcgisApiKey,
        });
        basemapStyleRef.current = basemapStyle;
        basemapStyle.on('BasemapStyleError', () => {
          if (!disposed && map) {
            basemapStyleRef.current = null;
            map.setStyle(buildKeylessStyle(basemapModeRef.current || 'imagery'));
          }
        });
      } else {
        map = new maplibregl.Map({
          ...mapOptions,
          style: buildKeylessStyle(initialMode),
        });
      }

      mapRef.current = map;

      map.addControl(new AttributionControl({ compact: true }), 'bottom-right');
      map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'top-right');
      map.addControl(new maplibregl.ScaleControl({ unit: 'metric' }), 'bottom-left');

      map.on('webglcontextlost', () => {
        if (!disposed) setWebglFailedRuntime(true);
      });

      map.on('error', (evt) => {
        if (disposed) return;
        const msg = evt?.error?.message || '';
        if (msg.toLowerCase().includes('webgl')) {
          setWebglFailedRuntime(true);
        } else if (msg) {
          setTileNotice('Some elevation or imagery tiles are temporarily unreachable.');
        }
      });

      const handleReady = () => {
        if (disposed || !map) return;
        applyTerrainAndLayers(map);
        mapReadyRef.current = true;
        setMapReady(true);
        map.resize();
      };

      map.on('load', handleReady);
      map.on('style.load', () => {
        if (!disposed && map) {
          applyTerrainAndLayers(map);
        }
      });

      const onLakeClick = (e) => {
        const feat = e.features?.[0];
        if (!feat) return;
        const props = feat.properties || {};
        const matched = lakesRef.current.find((l) => String(l.id) === String(props.id));
        const lon = Number(props.longitude ?? matched?.longitude ?? e.lngLat.lng);
        const lat = Number(props.latitude ?? matched?.latitude ?? e.lngLat.lat);

        if (matched?.id) {
          setSelectedLakeIdRef.current?.(matched.id);
        }

        map.flyTo({
          center: [lon, lat],
          zoom: 12.2,
          pitch: 62,
          bearing: 25,
          duration: 1100,
        });

        popupRef.current?.remove();
        const card = document.createElement('div');
        card.style.cssText = 'min-width:200px;font-family:Inter,system-ui,sans-serif;color:#0c1826;padding:4px;';

        const titleEl = document.createElement('div');
        titleEl.style.cssText = 'font-weight:800;font-size:14px;margin-bottom:4px;';
        titleEl.textContent = String(props.name || matched?.name || 'Glacial Lake');

        const metaEl = document.createElement('div');
        metaEl.style.cssText = 'font-size:12px;color:#475569;margin-bottom:8px;';
        metaEl.textContent = `${props.risk_level || 'Low'} Risk · ${props.area_ha ?? '—'} ha`;

        const btnEl = document.createElement('button');
        btnEl.type = 'button';
        btnEl.textContent = 'Open Dossier';
        btnEl.style.cssText =
          'width:100%;padding:6px 10px;border-radius:8px;border:none;background:#0d9488;color:#fff;font-weight:700;font-size:12px;cursor:pointer;';
        btnEl.onclick = () => {
          if (matched) onOpenLakeDetailsRef.current?.(matched);
        };

        card.appendChild(titleEl);
        card.appendChild(metaEl);
        card.appendChild(btnEl);

        popupRef.current = new maplibregl.Popup({ closeButton: true, offset: 14 })
          .setLngLat([lon, lat])
          .setDOMContent(card)
          .addTo(map);
      };

      map.on('click', 'glof-lakes-extrusion', onLakeClick);
      map.on('click', 'glof-lakes-circles', onLakeClick);
      map.on('mouseenter', 'glof-lakes-extrusion', () => {
        map.getCanvas().style.cursor = 'pointer';
      });
      map.on('mouseleave', 'glof-lakes-extrusion', () => {
        map.getCanvas().style.cursor = '';
      });
    } catch {
      setWebglFailedRuntime(true);
    }

    return () => {
      disposed = true;
      basemapStyleRef.current = null;
      popupRef.current?.remove();
      popupRef.current = null;
      if (mapRef.current) {
        mapRef.current.remove();
        mapRef.current = null;
      }
      mapReadyRef.current = false;
      setMapReady(false);
    };
  }, [webglInfo.supported, webglFailedRuntime, ensureLakesLayers, applyTerrainAndLayers]);

  // Keep GeoJSON lakes in sync
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    ensureLakesLayers(map);
  }, [geoData, mapReady, ensureLakesLayers]);

  // Update basemap tile URL or ArcGIS BasemapStyle when basemapMode switches
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    const bm = BASEMAP_MODES.find((b) => b.id === basemapMode) || BASEMAP_MODES[0];
    const activeBasemapStyle = basemapStyleRef.current;
    if (activeBasemapStyle && typeof activeBasemapStyle.updateStyle === 'function') {
      activeBasemapStyle.updateStyle({ style: bm.arcgisStyle }).catch(() => {
        if (mapRef.current === map) {
          basemapStyleRef.current = null;
          map.setStyle(buildKeylessStyle(bm.id));
        }
      });
      return;
    }
    const src = map.getSource('esri-basemap');
    if (src && typeof src.setTiles === 'function') {
      src.setTiles([bm.url]);
    } else {
      map.setStyle(buildKeylessStyle(bm.id));
    }
  }, [basemapMode, mapReady]);

  // Update terrain exaggeration slider & 3D DEM toggle
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    try {
      if (showDemTerrain && map.getSource('terrain-dem')) {
        map.setTerrain({ source: 'terrain-dem', exaggeration: terrainExaggeration });
      } else {
        map.setTerrain(null);
      }
    } catch {
      // ignore if terrain not attached
    }
  }, [terrainExaggeration, showDemTerrain, mapReady]);

  // Toggle elevation hillshade, contours, and 3D lake volume layers dynamically
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    try {
      if (map.getLayer('terrain-hillshade')) {
        map.setLayoutProperty('terrain-hillshade', 'visibility', showHillshade ? 'visible' : 'none');
      }
      if (map.getLayer('elevation-contours-layer')) {
        map.setLayoutProperty('elevation-contours-layer', 'visibility', showContours ? 'visible' : 'none');
      }
      const lakeVis = showLakes3D ? 'visible' : 'none';
      for (const id of ['glof-lakes-extrusion', 'glof-lakes-circles', 'glof-lakes-labels']) {
        if (map.getLayer(id)) {
          map.setLayoutProperty(id, 'visibility', lakeVis);
        }
      }
    } catch {
      // graceful no-op
    }
  }, [showHillshade, showContours, showLakes3D, mapReady]);

  // Sync GEE XYZ raster overlay
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return undefined;

    const removeGee = () => {
      if (map.getLayer('gee-xyz-overlay')) map.removeLayer('gee-xyz-overlay');
      if (map.getSource('gee-xyz-source')) map.removeSource('gee-xyz-source');
    };

    if (geeLayer === 'none') {
      removeGee();
      setGeeTileMeta(null);
      return undefined;
    }

    const controller = new AbortController();
    fetchGeeTileLayer(geeLayer, {}, { signal: controller.signal })
      .then((res) => {
        if (!mapRef.current || controller.signal.aborted) return;
        setGeeTileMeta(res);
        if (!res?.tile_url) return;
        removeGee();
        map.addSource('gee-xyz-source', {
          type: 'raster',
          tiles: [res.tile_url],
          tileSize: 256,
        });
        const beforeLayer = map.getLayer('glof-lakes-extrusion') ? 'glof-lakes-extrusion' : undefined;
        map.addLayer(
          {
            id: 'gee-xyz-overlay',
            type: 'raster',
            source: 'gee-xyz-source',
            paint: { 'raster-opacity': geeOpacityRef.current },
          },
          beforeLayer,
        );
      })
      .catch((err) => {
        if (!isAbortError(err)) setGeeTileMeta({ fallback_used: true });
      });

    return () => controller.abort();
  }, [geeLayer, mapReady]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || !map.getLayer('gee-xyz-overlay')) return;
    map.setPaintProperty('gee-xyz-overlay', 'raster-opacity', geeOpacity);
  }, [geeOpacity, mapReady]);

  // Toggle ArcGIS Pro GeoJSON overlays in 3D scene
  const toggleArcgisOverlay = async (asset) => {
    const nextOn = !arcgisEnabledRef.current[asset.id];
    arcgisEnabledRef.current = { ...arcgisEnabledRef.current, [asset.id]: nextOn };
    setArcgisEnabled((prev) => ({ ...prev, [asset.id]: nextOn }));

    if (!nextOn) {
      const map = mapRef.current;
      if (!map || !mapReadyRef.current) return;
      const srcId = `arcgis-src-${asset.id}`;
      const fillId = `arcgis-fill-${asset.id}`;
      const lineId = `arcgis-line-${asset.id}`;
      const circleId = `arcgis-circle-${asset.id}`;
      if (map.getLayer(circleId)) map.removeLayer(circleId);
      if (map.getLayer(lineId)) map.removeLayer(lineId);
      if (map.getLayer(fillId)) map.removeLayer(fillId);
      if (map.getSource(srcId)) map.removeSource(srcId);
      return;
    }

    let geo = arcgisDataMapRef.current[asset.id];
    if (!geo && asset.url) {
      try {
        geo = await fetchArcgisLayerGeoJson(asset.url);
      } catch {
        geo = null;
      }
      if (geo) {
        arcgisDataMapRef.current = { ...arcgisDataMapRef.current, [asset.id]: geo };
        setArcgisDataMap((prev) => ({ ...prev, [asset.id]: geo }));
      }
    }

    const map = mapRef.current;
    if (!map || !mapReadyRef.current) return;
    if (!geo || !arcgisEnabledRef.current[asset.id]) return;

    addArcgisLayersToMap(map, asset, geo);
  };

  const applyCameraPreset = (preset) => {
    const map = mapRef.current;
    if (!map) return;
    if (preset === 'overview') {
      map.flyTo({ center: [74.7, 36.15], zoom: 7.6, pitch: 48, bearing: -12, duration: 900 });
    } else if (preset === 'selected' && selectedLake?.latitude != null && selectedLake?.longitude != null) {
      map.flyTo({
        center: [Number(selectedLake.longitude), Number(selectedLake.latitude)],
        zoom: 12.5,
        pitch: 66,
        bearing: 28,
        duration: 1000,
      });
    } else if (preset === 'hunza') {
      map.flyTo({ center: [74.74, 36.37], zoom: 11.2, pitch: 62, bearing: 18, duration: 1000 });
    } else if (preset === 'nadir') {
      map.easeTo({ pitch: 0, bearing: 0, duration: 700 });
    }
  };

  const highCount = lakes.filter((l) => calculateRisk(l.area_ha, l.risk_level) === 'High').length;

  return (
    <div data-testid="terrain-3d-view" style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      {/* Control Header */}
      <div
        style={{
          ...cardStyle,
          padding: '16px 22px',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 14,
          flexWrap: 'wrap',
        }}
      >
        <div>
          <div style={eyebrow}>ArcGIS + MapLibre 3D Digital Twin</div>
          <h3 style={sectionTitle}>3D Karakoram Glacial Terrain &amp; Lake Volumes</h3>
          <div style={{ fontSize: 12, color: pal.mid, marginTop: 3 }}>
            Right-drag to orbit/pitch · Scroll to zoom · Click any extruded lake column to inspect
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <select
            aria-label="Select glacial lake in 3D view"
            value={String(selectedLakeId || '')}
            onChange={(e) => {
              const id = Number(e.target.value);
              setSelectedLakeId(id);
              const target = lakes.find((l) => String(l.id) === String(id));
              if (target?.latitude != null && target?.longitude != null && mapRef.current) {
                mapRef.current.flyTo({
                  center: [Number(target.longitude), Number(target.latitude)],
                  zoom: 12.2,
                  pitch: 62,
                  bearing: 22,
                  duration: 1000,
                });
              }
            }}
            style={{
              minWidth: 230,
              padding: '9px 12px',
              borderRadius: 10,
              border: `1px solid ${pal.border}`,
              background: pal.panelAlt,
              color: pal.hi,
              fontSize: 13,
              fontWeight: 600,
            }}
          >
            {lakes.map((l) => (
              <option key={l.id} value={String(l.id)}>
                {l.name} ({l.area_ha} ha · {calculateRisk(l.area_ha, l.risk_level)})
              </option>
            ))}
          </select>

          {selectedLake && (
            <button
              type="button"
              onClick={() => onOpenLakeDetails?.(selectedLake)}
              className="btn-3d"
              style={{
                padding: '9px 14px',
                borderRadius: 10,
                border: 'none',
                background: 'linear-gradient(135deg,#5eead4,#38bdf8)',
                color: '#06131a',
                fontWeight: 800,
                fontSize: 12.5,
                cursor: 'pointer',
              }}
            >
              Open Dossier
            </button>
          )}
        </div>
      </div>

      {/* Camera, Terrain, Basemap, GEE & ArcGIS Controls */}
      <div style={{ ...cardStyle, padding: '14px 18px', display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
            <span className="mono-label" style={{ fontSize: 10, color: pal.mid, marginRight: 4 }}>
              Camera Presets:
            </span>
            {[
              { id: 'overview', label: 'Karakoram Overview' },
              { id: 'selected', label: 'Selected Lake Canyon' },
              { id: 'hunza', label: 'Hunza / Shisper-Attabad' },
              { id: 'nadir', label: 'Top-Down 2D Nadir' },
            ].map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => applyCameraPreset(p.id)}
                className="btn-3d"
                style={{
                  padding: '6px 11px',
                  borderRadius: 8,
                  border: `1px solid ${pal.border}`,
                  background: pal.panelAlt,
                  color: pal.hi,
                  fontSize: 12,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                {p.label}
              </button>
            ))}
          </div>

          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <span className="mono-label" style={{ fontSize: 10, color: pal.mid }}>
              Exaggeration: {terrainExaggeration.toFixed(1)}×
            </span>
            <input
              type="range"
              aria-label="3D terrain exaggeration"
              min={1.0}
              max={2.5}
              step={0.1}
              value={terrainExaggeration}
              onChange={(e) => setTerrainExaggeration(Number(e.target.value))}
              style={{ width: 110, accentColor: '#5eead4', cursor: 'pointer' }}
            />
          </div>
        </div>

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
            <span className="mono-label" style={{ fontSize: 10, color: pal.mid, marginRight: 4 }}>
              Esri Basemap:
            </span>
            {BASEMAP_MODES.map((bm) => {
              const active = basemapMode === bm.id;
              return (
                <button
                  key={bm.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setBasemapMode(bm.id)}
                  style={{
                    padding: '5px 11px',
                    borderRadius: 8,
                    border: active ? '1px solid #5eead4' : `1px solid ${pal.border}`,
                    background: active ? 'rgba(94,234,212,0.16)' : pal.panelAlt,
                    color: active ? '#5eead4' : pal.mid,
                    fontSize: 12,
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  {bm.label}
                </button>
              );
            })}
          </div>

          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <span className="mono-label" style={{ fontSize: 10, color: pal.mid }}>
              GEE Overlay:
            </span>
            <select
              aria-label="Select GEE XYZ overlay for 3D terrain"
              value={geeLayer}
              onChange={(e) => setGeeLayer(e.target.value)}
              style={{
                padding: '6px 10px',
                borderRadius: 8,
                border: `1px solid ${pal.border}`,
                background: pal.panelAlt,
                color: pal.hi,
                fontSize: 12,
                fontWeight: 600,
              }}
            >
              {GEE_OVERLAY_OPTIONS.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </select>
            {geeLayer !== 'none' && (
              <>
                <span className="mono-label" style={{ fontSize: 10, color: pal.mid }}>
                  {Math.round(geeOpacity * 100)}%
                </span>
                <input
                  type="range"
                  aria-label="GEE overlay opacity"
                  min={0.2}
                  max={1.0}
                  step={0.05}
                  value={geeOpacity}
                  onChange={(e) => setGeeOpacity(Number(e.target.value))}
                  style={{ width: 90, accentColor: '#38bdf8', cursor: 'pointer' }}
                />
                {geeTileMeta?.fallback_used && (
                  <span className="mono-label" style={{ fontSize: 9.5, color: '#f5a524' }}>
                    OGC Fallback
                  </span>
                )}
              </>
            )}
          </div>
        </div>

        {/* Elevation & Hazard Layer Toggles */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', paddingTop: 4, borderTop: `1px solid ${pal.border}` }}>
          <span className="mono-label" style={{ fontSize: 10, color: '#0088FF', fontWeight: 700 }}>
            Elevation Layers:
          </span>
          {[
            { id: 'dem', label: '3D DEM Mesh', active: showDemTerrain, toggle: () => setShowDemTerrain((v) => !v) },
            { id: 'hillshade', label: 'Relief Hillshade', active: showHillshade, toggle: () => setShowHillshade((v) => !v) },
            { id: 'contours', label: 'Topo Contours', active: showContours, toggle: () => setShowContours((v) => !v) },
            { id: 'lakes3d', label: 'Glacial Lake 3D', active: showLakes3D, toggle: () => setShowLakes3D((v) => !v) },
          ].map((lyr) => (
            <button
              key={lyr.id}
              type="button"
              aria-pressed={lyr.active}
              onClick={lyr.toggle}
              style={{
                padding: '5px 11px',
                borderRadius: 999,
                border: lyr.active ? '1px solid #0088FF' : `1px solid ${pal.border}`,
                background: lyr.active ? 'rgba(0,136,255,0.18)' : pal.panelAlt,
                color: lyr.active ? '#38bdf8' : pal.mid,
                fontSize: 11.5,
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              {lyr.active ? '✓ ' : ''}
              {lyr.label}
            </button>
          ))}
        </div>

        {/* ArcGIS Pro Exported Layers Strip */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', paddingTop: 4, borderTop: `1px solid ${pal.border}` }}>
          <span className="mono-label" style={{ fontSize: 10, color: pal.signal }}>
            ArcGIS Pro Layers:
          </span>
          {arcgisManifest?.assets?.length > 0 ? (
            arcgisManifest.assets.map((asset) => {
              const on = Boolean(arcgisEnabled[asset.id]);
              return (
                <button
                  key={asset.id}
                  type="button"
                  aria-pressed={on}
                  onClick={() => toggleArcgisOverlay(asset)}
                  style={{
                    padding: '5px 10px',
                    borderRadius: 999,
                    border: on ? '1px solid #38bdf8' : `1px solid ${pal.border}`,
                    background: on ? 'rgba(56,189,248,0.16)' : pal.panelAlt,
                    color: on ? '#38bdf8' : pal.mid,
                    fontSize: 11.5,
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  {on ? '✓ ' : ''}
                  {asset.name}
                </button>
              );
            })
          ) : (
            <span style={{ fontSize: 12, color: pal.mid }}>ArcGIS Pro assets awaiting export</span>
          )}
        </div>
      </div>

      {tileNotice && (
        <div
          style={{
            padding: '8px 14px',
            borderRadius: 10,
            background: 'rgba(245,165,36,0.12)',
            border: '1px solid rgba(245,165,36,0.35)',
            color: '#f5a524',
            fontSize: 12.5,
          }}
        >
          {tileNotice}
        </div>
      )}

      {/* 3D MapLibre Canvas OR Graceful 2.5D SVG Fallback */}
      {webglInfo.supported && !webglFailedRuntime ? (
        <div
          className="hud-frame"
          style={{
            position: 'relative',
            height: 580,
            minHeight: 420,
            width: '100%',
            borderRadius: 18,
            overflow: 'hidden',
            border: `1px solid ${pal.border}`,
            background: '#060b13',
          }}
        >
          <div ref={containerRef} style={{ width: '100%', height: '100%' }} />

          <div
            style={{
              position: 'absolute',
              top: 14,
              left: 14,
              zIndex: 10,
              padding: '8px 12px',
              borderRadius: 10,
              background: 'rgba(6,16,26,0.85)',
              border: '1px solid rgba(94,234,212,0.28)',
              color: '#eaf4f8',
              fontSize: 11.5,
              pointerEvents: 'none',
            }}
          >
            <div className="mono-label" style={{ fontSize: 9.5, color: '#5eead4', fontWeight: 700 }}>
              3D EXTRUDED LAKE VOLUMES ({lakes.length} LAKES · {highCount} HIGH)
            </div>
            <div style={{ marginTop: 3, color: '#8ea3ba' }}>
              Column height scales with estimated outburst volume &amp; risk class
            </div>
          </div>
        </div>
      ) : (
        <div
          className="hud-frame"
          style={{
            ...cardStyle,
            padding: 28,
            minHeight: 420,
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'space-between',
            gap: 18,
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 12 }}>
            <div>
              <div style={eyebrow}>2.5D Topographic Fallback Mode</div>
              <h3 style={sectionTitle}>
                Interactive Elevation &amp; Lake Volume Profile ({selectedLake?.name || 'Karakoram Basin'})
              </h3>
              <p style={{ margin: '6px 0 0', fontSize: 13, color: pal.mid }}>
                Hardware WebGL acceleration is unavailable ({webglInfo.reason || 'software context'}). Displaying crisp
                2.5D topographic telemetry instead.
              </p>
            </div>
            {onNavigateTab && (
              <button
                type="button"
                onClick={() => onNavigateTab('command')}
                className="btn-3d"
                style={{
                  padding: '9px 16px',
                  borderRadius: 10,
                  border: 'none',
                  background: 'linear-gradient(135deg,#5eead4,#38bdf8)',
                  color: '#06131a',
                  fontWeight: 800,
                  cursor: 'pointer',
                }}
              >
                Open 2D Sentinel Command Map
              </button>
            )}
          </div>

          <svg viewBox="0 0 800 220" style={{ width: '100%', height: 220, borderRadius: 12, background: '#060b13' }}>
            <path d="M0,180 L110,95 L230,135 L360,55 L490,115 L630,45 L800,150 L800,220 L0,220 Z" fill="rgba(56,189,248,0.16)" stroke="#38bdf8" strokeWidth="2" />
            <path d="M0,195 L140,130 L280,160 L410,95 L560,145 L690,85 L800,175 L800,220 L0,220 Z" fill="rgba(94,234,212,0.12)" stroke="#5eead4" strokeWidth="1.5" />
            {lakes.slice(0, 8).map((lk, idx) => {
              const x = 70 + idx * 92;
              const h = Math.min(90, Math.max(22, Number(lk.area_ha || 10) * 1.4));
              const r = calculateRisk(lk.area_ha, lk.risk_level);
              const c = RISK_HEX[r] || '#38bdf8';
              return (
                <g key={lk.id}>
                  <rect x={x - 10} y={180 - h} width={20} height={h} rx={4} fill={c} opacity={0.85} />
                  <text x={x} y={204} textAnchor="middle" fill="#8ea3ba" fontSize="9">
                    {(lk.name || '').slice(0, 10)}
                  </text>
                </g>
              );
            })}
          </svg>
        </div>
      )}
    </div>
  );
}
