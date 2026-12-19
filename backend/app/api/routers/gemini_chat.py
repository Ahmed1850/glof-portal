"""
GLOF-EYE Gemini AI Copilot Router (`POST /api/gemini-chat`)
Uses the official `google-genai` SDK with `gemini-4-hydrogen` and Function Calling
to answer scientific questions and actively navigate/control the GLOF-EYE dashboard.
"""
from __future__ import annotations

import asyncio
import json
import os
from pathlib import Path
from typing import Any, Dict, List, Optional

from dotenv import load_dotenv
from fastapi import APIRouter, Request
from pydantic import BaseModel, Field

# Load root .env if present (gitignored; Render uses Dashboard Environment vars)
load_dotenv(Path(__file__).resolve().parents[4] / ".env")
load_dotenv()

router = APIRouter(prefix="/api", tags=["Gemini Copilot"])

VALID_TABS: Dict[str, str] = {
    "command": "Sentinel Command",
    "terrain3d": "3D Terrain Twin",
    "satellite-lab": "Satellite Lab",
    "registry": "Lake Registry",
    "breach": "Breach Simulator",
    "triggers": "Trigger Watch",
    "basins": "Basin Cascade",
    "kash-glof": "KASH-GLOF Lab",
    "ogc-hub": "QGIS & OGC Hub",
    "guide": "Guide & Science",
}

TAB_SCIENCE_NOTES: Dict[str, str] = {
    "command": "Combines WGS84 spheroidal geodesic flood-corridor routing with a 0-100 composite Early Warning Index across 46 glacial lakes in Gilgit-Baltistan.",
    "terrain3d": "Streams AWS Terrarium RGB-encoded DEM tiles decoded on the GPU into 3D terrain meshes, paired with a separate hillshade DEM source, Esri topographic contours, and 3D extruded lake volumes.",
    "satellite-lab": "Uses Sentinel-2 optical NDWI = (Green - NIR)/(Green + NIR) and cloud-penetrating Sentinel-1 C-band SAR backscatter via Google Earth Engine to track lake expansion.",
    "registry": "Standardizes 46 glacial lakes with WKT POINT(lon lat) geometries, 2.5 km spatial deduplication, hazard classification, and ReportLab PDF SITREP generation.",
    "breach": "Implements an empirical dam-breach peak discharge ensemble (Froehlich 2008, Costa 1985, Walder & O'Connor 1997) with 1D kinematic flood-wave routing.",
    "triggers": "Fuses 3 physical triggers in real time: Open-Meteo 14-day thermal melt (Positive Degree Days & freezing level), GloFAS river discharge anomalies, and USGS ComCat M>=3.5 earthquakes.",
    "basins": "Models cascading domino risk across 9 Karakoram/Himalayan river basins with vectorized Monte Carlo uncertainty (P10/P50/P90) and IPCC SSP1-2.6/2-4.5/5-8.5 scenarios.",
    "kash-glof": "Normalizes 6 independent hazard dimensions onto a comparative radar chart and intersects flood corridors with 100m WorldPop demographic grids.",
    "ogc-hub": "Exposes OGC WFS 2.0, WMS, RFC 7946 GeoJSON (EPSG:4326), and pre-styled QGIS Layer Definition (.qlr) files for desktop GIS interoperability.",
    "guide": "Documents every remote sensing index, hydrological formula, empirical constant, and data fallback directly inside the portal for reproducible science.",
}

VALID_LAYERS = {
    "3d_dem",
    "hillshade",
    "contours",
    "lakes_3d",
    "flood_corridor",
    "district_choropleth",
    "ndwi",
    "sar",
    "srtm_slope",
}

SYSTEM_PROMPT = """You are the GLOF-EYE Copilot — an expert, friendly, concise BS Space Science & GIS assistant embedded inside the GLOF-EYE (Glacial Lake Outburst Flood Monitoring) Portal for Gilgit-Baltistan / Northern Pakistan.

Rules:
1. Keep answers crisp, structured, and easy to understand for bachelor-level students and GIS analysts (use short Markdown bullets when helpful).
2. Ground every answer in the live dashboard context provided in the prompt (active tab, selected lake, KPIs, visible layers, scrubber state). NEVER invent live sensor readings or numbers that are not in the provided context.
3. When the user asks to open a tab, toggle an elevation/map layer, move the flood wave scrubber, highlight a widget, or inspect the current view, invoke the matching function tool immediately.
4. Valid tab_id values: command, terrain3d, satellite-lab, registry, breach, triggers, basins, kash-glof, ogc-hub, guide.
5. Valid layer_name values: 3d_dem, hillshade, contours, lakes_3d, flood_corridor, district_choropleth, ndwi, sar, srtm_slope.
"""

GEMINI_TOOLS = [
    {
        "type": "function",
        "name": "navigate_to_tab",
        "description": "Switches the active GLOF-EYE dashboard tab.",
        "parameters": {
            "type": "object",
            "properties": {
                "tab_id": {
                    "type": "string",
                    "enum": list(VALID_TABS.keys()),
                    "description": "Target tab identifier (e.g., 'terrain3d', 'guide', 'command', 'breach').",
                }
            },
            "required": ["tab_id"],
        },
    },
    {
        "type": "function",
        "name": "toggle_map_layer",
        "description": "Turns a map or 3D Terrain Twin elevation/hazard layer on or off.",
        "parameters": {
            "type": "object",
            "properties": {
                "layer_name": {
                    "type": "string",
                    "enum": sorted(VALID_LAYERS),
                    "description": "Layer identifier such as '3d_dem', 'hillshade', 'contours', 'lakes_3d', 'flood_corridor'.",
                },
                "enabled": {
                    "type": "boolean",
                    "description": "True to turn the layer on, False to turn it off.",
                },
            },
            "required": ["layer_name", "enabled"],
        },
    },
    {
        "type": "function",
        "name": "set_flood_scrubber",
        "description": "Moves the flood wave scrubber to a specific time step or percentage (0-100).",
        "parameters": {
            "type": "object",
            "properties": {
                "time_or_index": {
                    "type": "string",
                    "description": "Percentage (e.g. '50%') or time-step index (e.g. '12').",
                }
            },
            "required": ["time_or_index"],
        },
    },
    {
        "type": "function",
        "name": "highlight_component",
        "description": "Scrolls to and briefly highlights a specific dashboard widget or card with an Electric Glacial Blue pulse ring.",
        "parameters": {
            "type": "object",
            "properties": {
                "component_id": {
                    "type": "string",
                    "description": "Widget identifier such as 'satellite-pass', 'kpi-grid', 'flood-scrubber', 'terrain-3d-view', 'elevation-layers'.",
                }
            },
            "required": ["component_id"],
        },
    },
    {
        "type": "function",
        "name": "explain_current_view",
        "description": "Returns structured context about the currently active tab, visible metrics, and the science behind it.",
        "parameters": {"type": "object", "properties": {}},
    },
]


class ChatTurn(BaseModel):
    role: str = Field(..., pattern="^(user|assistant|model)$")
    text: str = Field(..., min_length=1, max_length=2000)


class DashboardContext(BaseModel):
    active_tab: str = "command"
    active_tab_label: Optional[str] = None
    selected_lake: Optional[Dict[str, Any]] = None
    kpis: Optional[Dict[str, Any]] = None
    scrubber_index: Optional[Any] = None
    visible_layers: Optional[List[str]] = None


class GeminiChatRequest(BaseModel):
    message: str = Field(..., min_length=1, max_length=2000)
    history: List[ChatTurn] = Field(default_factory=list, max_length=16)
    context: DashboardContext = Field(default_factory=DashboardContext)


class ToolAction(BaseModel):
    name: str
    args: Dict[str, Any] = Field(default_factory=dict)
    label: str = ""


class GeminiChatResponse(BaseModel):
    reply: str
    actions: List[ToolAction] = Field(default_factory=list)
    model: str
    mode: str = "live"  # "live" | "fallback" | "error_recovered"
    context_tab: str


def _validate_tool_call(name: str, raw_args: Any) -> Optional[ToolAction]:
    args = raw_args if isinstance(raw_args, dict) else {}
    if name == "navigate_to_tab":
        tab_id = str(args.get("tab_id", "")).strip().lower()
        if tab_id in VALID_TABS:
            return ToolAction(
                name="navigate_to_tab",
                args={"tab_id": tab_id},
                label=f"Switched to {VALID_TABS[tab_id]}",
            )
    elif name == "toggle_map_layer":
        layer = str(args.get("layer_name", "")).strip().lower()
        if layer in VALID_LAYERS:
            enabled = bool(args.get("enabled", True))
            state_str = "Enabled" if enabled else "Disabled"
            return ToolAction(
                name="toggle_map_layer",
                args={"layer_name": layer, "enabled": enabled},
                label=f"{state_str} {layer.replace('_', ' ').title()}",
            )
    elif name == "set_flood_scrubber":
        val = str(args.get("time_or_index", "50%")).strip()[:32]
        return ToolAction(
            name="set_flood_scrubber",
            args={"time_or_index": val},
            label=f"Flood scrubber → {val}",
        )
    elif name == "highlight_component":
        comp = str(args.get("component_id", "")).strip()[:64]
        if comp:
            return ToolAction(
                name="highlight_component",
                args={"component_id": comp},
                label=f"Highlighted {comp.replace('-', ' ').title()}",
            )
    elif name == "explain_current_view":
        return ToolAction(
            name="explain_current_view",
            args={},
            label="Inspected current view",
        )
    return None


def _offline_fallback(req: GeminiChatRequest) -> GeminiChatResponse:
    """Deterministic, zero-crash fallback when GEMINI_API_KEY is unset or upstream times out."""
    msg = req.message.lower()
    tab = req.context.active_tab if req.context.active_tab in VALID_TABS else "command"
    tab_label = VALID_TABS.get(tab, "Sentinel Command")
    actions: List[ToolAction] = []

    # Detect navigation intents
    if "3d" in msg or "terrain" in msg:
        actions.append(ToolAction(name="navigate_to_tab", args={"tab_id": "terrain3d"}, label="Switched to 3D Terrain Twin"))
        if "elevation" in msg or "layer" in msg or "contour" in msg or "hillshade" in msg:
            actions.append(ToolAction(name="toggle_map_layer", args={"layer_name": "3d_dem", "enabled": True}, label="Enabled 3D Dem"))
            actions.append(ToolAction(name="toggle_map_layer", args={"layer_name": "hillshade", "enabled": True}, label="Enabled Hillshade"))
            actions.append(ToolAction(name="toggle_map_layer", args={"layer_name": "contours", "enabled": True}, label="Enabled Contours"))
        reply = (
            "Opening **3D Terrain Twin** and ensuring the elevation layers (3D DEM Mesh, Relief Hillshade, and Topo Contours) are active.\n\n"
            f"**Science:** {TAB_SCIENCE_NOTES['terrain3d']}"
        )
    elif "guide" in msg or "manual" in msg:
        actions.append(ToolAction(name="navigate_to_tab", args={"tab_id": "guide"}, label="Switched to Guide & Science"))
        reply = f"Taking you to **Guide & Science**.\n\n**Science:** {TAB_SCIENCE_NOTES['guide']}"
    elif "satellite" in msg or "ndwi" in msg or "gee" in msg:
        actions.append(ToolAction(name="navigate_to_tab", args={"tab_id": "satellite-lab"}, label="Switched to Satellite Lab"))
        reply = f"Opening **Satellite Lab**.\n\n**Science:** {TAB_SCIENCE_NOTES['satellite-lab']}"
    elif "breach" in msg or "scrubber" in msg or "flood wave" in msg:
        actions.append(ToolAction(name="navigate_to_tab", args={"tab_id": "breach"}, label="Switched to Breach Simulator"))
        if "scrubber" in msg:
            actions.append(ToolAction(name="set_flood_scrubber", args={"time_or_index": "50%"}, label="Flood scrubber → 50%"))
        reply = f"Opening **Breach Simulator** to inspect the flood-wave hydrograph.\n\n**Science:** {TAB_SCIENCE_NOTES['breach']}"
    elif "trigger" in msg or "earthquake" in msg or "weather" in msg:
        actions.append(ToolAction(name="navigate_to_tab", args={"tab_id": "triggers"}, label="Switched to Trigger Watch"))
        reply = f"Opening **Trigger Watch**.\n\n**Science:** {TAB_SCIENCE_NOTES['triggers']}"
    elif "what is a glof" in msg or "glof" in msg and "what" in msg:
        reply = (
            "A **Glacial Lake Outburst Flood (GLOF)** happens when water dammed by a glacier or loose rock ridge (moraine) "
            "suddenly breaches, sending a fast-moving surge of water and debris down mountain valleys.\n\n"
            "In Gilgit-Baltistan, GLOF-EYE tracks **46 glacial lakes** using Sentinel-2/SAR satellites, 3D DEM terrain, and real-time thermal/seismic triggers."
        )
    else:
        lake_name = (req.context.selected_lake or {}).get("name")
        lake_note = f" Currently focused on **{lake_name}**." if lake_name else ""
        reply = (
            f"You are viewing **{tab_label}**.{lake_note}\n\n"
            f"**Science behind this tab:** {TAB_SCIENCE_NOTES.get(tab, TAB_SCIENCE_NOTES['command'])}\n\n"
            "*(Tip: Set `GEMINI_API_KEY` on the server to enable full live Gemini 4 Hydrogen reasoning.)*"
        )

    return GeminiChatResponse(
        reply=reply,
        actions=actions,
        model="offline-copilot-fallback",
        mode="fallback",
        context_tab=tab,
    )


def _call_gemini_sync(api_key: str, model_name: str, prompt_text: str) -> Dict[str, Any]:
    """Synchronous google-genai SDK call executed inside a threadpool with strict timeout."""
    from google import genai  # Official Google Gen AI SDK

    client = genai.Client(api_key=api_key)
    models_to_try = [model_name]
    if model_name != "gemini-3.5-flash-lite":
        models_to_try.append("gemini-3.5-flash-lite")

    interaction = None
    last_err = None
    for m in models_to_try:
        try:
            interaction = client.interactions.create(
                model=m,
                input=prompt_text,
                system_instruction=SYSTEM_PROMPT,
                tools=GEMINI_TOOLS,
                store=False,
            )
            break
        except Exception as e:
            last_err = e
            continue
    if interaction is None:
        raise last_err or RuntimeError("All Gemini models unavailable")

    reply_text = getattr(interaction, "output_text", None) or ""
    raw_calls: List[Dict[str, Any]] = []

    # Extract function calls from interaction outputs/steps safely
    outputs = getattr(interaction, "outputs", None) or []
    for item in outputs:
        item_type = getattr(item, "type", None) or (item.get("type") if isinstance(item, dict) else None)
        if item_type == "function_call":
            fn_name = getattr(item, "name", None) or (item.get("name") if isinstance(item, dict) else None)
            fn_args = getattr(item, "arguments", None) or (item.get("arguments") if isinstance(item, dict) else {})
            if isinstance(fn_args, str):
                try:
                    fn_args = json.loads(fn_args)
                except Exception:
                    fn_args = {}
            if fn_name:
                raw_calls.append({"name": fn_name, "args": fn_args})

    return {"reply_text": reply_text.strip(), "tool_calls": raw_calls}


@router.post("/gemini-chat", response_model=GeminiChatResponse)
async def gemini_chat(request: Request, payload: GeminiChatRequest):
    api_key = os.getenv("GEMINI_API_KEY", "").strip()
    model_name = os.getenv("GEMINI_MODEL", "gemini-4-hydrogen").strip() or "gemini-4-hydrogen"
    tab = payload.context.active_tab if payload.context.active_tab in VALID_TABS else "command"

    if not api_key:
        return _offline_fallback(payload)

    # Build lightweight grounded prompt with dashboard snapshot
    ctx_snapshot = {
        "active_tab": tab,
        "active_tab_label": VALID_TABS.get(tab, tab),
        "science_summary": TAB_SCIENCE_NOTES.get(tab, ""),
        "selected_lake": payload.context.selected_lake,
        "kpis": payload.context.kpis,
        "scrubber_index": payload.context.scrubber_index,
        "visible_layers": payload.context.visible_layers,
    }
    history_lines = []
    for turn in payload.history[-8:]:
        role_lbl = "User" if turn.role == "user" else "Copilot"
        history_lines.append(f"{role_lbl}: {turn.text}")
    history_block = "\n".join(history_lines)

    prompt_text = (
        f"LIVE DASHBOARD CONTEXT (JSON):\n{json.dumps(ctx_snapshot, default=str)}\n\n"
        + (f"RECENT CONVERSATION:\n{history_block}\n\n" if history_block else "")
        + f"USER MESSAGE:\n{payload.message}"
    )

    try:
        result = await asyncio.wait_for(
            asyncio.to_thread(_call_gemini_sync, api_key, model_name, prompt_text),
            timeout=25.0,
        )
        validated_actions: List[ToolAction] = []
        for call in result.get("tool_calls", []):
            act = _validate_tool_call(call.get("name", ""), call.get("args", {}))
            if act:
                validated_actions.append(act)

        reply = result.get("reply_text") or ""
        if not reply and validated_actions:
            action_labels = ", ".join(a.label for a in validated_actions if a.label)
            reply = f"Done! {action_labels}."
        elif not reply:
            reply = f"I'm viewing **{VALID_TABS.get(tab, tab)}** with you. How can I help explore the data?"

        return GeminiChatResponse(
            reply=reply,
            actions=validated_actions,
            model=model_name,
            mode="live",
            context_tab=tab,
        )
    except asyncio.TimeoutError:
        fb = _offline_fallback(payload)
        fb.mode = "error_recovered"
        fb.reply = "Gemini took too long to respond, so I handled this locally:\n\n" + fb.reply
        return fb
    except Exception:
        fb = _offline_fallback(payload)
        fb.mode = "error_recovered"
        return fb
