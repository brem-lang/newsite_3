import { useCallback, useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  KeyRound, MailPlus, MoreHorizontal, PauseCircle, Pencil, PlayCircle, Search, ShieldCheck, ShieldOff, Trash2, UserPlus, Users,
} from "lucide-react";
import { toast } from "sonner";
import { base44 } from "@/api/base44Client";
import { useAdminData, useAdminMe, adminUserListQuery, ADMIN_USER_LIST_KEY, adminSection, adminLookups, warmAdmin } from "@/lib/queries/admin";
import { adminKeys } from "@/lib/queries/keys";
import { useDebouncedValue } from "@/lib/useDebouncedValue";
import { logAdminAction } from "@/lib/adminAudit";
import { useI18n } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import AdminPagination from "@/components/admin/AdminPagination";
import EditUserDialog from "@/components/admin/EditUserDialog";
import SetPasswordDialog from "@/components/admin/SetPasswordDialog";
import { useConfirm } from "@/components/admin/ConfirmDialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import SelectField from "@/components/ui/select-field";
import {
  Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogForm, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

const NONE = [];
const FIRST_PAGE = { type: "staff", page: 1, pageSize: 25, search: "" };
const selectCls = "w-full mt-1 h-10 rounded-md border border-input bg-background px-3 text-sm";

const loadRoles = async () => (await base44.entities.Role.list("-level", 200).catch(() => [])) || [];

/** Route loader: the staff list, the roles and the signed-in staff profile. */
export const prefetch = (qc) =>
  warmAdmin(qc, adminUserListQuery(FIRST_PAGE), adminSection(adminKeys.rolesList(), loadRoles), adminLookups.me());

/** One state per staff account, most important first. */
function staffState(u) {
  if (!u.has_access) return "removed";
  if (u.paused) return "suspended";
  if (u.invite_pending) return "invited";
  return "active";
}

const stateStyle = {
  active: "bg-success/15 text-success",
  invited: "bg-warning/15 text-warning",
  suspended: "bg-destructive/15 text-destructive",
  removed: "bg-secondary text-muted-foreground",
};

/**
 * Staff accounts and their roles (super admins only; the server checks too).
 * Customers are on the Participants page: the two never mix.
 */
export default function AdminStaff() {
  const { t } = useI18n();
  const s = t.admin.staff;
  const qc = useQueryClient();
  const me = useAdminMe();
  const confirm = useConfirm();

  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const search = useDebouncedValue(query.trim());
  useEffect(() => { setPage(1); }, [search, pageSize]);

  const staffQuery = useQuery(adminUserListQuery({ type: "staff", page, pageSize, search }));
  const rows = staffQuery.data?.users ?? NONE;
  const total = staffQuery.data?.total ?? 0;
  const { data: roles = NONE } = useAdminData(adminKeys.rolesList(), loadRoles);

  const [invite, setInvite] = useState(null); // { email, role }
  const [roleEdit, setRoleEdit] = useState(null); // { user, role }
  const [editUser, setEditUser] = useState(null);
  const [pwUser, setPwUser] = useState(null);
  const [busy, setBusy] = useState(false);

  const assignable = useMemo(() => roles.filter((r) => r.slug && r.slug !== "super_admin"), [roles]);
  const roleName = (u) => {
    if (u.is_super) return s.superAdmin;
    if (!u.staff_role) return "—";
    return roles.find((r) => r.slug === u.staff_role || r.name === u.staff_role)?.name || u.staff_role;
  };
  const roleInfo = (slug) => assignable.find((r) => r.slug === slug)?.description;

  const reload = useCallback(() => qc.invalidateQueries({ queryKey: ADMIN_USER_LIST_KEY }), [qc]);

  /** Runs one server action; true when it worked. */
  const run = async (fn, payload, message) => {
    setBusy(true);
    try {
      const res = await base44.functions.invoke(fn, payload);
      if (res.data?.error) throw new Error(res.data.error);
      toast.success(typeof message === "function" ? message(res.data) : message);
      reload();
      return true;
    } catch (e) {
      toast.error(e.message || "Error");
      return false;
    } finally {
      setBusy(false);
    }
  };

  const sendInvite = async () => {
    const ok = await run("inviteUser", invite, (data) => (data?.converted ? s.converted : s.invited));
    if (ok) setInvite(null);
  };

  const saveRole = async () => {
    const { user, role } = roleEdit;
    const next = assignable.find((r) => r.slug === role)?.name || role;
    const restoring = !user.has_access;
    const sure = await confirm({
      title: restoring ? s.confirmRestore : s.confirmRole,
      description: `${user.full_name || user.email}: ${roleName(user)} → ${next}`,
      confirmLabel: restoring ? s.restore : s.changeRole,
    });
    if (!sure) return;
    if (await run("setStaffRole", { user_id: user.id, role }, restoring ? s.restored : s.roleChanged)) setRoleEdit(null);
  };

  const removeAccess = async (u) => {
    const sure = await confirm({
      title: s.confirmRemove, description: `${u.full_name || u.email}. ${s.confirmRemoveDesc}`,
      confirmLabel: s.remove, destructive: true,
    });
    if (sure) await run("removeStaffAccess", { user_id: u.id }, s.removed);
  };

  const togglePause = async (u) => {
    const ok = await run("pauseUser", { user_id: u.id, pause: !u.paused }, u.paused ? t.admin.users.unpaused : t.admin.users.paused);
    if (ok) logAdminAction(u.paused ? "user.unpause" : "user.pause", { targetType: "profiles", targetId: u.id, details: u.email });
  };

  const removeAccount = async (u) => {
    const sure = await confirm({
      title: t.admin.users.deleteConfirm, description: u.full_name || u.email, confirmLabel: t.admin.delete, destructive: true,
    });
    if (!sure) return;
    const ok = await run("deleteUser", { user_id: u.id }, t.admin.users.deleted);
    if (ok) logAdminAction("user.delete", { targetType: "profiles", targetId: u.id, details: u.email });
  };

  if (staffQuery.isPending) return null;

  return (
    <div className="space-y-6 admin-fill">
      <div className="admin-page-header flex items-start justify-between gap-3 flex-wrap">
        <div>
          <h1 className="font-heading text-2xl font-bold tracking-tight flex items-center gap-2"><Users className="w-6 h-6" />{s.title}</h1>
          <p className="text-muted-foreground mt-1 text-sm">{s.subtitle}</p>
        </div>
        <Button onClick={() => setInvite({ email: "", role: "" })} className="gap-2"><UserPlus className="w-4 h-4" />{s.invite}</Button>
      </div>

      <div className="relative max-w-md">
        <Search className="absolute start-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
        <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t.admin.users.search} className="ps-9" />
      </div>

      {total === 0 ? (
        <div className="rounded-2xl border border-dashed border-border p-12 text-center text-muted-foreground">
          {staffQuery.error ? staffQuery.error.message : s.empty}
        </div>
      ) : (
        <div className={cn("admin-table-card min-w-0 max-w-full rounded-2xl border border-border bg-card overflow-hidden", staffQuery.isPlaceholderData && "opacity-60")}>
          <div className="admin-table-scroll overflow-x-auto overscroll-x-contain">
            <table className="w-full min-w-[760px] text-sm [&_th]:whitespace-nowrap">
              <thead className="bg-secondary/50 text-muted-foreground">
                <tr>
                  <th className="text-start font-medium px-4 py-3">{t.admin.users.name}</th>
                  <th className="text-start font-medium px-4 py-3">{t.admin.users.role}</th>
                  <th className="text-start font-medium px-4 py-3">{s.status}</th>
                  <th className="text-start font-medium px-4 py-3">{s.lastSignIn}</th>
                  <th className="px-4 py-3" />
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {rows.map((u) => {
                  const state = staffState(u);
                  const locked = u.is_super || u.id === me?.id;
                  return (
                    <tr key={u.id} className="hover:bg-secondary/30">
                      <td className="px-4 py-3">
                        <p className="font-medium">{u.full_name || u.email}{u.id === me?.id && <span className="ms-1.5 text-xs text-muted-foreground">({t.auction.you})</span>}</p>
                        {u.full_name && <p className="text-xs text-muted-foreground">{u.email}</p>}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <span className="inline-flex items-center gap-1.5 font-medium"><ShieldCheck className="w-3.5 h-3.5 text-muted-foreground" />{roleName(u)}</span>
                      </td>
                      <td className="px-4 py-3">
                        <span className={cn("inline-block whitespace-nowrap text-[11px] font-semibold px-2 py-0.5 rounded-full", stateStyle[state])}>{s.states[state]}</span>
                      </td>
                      <td className="px-4 py-3 text-muted-foreground whitespace-nowrap">{u.last_sign_in_at ? new Date(u.last_sign_in_at).toLocaleString("en-GB") : "—"}</td>
                      <td className="px-4 py-3 text-end">
                        {!locked && (
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <Button size="sm" variant="outline" disabled={busy} className="gap-1.5" aria-label={`${s.manage}: ${u.email}`}>
                                <MoreHorizontal className="w-4 h-4" />{s.manage}
                              </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end">
                              <DropdownMenuItem onSelect={() => setRoleEdit({ user: u, role: u.staff_role || "" })}>
                                <ShieldCheck className="w-4 h-4" />{state === "removed" ? s.restore : s.changeRole}
                              </DropdownMenuItem>
                              {state === "invited" && (
                                <DropdownMenuItem onSelect={() => run("inviteUser", { email: u.email, role: u.staff_role }, s.invited)}>
                                  <MailPlus className="w-4 h-4" />{s.resend}
                                </DropdownMenuItem>
                              )}
                              <DropdownMenuItem onSelect={() => setEditUser(u)}><Pencil className="w-4 h-4" />{s.editName}</DropdownMenuItem>
                              {state !== "invited" && state !== "removed" && (
                                <>
                                  <DropdownMenuItem onSelect={() => setPwUser(u)}><KeyRound className="w-4 h-4" />{s.setPassword}</DropdownMenuItem>
                                  <DropdownMenuItem onSelect={() => togglePause(u)}>
                                    {u.paused ? <PlayCircle className="w-4 h-4" /> : <PauseCircle className="w-4 h-4" />}
                                    {u.paused ? t.admin.users.unpause : t.admin.users.pause}
                                  </DropdownMenuItem>
                                </>
                              )}
                              <DropdownMenuSeparator />
                              {state !== "invited" && state !== "removed" ? (
                                <DropdownMenuItem onSelect={() => removeAccess(u)} className="text-destructive focus:text-destructive">
                                  <ShieldOff className="w-4 h-4" />{s.remove}
                                </DropdownMenuItem>
                              ) : (
                                <DropdownMenuItem onSelect={() => removeAccount(u)} className="text-destructive focus:text-destructive">
                                  <Trash2 className="w-4 h-4" />{state === "invited" ? s.cancelInvite : s.deleteAccount}
                                </DropdownMenuItem>
                              )}
                            </DropdownMenuContent>
                          </DropdownMenu>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <AdminPagination page={page} pageSize={pageSize} total={total} onPage={setPage} onPageSize={setPageSize} />
        </div>
      )}

      <Dialog open={!!invite} onOpenChange={(o) => !o && setInvite(null)}>
        <DialogContent>
          <DialogForm onSubmit={(e) => { e.preventDefault(); sendInvite(); }}>
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2"><UserPlus className="w-4 h-4" />{s.invite}</DialogTitle>
              <DialogDescription>{s.inviteHint}</DialogDescription>
            </DialogHeader>
            <div className="grid gap-4">
              <div>
                <Label htmlFor="staff-email">{t.admin.users.inviteEmail}</Label>
                <Input id="staff-email" type="email" required value={invite?.email || ""} onChange={(e) => setInvite({ ...invite, email: e.target.value })} className="mt-1" />
              </div>
              <div>
                <Label htmlFor="staff-role">{t.admin.users.inviteRole}</Label>
                <SelectField id="staff-role" value={invite?.role || ""} onChange={(e) => setInvite({ ...invite, role: e.target.value })} className={selectCls}>
                  <option value="">{s.chooseRole}</option>
                  {assignable.map((r) => <option key={r.id} value={r.slug}>{r.name}</option>)}
                </SelectField>
                {roleInfo(invite?.role) && <p className="text-xs text-muted-foreground mt-1">{roleInfo(invite?.role)}</p>}
              </div>
            </div>
            <DialogFooter>
              <DialogClose asChild><Button variant="outline">{t.admin.cancel}</Button></DialogClose>
              <Button type="submit" disabled={busy || !invite?.email || !invite?.role}>{busy ? t.admin.users.inviting : t.admin.users.inviteSend}</Button>
            </DialogFooter>
          </DialogForm>
        </DialogContent>
      </Dialog>

      <Dialog open={!!roleEdit} onOpenChange={(o) => !o && setRoleEdit(null)}>
        <DialogContent size="sm">
          <DialogForm onSubmit={(e) => { e.preventDefault(); saveRole(); }}>
            <DialogHeader>
              <DialogTitle>{roleEdit?.user?.has_access ? s.changeRole : s.restore}</DialogTitle>
              <DialogDescription>{roleEdit?.user?.full_name || roleEdit?.user?.email}</DialogDescription>
            </DialogHeader>
            <div>
              <Label htmlFor="staff-role-edit">{t.admin.users.role}</Label>
              <SelectField id="staff-role-edit" value={roleEdit?.role || ""} onChange={(e) => setRoleEdit({ ...roleEdit, role: e.target.value })} className={selectCls}>
                <option value="">{s.chooseRole}</option>
                {assignable.map((r) => <option key={r.id} value={r.slug}>{r.name}</option>)}
              </SelectField>
              {roleInfo(roleEdit?.role) && <p className="text-xs text-muted-foreground mt-1">{roleInfo(roleEdit?.role)}</p>}
            </div>
            <DialogFooter>
              <DialogClose asChild><Button variant="outline">{t.admin.cancel}</Button></DialogClose>
              <Button type="submit" disabled={busy || !roleEdit?.role || (roleEdit?.user?.has_access && roleEdit.role === roleEdit.user.staff_role)}>
                {busy ? t.admin.saving : t.admin.save}
              </Button>
            </DialogFooter>
          </DialogForm>
        </DialogContent>
      </Dialog>

      <EditUserDialog user={editUser} staff open={!!editUser} onOpenChange={(o) => !o && setEditUser(null)} onSaved={reload} />
      <SetPasswordDialog user={pwUser} open={!!pwUser} onOpenChange={(o) => !o && setPwUser(null)} />
    </div>
  );
}
