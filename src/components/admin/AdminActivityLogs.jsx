import React from "react";
import AdminCrudTable, { prefetchCrud } from "./AdminCrudTable";

// Newest first comes from AdminCrudTable's default sort (-created_date).
const fields = [
  { key: "created_date", label: { en: "Date" }, type: "datetime", searchable: false },
  { key: "action", label: { en: "Action" }, required: true },
  { key: "actor_name", label: { en: "Actor" } },
  { key: "source", label: { en: "Source" } },
  { key: "target_type", label: { en: "Target type" } },
  { key: "target_id", label: { en: "Target ID" } },
  { key: "details", label: { en: "Details" }, type: "textarea" },
];

export const prefetch = prefetchCrud("ActivityLog");

export default function AdminActivityLogs() {
  return (
    // An audit trail is read-only: no hand-made, edited or deleted entries.
    <AdminCrudTable
      entity="ActivityLog"
      title={{ en: "Activity logs" }}
      subtitle={{ en: "Audit trail of admin and system actions, newest first." }}
      addLabel={{ en: "Log entry" }}
      emptyLabel={{ en: "No activity logged yet." }}
      fields={fields}
      readOnly
    />
  );
}
