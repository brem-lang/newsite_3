import React, { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Plus, Pencil, Trash2, Search } from "lucide-react";
import { base44 } from "@/api/base44Client";
import { useAdminData, adminSection, warmAdmin } from "@/lib/queries/admin";
import { adminKeys, configKeys } from "@/lib/queries/keys";
import { useI18n } from "@/lib/i18n";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogForm } from "@/components/ui/dialog";
import { toast } from "sonner";
import { useConfirm } from "@/components/admin/ConfirmDialog";
import { cn } from "@/lib/utils";
import { CATEGORY_ICONS, CategoryIcon, DEFAULT_CATEGORY_ICON } from "@/lib/categoryIcons";

const slugify = (s) => s.toLowerCase().trim().replace(/[^\w\u0600-\u06FF\s-]/g, "").replace(/\s+/g, "-");

const NONE = [];

const loadSection = async () => (await base44.entities.Category.list("sort_order", 200)) || [];

/** Route loader: everything this panel paints, before it opens. */
export const prefetch = (qc) => warmAdmin(qc, adminSection(adminKeys.categories(), loadSection));

export default function AdminCategories() {
  const { t } = useI18n();
  const askConfirm = useConfirm();
  const qc = useQueryClient();
  const { data: items = NONE, isPending: loading, refresh } = useAdminData(adminKeys.categories(), loadSection);
  // Also refresh the site-wide category list (auction form, filters) so edits show without a reload.
  const load = () => { refresh(); qc.invalidateQueries({ queryKey: configKeys.categories() }); };
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [form, setForm] = useState({ name: "", slug: "", color: "#3b82f6", icon: DEFAULT_CATEGORY_ICON, description: "", sort_order: 0, active: true });


  const openNew = () => { setEditing(null); setForm({ name: "", slug: "", color: "#3b82f6", icon: DEFAULT_CATEGORY_ICON, description: "", sort_order: 0, active: true }); setOpen(true); };
  const openEdit = (it) => {
    setEditing(it);
    setForm({ name: it.name || "", slug: it.slug || "", color: it.color || "#3b82f6", icon: it.icon || "", description: it.description || "", sort_order: it.sort_order || 0, active: it.active !== false });
    setOpen(true);
  };
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));

  const handleDelete = async (it) => {
    if (!(await askConfirm({ title: t.admin.confirm.deleteCategory, description: t.admin.confirm.cannotUndo, confirmLabel: t.admin.confirm.delete, destructive: true }))) return;
    try {
      await base44.entities.Category.delete(it.id);
      toast.success(t.admin.categories.deleted);
      load();
    } catch (e) { toast.error(e.message || "Error"); }
  };

  const handleSave = async () => {
    if (!form.name.trim()) { toast.error(t.admin.categories.emptyName); return; }
    try {
      const payload = {
        ...form,
        slug: form.slug.trim() || slugify(form.name),
        sort_order: Number(form.sort_order) || 0
      };
      if (editing) { await base44.entities.Category.update(editing.id, payload); toast.success(t.admin.categories.saved); }
      else { await base44.entities.Category.create(payload); toast.success(t.admin.categories.added); }
      setOpen(false); load();
    } catch (e) { toast.error(e.message || "Error"); }
  };

  const term = query.trim().toLowerCase();
  const shown = term
    ? items.filter((it) => [it.name, it.slug, it.description].some((v) => String(v || "").toLowerCase().includes(term)))
    : items;

  return (
    // admin-fill / admin-table-card: the table fills the visible height (src/styles.css).
    <div className="space-y-4 admin-fill">
      <div className="admin-page-header flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[200px] max-w-sm">
          <Search className="absolute start-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
          <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={"Search…"} className="h-9 rounded-lg ps-9" />
        </div>
        <span className="text-xs text-muted-foreground tabular-nums">{shown.length} {shown.length === 1 ? "category" : "categories"}</span>
        <Button size="sm" onClick={openNew} className="ms-auto gap-1.5 px-4 text-xs"><Plus className="w-3.5 h-3.5" /> {t.admin.categories.new}</Button>
      </div>

      {loading ? null : (
        <div className="admin-table-card rounded-2xl border border-border bg-card overflow-hidden">
          <div className="admin-table-scroll">
            <table className="w-full text-sm">
              <thead className="bg-secondary/50 text-muted-foreground">
                <tr>
                  <th className="text-start font-medium px-4 py-3">{t.admin.categories.name}</th>
                  <th className="text-start font-medium px-4 py-3 hidden sm:table-cell">{t.admin.categories.slug}</th>
                  <th className="text-start font-medium px-4 py-3 hidden lg:table-cell">{t.admin.categories.description}</th>
                  <th className="text-start font-medium px-4 py-3 hidden md:table-cell">{t.admin.categories.sortOrder}</th>
                  <th className="text-start font-medium px-4 py-3">{t.admin.categories.active}</th>
                  <th className="text-end font-medium px-4 py-3">{t.admin.actions}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {shown.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="p-10 text-center text-muted-foreground">
                      {items.length === 0 ? t.admin.categories.noCategories : "No categories match your search."}
                    </td>
                  </tr>
                ) : shown.map((it) => (
                  <tr key={it.id} className="hover:bg-secondary/30">
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="w-9 h-9 rounded-lg grid place-items-center shrink-0" style={{ backgroundColor: (it.color || "#3b82f6") + "22", color: it.color || "#3b82f6" }}>
                          <CategoryIcon icon={it.icon} className="w-4 h-4" />
                        </div>
                        <span className="font-medium truncate">{it.name}</span>
                      </div>
                    </td>
                    <td className="px-4 py-3 text-muted-foreground font-mono text-xs hidden sm:table-cell">{it.slug}</td>
                    <td className="px-4 py-3 text-muted-foreground hidden lg:table-cell max-w-[320px] truncate">{it.description || "—"}</td>
                    <td className="px-4 py-3 tabular-nums hidden md:table-cell">{it.sort_order ?? 0}</td>
                    <td className="px-4 py-3">
                      <span className={cn("text-xs font-semibold px-2.5 py-1 rounded-full whitespace-nowrap", it.active !== false ? "bg-success/15 text-success" : "bg-muted text-muted-foreground")}>
                        {it.active !== false ? "Active" : "Inactive"}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex justify-end gap-1">
                        <Button variant="ghost" size="iconSm" onClick={() => openEdit(it)} aria-label={t.admin.edit}><Pencil className="w-4 h-4" /></Button>
                        <Button variant="ghost" size="iconSm" onClick={() => handleDelete(it)} className="text-destructive" aria-label={t.admin.confirm.delete}><Trash2 className="w-4 h-4" /></Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogForm onSubmit={(e) => { e.preventDefault(); handleSave(); }}>
            <DialogHeader><DialogTitle>{editing ? t.admin.edit : t.admin.categories.new}</DialogTitle></DialogHeader>
            <div className="grid gap-4">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="category-f1">{t.admin.categories.name}</Label>
                  <Input id="category-f1" value={form.name} onChange={(e) => set("name", e.target.value)} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="category-f2">{t.admin.categories.slug}</Label>
                  <Input id="category-f2" value={form.slug} onChange={(e) => set("slug", e.target.value)} placeholder="auto" />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="category-color">{t.admin.categories.color}</Label>
                  <div className="flex gap-2">
                    <input type="color" aria-label={t.admin.categories.color} value={form.color} onChange={(e) => set("color", e.target.value)} className="h-9 w-12 rounded-md border border-input bg-background cursor-pointer" />
                    <Input id="category-color" value={form.color} onChange={(e) => set("color", e.target.value)} className="flex-1" />
                  </div>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="category-f4">{t.admin.categories.sortOrder}</Label>
                  <Input id="category-f4" type="number" value={form.sort_order} onChange={(e) => set("sort_order", e.target.value)} />
                </div>
                <div className="flex items-end pb-2">
                  <div className="flex items-center gap-2">
                    <Switch checked={form.active} onCheckedChange={(v) => set("active", v)} />
                    <span className="text-sm">{t.admin.categories.active}</span>
                  </div>
                </div>
              </div>
              <div className="space-y-1.5">
                <Label id="category-icon-label">{t.admin.categories.icon}</Label>
                <div role="radiogroup" aria-labelledby="category-icon-label" className="grid grid-cols-9 gap-1.5">
                  {Object.keys(CATEGORY_ICONS).map((name) => {
                    const selected = form.icon === name;
                    return (
                      <button
                        key={name}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        aria-label={name}
                        title={name}
                        onClick={() => set("icon", name)}
                        className={cn(
                          "aspect-square rounded-lg border grid place-items-center transition-colors",
                          selected ? "border-transparent" : "border-border text-muted-foreground hover:text-foreground hover:bg-muted"
                        )}
                        style={selected ? { backgroundColor: form.color + "22", color: form.color, borderColor: form.color } : undefined}
                      >
                        <CategoryIcon icon={name} className="w-4 h-4" />
                      </button>
                    );
                  })}
                </div>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="category-f5">{t.admin.categories.description}</Label>
                <Textarea id="category-f5" rows={2} value={form.description} onChange={(e) => set("description", e.target.value)} />
              </div>
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setOpen(false)}>{t.admin.cancel}</Button>
              <Button type="submit">{t.admin.save}</Button>
            </DialogFooter>
          </DialogForm>
        </DialogContent>
      </Dialog>
    </div>
  );
}