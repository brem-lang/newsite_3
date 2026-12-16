import React, { useState } from "react";
import { Check, Download, Flag, Pencil, Plus, RefreshCw, RotateCcw, Search, Trash2, X } from "lucide-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { fetchAllRows, firstPage, useAdminPage, warmAdmin } from "@/lib/queries/admin";
import { adminKeys } from "@/lib/queries/keys";
import {
  REPORT_STATUSES, REPORT_TYPES, reportCountsQuery, reportFilters, reportPageQuery,
  useDeleteReport, useSaveReport,
} from "@/lib/queries/reports";
import { useDebouncedValue } from "@/lib/useDebouncedValue";
import { useI18n } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import AdminPagination from "@/components/admin/AdminPagination";
import { useConfirm, useDiscardGuard } from "@/components/admin/ConfirmDialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogForm, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import SelectField from "@/components/ui/select-field";
import { Textarea } from "@/components/ui/textarea";

const STATUS_CLS = {
  open: "bg-warning/15 text-warning",
  resolved: "bg-success/15 text-success",
  dismissed: "bg-secondary text-muted-foreground",
};
const DATE = { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" };
const shortDate = (v) => new Date(v).toLocaleString("en-GB", DATE);
const itemOf = (report) => report.target_title || report.target_id || "—";

/** Route loader: the status counts and the first page. */
export const prefetch = (qc) => warmAdmin(qc, reportCountsQuery(), reportPageQuery(firstPage(reportFilters())));

const CSV_COLUMNS = ["created_date", "target_type", "target_title", "target_id", "reporter_name", "reason", "status", "resolution_note"];
const csvCell = (v) => {
  // A spreadsheet would run text starting with = + - @ as a formula.
  const s = String(v ?? "").replace(/^[=+\-@\t\r]/, "'$&");
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
function downloadCsv(rows) {
  const lines = [CSV_COLUMNS, ...rows.map((row) => CSV_COLUMNS.map((c) => row[c]))];
  const csv = lines.map((line) => line.map(csvCell).join(",")).join("\n");
  const url = URL.createObjectURL(new Blob(["\uFEFF", csv], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = "reports.csv";
  a.click();
  URL.revokeObjectURL(url);
}

/** Admin → Reports: reported auctions, users and bids. Opening one shows the reason and the decision. */
export default function AdminReports() {
  const { t } = useI18n();
  const r = t.admin.reports;
  const qc = useQueryClient();
  const confirm = useConfirm();
  const [status, setStatus] = useState("all");
  const [type, setType] = useState("all");
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(null); // the report being read
  const [editing, setEditing] = useState(null); // the report in the form ({} = new)
  const [exporting, setExporting] = useState(false);
  const term = useDebouncedValue(query.trim());

  const filters = reportFilters({ status, type, term });
  const table = useAdminPage("Report", adminKeys.reportsPage, filters);
  const { data: counts } = useQuery(reportCountsQuery());
  const saveReport = useSaveReport();
  const deleteReport = useDeleteReport();

  const filtered = !!term || type !== "all" || status !== "all";
  const busy = saveReport.isPending || deleteReport.isPending;

  const save = async (values, message) => {
    try {
      await saveReport.mutateAsync(values);
      toast.success(message);
      setActive(null);
      setEditing(null);
    } catch (e) {
      toast.error(e.message || "Error");
    }
  };

  const remove = async (report) => {
    const c = t.admin.confirm;
    if (!(await confirm({ title: r.deleteTitle, description: c.cannotUndo, confirmLabel: c.delete, destructive: true }))) return;
    try {
      await deleteReport.mutateAsync(report);
      toast.success(r.deleted);
      setActive(null);
    } catch (e) {
      toast.error(e.message || "Error");
    }
  };

  const exportCsv = async () => {
    setExporting(true);
    try {
      downloadCsv(await fetchAllRows("Report", filters));
    } catch (e) {
      toast.error(e.message || "Error");
    } finally {
      setExporting(false);
    }
  };

  return (
    // admin-fill / admin-table-card: the table fills the visible height (src/styles.css).
    <div className="space-y-3 admin-fill">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-[200px] max-w-sm flex-1">
          <Search className="absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={r.search} aria-label={r.search} className="h-9 rounded-lg ps-9" />
        </div>
        <SelectField value={type} onChange={(e) => setType(e.target.value)} aria-label={r.type} className="h-9 w-36">
          <option value="all">{r.allTypes}</option>
          {REPORT_TYPES.map((id) => <option key={id} value={id}>{r.types[id]}</option>)}
        </SelectField>
        <div role="group" aria-label={r.status} className="flex flex-wrap gap-2">
          {["all", ...REPORT_STATUSES].map((id) => (
            <Button key={id} size="sm" variant={status === id ? "default" : "outline"} aria-pressed={status === id} onClick={() => setStatus(id)} className="gap-1.5 px-4 text-xs">
              {r.statuses[id]} <span className="tabular-nums opacity-70">{counts?.[id] ?? "—"}</span>
            </Button>
          ))}
        </div>
        <div className="ms-auto flex flex-wrap items-center gap-2">
          <Button
            variant="outline" size="iconSm" title={r.refresh} aria-label={r.refresh}
            onClick={() => qc.invalidateQueries({ queryKey: adminKeys.reportsAll() })}
          >
            <RefreshCw className={cn("h-4 w-4", table.isFetching && "animate-spin")} aria-hidden="true" />
          </Button>
          <Button variant="outline" size="sm" onClick={exportCsv} disabled={!table.total || exporting} className="gap-1.5 px-4 text-xs">
            <Download className="h-3.5 w-3.5" aria-hidden="true" /> CSV
          </Button>
          <Button size="sm" onClick={() => setEditing({})} className="gap-1.5 px-4 text-xs">
            <Plus className="h-3.5 w-3.5" aria-hidden="true" /> {r.add}
          </Button>
        </div>
      </div>

      <div className={cn("admin-table-card overflow-hidden rounded-2xl border border-border bg-card", table.isPlaceholderData && "opacity-60")}>
        <div className="admin-table-scroll">
          <table className="w-full text-sm">
            <thead>
              <tr>
                <th className="text-start">{r.item}</th>
                <th className="hidden text-start md:table-cell">{r.type}</th>
                <th className="hidden text-start sm:table-cell">{r.reporter}</th>
                <th className="text-start">{r.status}</th>
                <th className="hidden text-start lg:table-cell">{r.received}</th>
                <th className="hidden text-end xl:table-cell">{t.admin.actions}</th>
              </tr>
            </thead>
            <tbody>
              {table.isPending ? null : table.error ? (
                <tr>
                  <td colSpan={6} className="p-10 text-center text-muted-foreground">
                    <p className="mb-3">{r.loadError}</p>
                    <Button variant="outline" size="sm" onClick={() => table.refetch()}>{r.retry}</Button>
                  </td>
                </tr>
              ) : !table.rows.length ? (
                <tr>
                  <td colSpan={6} className="p-10 text-center text-muted-foreground">
                    <Flag className="mx-auto mb-3 h-8 w-8 opacity-30" aria-hidden="true" />
                    {filtered ? r.noMatch : r.empty}
                  </td>
                </tr>
              ) : table.rows.map((row) => (
                <tr key={row.id} onClick={() => setActive(row)} className="cursor-pointer hover:bg-secondary/30">
                  <td className="w-full max-w-0">
                    <button type="button" onClick={(e) => { e.stopPropagation(); setActive(row); }} className="block max-w-full truncate text-start font-medium hover:text-accent hover:underline">
                      {itemOf(row)}
                    </button>
                    <p className="truncate text-xs text-muted-foreground">{row.reason}</p>
                  </td>
                  <td className="hidden whitespace-nowrap md:table-cell">{r.types[row.target_type] || row.target_type}</td>
                  <td className="hidden sm:table-cell"><p className="max-w-[180px] truncate">{row.reporter_name || "—"}</p></td>
                  <td><StatusBadge status={row.status} /></td>
                  <td className="hidden whitespace-nowrap text-muted-foreground lg:table-cell">{shortDate(row.created_date)}</td>
                  <td className="hidden text-end xl:table-cell">
                    <Button size="sm" variant="outline" onClick={(e) => { e.stopPropagation(); setActive(row); }} aria-label={`${r.review}: ${itemOf(row)}`}>
                      {r.review}
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <AdminPagination {...table.pagination} />
      </div>

      <ReviewDialog
        report={active} busy={busy} onClose={() => setActive(null)} onSave={save} onDelete={remove}
        onEdit={(report) => { setActive(null); setEditing(report); }}
      />
      <EditDialog report={editing} busy={busy} onClose={() => setEditing(null)} onSave={save} />
    </div>
  );
}

function StatusBadge({ status }) {
  const { t } = useI18n();
  return (
    <span className={cn("inline-block whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-semibold", STATUS_CLS[status] || "bg-secondary")}>
      {t.admin.reports.statuses[status] || status}
    </span>
  );
}

/** One report: what was reported and why, a staff note, and the decision. */
function ReviewDialog({ report, onClose, ...props }) {
  const { markDirty, guard } = useDiscardGuard(!!report);
  return (
    <Dialog open={!!report} onOpenChange={guard((open) => !open && onClose())}>
      {report && <Review key={report.id} report={report} onChange={markDirty} {...props} />}
    </Dialog>
  );
}

function Review({ report, busy, onChange, onSave, onEdit, onDelete }) {
  const { t } = useI18n();
  const r = t.admin.reports;
  const [note, setNote] = useState(report.resolution_note || "");
  const noteChanged = note.trim() !== (report.resolution_note || "");
  const decide = (status, message) => onSave({ id: report.id, status, resolution_note: note.trim() }, message);

  return (
    <DialogContent size="lg" onChange={onChange}>
      <DialogHeader>
        <DialogTitle className="break-words">{itemOf(report)}</DialogTitle>
      </DialogHeader>
      <div className="grid gap-4">
        <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-sm sm:grid-cols-4">
          <Detail name={r.status}><StatusBadge status={report.status} /></Detail>
          <Detail name={r.type}>{r.types[report.target_type] || report.target_type}</Detail>
          <Detail name={r.reporter}>{report.reporter_name || "—"}</Detail>
          <Detail name={r.received}>{shortDate(report.created_date)}</Detail>
          {report.target_id && (
            <Detail name={r.itemId} className="col-span-2 sm:col-span-4">
              <span className="break-all font-mono text-xs">{report.target_id}</span>
            </Detail>
          )}
        </dl>
        <section className="rounded-xl border border-border bg-secondary/30 p-4">
          <p className="text-xs text-muted-foreground">{r.reason}</p>
          <p className="mt-1 max-h-64 overflow-y-auto whitespace-pre-line break-words text-sm">{report.reason}</p>
        </section>
        <div className="space-y-1.5">
          <Label htmlFor="report-note">{r.note}</Label>
          <Textarea id="report-note" rows={3} value={note} onChange={(e) => setNote(e.target.value)} placeholder={r.notePlaceholder} aria-describedby="report-note-hint" />
          <p id="report-note-hint" className="text-xs text-muted-foreground">{r.noteHint}</p>
        </div>
      </div>
      <DialogFooter className="flex-wrap gap-2 sm:gap-2">
        <div className="flex gap-2 sm:me-auto">
          <Button size="sm" variant="ghost" onClick={() => onDelete(report)} disabled={busy} className="gap-1.5 text-destructive hover:text-destructive">
            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" /> {t.admin.confirm.delete}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => onEdit(report)} disabled={busy || noteChanged} className="gap-1.5">
            <Pencil className="h-3.5 w-3.5" aria-hidden="true" /> {r.edit}
          </Button>
        </div>
        {report.status === "open" ? (
          <>
            <Button size="sm" variant="outline" onClick={() => decide("dismissed", r.dismissedDone)} disabled={busy} className="gap-1.5">
              <X className="h-3.5 w-3.5" aria-hidden="true" /> {r.dismiss}
            </Button>
            <Button size="sm" onClick={() => decide("resolved", r.resolvedDone)} disabled={busy} className="gap-1.5">
              <Check className="h-3.5 w-3.5" aria-hidden="true" /> {r.resolve}
            </Button>
          </>
        ) : (
          <>
            <Button size="sm" variant="outline" onClick={() => decide("open", r.reopenedDone)} disabled={busy} className="gap-1.5">
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" /> {r.reopen}
            </Button>
            <Button size="sm" onClick={() => decide(report.status, r.saved)} disabled={busy || !noteChanged}>{r.saveNote}</Button>
          </>
        )}
      </DialogFooter>
    </DialogContent>
  );
}

function Detail({ name, className, children }) {
  return (
    <div className={className}>
      <dt className="mb-1 text-xs text-muted-foreground">{name}</dt>
      <dd className="break-words">{children}</dd>
    </div>
  );
}

/** Adds a report (`{}`) or corrects the details of an existing one. */
function EditDialog({ report, onClose, ...props }) {
  const { markDirty, guard } = useDiscardGuard(!!report);
  const close = guard((open) => !open && onClose());
  return (
    <Dialog open={!!report} onOpenChange={close}>
      {report && <EditForm key={report.id || "new"} report={report} onDirty={markDirty} onCancel={() => close(false)} {...props} />}
    </Dialog>
  );
}

function EditForm({ report, busy, onDirty, onCancel, onSave }) {
  const { t } = useI18n();
  const r = t.admin.reports;
  const [form, setForm] = useState({
    target_type: report.target_type || "auction",
    target_title: report.target_title || "",
    target_id: report.target_id || "",
    reporter_name: report.reporter_name || "",
    reason: report.reason || "",
  });
  const field = (key) => ({
    id: `report-${key}`,
    value: form[key],
    onChange: (e) => {
      const { value } = e.target;
      onDirty();
      setForm((f) => ({ ...f, [key]: value }));
    },
  });

  const submit = (e) => {
    e.preventDefault();
    const values = Object.fromEntries(Object.entries(form).map(([k, v]) => [k, v.trim()]));
    if (!values.target_title || !values.reason) {
      toast.error(r.required);
      return;
    }
    if (report.id) onSave({ id: report.id, ...values }, r.saved);
    else onSave({ ...values, status: "open", resolution_note: "" }, r.added);
  };

  return (
    <DialogContent>
      <DialogForm onSubmit={submit}>
        <DialogHeader>
          <DialogTitle>{report.id ? r.editTitle : r.add}</DialogTitle>
        </DialogHeader>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="report-target_type">{r.type}</Label>
            <SelectField {...field("target_type")} className="w-full">
              {REPORT_TYPES.map((id) => <option key={id} value={id}>{r.types[id]}</option>)}
            </SelectField>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="report-reporter_name">{r.reporter}</Label>
            <Input {...field("reporter_name")} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="report-target_title">{r.item} *</Label>
            <Input {...field("target_title")} placeholder={r.itemPlaceholder} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="report-target_id">{r.itemId}</Label>
            <Input {...field("target_id")} />
          </div>
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="report-reason">{r.reason} *</Label>
            <Textarea rows={4} {...field("reason")} />
          </div>
        </div>
        <DialogFooter>
          <Button type="button" size="sm" variant="outline" onClick={onCancel}>{t.common.cancel}</Button>
          <Button type="submit" size="sm" disabled={busy}>{busy ? t.admin.saving : report.id ? t.admin.save : r.add}</Button>
        </DialogFooter>
      </DialogForm>
    </DialogContent>
  );
}
