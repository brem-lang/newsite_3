import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useBlocker } from "@tanstack/react-router";
import {
  ArrowLeft, Bold, Italic, Link2, Lock, Monitor, Redo2, Save, Send, Smartphone, TriangleAlert, Undo2, UserRound, Users,
} from "lucide-react";
import { toast } from "sonner";
import { useAdminAuctionMap, useAdminAuctions, useAdminMe } from "@/lib/queries/admin";
import { useSaveEmailTemplate, useSendTestEmail } from "@/lib/queries/emails";
import {
  ACCOUNT_RULES, allBlocks, BLOCK_TYPES, DEFAULT_ACCENT, MAX_BLOCKS, PERSONAL_FIELDS, SAMPLE_VARS,
  designProblems, newBlock, renderEmail,
} from "@/lib/emailBlocks";
import { copyBlock, findBlock, insertBlock, moveBlock, patchBlock, removeBlock, resizeColumn, setColumnCount } from "@/lib/emailLayout";
import { useI18n } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { useConfirm } from "@/components/admin/ConfirmDialog";
import EmailCanvas from "@/components/admin/EmailCanvas";
import ImagePicker from "@/components/admin/ImagePicker";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import SelectField from "@/components/ui/select-field";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";

const toDraft = (row) => ({
  kind: row.kind,
  key: row.key || null,
  name: row.name || "",
  subject: row.subject || "",
  preview_text: row.preview_text || "",
  blocks: row.blocks || [],
  settings: row.settings || {},
});

/**
 * The design being edited, with undo and redo. `edit(change, key)` applies a
 * change; quick repeats with the same key (typing in one field, dragging a
 * column edge) count as one step.
 */
function useDesign(initial) {
  const [state, setState] = useState(() => ({ draft: toDraft(initial), past: [], future: [], key: null, at: 0 }));
  const edit = useCallback((change, key = null) => setState((s) => {
    const draft = change(s.draft);
    if (draft === s.draft) return s;
    const now = Date.now();
    const same = key && key === s.key && now - s.at < 1000;
    return { draft, past: same ? s.past : [...s.past.slice(-99), s.draft], future: [], key, at: now };
  }), []);
  const undo = useCallback(() => setState((s) => (s.past.length
    ? { draft: s.past.at(-1), past: s.past.slice(0, -1), future: [s.draft, ...s.future], key: null, at: 0 } : s)), []);
  const redo = useCallback(() => setState((s) => (s.future.length
    ? { draft: s.future[0], past: [...s.past, s.draft], future: s.future.slice(1), key: null, at: 0 } : s)), []);
  return { draft: state.draft, edit, undo, redo, canUndo: !!state.past.length, canRedo: !!state.future.length };
}

/**
 * Builds one email. Components (left) are dragged or clicked into the email
 * (middle), where blocks can be dragged above, below or beside each other. The right side shows the
 * settings of the selected block, or of the email when none is selected.
 */
export default function EmailEditor({ initial, readOnly = false, onClose, onSend }) {
  const { t } = useI18n();
  const askConfirm = useConfirm();
  const me = useAdminMe();
  const auctions = useAdminAuctionMap();
  const save = useSaveEmailTemplate();
  const test = useSendTestEmail();
  const { draft, edit, undo, redo, canUndo, canRedo } = useDesign(initial);
  // Kept out of the design, so undo can't bring back the time before it was saved.
  const [id, setId] = useState(initial.id || null);
  const [saved, setSaved] = useState(() => (initial.id ? JSON.stringify(toDraft(initial)) : ""));
  const [selectedId, setSelectedId] = useState(null);
  const [revealId, setRevealId] = useState(null);
  const [phone, setPhone] = useState(false);
  // What is being dragged: { type } from the palette, { id } for a block, or null.
  const [drag, setDrag] = useState(null);

  const isAccount = draft.kind === "account";
  const dirty = !readOnly && JSON.stringify(draft) !== saved;
  const found = selectedId ? findBlock(draft.blocks, selectedId) : null;
  const selected = found?.block || null;

  const context = useMemo(() => ({
    siteUrl: window.location.origin,
    vars: SAMPLE_VARS,
    auctions,
    preview: true,
    ...(isAccount
      ? { code: "123456", confirmUrl: `${window.location.origin}/` }
      : { unsubscribeUrl: `${window.location.origin}/unsubscribe` }),
  }), [auctions, isAccount]);
  const email = useMemo(() => renderEmail(draft, context), [draft, context]);
  const problems = useMemo(() => designProblems(draft, context), [draft, context]);

  /* ------------------------------ leaving ------------------------------ */

  const confirmDiscard = useCallback(() => {
    const c = t.admin.confirm;
    return askConfirm({
      title: c.discardChangesTitle, description: c.discardChangesDesc,
      confirmLabel: c.discardLabel, cancelLabel: c.keepEditing, destructive: true,
    });
  }, [askConfirm, t]);
  // Another admin section, the browser's back button, or closing the tab.
  useBlocker({
    shouldBlockFn: async () => dirty && !(await confirmDiscard()),
    enableBeforeUnload: () => dirty,
  });
  const close = async () => {
    if (!dirty || (await confirmDiscard())) onClose();
  };

  /* ------------------------------ editing ------------------------------ */

  const patch = (values) => edit((d) => ({ ...d, ...values }), `email:${Object.keys(values)}`);
  const setBlocks = (change, key) => edit((d) => {
    const blocks = change(d.blocks);
    return blocks === d.blocks ? d : { ...d, blocks };
  }, key);
  const insert = (block, place) => {
    setBlocks((list) => insertBlock(list, block, place));
    setSelectedId(block.id);
    setRevealId(block.id);
  };
  /** A click in the palette: into a selected row's empty column, after the selected block, or last. */
  const add = (type) => {
    const fullWidth = type === "columns" || BLOCK_TYPES[type].account;
    const gap = !fullWidth && selected?.columns?.find((c) => !c.blocks.length);
    if (gap) insert(newBlock(type), { where: "into", rowId: selected.id, colId: gap.id });
    else if (found) insert(newBlock(type), { where: "after", id: fullWidth && found.row ? found.row.id : selected.id });
    else insert(newBlock(type), { where: "end" });
  };
  const move = (blockId, place) => setBlocks((list) => moveBlock(list, blockId, place));
  const remove = (block) => {
    setBlocks((list) => removeBlock(list, block.id));
    setSelectedId(null);
  };

  // Ctrl / Cmd + Z, except in a text field, which has its own undo.
  useEffect(() => {
    if (readOnly) return undefined;
    const onKey = (e) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.target.closest?.("input, textarea, [contenteditable]")) return;
      const key = e.key.toLowerCase();
      if (key !== "z" && key !== "y") return;
      e.preventDefault();
      if (key === "y" || e.shiftKey) redo(); else undo();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [readOnly, undo, redo]);

  const rules = ACCOUNT_RULES[draft.key] || { allowed: [], required: [] };
  const countOf = (type) => draft.blocks.filter((b) => b.type === type).length;
  const isLocked = (b) => rules.required.includes(b.type) && countOf(b.type) === 1;
  const addable = Object.entries(BLOCK_TYPES).filter(([type, def]) =>
    def.account ? isAccount && rules.allowed.includes(type) && !countOf(type) : true);
  const full = allBlocks(draft.blocks).length >= MAX_BLOCKS;

  const handleSave = async () => {
    if (!draft.name.trim()) { setSelectedId(null); toast.error("Give this email a name"); return; }
    const sent = draft;
    try {
      const row = await save.mutateAsync({ ...sent, id });
      // Edits typed while saving stay, and still count as unsaved.
      setId(row.id);
      setSaved(JSON.stringify(sent));
      toast.success("Email saved");
    } catch (e) { toast.error(e.message || "Could not save this email"); }
  };

  const handleTest = async () => {
    try {
      toast.success(`Test sent to ${await test.mutateAsync(draft)}`);
    } catch (e) { toast.error(e.message || "Test email could not be sent"); }
  };

  return (
    <div className="admin-fit flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="ghost" size="iconSm" onClick={close} aria-label="Back to emails"><ArrowLeft className="w-4 h-4" /></Button>
        <p className="min-w-0 truncate font-semibold">{draft.name || "Untitled email"}</p>
        <span className="text-xs text-muted-foreground" role="status">{readOnly ? "View only" : dirty ? "Unsaved changes" : "Saved"}</span>
        <div className="ms-auto flex flex-wrap items-center gap-2">
          {!readOnly && (
            <>
              <Button variant="ghost" size="iconSm" onClick={undo} disabled={!canUndo} aria-label="Undo" title="Undo (Ctrl+Z)"><Undo2 className="w-4 h-4" /></Button>
              <Button variant="ghost" size="iconSm" onClick={redo} disabled={!canRedo} aria-label="Redo" title="Redo (Ctrl+Shift+Z)"><Redo2 className="w-4 h-4" /></Button>
            </>
          )}
          <Button variant="outline" size="sm" onClick={handleTest} disabled={test.isPending || !draft.subject.trim()}
            title={!draft.subject.trim() ? "Add a subject first" : me?.email ? `Sends to ${me.email}` : undefined}>
            <Send className="w-3.5 h-3.5" /> {test.isPending ? "Sending…" : "Send test to me"}
          </Button>
          {!readOnly && (
            <Button size="sm" onClick={handleSave} disabled={!dirty || save.isPending}>
              <Save className="w-3.5 h-3.5" /> {save.isPending ? "Saving…" : "Save draft"}
            </Button>
          )}
          {onSend && !isAccount && (
            <Button variant="gold" size="sm" onClick={() => onSend({ ...draft, id })} disabled={!id || dirty || problems.length > 0}
              title={problems.length ? "Fix the problems listed under the settings first" : !id || dirty ? "Save the draft first" : undefined}>
              <Users className="w-3.5 h-3.5" /> Send to members
            </Button>
          )}
        </div>
      </div>

      {/* lg: components on top, then email and settings. xl: three columns. */}
      <div className={cn("grid grid-cols-1 gap-4 lg:min-h-0 lg:flex-1 lg:grid-cols-[minmax(0,1fr)_290px]",
        readOnly ? "lg:grid-rows-[minmax(0,1fr)]" : "lg:grid-rows-[auto_minmax(0,1fr)] xl:grid-cols-[172px_minmax(0,1fr)_290px] xl:grid-rows-[minmax(0,1fr)]")}>
        {!readOnly && (
          <section aria-label="Components" className="rounded-2xl border border-border bg-card p-3 lg:col-span-2 xl:col-span-1 xl:min-h-0 xl:overflow-y-auto">
            <h2 className="text-sm font-semibold">Components</h2>
            <p className="mb-3 text-xs text-muted-foreground">{full ? `An email holds up to ${MAX_BLOCKS} blocks.` : "Drag above, below or beside a block, or click to add."}</p>
            <div className="flex flex-wrap gap-2 xl:flex-col">
              {addable.map(([type, def]) => (
                <PaletteItem key={type} def={def} disabled={full} onAdd={() => add(type)}
                  onDragStart={() => setDrag({ type })} onDragEnd={() => setDrag(null)} />
              ))}
            </div>
          </section>
        )}

        <section aria-label="Preview" className="flex h-[640px] min-w-0 flex-col overflow-hidden rounded-2xl border border-border bg-card lg:h-auto lg:min-h-0">
          <div className="flex items-center gap-3 border-b border-border p-3">
            <div className="min-w-0 flex-1 text-xs">
              <p className="truncate font-semibold">{email.subject || "No subject"}</p>
              <p className="truncate text-muted-foreground">Shown with sample details</p>
            </div>
            {[["Desktop preview", false, Monitor], ["Phone preview", true, Smartphone]].map(([label, value, Icon]) => (
              <Button key={label} variant={phone === value ? "secondary" : "ghost"} size="iconSm" aria-pressed={phone === value} aria-label={label} onClick={() => setPhone(value)}>
                <Icon className="w-4 h-4" />
              </Button>
            ))}
          </div>
          <EmailCanvas
            html={email.html} phone={phone} blocks={draft.blocks} auctions={auctions}
            selectedId={selectedId} revealId={revealId} readOnly={readOnly} full={full} isLocked={isLocked}
            drag={drag} onDrag={setDrag} onSelect={setSelectedId}
            onAdd={(type, place) => insert(newBlock(type), place)} onMove={move}
            onDuplicate={(b) => insert(copyBlock(b), { where: "after", id: b.id })} onRemove={remove}
            onResize={(rowId, index, percent) => setBlocks((list) => resizeColumn(list, rowId, index, percent), `resize:${rowId}:${index}`)}
          />
        </section>

        <section aria-label="Settings" className="rounded-2xl border border-border bg-card p-4 lg:min-h-0 lg:overflow-y-auto">
          <fieldset disabled={readOnly} className="min-w-0 space-y-4">
            {selected ? (
              <>
                <div>
                  <div className="mb-2 flex items-center gap-1 text-xs font-medium text-accent">
                    <button type="button" onClick={() => setSelectedId(null)} className="flex items-center gap-1 hover:underline">
                      <ArrowLeft className="h-3.5 w-3.5" /> Email settings
                    </button>
                    {found.row && <><span className="text-muted-foreground">/</span><button type="button" onClick={() => setSelectedId(found.row.id)} className="hover:underline">Columns</button></>}
                  </div>
                  <h2 className="text-sm font-semibold">{BLOCK_TYPES[selected.type]?.label || "Block"}</h2>
                </div>
                {isLocked(selected) && (
                  <p className="flex items-start gap-2 text-xs text-muted-foreground"><Lock className="w-3.5 h-3.5 shrink-0" /> This email doesn't work without this block, so it can't be deleted.</p>
                )}
                {/* key: fields start fresh for each block. */}
                <BlockSettings key={selected.id} block={selected} emailKey={draft.key} isAccount={isAccount} 
                  onChange={(values) => setBlocks((list) => patchBlock(list, selected.id, values), `${selected.id}:${Object.keys(values)}`)} />
                <SpacingFields key={`space-${selected.id}`} block={selected} onChange={(values) => setBlocks((list) => patchBlock(list, selected.id, values), `${selected.id}:${Object.keys(values)}`)} />
              </>
            ) : (
              <EmailSettings draft={draft} isAccount={isAccount} onChange={patch} />
            )}
          </fieldset>
          {problems.length > 0 && (
            <div className="mt-4 rounded-lg border border-warning/25 bg-warning/10 px-3 py-2 text-xs text-warning">
              <p className="flex items-center gap-1.5 font-semibold"><TriangleAlert className="w-3.5 h-3.5" /> Fix before sending</p>
              <ul className="mt-1 list-disc space-y-0.5 ps-5">{problems.map((p) => <li key={p}>{p}</li>)}</ul>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

/** A component to drag into the email. Clicking or pressing Enter adds it too. */
function PaletteItem({ def, disabled, onAdd, onDragStart, onDragEnd }) {
  return (
    <div
      role="button"
      tabIndex={disabled ? -1 : 0}
      aria-disabled={disabled}
      draggable={!disabled}
      onClick={() => { if (!disabled) onAdd(); }}
      onKeyDown={(e) => { if (!disabled && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); onAdd(); } }}
      onDragStart={(e) => {
        e.dataTransfer.effectAllowed = "copy";
        e.dataTransfer.setData("text/plain", def.label);
        onDragStart();
      }}
      onDragEnd={onDragEnd}
      className={cn("flex h-9 select-none items-center gap-2 rounded-lg border border-border bg-background px-2.5 text-xs font-semibold outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
        disabled ? "opacity-45" : "cursor-grab hover:border-accent/50 hover:text-accent active:cursor-grabbing")}
    >
      <def.icon className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      <span className="truncate">{def.label}</span>
    </div>
  );
}

/* -------------------------------- settings -------------------------------- */

function Field({ id, label, hint, children }) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id} className="text-xs">{label}</Label>
      {children}
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

function TextField({ id, label, hint, value, onChange, ...props }) {
  return (
    <Field id={id} label={label} hint={hint}>
      <Input id={id} value={value ?? ""} onChange={(e) => onChange(e.target.value)} className="h-9 rounded-lg" {...props} />
    </Field>
  );
}

function EmailSettings({ draft, isAccount, onChange }) {
  const accent = draft.settings.accent || DEFAULT_ACCENT;
  return (
    <>
      <h2 className="text-sm font-semibold">Email settings</h2>
      <TextField id="email-name" label="Name" hint="Only staff see this." maxLength={120} value={draft.name} onChange={(name) => onChange({ name })} />
      {isAccount ? (
        <TextField id="email-subject" label="Subject" hint="Subjects of account emails are set on the server." value={draft.subject} onChange={() => {}} readOnly />
      ) : (
        <TextField id="email-subject" label="Subject" maxLength={200} value={draft.subject} onChange={(subject) => onChange({ subject })} />
      )}
      <TextField id="email-preview-text" label="Inbox preview" hint="The grey line after the subject in most inboxes." maxLength={300} value={draft.preview_text} onChange={(preview_text) => onChange({ preview_text })} />
      <Field id="email-accent" label="Button colour">
        <div className="flex items-center gap-2">
          <input id="email-accent" type="color" value={accent} onChange={(e) => onChange({ settings: { ...draft.settings, accent: e.target.value } })} className="h-9 w-12 cursor-pointer rounded-md border border-input bg-background" />
          {accent !== DEFAULT_ACCENT && (
            <Button variant="ghost" size="sm" onClick={() => onChange({ settings: {} })}>Use default</Button>
          )}
        </div>
      </Field>
    </>
  );
}

/** Text box with bold, italic, link and personal-field buttons. */
function RichField({ id, label, value, onChange, rows = 6, emailKey, isAccount }) {
  const box = useRef(null);
  /** Replaces the selection with before + selection + after, and keeps it selected. */
  const wrap = (before, after, placeholder) => {
    const el = box.current;
    const text = value || "";
    const from = el?.selectionStart ?? text.length;
    const to = el?.selectionEnd ?? text.length;
    const inner = text.slice(from, to) || placeholder;
    onChange(text.slice(0, from) + before + inner + after + text.slice(to));
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(from + before.length, from + before.length + inner.length);
    });
  };
  const fields = PERSONAL_FIELDS.filter((f) => (f.only ? f.only === emailKey : !(f.announcementOnly && isAccount)));
  return (
    <Field id={id} label={label}>
      <div className="flex items-center gap-1">
        <Button variant="ghost" size="iconSm" onClick={() => wrap("**", "**", "bold")} aria-label="Bold"><Bold className="w-4 h-4" /></Button>
        <Button variant="ghost" size="iconSm" onClick={() => wrap("*", "*", "italic")} aria-label="Italic"><Italic className="w-4 h-4" /></Button>
        <Button variant="ghost" size="iconSm" onClick={() => wrap("[", "](/auctions)", "link text")} aria-label="Link"><Link2 className="w-4 h-4" /></Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="sm" className="ms-auto"><UserRound className="w-4 h-4" /> Insert</Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {fields.map((f) => <DropdownMenuItem key={f.name} onSelect={() => wrap("", "", f.insert)}>{f.label}</DropdownMenuItem>)}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <Textarea id={id} ref={box} rows={rows} value={value ?? ""} onChange={(e) => onChange(e.target.value)} />
    </Field>
  );
}

function AlignField({ value, onChange }) {
  return (
    <Field id="block-align" label="Alignment">
      <SelectField id="block-align" value={value || "left"} onChange={(e) => onChange(e.target.value)} className="h-9 w-full">
        <option value="left">Left</option>
        <option value="center">Centre</option>
        <option value="right">Right</option>
      </SelectField>
    </Field>
  );
}

/** Moves a block up or down by adding space around it. */
function SpacingFields({ block, onChange }) {
  if (block.type === "spacer") return null;
  const normal = block.type === "columns" ? 0 : 8;
  return (
    <div className="grid grid-cols-2 gap-3 border-t border-border pt-4">
      {[["space_above", "Space above (px)"], ["space_below", "Space below (px)"]].map(([key, label]) => (
        <TextField key={key} id={`block-${key}`} label={label} type="number" min={0} max={80} step={4}
          value={block[key] ?? normal} onChange={(value) => onChange({ [key]: value })} />
      ))}
    </div>
  );
}

const WIDTHS = { "50-50": "Equal", "35-65": "Narrow, wide", "65-35": "Wide, narrow" };

function ColumnsSettings({ block, onChange }) {
  const { columns } = block;
  const widths = columns.map((c) => Math.round(c.width)).join("-");
  return (
    <>
      <Field id="block-count" label="Number of columns" hint="With fewer columns, blocks move into the column before.">
        <SelectField id="block-count" value={String(columns.length)} onChange={(e) => onChange(setColumnCount(block, Number(e.target.value)))} className="h-9 w-full">
          <option value="2">2</option>
          <option value="3">3</option>
        </SelectField>
      </Field>
      {columns.length === 2 && (
        <Field id="block-widths" label="Widths" hint="Or drag the line between the columns.">
          <SelectField id="block-widths" value={widths} className="h-9 w-full"
            onChange={(e) => { const next = e.target.value.split("-").map(Number); onChange({ columns: columns.map((c, i) => ({ ...c, width: next[i] })) }); }}>
            {Object.entries(WIDTHS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            {!WIDTHS[widths] && <option value={widths}>{widths.replace("-", "% / ")}%</option>}
          </SelectField>
        </Field>
      )}
      <Field id="block-valign" label="Line up" hint="Columns go under each other on phones.">
        <SelectField id="block-valign" value={block.valign || "top"} onChange={(e) => onChange({ valign: e.target.value })} className="h-9 w-full">
          <option value="top">Tops</option>
          <option value="middle">Middles</option>
          <option value="bottom">Bottoms</option>
        </SelectField>
      </Field>
    </>
  );
}

const LINK_HINT = "A full https:// link, or a page on this site such as /auctions.";

function BlockSettings({ block, emailKey, isAccount, onChange }) {
  const set = (key) => (value) => onChange({ [key]: value });
  const rich = { emailKey, isAccount };
  switch (block.type) {
    case "heading":
    case "text":
      return (
        <>
          <RichField id="block-text" label="Text" rows={block.type === "heading" ? 2 : 9} value={block.text} onChange={set("text")} {...rich} />
          <AlignField value={block.align} onChange={set("align")} />
        </>
      );
    case "image":
      return (
        <>
          <ImagePicker value={block.url} onChange={set("url")} label="Image" />
          {/\.(webp|avif)(?:$|[?#])/i.test(block.url || "") && (
            <p className="text-xs text-warning">Some email apps, such as Outlook on Windows, can't show this image type. JPG or PNG is safer.</p>
          )}
          <Field id="block-image-size" label={`Size: ${block.size || 100}%`}>
            <input id="block-image-size" type="range" min={10} max={100} step={5} value={block.size || 100} onChange={(e) => onChange({ size: Number(e.target.value) })} className="w-full accent-[hsl(var(--accent))]" />
          </Field>
          <AlignField value={block.align} onChange={set("align")} />
          <TextField id="block-alt" label="Description" hint="Shown when the image is blocked, and read aloud by screen readers." value={block.alt} onChange={set("alt")} />
          <TextField id="block-link" label="Link (optional)" hint={LINK_HINT} value={block.link} onChange={set("link")} />
        </>
      );
    case "button":
      return (
        <>
          <TextField id="block-label" label="Label" value={block.label} onChange={set("label")} />
          <TextField id="block-url" label="Link" hint={LINK_HINT} value={block.url} onChange={set("url")} />
          <AlignField value={block.align} onChange={set("align")} />
        </>
      );
    case "auction":
      return <AuctionSettings block={block} set={set} />;
    case "discount":
      return (
        <>
          <TextField id="block-badge" label="Large text" value={block.badge} onChange={set("badge")} />
          <TextField id="block-title" label="Title" value={block.title} onChange={set("title")} />
          <RichField id="block-text" label="Details" rows={4} value={block.text} onChange={set("text")} {...rich} />
          <TextField id="block-label" label="Button label" hint="Leave empty for no button." value={block.label} onChange={set("label")} />
          <TextField id="block-url" label="Button link" hint={LINK_HINT} value={block.url} onChange={set("url")} />
        </>
      );
    case "columns":
      return <ColumnsSettings block={block} onChange={onChange} />;
    case "spacer":
      return <TextField id="block-size" label="Height (4 to 80 px)" type="number" min={4} max={80} value={block.size} onChange={set("size")} />;
    case "confirm":
      return <TextField id="block-label" label="Label" hint="The link itself is added when the email is sent." value={block.label} onChange={set("label")} />;
    case "code":
      return <p className="text-sm text-muted-foreground">Shows the member's own 6-digit code. The preview uses a sample.</p>;
    default:
      return <p className="text-sm text-muted-foreground">Nothing to set for this block.</p>;
  }
}

function AuctionSettings({ block, set }) {
  const { data: auctions } = useAdminAuctions();
  // Running and upcoming auctions, plus the one already chosen if it has ended since.
  const choices = auctions.filter((a) => a.id === block.auction_id || (["open", "live"].includes(a.status) && !a.is_test));
  return (
    <>
      <Field id="block-auction" label="Auction" hint="The photo, entry fee and times are filled in when the email is sent.">
        <SelectField id="block-auction" value={block.auction_id || ""} onChange={(e) => set("auction_id")(e.target.value)} className="h-9 w-full">
          <option value="">Choose an auction</option>
          {choices.map((a) => <option key={a.id} value={a.id}>{a.title}</option>)}
        </SelectField>
      </Field>
      <TextField id="block-label" label="Button label" value={block.label} onChange={set("label")} />
    </>
  );
}
