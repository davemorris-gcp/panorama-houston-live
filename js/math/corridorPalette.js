/**
 * Shared Zero-DOM Corridor, Street Gutter & Provenance Tier Color Palette.
 *
 * Extracted into `app/js/math/` so sibling view controllers (`lithograph/ribbonCanvas.js` and
 * `skyline/skylineController.js`) and UI jump-chip builders share a single canonical color table
 * without lateral view-to-view imports.
 */

export const CORRIDOR_PALETTE = Object.freeze({
  streetcar: "#f59e0b",
  surviving: "#eab308",
  survivingGutter: "#f59e0b",
  renamed: "#f43f5e",
  vanished: "#e11d48",
  waterway: "#0284c7",
  waterway_historic: "#06b6d4",
  waterway_cutoff: "#6366f1",
  rail: "#8b5cf6",
  hovered: "#dc2626",
});

export const TIER_STROKE_PALETTE = Object.freeze({
  1: "#f59e0b",
  2: "#10b981",
  3: "#fde047",
});

export const HOVER_TIER_PALETTE = Object.freeze({
  1: "#d97706",
  2: "#059669",
  3: "#0284c7",
});

export const SELECTED_CONTOUR_STROKE = "#b45309";
export const HOVER_BLOCK_HALO_STROKE = "rgba(255, 251, 235, 0.82)";
export const HOVER_BLOCK_STROKE = "rgba(217, 119, 6, 0.92)";

export function getCorridorColor(corridor, isHovered = false) {
  if (isHovered) return CORRIDOR_PALETTE.hovered;
  if (!corridor) return CORRIDOR_PALETTE.surviving;
  return CORRIDOR_PALETTE[corridor.category] || CORRIDOR_PALETTE.surviving;
}
