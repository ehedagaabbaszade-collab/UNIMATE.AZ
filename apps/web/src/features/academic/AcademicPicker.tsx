"use client";

import { Button, Input, Select } from "@unimate/ui";
import { useState } from "react";
import { useAsync, unwrap } from "@/lib/use-async";
import { getBrowserClient } from "@/lib/supabase/browser";
import type { Faculty, Major, University } from "@/lib/db";
import { useT } from "@unimate/i18n/react";
import { groupInstitutions, institutionLabel } from "./institutions";

export interface AcademicValue {
  universityId: string;
  facultyId: string;
  majorId: string;
}

/** University -> faculty -> major cascade backed by the real tables. Empty tables render honest hints, never fake rows. */
export function AcademicPicker({
  value,
  onChange,
  errors,
  showMajor = true,
}: {
  value: AcademicValue;
  onChange: (v: AcademicValue) => void;
  errors?: Partial<Record<keyof AcademicValue, string>>;
  showMajor?: boolean;
}) {
  const t = useT();
  const [add, setAdd] = useState<null | "uni" | "major">(null);
  const [f1, setF1] = useState("");
  const [f2, setF2] = useState("");
  const [busy, setBusy] = useState(false);
  const [addErr, setAddErr] = useState<string | undefined>();
  const unis = useAsync<University[]>(async () => unwrap(await getBrowserClient().from("universities").select("id,name,short_name,city,institution_type,affiliated_with").order("name")), []);
  const groups = groupInstitutions(unis.data ?? []);
  const faculties = useAsync<Faculty[]>(
    async () => unwrap(await getBrowserClient().from("faculties").select("id,university_id,name").eq("university_id", value.universityId).order("name")),
    [value.universityId],
    !!value.universityId,
  );
  const majors = useAsync<Major[]>(
    async () => unwrap(await getBrowserClient().from("majors").select("id,faculty_id,name,degree_level").eq("faculty_id", value.facultyId).order("name")),
    [value.facultyId],
    !!value.facultyId,
  );

  const reset = () => {
    setAdd(null);
    setF1("");
    setF2("");
    setAddErr(undefined);
  };
  /** Custom entries go through SECURITY DEFINER RPCs (validated, deduped, rate-limited server-side). */
  const submit = async () => {
    setBusy(true);
    setAddErr(undefined);
    try {
      const sb = getBrowserClient();
      if (add === "uni") {
        const { data, error } = await sb.rpc("add_custom_university", { p_name: f1 });
        if (error || !data) throw error ?? new Error("empty");
        unis.reload();
        onChange({ universityId: String(data), facultyId: "", majorId: "" });
      } else {
        const { data, error } = await sb.rpc("add_custom_major", { p_university: value.universityId, p_faculty: f1, p_major: f2 });
        if (error || !data) throw error ?? new Error("empty");
        const maj = await sb.from("majors").select("faculty_id").eq("id", String(data)).limit(1);
        faculties.reload();
        majors.reload();
        onChange({ ...value, facultyId: (maj.data?.[0] as { faculty_id?: string } | undefined)?.faculty_id ?? "", majorId: String(data) });
      }
      reset();
    } catch {
      setAddErr(t("auth.universityAddFailed"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="stack">
      <Select
        label={t("auth.university")}
        hint={unis.data && unis.data.length === 0 ? t("auth.noUniversities") : t("auth.universityHint")}
        value={value.universityId}
        error={errors?.universityId}
        disabled={unis.loading}
        onChange={(e) => onChange({ universityId: e.target.value, facultyId: "", majorId: "" })}
      >
        <option value="">{t("common.select")}</option>
        {groups.universities.length > 0 ? (
          <optgroup label={t("auth.universityGroup")}>
            {groups.universities.map((u) => (
              <option key={u.id} value={u.id}>
                {institutionLabel(u)}
              </option>
            ))}
          </optgroup>
        ) : null}
        {groups.colleges.length > 0 ? (
          <optgroup label={t("auth.collegeGroup")}>
            {groups.colleges.map((u) => (
              <option key={u.id} value={u.id}>
                {institutionLabel(u)}
              </option>
            ))}
          </optgroup>
        ) : null}
      </Select>
      {add === "uni" ? (
        <div className="stack">
          <Input label={t("auth.universityAddName")} value={f1} maxLength={120} error={addErr} onChange={(e) => setF1(e.target.value)} />
          <div className="row">
            <Button type="button" loading={busy} disabled={f1.trim().length < 3} onClick={submit}>{t("auth.universityAddCta")}</Button>
            <Button type="button" variant="ghost" onClick={reset}>{t("common.cancel")}</Button>
          </div>
        </div>
      ) : (
        <Button type="button" variant="ghost" onClick={() => { reset(); setAdd("uni"); }}>{t("auth.universityAdd")}</Button>
      )}
      {showMajor && value.universityId ? (
        <>
          <Select
            label={t("auth.faculty")}
            hint={faculties.data && faculties.data.length === 0 ? t("auth.noFaculties") : undefined}
            value={value.facultyId}
            disabled={faculties.loading || !faculties.data?.length}
            onChange={(e) => onChange({ ...value, facultyId: e.target.value, majorId: "" })}
          >
            <option value="">{t("common.select")}</option>
            {faculties.data?.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </Select>
          {value.facultyId ? (
            <Select
              label={t("auth.major")}
              hint={majors.data && majors.data.length === 0 ? t("auth.noMajors") : undefined}
              value={value.majorId}
              error={errors?.majorId}
              disabled={majors.loading || !majors.data?.length}
              onChange={(e) => onChange({ ...value, majorId: e.target.value })}
            >
              <option value="">{t("common.select")}</option>
              {majors.data?.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </Select>
          ) : null}
          {add === "major" ? (
            <div className="stack">
              <Input label={t("auth.facultyAddName")} value={f1} maxLength={120} onChange={(e) => setF1(e.target.value)} />
              <Input label={t("auth.majorAddName")} value={f2} maxLength={120} error={addErr} onChange={(e) => setF2(e.target.value)} />
              <div className="row">
                <Button type="button" loading={busy} disabled={f1.trim().length < 2 || f2.trim().length < 2} onClick={submit}>{t("auth.majorAddCta")}</Button>
                <Button type="button" variant="ghost" onClick={reset}>{t("common.cancel")}</Button>
              </div>
            </div>
          ) : (
            <Button type="button" variant="ghost" onClick={() => { reset(); setAdd("major"); }}>{t("auth.majorAdd")}</Button>
          )}
        </>
      ) : null}
    </div>
  );
}
