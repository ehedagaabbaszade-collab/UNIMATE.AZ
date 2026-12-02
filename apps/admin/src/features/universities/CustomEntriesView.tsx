"use client";

import { Badge, Button, Select } from "@unimate/ui";
import { useI18n } from "@unimate/i18n/react";
import { useState } from "react";
import { Async, DataTable, Pager, useActDialog, useAdminApi, type Column } from "../../components/kit";
import type { CustomAcademicRow } from "../../lib/rpc";
import { useAsync } from "../../lib/use-async";

const STATES = ["pending", "merged", "rejected"] as const;

/** Students' own universities/majors: approve as official, merge into an official entry, or reject (hide from others). */
export function CustomEntriesView() {
  const { t, dateTime } = useI18n();
  const api = useAdminApi();
  const [state, setState] = useState<(typeof STATES)[number]>("pending");
  const [page, setPage] = useState(0);
  const [target, setTarget] = useState<Record<"university" | "major", string>>({ university: "", major: "" });
  const list = useAsync(() => api.customAcademic(state, page), [state, page]);
  const unis = useAsync(() => api.mergeTargets("university"), []);
  const majors = useAsync(() => api.mergeTargets("major"), []);
  const { open, dialog } = useActDialog(list.reload);

  const act = (r: CustomAcademicRow, action: "approve" | "reject" | "merge") =>
    open({
      title: action === "approve" ? t("admin.universities.custom.approveTitle") : action === "reject" ? t("admin.universities.custom.rejectTitle") : t("admin.universities.custom.mergeTitle"),
      body: action === "approve" ? t("admin.universities.custom.approveBody") : action === "reject" ? t("admin.universities.custom.rejectBody") : t("admin.universities.custom.mergeBody"),
      confirm: action === "approve" ? t("admin.universities.custom.approve") : action === "reject" ? t("admin.universities.custom.reject") : t("admin.universities.custom.merge"),
      danger: action === "reject",
      run: async (reason) => {
        await api.reviewCustomAcademic(r.entity, r.id, action, action === "merge" ? target[r.entity] : null, reason);
      },
    });

  const options = (e: "university" | "major") => (e === "university" ? unis : majors).data ?? [];
  const columns: Column<CustomAcademicRow>[] = [
    { key: "name", header: t("admin.universities.custom.colName"), cell: (r) => <strong>{r.name}</strong> },
    {
      key: "kind",
      header: t("admin.universities.custom.colKind"),
      cell: (r) => (
        <>
          <Badge tone="neutral">{t(r.entity === "university" ? "admin.universities.custom.kindUniversity" : "admin.universities.custom.kindMajor")}</Badge>
          {r.parent_name ? <div>{r.parent_name}</div> : null}
        </>
      ),
    },
    { key: "creator", header: t("admin.universities.custom.colCreator"), cell: (r) => r.first_creator ?? t("admin.common.none") },
    { key: "creators", header: t("admin.universities.custom.colCreators"), cell: (r) => r.creator_count },
    { key: "profiles", header: t("admin.universities.custom.colProfiles"), cell: (r) => r.profile_count },
    { key: "created", header: t("admin.universities.custom.colCreated"), cell: (r) => (r.created_at ? dateTime(r.created_at, { dateStyle: "medium", timeStyle: "short" }) : t("admin.common.none")) },
    {
      key: "act",
      header: t("admin.common.actions"),
      cell: (r) =>
        r.review_status === "merged" ? null : (
          <span className="row">
            <Button size="sm" onClick={() => act(r, "approve")}>{t("admin.universities.custom.approve")}</Button>
            <Select
              label={t("admin.universities.custom.mergeInto")}
              value={target[r.entity]}
              onChange={(e) => setTarget((p) => ({ ...p, [r.entity]: e.target.value }))}
            >
              <option value="">{t("admin.universities.custom.mergeNone")}</option>
              {options(r.entity).map((o) => (
                <option key={o.id} value={o.id}>{o.name}</option>
              ))}
            </Select>
            <Button size="sm" variant="secondary" disabled={!target[r.entity]} onClick={() => act(r, "merge")}>{t("admin.universities.custom.merge")}</Button>
            {r.review_status !== "rejected" ? (
              <Button size="sm" variant="danger" onClick={() => act(r, "reject")}>{t("admin.universities.custom.reject")}</Button>
            ) : null}
          </span>
        ),
    },
  ];
  return (
    <>
      <p>{t("admin.universities.custom.hint")}</p>
      <div style={{ maxWidth: 260, marginBottom: "var(--space-4)" }}>
        <Select
          label={t("admin.universities.custom.stateLabel")}
          value={state}
          onChange={(e) => {
            setState(STATES.find((s) => s === e.target.value) ?? "pending");
            setPage(0);
          }}
        >
          {STATES.map((s) => (
            <option key={s} value={s}>{s === "pending" ? t("admin.universities.custom.statePending") : s === "merged" ? t("admin.universities.custom.stateMerged") : t("admin.universities.custom.stateRejected")}</option>
          ))}
        </Select>
      </div>
      <Async state={list} isEmpty={(d) => d.rows.length === 0}>
        {(d) => (
          <>
            <DataTable caption={t("admin.universities.custom.tab")} columns={columns} rows={d.rows} rowKey={(r) => `${r.entity}:${r.id}`} />
            <Pager page={page} total={d.total} onPage={setPage} />
          </>
        )}
      </Async>
      {dialog}
    </>
  );
}
