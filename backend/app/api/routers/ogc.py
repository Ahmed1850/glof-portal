"""
OGC Web Services & QGIS Layer Definition Router (/ogc):
  - GET /ogc/wfs (GetCapabilities, DescribeFeatureType, GetFeature GeoJSON & GML)
  - GET /ogc/wms (GetCapabilities, GetMap PNG in EPSG:4326 & EPSG:3857)
  - GET /ogc/tiles/{layer}/{z}/{x}/{y}.png (256x256 XYZ slippy-map tiles)
  - GET /ogc/qgis/{lake_id}.qlr (Dynamic QGIS Layer Definition XML)
"""

from __future__ import annotations

import io
import json
from pathlib import Path
from typing import Literal
import zipfile

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import Response
from sqlalchemy.orm import Session

from app.db.session import get_db
from app.models.lake import Lake as LakeModel
from app.services.ogc_service import (
    OGC_LAYERS,
    _ows_exception_xml,
    build_qgis_qlr_xml,
    build_wfs_capabilities_xml,
    build_wfs_describe_feature_type_xsd,
    build_wfs_geojson,
    build_wfs_gml,
    build_wms_capabilities_xml,
    query_wfs_lakes,
    render_wms_getmap_png,
    render_xyz_tile_png,
)

router = APIRouter(prefix="/ogc", tags=["OGC / QGIS"])


def resolve_base_url(request: Request) -> str:
    proto = request.headers.get("x-forwarded-proto") or request.url.scheme
    host = request.headers.get("x-forwarded-host") or request.headers.get("host")
    if host:
        return f"{proto}://{host}".rstrip("/")
    return str(request.base_url).rstrip("/")


@router.get("/wfs")
def ogc_wfs(request: Request, db: Session = Depends(get_db)):
    q = {k.upper(): v for k, v in request.query_params.items()}
    service = q.get("SERVICE", "WFS").strip().upper()
    if service != "WFS":
        return Response(
            content=_ows_exception_xml("InvalidParameterValue", "SERVICE", f"Unsupported SERVICE={service}"),
            status_code=400,
            media_type="application/xml",
        )

    req_type = q.get("REQUEST", "GetCapabilities").strip().upper()
    version = q.get("VERSION", "2.0.0").strip()
    base_url = resolve_base_url(request)

    if req_type == "GETCAPABILITIES":
        xml_str = build_wfs_capabilities_xml(base_url, version=version)
        return Response(content=xml_str, media_type="application/xml")

    if req_type == "DESCRIBEFEATURETYPE":
        if ("TYPENAMES" in q and not q["TYPENAMES"].strip()) or (
            "TYPENAME" in q and not q["TYPENAME"].strip()
        ):
            return Response(
                content=_ows_exception_xml("InvalidParameterValue", "TYPENAME", "TYPENAME cannot be empty"),
                status_code=400,
                media_type="application/xml",
            )
        typename = (q.get("TYPENAMES") or q.get("TYPENAME") or "glof:glacial_lakes").strip()
        short_name = typename.split(":")[-1]
        if short_name != "glacial_lakes":
            return Response(
                content=_ows_exception_xml("InvalidParameterValue", "TYPENAME", f"Unknown feature type: {typename}"),
                status_code=400,
                media_type="application/xml",
            )
        return Response(content=build_wfs_describe_feature_type_xsd(), media_type="application/xml")

    if req_type == "GETFEATURE":
        if ("TYPENAMES" in q and not q["TYPENAMES"].strip()) or (
            "TYPENAME" in q and not q["TYPENAME"].strip()
        ):
            return Response(
                content=_ows_exception_xml("InvalidParameterValue", "TYPENAME", "TYPENAME cannot be empty"),
                status_code=400,
                media_type="application/xml",
            )
        typename = (q.get("TYPENAMES") or q.get("TYPENAME") or "glof:glacial_lakes").strip()
        short_name = typename.split(":")[-1]
        if short_name != "glacial_lakes":
            return Response(
                content=_ows_exception_xml("InvalidParameterValue", "TYPENAME", f"Unknown feature type: {typename}"),
                status_code=400,
                media_type="application/xml",
            )

        count_val = None
        if "COUNT" in q or "MAXFEATURES" in q:
            raw_count = q["COUNT"] if "COUNT" in q else q["MAXFEATURES"]
            try:
                count_val = int(raw_count.strip())
            except ValueError:
                return Response(
                    content=_ows_exception_xml("InvalidParameterValue", "COUNT", "COUNT must be a positive integer"),
                    status_code=400,
                    media_type="application/xml",
                )
            if count_val < 1:
                return Response(
                    content=_ows_exception_xml("InvalidParameterValue", "COUNT", "COUNT must be >= 1"),
                    status_code=400,
                    media_type="application/xml",
                )

        try:
            matched, total_matched = query_wfs_lakes(
                db,
                lake_id=q.get("LAKE_ID"),
                feature_id=q.get("FEATUREID"),
                cql_filter=q.get("CQL_FILTER"),
                risk_level=q.get("RISK_LEVEL"),
                basin_id=q.get("BASIN_ID"),
                bbox_str=q.get("BBOX"),
                count=count_val,
            )
        except ValueError as exc:
            err_msg = str(exc)
            locator = "BBOX"
            if "CQL_FILTER" in err_msg:
                locator = "CQL_FILTER"
            elif "LAKE_ID" in err_msg or "FEATUREID" in err_msg:
                locator = "LAKE_ID"
            return Response(
                content=_ows_exception_xml("InvalidParameterValue", locator, err_msg),
                status_code=400,
                media_type="application/xml",
            )

        out_fmt = (q.get("OUTPUTFORMAT") or "application/geo+json").strip().lower()
        if "gml" in out_fmt or "xml" in out_fmt:
            gml_xml = build_wfs_gml(matched, total_matched)
            return Response(content=gml_xml, media_type="application/gml+xml; version=3.2")

        fc = build_wfs_geojson(matched, total_matched)
        return Response(content=json.dumps(fc), media_type="application/geo+json")

    return Response(
        content=_ows_exception_xml("OperationNotSupported", "REQUEST", f"Unsupported REQUEST={req_type}"),
        status_code=400,
        media_type="application/xml",
    )


@router.get("/wms")
def ogc_wms(request: Request, db: Session = Depends(get_db)):
    q = {k.upper(): v for k, v in request.query_params.items()}
    service = q.get("SERVICE", "WMS").strip().upper()
    if service != "WMS":
        return Response(
            content=_ows_exception_xml("InvalidParameterValue", "SERVICE", f"Unsupported SERVICE={service}"),
            status_code=400,
            media_type="application/xml",
        )

    req_type = q.get("REQUEST", "GetCapabilities").strip().upper()
    version = q.get("VERSION", "1.3.0").strip()
    base_url = resolve_base_url(request)

    if req_type == "GETCAPABILITIES":
        return Response(content=build_wms_capabilities_xml(base_url), media_type="application/xml")

    if req_type == "GETMAP":
        raw_layers = q.get("LAYERS", "inundation_zones")
        layers = [lyr.strip() for lyr in raw_layers.split(",") if lyr.strip()]
        if not layers or any(lyr not in OGC_LAYERS for lyr in layers):
            return Response(
                content=_ows_exception_xml("LayerNotDefined", "LAYERS", f"Valid layers: {', '.join(OGC_LAYERS)}"),
                status_code=400,
                media_type="application/xml",
            )

        raw_bbox = q.get("BBOX", "74.0,35.0,76.0,36.8")
        try:
            bbox_vals = [float(v.strip()) for v in raw_bbox.split(",")]
            if len(bbox_vals) != 4:
                raise ValueError("BBOX must have 4 coordinates")
            width = int(q.get("WIDTH", "256"))
            height = int(q.get("HEIGHT", "256"))
            if not (1 <= width <= 2048 and 1 <= height <= 2048):
                raise ValueError("WIDTH and HEIGHT must be between 1 and 2048")
        except ValueError as exc:
            return Response(
                content=_ows_exception_xml("InvalidParameterValue", "BBOX", str(exc)),
                status_code=400,
                media_type="application/xml",
            )

        crs = (q.get("CRS") or q.get("SRS") or "EPSG:3857").strip().upper()
        if crs not in ("EPSG:4326", "EPSG:3857", "CRS:84"):
            return Response(
                content=_ows_exception_xml("InvalidCRS", "CRS", f"Unsupported CRS={crs}"),
                status_code=400,
                media_type="application/xml",
            )
        if crs == "CRS:84":
            crs = "EPSG:4326"
            version = "1.1.1"

        if "FORMAT" in q:
            raw_fmt = q["FORMAT"].strip()
            fmt_base = raw_fmt.split(";")[0].strip().lower()
            if fmt_base not in ("image/png", "png"):
                return Response(
                    content=_ows_exception_xml(
                        "InvalidFormat",
                        "FORMAT",
                        f"Unsupported FORMAT={raw_fmt}; supported format is image/png",
                    ),
                    status_code=400,
                    media_type="application/xml",
                )

        transparent = q.get("TRANSPARENT", "TRUE").strip().upper() in ("TRUE", "1", "YES")
        try:
            png_bytes = render_wms_getmap_png(
                db,
                layers=layers,
                bbox_vals=bbox_vals,
                width=width,
                height=height,
                crs=crs,
                version=version,
                transparent=transparent,
            )
        except ValueError as exc:
            return Response(
                content=_ows_exception_xml("InvalidParameterValue", "BBOX", str(exc)),
                status_code=400,
                media_type="application/xml",
            )
        return Response(
            content=png_bytes,
            media_type="image/png",
            headers={"Cache-Control": "public, max-age=300"},
        )

    return Response(
        content=_ows_exception_xml("OperationNotSupported", "REQUEST", f"Unsupported REQUEST={req_type}"),
        status_code=400,
        media_type="application/xml",
    )


@router.get("/tiles/{layer}/{z}/{x}/{y}.png")
def ogc_xyz_tile(
    layer: str,
    z: int,
    x: int,
    y: int,
    db: Session = Depends(get_db),
):
    if layer not in OGC_LAYERS:
        raise HTTPException(status_code=404, detail=f"Unknown tile layer '{layer}'")
    if z < 0 or z > 20:
        raise HTTPException(status_code=400, detail="Zoom level z must be between 0 and 20")
    max_idx = 1 << z
    if x < 0 or x >= max_idx or y < 0 or y >= max_idx:
        raise HTTPException(status_code=400, detail="Tile coordinates out of range for zoom level")

    png_bytes = render_xyz_tile_png(db, layer=layer, z=z, x=x, y=y)
    return Response(
        content=png_bytes,
        media_type="image/png",
        headers={"Cache-Control": "public, max-age=300"},
    )


def _resolve_plugin_dir() -> Path:
    here = Path(__file__).resolve()
    candidates = [
        here.parents[4] / "qgis_plugin" / "glof_portal_sync",
        here.parents[3] / "qgis_plugin" / "glof_portal_sync",
        Path.cwd() / "qgis_plugin" / "glof_portal_sync",
        Path.cwd().parent / "qgis_plugin" / "glof_portal_sync",
    ]
    for candidate in candidates:
        if (candidate / "main_plugin.py").is_file():
            return candidate
    raise HTTPException(status_code=404, detail="PyQGIS plugin package not found")


@router.get("/qgis/main_plugin.py")
def download_pyqgis_main_plugin():
    plugin_file = _resolve_plugin_dir() / "main_plugin.py"
    return Response(
        content=plugin_file.read_text(encoding="utf-8"),
        media_type="text/x-python; charset=utf-8",
        headers={
            "Content-Disposition": 'attachment; filename="main_plugin.py"',
            "Cache-Control": "no-cache",
        },
    )


@router.get("/qgis/plugin")
def download_pyqgis_plugin_zip():
    plugin_dir = _resolve_plugin_dir()
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, mode="w", compression=zipfile.ZIP_DEFLATED) as zf:
        for file_path in sorted(plugin_dir.rglob("*")):
            if not file_path.is_file():
                continue
            if "__pycache__" in file_path.parts or file_path.suffix == ".pyc":
                continue
            arcname = f"glof_portal_sync/{file_path.relative_to(plugin_dir).as_posix()}"
            zf.write(file_path, arcname=arcname)
    return Response(
        content=buf.getvalue(),
        media_type="application/zip",
        headers={
            "Content-Disposition": 'attachment; filename="glof_portal_sync.zip"',
            "Cache-Control": "no-cache",
        },
    )


@router.get("/qgis/{lake_id}.qlr")
def get_qgis_qlr(
    request: Request,
    lake_id: int,
    scope: Literal["lake", "all"] = Query("lake"),
    db: Session = Depends(get_db),
):
    lake = db.query(LakeModel).filter(LakeModel.id == lake_id).first()
    if lake is None:
        raise HTTPException(status_code=404, detail="Lake not found")

    qlr_xml = build_qgis_qlr_xml(lake, resolve_base_url(request), scope=scope)
    return Response(
        content=qlr_xml,
        media_type="application/xml",
        headers={"Content-Disposition": f'attachment; filename="glof_lake_{lake.id}.qlr"'},
    )
