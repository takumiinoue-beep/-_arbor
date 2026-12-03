"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { requireAdmin, requireProfile } from "@/lib/auth";
import { fetchAllRows } from "@/lib/supabase/fetchAll";
import { planMoves, planRepricing, type RepriceAcquisition, type RepriceProject } from "@/lib/reprice";

type FormState = { error: string } | null;

type AcquisitionRowInput = {
  project_id: string;
  rate_id: string | null;
  position: string | null;
  employee_count: number | null;
  unit_price: number; // 税抜
  unit_price_incl: number | null; // 税込（空なら 税抜×1.1 として扱う）
  quantity: number;
  staff_id: string;
  target_month: string | null; // "YYYY-MM-01"。獲得日と同じ月なら null
};

function parseAcquisitionRows(
  raw: string,
  acquiredDate: string
): { ok: true; value: AcquisitionRowInput[] } | { ok: false; error: string } {
  let rows: unknown;
  try {
    rows = JSON.parse(raw || "[]");
  } catch {
    return { ok: false, error: "案件の形式が不正です。" };
  }
  if (!Array.isArray(rows) || rows.length === 0) {
    return { ok: false, error: "案件を1件以上追加してください。" };
  }

  const parsed: AcquisitionRowInput[] = [];
  for (const row of rows) {
    if (typeof row !== "object" || row === null) continue;
    const r = row as Record<string, unknown>;
    const staffId = String(r.staff_id ?? "").trim();
    if (!staffId) return { ok: false, error: "OPを選択してください。" };

    const targetMonthRaw = String(r.target_month ?? "").trim();
    if (targetMonthRaw && !/^\d{4}-\d{2}$/.test(targetMonthRaw)) return { ok: false, error: "計上月の形式が不正です。" };
    // 獲得日と同じ月なら指定なし(null)として扱う
    const targetMonth =
      targetMonthRaw && targetMonthRaw !== acquiredDate.slice(0, 7) ? `${targetMonthRaw}-01` : null;

    const projectId = String(r.project_id ?? "").trim();
    if (!projectId) return { ok: false, error: "案件（商材）を選択してください。" };

    const rateId = String(r.rate_id ?? "").trim();
    const position = String(r.position ?? "").trim();
    const employeeCountRaw = String(r.employee_count ?? "").trim();
    const employeeCount = employeeCountRaw === "" ? null : Number(employeeCountRaw);
    if (employeeCount !== null && (!Number.isInteger(employeeCount) || employeeCount < 0)) {
      return { ok: false, error: "従業員数は0以上の整数で入力してください。" };
    }

    const unitPrice = Number(r.unit_price);
    if (Number.isNaN(unitPrice) || unitPrice <= 0) {
      return { ok: false, error: "単価を決定できませんでした。役職・従業員数の選択を確認してください。" };
    }

    const inclRaw = String(r.unit_price_incl ?? "").trim();
    const unitPriceIncl = inclRaw === "" ? null : Number(inclRaw);
    if (unitPriceIncl !== null && (Number.isNaN(unitPriceIncl) || unitPriceIncl <= 0)) {
      return { ok: false, error: "税込の単価を決定できませんでした。" };
    }

    const quantity = Number(r.quantity);
    if (!Number.isInteger(quantity) || quantity < 1) {
      return { ok: false, error: "件数は1以上の整数で入力してください。" };
    }

    parsed.push({
      project_id: projectId,
      rate_id: rateId || null,
      position: position || null,
      employee_count: employeeCount,
      unit_price: unitPrice,
      unit_price_incl: unitPriceIncl,
      quantity,
      staff_id: staffId,
      target_month: targetMonth,
    });
  }

  if (parsed.length === 0) return { ok: false, error: "案件を1件以上追加してください。" };

  return { ok: true, value: parsed };
}

export async function createAcquisition(
  _prevState: FormState,
  formData: FormData
): Promise<FormState> {
  const profile = await requireProfile();

  const acquiredDate = String(formData.get("acquired_date") ?? "").trim();
  const rowsRaw = String(formData.get("rows") ?? "[]");

  if (!acquiredDate) return { error: "日付は必須です。" };

  // OP・計上月は行ごとに指定する（複数のOPの獲得を1回でまとめて登録できる）
  const parsed = parseAcquisitionRows(rowsRaw, acquiredDate);
  if (!parsed.ok) return { error: parsed.error };

  // OP本人（管理者以外）は、自分の獲得だけ登録できる
  if (profile.role !== "admin" && parsed.value.some((r) => r.staff_id !== profile.id)) {
    return { error: "自分以外のOPの獲得は登録できません。" };
  }

  const supabase = await createClient();
  const { error } = await supabase.rpc("create_acquisitions_batch", {
    p_acquired_date: acquiredDate,
    p_staff_id: null,
    p_created_by: profile.id,
    p_rows: parsed.value,
    p_target_month: null,
  });

  if (error) return { error: `登録に失敗しました: ${error.message}` };

  revalidatePath("/dashboard");
  revalidatePath("/project-settings");
  return null;
}

// OPごと・案件×単価ごとの有効件数を、まとめて保存する（管理者のみ）。month は "YYYY-MM"
export async function setConfirmedQuantities(
  rows: { month: string; staffId: string; projectName: string; unitPrice: number; quantity: number }[]
): Promise<{ error: string } | null> {
  await requireAdmin();
  if (rows.length === 0) return null;

  for (const r of rows) {
    if (!/^\d{4}-\d{2}$/.test(r.month)) return { error: "月の形式が不正です。" };
    if (!Number.isFinite(r.quantity) || r.quantity < 0) return { error: "有効件数は0以上で入力してください。" };
  }

  const now = new Date().toISOString();
  const supabase = await createClient();
  const { error } = await supabase.from("confirmed_quantities").upsert(
    rows.map((r) => ({
      month: `${r.month}-01`,
      staff_id: r.staffId,
      project_name: r.projectName,
      unit_price: r.unitPrice,
      quantity: Math.round(r.quantity * 100) / 100,
      updated_at: now,
    })),
    { onConflict: "month,staff_id,project_name,unit_price" }
  );
  if (error) {
    return {
      error: error.message.includes("confirmed_quantities")
        ? "保存できませんでした。マイグレーション 0028 を実行してください。"
        : `保存できませんでした: ${error.message}`,
    };
  }

  revalidatePath("/dashboard");
  revalidatePath("/accounting", "layout");
  revalidatePath("/invoices/issue");
  return null;
}

// 案件獲得の登録を修正する（管理者のみ）。獲得日・計上月・件数を直せる
export async function updateAcquisition(input: {
  id: string;
  acquiredDate: string; // "YYYY-MM-DD"
  targetMonth: string; // "YYYY-MM"（獲得日と同じ月なら空でよい）
  quantity: number;
}): Promise<{ error: string } | null> {
  await requireAdmin();

  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.acquiredDate)) return { error: "獲得日を入力してください。" };
  if (input.targetMonth && !/^\d{4}-\d{2}$/.test(input.targetMonth)) return { error: "計上月の形式が不正です。" };
  if (!Number.isInteger(input.quantity) || input.quantity < 1) return { error: "件数は1以上の整数で入力してください。" };

  // 獲得日と同じ月なら指定なし(null)として扱う（登録時と同じ）
  const targetMonth =
    input.targetMonth && input.targetMonth !== input.acquiredDate.slice(0, 7) ? `${input.targetMonth}-01` : null;

  const supabase = await createClient();
  const { error } = await supabase.rpc("update_acquisition", {
    p_id: input.id,
    p_acquired_date: input.acquiredDate,
    p_target_month: targetMonth,
    p_quantity: input.quantity,
  });
  if (error) {
    return {
      error: error.message.includes("update_acquisition")
        ? "修正できませんでした。マイグレーション 0029 を実行してください。"
        : `修正できませんでした: ${error.message}`,
    };
  }

  revalidatePath("/dashboard");
  revalidatePath("/project-settings");
  return null;
}

export async function deleteAcquisition(id: string) {
  await requireAdmin();
  const supabase = await createClient();
  const { error } = await supabase.rpc("delete_acquisition", { p_id: id });
  if (error) throw new Error(error.message);

  revalidatePath("/dashboard");
  revalidatePath("/project-settings");
}

// ---------- 案件一覧の単価を、登録済みの案件獲得に反映する ----------

export type RepriceSummaryRow = {
  month: string; // "YYYY-MM"
  projectName: string;
  count: number; // 変わる獲得の登録数
  quantity: number;
  oldAmount: number;
  newAmount: number;
};

async function loadRepriceData() {
  const supabase = await createClient();
  const [acquisitions, { data: projects }] = await Promise.all([
    fetchAllRows<RepriceAcquisition>((from, to) =>
      supabase
        .from("acquisitions")
        .select(
          "id, acquired_date, target_month, project_id, staff_id, quantity, unit_price, unit_price_incl, position, employee_count"
        )
        .order("acquired_date")
        .order("id")
        .range(from, to)
        .overrideTypes<RepriceAcquisition[], { merge: false }>()
    ),
    supabase.from("projects").select(
      "id, name, start_date, unit_price, unit_price_incl, price_rates(position, employee_min, employee_max, unit_price, unit_price_incl)"
    ),
  ]);
  return { acquisitions, projects: (projects as unknown as RepriceProject[]) ?? [] };
}

// 反映した場合に何がどう変わるかを、月 × 案件ごとに返す（何も変更しない）
export async function previewRepricing(): Promise<{ rows: RepriceSummaryRow[] } | { error: string }> {
  await requireAdmin();
  try {
    const { acquisitions, projects } = await loadRepriceData();
    const map = new Map<string, RepriceSummaryRow>();
    for (const c of planRepricing(acquisitions, projects)) {
      const key = `${c.month}|${c.projectName}`;
      const cur = map.get(key) ?? { month: c.month, projectName: c.projectName, count: 0, quantity: 0, oldAmount: 0, newAmount: 0 };
      cur.count += 1;
      cur.quantity += c.quantity;
      cur.oldAmount += c.oldPriceIncl * c.quantity;
      cur.newAmount += c.newPriceIncl * c.quantity;
      map.set(key, cur);
    }
    const rows = Array.from(map.values()).sort(
      (a, b) => a.month.localeCompare(b.month) || a.projectName.localeCompare(b.projectName, "ja")
    );
    return { rows };
  } catch (e) {
    return { error: e instanceof Error ? e.message : "確認できませんでした。" };
  }
}

// 選んだ計上月の案件獲得の単価を、案件一覧のいまの単価に直す（管理者のみ）。
// 金額は 単価×件数 で計算し直し、入力済みの有効件数は新しい単価の行に付け替える。
export async function applyRepricing(months: string[]): Promise<{ error: string } | { updated: number }> {
  await requireAdmin();
  if (months.length === 0 || months.some((m) => !/^\d{4}-\d{2}$/.test(m))) return { error: "反映する月を選んでください。" };

  try {
    const { acquisitions, projects } = await loadRepriceData();
    const target = new Set(months);
    const changes = planRepricing(acquisitions, projects).filter((c) => target.has(c.month));
    if (changes.length === 0) return { updated: 0 };

    const supabase = await createClient();
    const { data, error } = await supabase.rpc("reprice_acquisitions", {
      p_updates: changes.map((c) => ({ id: c.id, unit_price: c.newPrice, unit_price_incl: c.newPriceIncl })),
      p_moves: planMoves(changes, acquisitions, projects),
    });
    if (error) {
      return {
        error: error.message.includes("reprice_acquisitions")
          ? "反映できませんでした。マイグレーション 0034 と 0035 を実行してください。"
          : `反映できませんでした: ${error.message}`,
      };
    }

    revalidatePath("/dashboard");
    revalidatePath("/project-settings");
    revalidatePath("/accounting", "layout");
    revalidatePath("/invoices/issue");
    return { updated: typeof data === "number" ? data : changes.length };
  } catch (e) {
    return { error: e instanceof Error ? e.message : "反映できませんでした。" };
  }
}
