"use client";

import { useActionState, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Modal from "@/components/common/Modal";
import type { PriceRate, Profile, Project } from "@/types/database";
import { formatCurrency } from "@/lib/format";
import { formatYearMonth } from "@/lib/period";
import { defaultUnitPrice, defaultUnitPriceIncl, latestByName } from "@/lib/projects";
import { priceInclusive } from "@/lib/tax";
import { createAcquisition } from "./actions";

function toToday(): string {
  return new Date().toISOString().slice(0, 10);
}

export type AcquisitionProject = Pick<Project, "id" | "name" | "start_date" | "status" | "unit_price" | "unit_price_incl" | "effective_rate"> & {
  price_rates?: Pick<PriceRate, "id" | "position" | "employee_min" | "employee_max" | "unit_price" | "unit_price_incl">[];
};

// 単価条件ごとの件数。同じ案件で単価が違う獲得を、1つの案件の中でまとめて入力できる
const DEFAULT_CONDITION = "default"; // 料金表に当てはまらないときの、デフォルトの単価
type Line = {
  position: string; // 選んだ役職。デフォルトの単価を選んだときは DEFAULT_CONDITION。空なら未選択
  condition: string; // 料金表の行のID（役職と従業員数の範囲で決まる）、または DEFAULT_CONDITION。空なら未選択
  quantity: string;
};

type Row = {
  projectName: string;
  targetMonth: string; // 計上月（空なら日付の月）。来月のアポなどは行ごとに来月を選ぶ
  lines: Line[];
};

// OPごとのまとまり。複数のOPの獲得をまとめて1回で登録できる
type Block = { id: number; staffId: string; rows: Row[] };

let blockSeq = 0;
const makeBlock = (staffId: string): Block => ({
  id: ++blockSeq,
  staffId,
  rows: [{ projectName: "", targetMonth: "", lines: [{ position: "", condition: "", quantity: "1" }] }],
});

const emptyLine: Line = { position: "", condition: "", quantity: "1" };
const emptyRow: Row = { projectName: "", targetMonth: "", lines: [{ ...emptyLine }] };

const rangeLabel = (r: { employee_min: number; employee_max: number | null }) =>
  r.employee_max === null ? `${r.employee_min}人以上` : `${r.employee_min}〜${r.employee_max}人`;

// 案件設定との連携の表示：そのOP・月・案件に設定した件数と、登録後の現在件数
function ProgressHint({
  info,
  quantity,
  month,
}: {
  info: { target: number; current: number } | undefined;
  quantity: number;
  month: string;
}) {
  if (!info) {
    return (
      <p className="text-xs text-amber-600">
        {formatYearMonth(month)}の案件設定にこのOPの設定はありません（登録すると案件設定に「件数0」で表示されます）。
      </p>
    );
  }
  const after = info.current + quantity;
  return (
    <p className="text-xs text-emerald-700">
      案件設定：{info.target}件中 {info.current}件 → 登録後 {after}件（残り{info.target - after}件）
    </p>
  );
}

export function AcquisitionButton({
  projects,
  staffList,
  currentUserId,
  progress,
}: {
  projects: AcquisitionProject[];
  staffList: Pick<Profile, "id" | "name">[];
  currentUserId: string;
  // 案件設定の件数と現在件数。キーは「月|OPのID|案件名」
  progress: Map<string, { target: number; current: number }>;
}) {
  const [open, setOpen] = useState(false);
  const [state, formAction, pending] = useActionState(createAcquisition, null);
  const wasPending = useRef(false);
  const router = useRouter();

  const [acquiredDate, setAcquiredDate] = useState(toToday());
  const [blocks, setBlocks] = useState<Block[]>(() => [makeBlock(currentUserId)]);

  useEffect(() => {
    if (wasPending.current && !pending && !state?.error) {
      setOpen(false);
      setAcquiredDate(toToday());
      setBlocks([makeBlock(currentUserId)]);
      router.refresh();
    }
    wasPending.current = pending;
  }, [pending, state, router, currentUserId]);

  // 案件名ごとに1つの案件（過去に月ごとに作った同名の案件は、一番新しいものを使う）。選べるのは進行中の案件だけ
  const projectByName = useMemo(() => latestByName(projects), [projects]);
  const projectNames = useMemo(
    () =>
      Array.from(projectByName.values())
        .filter((p) => p.status === "進行中")
        .map((p) => p.name)
        .sort((a, b) => a.localeCompare(b, "ja")),
    [projectByName]
  );

  function updateBlock(blockId: number, patch: Partial<Block>) {
    setBlocks((prev) => prev.map((b) => (b.id === blockId ? { ...b, ...patch } : b)));
  }

  function updateRow(blockId: number, idx: number, field: "projectName" | "targetMonth", value: string) {
    setBlocks((prev) =>
      prev.map((b) => {
        if (b.id !== blockId) return b;
        const rows = [...b.rows];
        rows[idx] = { ...rows[idx], [field]: value };
        // 案件を変えたら、単価条件は選び直す（件数は、1行目のものを引き継ぐ）
        if (field === "projectName") {
          rows[idx].lines = [{ position: "", condition: "", quantity: rows[idx].lines[0]?.quantity ?? "1" }];
        }
        return { ...b, rows };
      })
    );
  }

  function updateLine(blockId: number, idx: number, lineIdx: number, patch: Partial<Line>) {
    setBlocks((prev) =>
      prev.map((b) => {
        if (b.id !== blockId) return b;
        const rows = [...b.rows];
        rows[idx] = { ...rows[idx], lines: rows[idx].lines.map((l, i) => (i === lineIdx ? { ...l, ...patch } : l)) };
        return { ...b, rows };
      })
    );
  }

  function addLine(blockId: number, idx: number) {
    setBlocks((prev) =>
      prev.map((b) => {
        if (b.id !== blockId) return b;
        const rows = [...b.rows];
        rows[idx] = { ...rows[idx], lines: [...rows[idx].lines, { ...emptyLine }] };
        return { ...b, rows };
      })
    );
  }

  function removeLine(blockId: number, idx: number, lineIdx: number) {
    setBlocks((prev) =>
      prev.map((b) => {
        if (b.id !== blockId) return b;
        const rows = [...b.rows];
        if (rows[idx].lines.length <= 1) return b;
        rows[idx] = { ...rows[idx], lines: rows[idx].lines.filter((_, i) => i !== lineIdx) };
        return { ...b, rows };
      })
    );
  }

  function addRow(blockId: number) {
    setBlocks((prev) =>
      prev.map((b) => (b.id === blockId ? { ...b, rows: [...b.rows, { ...emptyRow, lines: [{ ...emptyLine }] }] } : b))
    );
  }

  function removeRow(blockId: number, idx: number) {
    setBlocks((prev) =>
      prev.map((b) =>
        b.id === blockId && b.rows.length > 1 ? { ...b, rows: b.rows.filter((_, i) => i !== idx) } : b
      )
    );
  }

  function addBlock() {
    setBlocks((prev) => [...prev, makeBlock("")]);
  }

  function removeBlock(blockId: number) {
    setBlocks((prev) => (prev.length > 1 ? prev.filter((b) => b.id !== blockId) : prev));
  }

  const dateMonth = acquiredDate.slice(0, 7);

  function resolveRow(row: Row) {
    const month = row.targetMonth || dateMonth;
    const project = projectByName.get(row.projectName);
    const rates = project?.price_rates ?? [];
    const hasRates = rates.length > 0;
    const defaultExcl = project ? defaultUnitPrice(project) : 0;
    const defaultIncl = project ? defaultUnitPriceIncl(project) : 0;

    // 単価条件ごとの行。料金表が無い案件は、デフォルトの単価だけ
    const lines = row.lines.map((line) => {
      const condition = hasRates ? line.condition : DEFAULT_CONDITION;
      const rate = condition === DEFAULT_CONDITION ? undefined : rates.find((r) => r.id === condition);
      const conditionValid = condition === DEFAULT_CONDITION || !!rate;
      const unitPrice = rate ? Number(rate.unit_price) : defaultExcl > 0 ? defaultExcl : null;
      const unitPriceIncl =
        !conditionValid || unitPrice === null
          ? null
          : rate
            ? priceInclusive(Number(rate.unit_price), rate.unit_price_incl)
            : defaultIncl;
      const quantityNum = Number(line.quantity) || 0;
      const quantityValid = Number.isInteger(quantityNum) && quantityNum >= 1;
      return {
        condition,
        rate,
        conditionValid,
        unitPrice: conditionValid ? unitPrice : null,
        unitPriceIncl,
        quantityNum,
        quantityValid,
      };
    });
    const totalQuantity = lines.reduce((sum, l) => sum + (l.quantityValid ? l.quantityNum : 0), 0);
    // 料金表にある役職（料金表に出てくる順）
    const positions = Array.from(new Set(rates.map((rt) => rt.position)));
    return { month, project, hasRates, rates, positions, defaultIncl, lines, totalQuantity };
  }

  const resolvedBlocks = blocks.map((b) => ({ block: b, rows: b.rows.map(resolveRow) }));
  const allValid = resolvedBlocks.every(
    ({ block, rows }) =>
      !!block.staffId &&
      block.rows.every((r) => r.projectName) &&
      rows.every(
        (r) =>
          /^\d{4}-\d{2}$/.test(r.month) &&
          r.lines.every((l) => l.conditionValid && l.unitPrice !== null && l.quantityValid)
      )
  );
  const totalAmount = resolvedBlocks.reduce(
    (sum, { rows }) =>
      sum +
      rows.reduce(
        (s, r) =>
          s + r.lines.reduce((t, l) => t + (l.unitPriceIncl !== null && l.quantityValid ? l.unitPriceIncl * l.quantityNum : 0), 0),
        0
      ),
    0
  );

  // 単価条件ごとの行が、それぞれ1件の獲得の登録になる（役職・従業員数は、選んだ料金表の行の条件を入れる）
  const rowsPayload = resolvedBlocks.flatMap(({ block, rows }) =>
    rows.flatMap((resolved) =>
      resolved.lines.map((line) => ({
        staff_id: block.staffId,
        target_month: resolved.month,
        project_id: resolved.project?.id ?? "",
        rate_id: line.rate?.id ?? "",
        position: line.rate?.position ?? "",
        employee_count: line.rate ? String(line.rate.employee_min) : "",
        unit_price: line.unitPrice ?? "",
        unit_price_incl: line.unitPriceIncl ?? "",
        quantity: String(line.quantityNum),
      }))
    )
  );

  const inputClass =
    "rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-slate-500 focus:outline-none";

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-700"
      >
        + 案件獲得を登録
      </button>

      <Modal isOpen={open} onClose={() => setOpen(false)} title="案件獲得の登録" size="lg">
        <form action={formAction} className="flex flex-col gap-4">
          <input type="hidden" name="rows" value={JSON.stringify(rowsPayload)} />

          <div className="flex flex-col gap-1">
            <label className="text-sm font-medium text-slate-700">
              日付 <span className="text-red-500">*</span>
            </label>
            <input
              name="acquired_date"
              type="date"
              required
              value={acquiredDate}
              onChange={(e) => setAcquiredDate(e.target.value)}
              className={inputClass}
            />
          </div>

          {resolvedBlocks.map(({ block, rows: resolvedRows }) => (
            <div key={block.id} className="flex flex-col gap-3 rounded-lg border border-slate-300 bg-slate-50/60 p-3">
              <div className="flex items-center gap-2">
                <label className="shrink-0 text-sm font-medium text-slate-700">
                  OP <span className="text-red-500">*</span>
                </label>
                <select
                  required
                  value={block.staffId}
                  onChange={(e) => updateBlock(block.id, { staffId: e.target.value })}
                  className={`${inputClass} flex-1`}
                >
                  <option value="" disabled>
                    選択してください
                  </option>
                  {staffList.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
                {blocks.length > 1 && (
                  <button
                    type="button"
                    onClick={() => removeBlock(block.id)}
                    className="shrink-0 text-xs text-red-500 hover:underline"
                  >
                    このOPを削除
                  </button>
                )}
              </div>

              {block.rows.map((row, idx) => {
                const resolved = resolvedRows[idx];
                return (
                  <div key={idx} className="flex flex-col gap-2 rounded-md border border-slate-200 bg-white p-3">
                    <div className="flex items-start gap-2">
                      <select
                        required
                        value={row.projectName}
                        onChange={(e) => updateRow(block.id, idx, "projectName", e.target.value)}
                        className={`${inputClass} min-w-0 flex-1`}
                      >
                        <option value="" disabled>
                          案件名を選択
                        </option>
                        {projectNames.map((name) => (
                          <option key={name} value={name}>
                            {name}
                          </option>
                        ))}
                      </select>
                      {block.rows.length > 1 && (
                        <button
                          type="button"
                          onClick={() => removeRow(block.id, idx)}
                          className="px-2 py-2 text-slate-300 transition-colors hover:text-red-500"
                          aria-label="この案件を削除"
                        >
                          <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                          </svg>
                        </button>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                      <label className="font-medium text-slate-600">計上月</label>
                      <input
                        type="month"
                        required
                        value={resolved.month}
                        onChange={(e) => updateRow(block.id, idx, "targetMonth", e.target.value)}
                        className="rounded-md border border-slate-300 px-2 py-1 text-xs focus:border-slate-500 focus:outline-none"
                      />
                    </div>

                    {resolved.project && (
                      <div className="flex flex-col gap-2">
                        {row.lines.map((line, lineIdx) => {
                          const rl = resolved.lines[lineIdx];
                          // 同じ案件の中で、すでに選んだ単価条件は、他の行では選べないようにする
                          const taken = new Set(row.lines.filter((_, i) => i !== lineIdx).map((l) => l.condition));
                          return (
                            <div key={lineIdx} className="flex flex-col gap-1 rounded-md border border-slate-200 bg-slate-50/50 p-2">
                              <div className="flex items-start gap-2">
                                {resolved.hasRates ? (
                                  <div className="flex min-w-0 flex-1 flex-col gap-2">
                                    <div className="flex flex-col gap-1">
                                      <span className="text-xs font-medium text-slate-500">役職</span>
                                      <div className="flex flex-wrap gap-1.5">
                                        {resolved.positions.map((pos) => (
                                          <button
                                            key={pos}
                                            type="button"
                                            onClick={() => {
                                              // 従業員数の範囲が1つだけの役職は、そのまま決める
                                              const ranges = resolved.rates.filter((rt) => rt.position === pos);
                                              updateLine(block.id, idx, lineIdx, {
                                                position: pos,
                                                condition: ranges.length === 1 && !taken.has(ranges[0].id) ? ranges[0].id : "",
                                              });
                                            }}
                                            className={`rounded-lg border px-3 py-1.5 text-sm font-medium transition-colors ${
                                              line.position === pos
                                                ? "border-emerald-600 bg-emerald-600 text-white"
                                                : "border-slate-300 bg-white text-slate-600 hover:border-emerald-400"
                                            }`}
                                          >
                                            {pos}
                                          </button>
                                        ))}
                                        {resolved.defaultIncl > 0 && (
                                          <button
                                            type="button"
                                            disabled={taken.has(DEFAULT_CONDITION)}
                                            onClick={() =>
                                              updateLine(block.id, idx, lineIdx, {
                                                position: DEFAULT_CONDITION,
                                                condition: DEFAULT_CONDITION,
                                              })
                                            }
                                            className={`rounded-lg border px-3 py-1.5 text-sm font-medium transition-colors disabled:opacity-40 ${
                                              line.position === DEFAULT_CONDITION
                                                ? "border-emerald-600 bg-emerald-600 text-white"
                                                : "border-slate-300 bg-white text-slate-600 hover:border-emerald-400"
                                            }`}
                                          >
                                            デフォルト単価
                                          </button>
                                        )}
                                      </div>
                                    </div>
                                    {line.position !== "" && line.position !== DEFAULT_CONDITION && (
                                      <div className="flex flex-col gap-1">
                                        <span className="text-xs font-medium text-slate-500">従業員数</span>
                                        <div className="flex flex-wrap gap-1.5">
                                          {resolved.rates
                                            .filter((rt) => rt.position === line.position)
                                            .map((rt) => (
                                              <button
                                                key={rt.id}
                                                type="button"
                                                disabled={taken.has(rt.id)}
                                                onClick={() => updateLine(block.id, idx, lineIdx, { condition: rt.id })}
                                                className={`rounded-lg border px-3 py-1.5 text-sm font-medium transition-colors disabled:opacity-40 ${
                                                  line.condition === rt.id
                                                    ? "border-emerald-600 bg-emerald-600 text-white"
                                                    : "border-slate-300 bg-white text-slate-600 hover:border-emerald-400"
                                                }`}
                                              >
                                                {rangeLabel(rt)}
                                                <span className="ml-1.5 text-xs opacity-80">
                                                  {formatCurrency(priceInclusive(Number(rt.unit_price), rt.unit_price_incl))}
                                                </span>
                                              </button>
                                            ))}
                                        </div>
                                      </div>
                                    )}
                                  </div>
                                ) : (
                                  <p className="min-w-0 flex-1 text-sm text-slate-600">
                                    デフォルト単価　
                                    <span className="font-semibold text-slate-800">
                                      {rl?.unitPriceIncl != null ? formatCurrency(rl.unitPriceIncl) : "未設定"}
                                    </span>
                                    <span className="ml-1 text-xs text-slate-400">（税込）</span>
                                  </p>
                                )}
                                <input
                                  type="number"
                                  min={1}
                                  step={1}
                                  required
                                  aria-label="件数"
                                  value={line.quantity}
                                  onChange={(e) => updateLine(block.id, idx, lineIdx, { quantity: e.target.value })}
                                  className="mt-5 w-20 rounded-md border border-slate-300 px-2 py-1.5 text-sm focus:border-slate-500 focus:outline-none"
                                />
                                <span className="mt-6 text-sm text-slate-500">件</span>
                                {row.lines.length > 1 && (
                                  <button
                                    type="button"
                                    onClick={() => removeLine(block.id, idx, lineIdx)}
                                    className="px-1 text-slate-300 transition-colors hover:text-red-500"
                                    aria-label="この単価条件を削除"
                                  >
                                    ✕
                                  </button>
                                )}
                              </div>
                              {resolved.hasRates && (
                                <p className="text-xs text-slate-400">
                                  確定単価（税込）：
                                  {rl && rl.unitPriceIncl !== null ? (
                                    <span className="text-base font-semibold text-emerald-700">
                                      {formatCurrency(rl.unitPriceIncl)}
                                    </span>
                                  ) : (
                                    <span className="ml-1">役職と従業員数を選んでください</span>
                                  )}
                                </p>
                              )}
                              {rl && rl.unitPriceIncl === null && !resolved.hasRates && (
                                <p className="text-xs text-red-600">
                                  単価が決まりません。案件一覧でデフォルトの単価を設定してください。
                                </p>
                              )}
                            </div>
                          );
                        })}
                        {resolved.hasRates && (
                          <button
                            type="button"
                            onClick={() => addLine(block.id, idx)}
                            className="self-start text-xs font-medium text-emerald-700 hover:text-emerald-800"
                          >
                            ＋ 単価条件を追加（同じ案件で単価が違うもの）
                          </button>
                        )}
                      </div>
                    )}

                    {resolved.project && block.staffId && (
                      <ProgressHint
                        info={progress.get(`${resolved.month}|${block.staffId}|${resolved.project.name}`)}
                        quantity={resolved.totalQuantity}
                        month={resolved.month}
                      />
                    )}
                  </div>
                );
              })}
              <button
                type="button"
                onClick={() => addRow(block.id)}
                className="self-start text-sm font-medium text-emerald-700 hover:text-emerald-800"
              >
                ＋ 案件を追加
              </button>
            </div>
          ))}

          {staffList.length > 1 && (
            <button
              type="button"
              onClick={addBlock}
              className="self-start rounded-md border border-dashed border-slate-300 px-3 py-1.5 text-sm font-medium text-emerald-700 hover:bg-emerald-50"
            >
              ＋ 別のOPを追加（まとめて登録）
            </button>
          )}

          <div className="rounded-md bg-slate-50 px-3 py-2 text-sm text-slate-600">
            合計金額（税込）：
            <span className="ml-1 font-semibold text-slate-900">{formatCurrency(totalAmount)}</span>
            <span className="ml-1 text-xs text-slate-400">
              ※ 登録した件数は、案件設定の現在件数に反映されます。
            </span>
          </div>

          {state?.error && (
            <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-600">{state.error}</p>
          )}

          <div className="flex gap-3">
            <button
              type="submit"
              disabled={pending || !allValid}
              className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-700 disabled:opacity-50"
            >
              {pending ? "登録中..." : "登録する"}
            </button>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="rounded-md border border-slate-200 px-4 py-2 text-sm text-slate-600 hover:bg-slate-100"
            >
              キャンセル
            </button>
          </div>
        </form>
      </Modal>
    </>
  );
}
