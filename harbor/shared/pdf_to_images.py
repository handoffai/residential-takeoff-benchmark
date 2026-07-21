"""Render a PDF to one PNG per page via PyMuPDF.

The model receives these page images as input. DPI is conservative (150) so the
images stay under provider per-image size limits (Anthropic: ~5 MB / image,
1568px on the long side; OpenAI: 2048x2048 limit). We also enforce a max
long-edge in pixels and re-encode if a page comes out too large.
"""

import math
from pathlib import Path

import fitz  # pymupdf
from PIL import Image

DEFAULT_DPI = 150
MAX_LONG_EDGE_PX = 1568  # matches Anthropic's auto-resize ceiling


def render_pdf(
    pdf_path: Path | str,
    out_dir: Path | str,
    dpi: int = DEFAULT_DPI,
    max_long_edge: int = MAX_LONG_EDGE_PX,
) -> list[Path]:
    """Render every page of `pdf_path` to PNGs in `out_dir`, return ordered paths.

    Skips re-rendering if existing PNGs are newer than the source PDF (cache).
    """
    pdf_path = Path(pdf_path)
    out_dir = Path(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)

    existing = sorted(out_dir.glob("page_*.png"))
    if existing and all(p.stat().st_mtime >= pdf_path.stat().st_mtime for p in existing):
        return existing

    # Wipe stale renders
    for p in existing:
        p.unlink()

    doc = fitz.open(pdf_path)
    zoom = dpi / 72.0  # 72 dpi is the PDF default
    matrix = fitz.Matrix(zoom, zoom)
    paths: list[Path] = []
    for i, page in enumerate(doc, start=1):
        pix = page.get_pixmap(matrix=matrix, alpha=False)
        out_path = out_dir / f"page_{i:03d}.png"
        pix.save(out_path)
        _downscale_if_needed(out_path, max_long_edge)
        paths.append(out_path)
    doc.close()
    return paths


def _downscale_if_needed(path: Path, max_long_edge: int) -> None:
    """Resize a PNG in place if its long edge exceeds the cap."""
    with Image.open(path) as img:
        w, h = img.size
        long_edge = max(w, h)
        if long_edge <= max_long_edge:
            return
        scale = max_long_edge / long_edge
        new_w = math.floor(w * scale)
        new_h = math.floor(h * scale)
        resized = img.resize((new_w, new_h), Image.LANCZOS)
        resized.save(path, optimize=True)
