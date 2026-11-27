#!/usr/bin/env python3
# Copyright 2026 Google LLC
#
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#     https://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.
"""Render a chart (PNG) + interactive tooltip metadata (.meta.json) from a CSV result table.

Usage:
    python3 make_chart.py --workspace ./workspace \
        --data data/analysis/revenue_by_category.csv \
        --type bar --x category --y revenue \
        --title "Revenue by Category" \
        --output charts/revenue_by_category.png

Requires:
    pip install pandas matplotlib
"""

import argparse
import json
import math
import os
import sys

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
import numpy as np  # noqa: E402
import pandas as pd  # noqa: E402

PALETTE = [
    "#4F46E5", "#06B6D4", "#10B981", "#F59E0B", "#EF4444",
    "#8B5CF6", "#EC4899", "#14B8A6", "#F97316", "#3B82F6",
]

MAX_INTERACTIVE_POINTS = 500


def style_axes(ax, title, xlabel, ylabel):
    if title:
        ax.set_title(title, fontsize=14, fontweight="bold", pad=12)
    if xlabel:
        ax.set_xlabel(xlabel, fontsize=11)
    if ylabel:
        ax.set_ylabel(ylabel, fontsize=11)
    ax.spines["top"].set_visible(False)
    ax.spines["right"].set_visible(False)
    ax.grid(axis="y", alpha=0.3, linestyle="--")


def format_value(val):
    """Format scalar values cleanly for hover tooltips."""
    if val is None or (isinstance(val, float) and (math.isnan(val) or math.isinf(val))):
        return "N/A"
    try:
        if pd.isna(val):
            return "N/A"
    except Exception:
        pass
    if isinstance(val, (bool, np.bool_)):
        return str(bool(val))
    if isinstance(val, (int, np.integer)):
        return f"{int(val):,}"
    if isinstance(val, (float, np.floating)):
        fval = float(val)
        if abs(fval) >= 1000:
            return f"{fval:,.2f}".rstrip("0").rstrip(".")
        if abs(fval) >= 1 or fval == 0:
            return f"{fval:,.4f}".rstrip("0").rstrip(".")
        return f"{fval:.4g}"
    return str(val)


def to_raw_number(val):
    """Convert scalar to JSON-safe float or None."""
    if val is None:
        return None
    try:
        if pd.isna(val):
            return None
        fval = float(val)
        if math.isnan(fval) or math.isinf(fval):
            return None
        return round(fval, 6)
    except Exception:
        return None


def extract_extra_fields(row, exclude_cols, max_fields=4):
    """Extract up to max_fields additional columns from a DataFrame row for rich tooltips."""
    extra = {}
    excluded = {str(c) for c in exclude_cols if c}
    for col in row.index:
        col_str = str(col)
        if col_str in excluded:
            continue
        val = row[col]
        try:
            if pd.isna(val):
                continue
        except Exception:
            pass
        extra[col_str] = format_value(val)
        if len(extra) >= max_fields:
            break
    return extra if extra else None


def build_display_to_norm(fig, tight_bbox, dpi):
    """Return a function mapping matplotlib display pixel coords (px, py) to normalized PNG [0..1] coords."""
    w_px, h_px = fig.canvas.get_width_height()

    def display_to_norm(px, py):
        if tight_bbox is None or tight_bbox.width <= 0 or tight_bbox.height <= 0:
            nx = float(px) / float(w_px) if w_px else 0.0
            ny = 1.0 - (float(py) / float(h_px) if h_px else 0.0)
            return round(nx, 5), round(ny, 5)
        inch_x = float(px) / dpi
        inch_y = float(py) / dpi
        nx = (inch_x - tight_bbox.x0) / tight_bbox.width
        ny = 1.0 - (inch_y - tight_bbox.y0) / tight_bbox.height
        return round(float(nx), 5), round(float(ny), 5)

    return display_to_norm


def compute_plot_area(ax, display_to_norm):
    """Compute normalized [0..1] bounding box of the axes plot area."""
    ax_x0, ax_y0 = ax.transAxes.transform((0.0, 0.0))
    ax_x1, ax_y1 = ax.transAxes.transform((1.0, 1.0))
    nx0, ny1 = display_to_norm(ax_x0, ax_y0)
    nx1, ny0 = display_to_norm(ax_x1, ax_y1)
    bx = min(nx0, nx1)
    by = min(ny0, ny1)
    bw = abs(nx1 - nx0)
    bh = abs(ny1 - ny0)
    return {
        "x": round(bx, 5),
        "y": round(by, 5),
        "width": round(bw, 5),
        "height": round(bh, 5),
    }


def main():
    parser = argparse.ArgumentParser(description="Render a chart from a CSV")
    parser.add_argument("--workspace", required=True)
    parser.add_argument("--data", required=True, help="CSV path relative to workspace")
    parser.add_argument(
        "--type",
        required=True,
        choices=["bar", "barh", "line", "scatter", "pie", "heatmap"],
    )
    parser.add_argument("--x", default=None, help="X-axis column")
    parser.add_argument("--y", default=None, help="Y-axis column(s), comma-separated")
    parser.add_argument("--title", default="")
    parser.add_argument("--xlabel", default=None)
    parser.add_argument("--ylabel", default=None)
    parser.add_argument("--top", type=int, default=None, help="Keep top N rows by --y")
    parser.add_argument("--output", required=True, help="Output PNG relative to workspace")
    args = parser.parse_args()

    data_path = os.path.join(args.workspace, args.data)
    if not os.path.exists(data_path):
        print(f"ERROR: Data file not found at {data_path}")
        sys.exit(1)

    df = pd.read_csv(data_path)
    y_cols = [c.strip() for c in args.y.split(",")] if args.y else []

    if args.top and y_cols:
        df = df.sort_values(y_cols[0], ascending=False).head(args.top)

    out_path = os.path.join(args.workspace, args.output)
    os.makedirs(os.path.dirname(out_path), exist_ok=True)

    plt.rcParams.update({"figure.autolayout": False, "font.size": 11})
    fig, ax = plt.subplots(figsize=(9, 5.2), dpi=130)

    artists = {}
    meta_xlabel = args.xlabel or args.x or ""
    meta_ylabel = args.ylabel or (y_cols[0] if len(y_cols) == 1 else "value")

    try:
        if args.type == "bar":
            bars = ax.bar(df[args.x].astype(str), df[y_cols[0]], color=PALETTE[0])
            plt.xticks(rotation=45, ha="right")
            style_axes(ax, args.title, args.xlabel or args.x, args.ylabel or y_cols[0])
            artists["bars"] = bars
            meta_xlabel = args.xlabel or args.x
            meta_ylabel = args.ylabel or y_cols[0]

        elif args.type == "barh":
            df = df.iloc[::-1].reset_index(drop=True)  # largest on top
            bars = ax.barh(df[args.x].astype(str), df[y_cols[0]], color=PALETTE[1])
            style_axes(ax, args.title, args.xlabel or y_cols[0], args.ylabel or args.x)
            ax.grid(axis="x", alpha=0.3, linestyle="--")
            artists["bars"] = bars
            meta_xlabel = args.ylabel or args.x
            meta_ylabel = args.xlabel or y_cols[0]

        elif args.type == "line":
            line_objs = []
            for i, col in enumerate(y_cols):
                (line_obj,) = ax.plot(
                    df[args.x], df[col], marker="o", markersize=4,
                    linewidth=2, color=PALETTE[i % len(PALETTE)], label=col,
                )
                line_objs.append((col, PALETTE[i % len(PALETTE)], line_obj))
            plt.xticks(rotation=45, ha="right")
            style_axes(
                ax,
                args.title,
                args.xlabel or args.x,
                args.ylabel or (y_cols[0] if len(y_cols) == 1 else "value"),
            )
            if len(y_cols) > 1:
                ax.legend(frameon=False)
            artists["lines"] = line_objs
            meta_xlabel = args.xlabel or args.x
            meta_ylabel = args.ylabel or (y_cols[0] if len(y_cols) == 1 else "value")

        elif args.type == "scatter":
            sc = ax.scatter(df[args.x], df[y_cols[0]], color=PALETTE[5], alpha=0.6, edgecolors="white")
            style_axes(ax, args.title, args.xlabel or args.x, args.ylabel or y_cols[0])
            artists["scatter"] = sc
            meta_xlabel = args.xlabel or args.x
            meta_ylabel = args.ylabel or y_cols[0]

        elif args.type == "pie":
            label_col = args.x if args.x else df.columns[0]
            value_col = y_cols[0] if y_cols else df.columns[1]
            labels = df[label_col].astype(str)
            values = df[value_col]
            pie_result = ax.pie(
                values, labels=labels, autopct="%1.1f%%", startangle=90,
                colors=PALETTE, wedgeprops={"edgecolor": "white"},
            )
            wedges = pie_result[0]
            ax.axis("equal")
            if args.title:
                ax.set_title(args.title, fontsize=14, fontweight="bold", pad=12)
            artists["wedges"] = wedges
            artists["pie_labels"] = list(labels)
            artists["pie_values"] = list(values)
            meta_xlabel = str(label_col)
            meta_ylabel = str(value_col)

        elif args.type == "heatmap":
            matrix = df.set_index(df.columns[0])
            matrix = matrix.apply(pd.to_numeric, errors="coerce")
            im = ax.imshow(matrix.values, cmap="viridis", aspect="auto")
            ax.set_xticks(range(len(matrix.columns)))
            ax.set_xticklabels(matrix.columns, rotation=45, ha="right")
            ax.set_yticks(range(len(matrix.index)))
            ax.set_yticklabels(matrix.index)
            fig.colorbar(im, ax=ax, fraction=0.046, pad=0.04)
            if args.title:
                ax.set_title(args.title, fontsize=14, fontweight="bold", pad=12)
            artists["matrix"] = matrix
            meta_xlabel = "Column"
            meta_ylabel = str(df.columns[0])

        # Finalize layout BEFORE computing tight_bbox and transforms so PNG and metadata align 1:1.
        try:
            fig.tight_layout()
        except Exception:
            pass
        fig.canvas.draw()
        renderer = fig.canvas.get_renderer()
        dpi = float(fig.dpi)
        tight_bbox = fig.get_tightbbox(renderer)
        if tight_bbox is not None:
            tight_bbox = tight_bbox.padded(0.1)

        if tight_bbox is not None and tight_bbox.width > 0 and tight_bbox.height > 0:
            fig.savefig(out_path, bbox_inches=tight_bbox, pad_inches=0, dpi=dpi, facecolor="white")
        else:
            fig.savefig(out_path, bbox_inches="tight", dpi=dpi, facecolor="white")

        # Extract interactive hover/tooltip coordinate metadata alongside the PNG.
        try:
            display_to_norm = build_display_to_norm(fig, tight_bbox, dpi)
            plot_area = compute_plot_area(ax, display_to_norm)
            points = []

            if args.type == "bar":
                bars = artists.get("bars", [])
                vals = pd.to_numeric(df[y_cols[0]], errors="coerce")
                total_pos = float(vals.sum()) if (vals.notna().any() and (vals.dropna() >= 0).all() and float(vals.sum()) > 0) else None
                for bar, (_, row) in zip(bars, df.iterrows()):
                    bb = bar.get_window_extent(renderer)
                    nx0, ny0 = display_to_norm(bb.x0, bb.y1)
                    nx1, ny1 = display_to_norm(bb.x1, bb.y0)
                    bx, by = min(nx0, nx1), min(ny0, ny1)
                    bw, bh = abs(nx1 - nx0), abs(ny1 - ny0)
                    raw_val = to_raw_number(row[y_cols[0]])
                    anchor_x = round(bx + bw / 2.0, 5)
                    anchor_y = round(by if (raw_val is None or raw_val >= 0) else by + bh, 5)
                    pt = {
                        "kind": "rect",
                        "x": anchor_x,
                        "y": anchor_y,
                        "bx": round(bx, 5),
                        "by": round(by, 5),
                        "bw": round(bw, 5),
                        "bh": round(bh, 5),
                        "label": str(row[args.x]),
                        "value": format_value(row[y_cols[0]]),
                        "rawValue": raw_val,
                        "xLabel": meta_xlabel,
                        "yLabel": meta_ylabel,
                        "color": PALETTE[0],
                    }
                    if total_pos and raw_val is not None and raw_val >= 0:
                        pt["percent"] = round((raw_val / total_pos) * 100.0, 1)
                    extra = extract_extra_fields(row, [args.x, y_cols[0]])
                    if extra:
                        pt["extra"] = extra
                    points.append(pt)

            elif args.type == "barh":
                bars = artists.get("bars", [])
                vals = pd.to_numeric(df[y_cols[0]], errors="coerce")
                total_pos = float(vals.sum()) if (vals.notna().any() and (vals.dropna() >= 0).all() and float(vals.sum()) > 0) else None
                for bar, (_, row) in zip(bars, df.iterrows()):
                    bb = bar.get_window_extent(renderer)
                    nx0, ny0 = display_to_norm(bb.x0, bb.y1)
                    nx1, ny1 = display_to_norm(bb.x1, bb.y0)
                    bx, by = min(nx0, nx1), min(ny0, ny1)
                    bw, bh = abs(nx1 - nx0), abs(ny1 - ny0)
                    raw_val = to_raw_number(row[y_cols[0]])
                    anchor_x = round(bx + bw if (raw_val is None or raw_val >= 0) else bx, 5)
                    anchor_y = round(by + bh / 2.0, 5)
                    pt = {
                        "kind": "rect",
                        "x": anchor_x,
                        "y": anchor_y,
                        "bx": round(bx, 5),
                        "by": round(by, 5),
                        "bw": round(bw, 5),
                        "bh": round(bh, 5),
                        "label": str(row[args.x]),
                        "value": format_value(row[y_cols[0]]),
                        "rawValue": raw_val,
                        "xLabel": meta_xlabel,
                        "yLabel": meta_ylabel,
                        "color": PALETTE[1],
                    }
                    if total_pos and raw_val is not None and raw_val >= 0:
                        pt["percent"] = round((raw_val / total_pos) * 100.0, 1)
                    extra = extract_extra_fields(row, [args.x, y_cols[0]])
                    if extra:
                        pt["extra"] = extra
                    points.append(pt)

            elif args.type == "line":
                line_objs = artists.get("lines", [])
                row_count = len(df)
                step = max(1, math.ceil((row_count * max(1, len(line_objs))) / MAX_INTERACTIVE_POINTS))
                indices = list(range(0, row_count, step))
                if row_count > 0 and indices[-1] != row_count - 1:
                    indices.append(row_count - 1)
                x_labels = df[args.x].astype(str).tolist()
                for col, color, line_obj in line_objs:
                    xydata = line_obj.get_xydata()
                    transform = line_obj.get_transform()
                    col_vals = df[col].tolist()
                    for idx in indices:
                        if idx >= len(xydata):
                            continue
                        dx, dy = xydata[idx]
                        if np.isnan(dx) or np.isnan(dy):
                            continue
                        px, py = transform.transform((dx, dy))
                        nx, ny = display_to_norm(px, py)
                        raw_val = to_raw_number(col_vals[idx])
                        points.append({
                            "kind": "point",
                            "x": nx,
                            "y": ny,
                            "label": x_labels[idx],
                            "value": format_value(col_vals[idx]),
                            "rawValue": raw_val,
                            "series": col,
                            "xLabel": meta_xlabel,
                            "yLabel": col if len(y_cols) > 1 else meta_ylabel,
                            "color": color,
                        })

            elif args.type == "scatter":
                sc = artists.get("scatter")
                if sc is not None:
                    offsets = sc.get_offsets()
                    transform = sc.get_offset_transform()
                    n_pts = len(offsets)
                    step = max(1, math.ceil(n_pts / MAX_INTERACTIVE_POINTS))
                    label_candidates = [
                        c for c in df.columns
                        if c not in (args.x, y_cols[0]) and df[c].dtype == object
                    ]
                    name_col = label_candidates[0] if label_candidates else None
                    for idx in range(0, n_pts, step):
                        ox, oy = offsets[idx]
                        if np.isnan(ox) or np.isnan(oy):
                            continue
                        px, py = transform.transform((ox, oy))
                        nx, ny = display_to_norm(px, py)
                        row = df.iloc[idx]
                        x_fmt = format_value(row[args.x])
                        y_fmt = format_value(row[y_cols[0]])
                        pt_label = str(row[name_col]) if name_col and pd.notna(row[name_col]) else f"{meta_xlabel}: {x_fmt}"
                        extra = {meta_xlabel: x_fmt, meta_ylabel: y_fmt}
                        more = extract_extra_fields(row, [args.x, y_cols[0], name_col], max_fields=3)
                        if more:
                            extra.update(more)
                        points.append({
                            "kind": "point",
                            "x": nx,
                            "y": ny,
                            "label": pt_label,
                            "value": y_fmt,
                            "rawValue": to_raw_number(row[y_cols[0]]),
                            "xLabel": meta_xlabel,
                            "yLabel": meta_ylabel,
                            "color": PALETTE[5],
                            "extra": extra,
                        })

            elif args.type == "pie":
                wedges = artists.get("wedges", [])
                pie_labels = artists.get("pie_labels", [])
                pie_values = artists.get("pie_values", [])
                numeric_vals = [to_raw_number(v) or 0.0 for v in pie_values]
                total_pie = sum(abs(v) for v in numeric_vals)
                for idx, (wedge, lbl, val) in enumerate(zip(wedges, pie_labels, pie_values)):
                    wtrans = wedge.get_transform()
                    cx_px, cy_px = wtrans.transform(wedge.center)
                    rx_px, _ = wtrans.transform((wedge.center[0] + wedge.r, wedge.center[1]))
                    _, ry_px = wtrans.transform((wedge.center[0], wedge.center[1] + wedge.r))
                    cx, cy = display_to_norm(cx_px, cy_px)
                    rx = round(abs(display_to_norm(rx_px, cy_px)[0] - cx), 5)
                    ry = round(abs(cy - display_to_norm(cx_px, ry_px)[1]), 5)
                    theta1 = float(wedge.theta1)
                    theta2 = float(wedge.theta2)
                    mid_rad = math.radians((theta1 + theta2) / 2.0)
                    anchor_x = round(cx + rx * 0.62 * math.cos(mid_rad), 5)
                    anchor_y = round(cy - ry * 0.62 * math.sin(mid_rad), 5)
                    raw_val = to_raw_number(val)
                    pct = round((abs(raw_val) / total_pie) * 100.0, 1) if (total_pie > 0 and raw_val is not None) else None
                    points.append({
                        "kind": "wedge",
                        "x": anchor_x,
                        "y": anchor_y,
                        "cx": cx,
                        "cy": cy,
                        "rx": rx,
                        "ry": ry,
                        "startAngle": round(theta1, 3),
                        "endAngle": round(theta2, 3),
                        "label": str(lbl),
                        "value": format_value(val),
                        "rawValue": raw_val,
                        "percent": pct,
                        "xLabel": meta_xlabel,
                        "yLabel": meta_ylabel,
                        "color": PALETTE[idx % len(PALETTE)],
                    })

            elif args.type == "heatmap":
                matrix = artists.get("matrix")
                if matrix is not None and (matrix.shape[0] * matrix.shape[1]) <= 2500:
                    for r_idx, row_label in enumerate(matrix.index):
                        for c_idx, col_label in enumerate(matrix.columns):
                            val = matrix.iat[r_idx, c_idx]
                            p0 = ax.transData.transform((c_idx - 0.5, r_idx - 0.5))
                            p1 = ax.transData.transform((c_idx + 0.5, r_idx + 0.5))
                            nx0, ny0 = display_to_norm(p0[0], p0[1])
                            nx1, ny1 = display_to_norm(p1[0], p1[1])
                            bx, by = min(nx0, nx1), min(ny0, ny1)
                            bw, bh = abs(nx1 - nx0), abs(ny1 - ny0)
                            points.append({
                                "kind": "cell",
                                "x": round(bx + bw / 2.0, 5),
                                "y": round(by + bh / 2.0, 5),
                                "bx": round(bx, 5),
                                "by": round(by, 5),
                                "bw": round(bw, 5),
                                "bh": round(bh, 5),
                                "label": f"{row_label} × {col_label}",
                                "rowLabel": str(row_label),
                                "colLabel": str(col_label),
                                "value": format_value(val),
                                "rawValue": to_raw_number(val),
                                "xLabel": str(col_label),
                                "yLabel": str(row_label),
                            })

            if points:
                meta = {
                    "type": args.type,
                    "xLabel": meta_xlabel,
                    "yLabel": meta_ylabel,
                    "series": y_cols if args.type == "line" else None,
                    "plotArea": plot_area,
                    "points": points,
                    "coordinateMode": "exact",
                }
                meta_path = os.path.splitext(out_path)[0] + ".meta.json"
                with open(meta_path, "w") as mf:
                    json.dump(meta, mf)
        except Exception as meta_err:  # noqa: BLE001
            print(f"Warning: could not export chart metadata: {meta_err}")

        plt.close(fig)
        print(f"Chart saved to {out_path}")
    except Exception as e:  # noqa: BLE001
        plt.close(fig)
        print(f"ERROR: Failed to render chart: {e}")
        sys.exit(1)


if __name__ == "__main__":
    main()
