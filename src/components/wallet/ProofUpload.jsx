import React, { useCallback, useEffect, useRef, useState } from "react";
import { ImagePlus, Loader2, CheckCircle2, AlertCircle, X, Lock } from "lucide-react";
import { useI18n } from "@/lib/i18n";
import { compressProof, uploadProof, proofErrorText, PROOF_ACCEPT } from "@/lib/proofImage";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * State for one proof image. The upload starts as soon as a file is picked, so
 * submitting never waits on it. `fn` is the server function that issues the
 * signed upload URL; `extra` is sent with it (e.g. the transaction id for staff).
 *
 * status: idle -> working -> done | error
 */
export function useProofUpload(fn, extra) {
  const [state, setState] = useState({ status: "idle", preview: null, path: null, error: null });
  const seq = useRef(0);
  const previewRef = useRef(null);
  const extraRef = useRef(extra);
  extraRef.current = extra;

  const setPreview = (url) => {
    if (previewRef.current && previewRef.current !== url) URL.revokeObjectURL(previewRef.current);
    previewRef.current = url;
  };

  const pick = useCallback(async (file) => {
    const id = ++seq.current;
    setPreview(null);
    setState({ status: "working", preview: null, path: null, error: null });
    let preview = null;
    try {
      const blob = await compressProof(file);
      if (id !== seq.current) return;
      preview = URL.createObjectURL(blob);
      setPreview(preview);
      setState({ status: "working", preview, path: null, error: null });
      const path = await uploadProof(blob, fn, extraRef.current);
      if (id !== seq.current) return;
      setState({ status: "done", preview, path, error: null });
    } catch (e) {
      if (id !== seq.current) return;
      setState({ status: "error", preview, path: null, error: e?.code || "proof_upload_failed" });
    }
  }, [fn]);

  const clear = useCallback(() => {
    seq.current++;
    setPreview(null);
    setState({ status: "idle", preview: null, path: null, error: null });
  }, []);

  useEffect(() => () => setPreview(null), []);

  return { ...state, pick, clear, busy: state.status === "working", ready: state.status === "done" };
}

/**
 * "Attach a screenshot" box: pick or take a photo, see a thumbnail, replace or
 * remove it. Drives a useProofUpload() state passed in as `proof`.
 */
export default function ProofUpload({ proof, label, hint, compact = false, className, id = "proof-upload" }) {
  const { t } = useI18n();
  const p = t.proof;
  const inputRef = useRef(null);
  const [dragging, setDragging] = useState(false);

  const choose = () => inputRef.current?.click();
  const onFile = (file) => { if (file) proof.pick(file); };

  const statusLine = proof.busy ? (
    <span className="flex items-center gap-1.5 text-muted-foreground"><Loader2 className="h-3.5 w-3.5 animate-spin" />{proof.preview ? p.uploading : p.preparing}</span>
  ) : proof.ready ? (
    <span className="flex items-center gap-1.5 text-success"><CheckCircle2 className="h-3.5 w-3.5" />{p.ready}</span>
  ) : proof.error ? (
    <span className="flex items-center gap-1.5 text-destructive"><AlertCircle className="h-3.5 w-3.5 shrink-0" />{proofErrorText(proof.error, t)}</span>
  ) : null;

  return (
    <div className={cn("space-y-2", className)}>
      <div className="flex items-baseline justify-between gap-2">
        <label htmlFor={id} className={cn("font-semibold", compact ? "text-[12px]" : "text-sm")}>{label || p.label}</label>
        <span className="flex items-center gap-1 text-[10px] text-muted-foreground"><Lock className="h-3 w-3" />{p.privacy}</span>
      </div>
      <input
        ref={inputRef}
        id={id}
        type="file"
        accept={PROOF_ACCEPT}
        className="sr-only"
        onChange={(e) => { onFile(e.target.files?.[0]); e.target.value = ""; }}
      />

      {proof.preview ? (
        <div className="flex items-center gap-3 rounded-xl border border-border bg-muted/30 p-2">
          <img src={proof.preview} alt={p.previewAlt} className="h-16 w-16 shrink-0 rounded-lg object-cover bg-background" />
          <div className="min-w-0 flex-1 text-xs">{statusLine}</div>
          <div className="flex shrink-0 gap-1">
            <Button type="button" variant="outline" size="sm" className="h-8" onClick={choose} disabled={proof.busy}>{p.replace}</Button>
            <Button type="button" variant="ghost" size="sm" className="h-8 w-8 p-0" onClick={proof.clear} aria-label={p.remove}>
              <X className="h-4 w-4" />
            </Button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          onClick={choose}
          disabled={proof.busy}
          onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => { e.preventDefault(); setDragging(false); onFile(e.dataTransfer.files?.[0]); }}
          className={cn(
            "flex w-full flex-col items-center justify-center gap-1 rounded-xl border border-dashed px-3 text-center transition-colors",
            compact ? "py-3" : "py-5",
            dragging ? "border-primary bg-primary/5" : "border-border hover:bg-muted/40",
          )}
        >
          {proof.busy ? <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /> : <ImagePlus className="h-5 w-5 text-muted-foreground" />}
          <span className="text-sm font-medium">{proof.busy ? p.preparing : p.choose}</span>
          <span className="text-[11px] text-muted-foreground">{hint || p.hint}</span>
          <span className="text-[11px] text-muted-foreground">{p.formats}</span>
        </button>
      )}
      {!proof.preview && proof.error ? <p className="text-xs">{statusLine}</p> : null}
    </div>
  );
}
