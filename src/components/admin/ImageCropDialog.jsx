import React, { useCallback, useEffect, useRef, useState } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Slider } from "@/components/ui/slider";
import { ZoomIn, ZoomOut, Minimize2, Maximize2, CheckCircle2, AlertTriangle, XCircle } from "lucide-react";
import { cn } from "@/lib/utils";

/*
 * Every auction photo is saved at the same size: the auction card's shape
 * (415 × 285) at twice the pixels, so it stays sharp on high-density screens.
 *
 * By default the whole photo is RESIZED to fit inside that frame (nothing is
 * cut off) and the empty sides get a background. Zooming in past "fit" fills
 * more of the frame and, past "fill", crops. The photo is never stretched.
 */
export const CARD_SIZE = { width: 415, height: 285 };
const OUTPUT = { width: CARD_SIZE.width * 2, height: CARD_SIZE.height * 2 }; // 830 × 570
export const RECOMMENDED = { ...OUTPUT, label: `${OUTPUT.width} × ${OUTPUT.height} px` };
const ASPECT = CARD_SIZE.width / CARD_SIZE.height;
const MAX_FILL_ZOOM = 4; // how far past "fill" you can zoom in

const BACKGROUNDS = [
  { id: "blur", label: "Blurred photo" },
  { id: "white", label: "White" },
  { id: "black", label: "Black" }
];

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const EPS = 0.5; // px tolerance when comparing sizes

/**
 * Sharpness of the result: how many source pixels land on each pixel of the
 * saved file. Below 1 the photo is being enlarged.
 */
function qualityOf(density) {
  if (density >= 0.99) return { level: "good", text: "Sharp at the card size." };
  if (density >= 0.5) {
    return { level: "warn", text: "The photo is being enlarged a little, so it may look slightly soft on sharp screens. Zoom out or use a larger image." };
  }
  return { level: "bad", text: `The photo is too small for this size and will look blurry. Use an image at least ${RECOMMENDED.label}, or zoom out.` };
}

const QUALITY_STYLE = {
  good: { icon: CheckCircle2, cls: "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400" },
  warn: { icon: AlertTriangle, cls: "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-400" },
  bad: { icon: XCircle, cls: "border-destructive/30 bg-destructive/10 text-destructive" }
};

/** Cheap, cross-browser blur (canvas `filter` isn't in every browser): shrink, then stretch back with smoothing. */
function drawBlurredCover(ctx, img, w, h) {
  const nw = img.naturalWidth;
  const nh = img.naturalHeight;
  const s = Math.max(w / nw, h / nh);
  const small = document.createElement("canvas");
  small.width = Math.max(1, Math.round(w / 24));
  small.height = Math.max(1, Math.round(h / 24));
  const sctx = small.getContext("2d");
  sctx.imageSmoothingQuality = "high";
  const k = small.width / w;
  sctx.drawImage(img, (w - nw * s) / 2 * k, (h - nh * s) / 2 * k, nw * s * k, nh * s * k);
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(small, 0, 0, w, h);
  ctx.fillStyle = "rgba(0,0,0,0.25)"; // dim so the sharp photo stands out
  ctx.fillRect(0, 0, w, h);
}

/**
 * Lets staff check, resize and (optionally) crop an image before it is
 * uploaded. Nothing leaves the browser until "Save & upload": onConfirm
 * receives the finished Blob.
 */
export default function ImageCropDialog({ file, onCancel, onConfirm, busy = false }) {
  const [src, setSrc] = useState(null);
  const [natural, setNatural] = useState(null); // { w, h }
  const [zoom, setZoom] = useState(1); // 1 = whole photo fits
  const [center, setCenter] = useState({ x: 0, y: 0 }); // in natural pixels
  const [background, setBackground] = useState("blur");
  const [boxWidth, setBoxWidth] = useState(0);
  const frameRef = useRef(null);
  const imgRef = useRef(null);
  const dragRef = useRef(null);

  // Object URL for the chosen file.
  useEffect(() => {
    if (!file) return undefined;
    const url = URL.createObjectURL(file);
    setSrc(url);
    setNatural(null);
    setZoom(1);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  // Track available width so the frame fits the dialog. A callback ref, since
  // the dialog content mounts in a portal after this component renders.
  const roRef = useRef(null);
  const wrapRef = useCallback((el) => {
    roRef.current?.disconnect();
    roRef.current = null;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => setBoxWidth(entry.contentRect.width));
    ro.observe(el);
    roRef.current = ro;
  }, []);

  const maxH = typeof window !== "undefined" ? Math.min(420, window.innerHeight * 0.5) : 420;
  const frameW = Math.max(0, Math.min(boxWidth, maxH * ASPECT));
  const frameH = frameW / ASPECT;

  const fitScale = natural && frameW ? Math.min(frameW / natural.w, frameH / natural.h) : 1;
  const fillScale = natural && frameW ? Math.max(frameW / natural.w, frameH / natural.h) : 1;
  const fillZoom = fillScale / fitScale; // zoom at which the photo just covers the frame
  const maxZoom = fillZoom * MAX_FILL_ZOOM;
  const scale = fitScale * zoom;

  // Centre the photo on an axis where it is smaller than the frame; otherwise
  // keep the frame inside the photo.
  const clampCenter = useCallback((c, s = scale) => {
    if (!natural || !frameW) return c;
    const axis = (v, size, frame) => {
      if (size * s <= frame + EPS) return size / 2;
      const half = frame / 2 / s;
      return clamp(v, half, size - half);
    };
    return { x: axis(c.x, natural.w, frameW), y: axis(c.y, natural.h, frameH) };
  }, [natural, frameW, frameH, scale]);

  // Re-clamp whenever the frame or zoom changes.
  useEffect(() => {
    setCenter((c) => {
      const next = clampCenter(c);
      return next.x === c.x && next.y === c.y ? c : next;
    });
  }, [clampCenter]);

  const centre = () => { if (natural) setCenter({ x: natural.w / 2, y: natural.h / 2 }); };
  const fitWhole = () => { setZoom(1); centre(); };
  const fillFrame = () => { setZoom(fillZoom); centre(); };

  // Mouse-wheel zoom (needs a non-passive listener to stop page scroll).
  useEffect(() => {
    const el = frameRef.current;
    if (!el) return undefined;
    const onWheel = (e) => {
      e.preventDefault();
      setZoom((z) => clamp(z * (e.deltaY < 0 ? 1.1 : 1 / 1.1), 1, maxZoom));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [natural, maxZoom]);

  const onPointerDown = (e) => {
    if (!natural) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = { x: e.clientX, y: e.clientY, start: center };
  };
  const onPointerMove = (e) => {
    const d = dragRef.current;
    if (!d) return;
    setCenter(clampCenter({
      x: d.start.x - (e.clientX - d.x) / scale,
      y: d.start.y - (e.clientY - d.y) / scale
    }));
  };
  const onPointerUp = () => { dragRef.current = null; };

  const onKeyDown = (e) => {
    const step = 20 / scale;
    const moves = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    if (moves[e.key]) {
      e.preventDefault();
      const [dx, dy] = moves[e.key];
      setCenter((c) => clampCenter({ x: c.x + dx, y: c.y + dy }));
    } else if (e.key === "+" || e.key === "=") {
      e.preventDefault();
      setZoom((z) => clamp(z * 1.1, 1, maxZoom));
    } else if (e.key === "-") {
      e.preventDefault();
      setZoom((z) => clamp(z / 1.1, 1, maxZoom));
    }
  };

  // Where the photo sits in the frame (frame pixels).
  const placed = natural && frameW ? {
    x: frameW / 2 - center.x * scale,
    y: frameH / 2 - center.y * scale,
    w: natural.w * scale,
    h: natural.h * scale
  } : null;
  const hasGaps = !!placed && (placed.w < frameW - EPS || placed.h < frameH - EPS);
  const cropped = !!placed && (placed.w > frameW + EPS || placed.h > frameH + EPS);
  const toOut = frameW ? OUTPUT.width / frameW : 1;
  // Source pixels per output pixel.
  const density = placed ? natural.w / (placed.w * toOut) : 1;
  const quality = placed ? qualityOf(density) : null;
  const shown = placed ? {
    w: Math.round(Math.min(placed.w, frameW) * toOut),
    h: Math.round(Math.min(placed.h, frameH) * toOut)
  } : null;

  const confirm = async () => {
    if (!placed || !imgRef.current) return;
    const canvas = document.createElement("canvas");
    canvas.width = OUTPUT.width;
    canvas.height = OUTPUT.height;
    const ctx = canvas.getContext("2d");
    if (hasGaps) {
      if (background === "blur") drawBlurredCover(ctx, imgRef.current, OUTPUT.width, OUTPUT.height);
      else {
        ctx.fillStyle = background === "white" ? "#ffffff" : "#000000";
        ctx.fillRect(0, 0, OUTPUT.width, OUTPUT.height);
      }
    }
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(imgRef.current, placed.x * toOut, placed.y * toOut, placed.w * toOut, placed.h * toOut);
    // WebP is small; browsers that can't encode it fall back to PNG.
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/webp", 0.9));
    if (blob) onConfirm(blob);
  };

  const Q = quality ? QUALITY_STYLE[quality.level] : null;
  const atFit = Math.abs(zoom - 1) < 0.005;
  const atFill = Math.abs(zoom - fillZoom) < 0.005;

  return (
    <Dialog open={!!file} onOpenChange={(o) => { if (!o && !busy) onCancel(); }}>
      <DialogContent size="lg">
        <DialogHeader>
          <DialogTitle>Resize image</DialogTitle>
          <DialogDescription>
            The whole photo is resized to fit the auction card ({CARD_SIZE.width} × {CARD_SIZE.height}) and saved at {RECOMMENDED.label}. Zoom in if you'd rather fill the frame.
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-wrap items-center gap-1.5">
          <Button type="button" size="sm" className="h-8 text-xs" variant={atFit ? "default" : "outline"}
            onClick={fitWhole} disabled={!natural}>
            <Minimize2 className="w-3.5 h-3.5 mr-1.5" />Fit whole photo
          </Button>
          <Button type="button" size="sm" className="h-8 text-xs" variant={atFill ? "default" : "outline"}
            onClick={fillFrame} disabled={!natural}>
            <Maximize2 className="w-3.5 h-3.5 mr-1.5" />Fill frame (crops edges)
          </Button>
        </div>

        <div ref={wrapRef} className="w-full flex justify-center">
          <div
            ref={frameRef}
            tabIndex={0}
            role="application"
            aria-label="Image frame. Arrow keys move the photo, plus and minus zoom."
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerUp}
            onKeyDown={onKeyDown}
            className={cn(
              "relative overflow-hidden rounded-lg touch-none select-none outline-none focus-visible:ring-2 focus-visible:ring-ring",
              cropped ? "cursor-grab active:cursor-grabbing" : "cursor-default",
              background === "white" ? "bg-white" : "bg-black"
            )}
            style={{ width: frameW || "100%", height: frameH || 240 }}
          >
            {/* Preview of the blurred background (same idea as the saved file). */}
            {src && natural && hasGaps && background === "blur" && (
              <>
                <img src={src} alt="" aria-hidden="true" draggable={false}
                  className="absolute inset-0 h-full w-full scale-110 object-cover blur-2xl pointer-events-none" />
                <span className="absolute inset-0 bg-black/25 pointer-events-none" />
              </>
            )}
            {src && (
              <img
                ref={imgRef}
                src={src}
                alt="Image being resized"
                draggable={false}
                onLoad={(e) => {
                  const { naturalWidth: w, naturalHeight: h } = e.currentTarget;
                  setNatural({ w, h });
                  setCenter({ x: w / 2, y: h / 2 });
                  setZoom(1);
                }}
                className="absolute top-0 left-0 max-w-none pointer-events-none origin-top-left"
                style={natural ? {
                  width: natural.w,
                  height: natural.h,
                  transform: `translate(${placed?.x ?? 0}px, ${placed?.y ?? 0}px) scale(${scale})`
                } : { visibility: "hidden" }}
              />
            )}
          </div>
        </div>

        <div className="flex items-center gap-3">
          <ZoomOut className="w-4 h-4 text-muted-foreground shrink-0" />
          <Slider
            min={1} max={maxZoom} step={0.01}
            value={[zoom]}
            onValueChange={([z]) => setZoom(z)}
            aria-label="Zoom"
            disabled={!natural}
          />
          <ZoomIn className="w-4 h-4 text-muted-foreground shrink-0" />
        </div>

        {hasGaps && (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-xs text-muted-foreground me-1">Empty space:</span>
            {BACKGROUNDS.map((b) => (
              <Button key={b.id} type="button" size="sm" className="h-7 text-xs"
                variant={background === b.id ? "default" : "outline"} aria-pressed={background === b.id}
                onClick={() => setBackground(b.id)}>
                {b.label}
              </Button>
            ))}
          </div>
        )}

        {natural && quality && (
          <div className="space-y-2 text-xs">
            <div className="flex flex-wrap gap-x-4 gap-y-1 text-muted-foreground">
              <span>Original: <span className="text-foreground font-medium">{natural.w} × {natural.h} px</span></span>
              <span>Photo in file: <span className="text-foreground font-medium">{shown.w} × {shown.h} px</span></span>
              <span>Saved as: <span className="text-foreground font-medium">{RECOMMENDED.label}</span></span>
            </div>
            <div className={cn("flex items-start gap-2 rounded-md border px-3 py-2", Q.cls)} role="status">
              <Q.icon className="w-4 h-4 shrink-0 mt-px" />
              <span>{quality.text}</span>
            </div>
          </div>
        )}

        <DialogFooter>
          <Button type="button" variant="outline" onClick={onCancel} disabled={busy}>Cancel</Button>
          <Button type="button" onClick={confirm} disabled={!natural || busy}>
            {busy ? "Uploading..." : "Save & upload"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
