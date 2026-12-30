import { useMemo, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SafeAreaTopScrim, setFailureNoticeText } from "@hatch/space-sdk/client";
import { api, type ApiResponse } from "./api";


setFailureNoticeText(() => "操作失败，请检查网络后重试。");

type Task = ApiResponse<typeof api, "listTasks">["tasks"][number];
type Status = Task["status"];

const STATUS_META: Record<Status, { label: string; color: string; bg: string }> = {
  pending: { label: "待确认", color: "var(--amber)", bg: "var(--amber-bg)" },
  publishing: { label: "发布中", color: "var(--blue)", bg: "var(--blue-bg)" },
  published: { label: "已发布", color: "var(--green)", bg: "var(--green-bg)" },
  cancelled: { label: "已取消", color: "var(--dim)", bg: "var(--grey-bg)" },
};

const FORMAT_HINT = "产品型号 · 颜色 · 尺寸 · 电池·保修 · 成色 · 详情/系统/版本 · 零售价";
const EXAMPLE_LINE = "苹果 Ultra4\t黑色\t49MM\t100%，27.9.18\tA\t系统27 全套\t4800";

function formatPrice(price: number): string {
  return `¥ ${price.toLocaleString("zh-CN", { maximumFractionDigits: 2 })}`;
}

function formatTime(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleString("zh-CN", {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

function taskImage(task: Task): string | null {
  if (task.imageUrl) return task.imageUrl;
  
  return null;
}

/** Downscale a picked photo to max 1280px JPEG so uploads stay small. */
async function fileToImage(file: File): Promise<{ dataBase64: string; mimeType: string }> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 1280 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const ctx2d = canvas.getContext("2d");
  if (!ctx2d) throw new Error("图片处理失败");
  ctx2d.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  const dataUrl = canvas.toDataURL("image/jpeg", 0.85);
  return { dataBase64: dataUrl.split(",")[1] ?? "", mimeType: "image/jpeg" };
}

interface ParsedLine {
  name: string;
  price: number | null;
  category: string;
  subcategory: string;
  description: string;
  problems: string[];
}

/**
 * Parse the user's one-line format:
 * 产品型号 | 颜色 | 尺寸 | 电池·保修 | 成色 | 详情/系统/版本 | 零售价
 * separated by tabs, | or runs of 2+ spaces (spreadsheet paste).
 */
function parseLine(raw: string): ParsedLine {
  const line = raw.trim();
  const problems: string[] = [];
  if (!line) return { name: "", price: null, category: "", subcategory: "", description: "", problems };

  let parts = line.split(/\t|\||\s{2,}/).map((p) => p.trim());
  if (parts.length < 3) {
    // Single-space fallback: last token is the price, the rest is the model.
    const tokens = line.split(/\s+/);
    const last = tokens[tokens.length - 1] ?? "";
    if (tokens.length >= 2 && /^¥?[\d,]+(\.\d+)?元?$/.test(last)) {
      parts = [tokens.slice(0, -1).join(" "), "", "", "", "", "", last];
    } else {
      parts = [line];
    }
  }

  // Price is the last item when it looks like a number.
  let price: number | null = null;
  const lastPart = parts[parts.length - 1] ?? "";
  const priceMatch = lastPart.replace(/[¥,\s元]/g, "");
  if (parts.length >= 2 && /^\d+(\.\d+)?$/.test(priceMatch)) {
    price = Number(priceMatch);
    parts = parts.slice(0, -1);
  }

  const [model = "", color = "", size = "", battery = "", condition = ""] = parts;
  const detail = parts.slice(5).filter(Boolean).join(" ");

  const name = model.replace(/\s+/g, "");
  if (!name) problems.push("没读出产品型号");
  if (price === null) problems.push("最后一项应是零售价（数字）");

  const batteryText = battery.replace(/^(\d+%?)[，,]\s*(.+)$/, "电池$1，保修到$2");
  const head = [model, color, size].filter(Boolean).join(" ");
  const description = [head, batteryText, condition, detail].filter(Boolean).join("，");

  const { category, subcategory } = inferCategory(model);
  return { name, price, category, subcategory, description, problems };
}

function inferCategory(model: string): { category: string; subcategory: string } {
  const m = model.trim();
  const ultra = m.match(/ultra\s*(\d)/i);
  if (ultra) return { category: "苹果手表", subcategory: `Ultra${ultra[1]}` };
  if (/ipad/i.test(m)) return { category: "苹果平板", subcategory: m.replace(/^苹果\s*/i, "") };
  if (/苹果|apple/i.test(m) && /手表|watch|series/i.test(m)) {
    return { category: "苹果手表", subcategory: m.replace(/^苹果\s*/i, "") };
  }
  if (/华为|huawei/i.test(m)) {
    if (/平板|matepad/i.test(m)) return { category: "安卓平板", subcategory: m };
    return { category: "华为手表", subcategory: m.replace(/^华为\s*/i, "") };
  }
  if (/平板|matepad|galaxy tab/i.test(m)) return { category: "安卓平板", subcategory: m };
  if (/手表|watch/i.test(m)) return { category: "安卓手表", subcategory: m };
  return { category: "", subcategory: "" };
}

export function App() {
  const queryClient = useQueryClient();
  const tasksQuery = useQuery({
    queryKey: ["tasks"],
    queryFn: () => api.listTasks({}),
  });
  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["tasks"] });

  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<Task | null>(null);
  const [line, setLine] = useState("");
  const [initialLine, setInitialLine] = useState("");
  const [formError, setFormError] = useState("");
  // Batch images in selection order: image N pairs with line N.
  const [pickedImages, setPickedImages] = useState<
    { dataBase64: string; mimeType: string; preview: string }[]
  >([]);
  const [removeImage, setRemoveImage] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
  const [notice, setNotice] = useState("");
  const [queueFilter, setQueueFilter] = useState<"all" | Status>("all");
  const fileRef = useRef<HTMLInputElement>(null);

  // One non-empty line = one product (a single line still works as before).
  const batchLines = useMemo(
    () => line.split("\n").map((l) => l.trim()).filter(Boolean),
    [line],
  );
  const batchParsed = useMemo(() => batchLines.map((l) => parseLine(l)), [batchLines]);
  const parsed = batchParsed[0] ?? parseLine("");
  // Legacy tasks (created before the one-line format) have no rawLine; while
  // their reconstructed line is untouched, keep the original fields as-is.
  const legacyUnchanged = Boolean(editing && !editing.rawLine && line === initialLine);
  const effective: ParsedLine =
    legacyUnchanged && editing
      ? {
          name: editing.name,
          price: editing.price,
          category: editing.category,
          subcategory: editing.subcategory,
          description: editing.description,
          problems: [],
        }
      : parsed;

  const save = useMutation({
    mutationFn: async (payload: {
      name: string;
      price: number;
      category: string;
      subcategory: string;
      description: string;
      note: string;
      rawLine: string;
      image: { dataBase64: string; mimeType: string } | null;
    }) => await api.updateTask({ id: editing?.id ?? 0, ...payload, removeImage }),
    onSuccess: ({ task }) => {
      setNotice(`已保存「${task.name}」的修改。`);
      closeForm();
    },
    onError: (e) => setFormError(e instanceof Error ? e.message : "保存失败，请重试"),
    onSettled: invalidate,
  });

  const saveBatch = useMutation({
    mutationFn: async (
      items: {
        name: string;
        price: number;
        category: string;
        subcategory: string;
        description: string;
        note: string;
        rawLine: string;
        image: { dataBase64: string; mimeType: string } | null;
      }[],
    ) => await api.createTasksBatch({ items }),
    onSuccess: ({ created }) => {
      setNotice(
        created === 1
          ? "1 件商品已加入队列，待确认后发布。"
          : `${created} 件商品已整批加入队列，发布员按顺序逐件发布。`,
      );
      closeForm();
    },
    onError: (e) => setFormError(e instanceof Error ? e.message : "保存失败，请重试"),
    onSettled: invalidate,
  });

  const setStatus = useMutation({
    mutationFn: (args: { id: number; status: Status }) => api.setTaskStatus(args),
    onSuccess: ({ task }) => {
      const msgs: Record<Status, string> = {
        pending: `「${task.name}」已回到待确认。`,
        publishing: `已确认「${task.name}」，发布员开始上架。`,
        published: `「${task.name}」已标记为已发布。`,
        cancelled: `「${task.name}」已取消发布。`,
      };
      setNotice(msgs[task.status]);
    },
    onError: () => setNotice("状态更新失败，请重试。"),
    onSettled: invalidate,
  });

  const remove = useMutation({
    mutationFn: (id: number) => api.deleteTask({ id }),
    onSuccess: () => {
      setNotice("已删除。");
      setConfirmDeleteId(null);
    },
    onError: () => setNotice("删除失败，请重试。"),
    onSettled: invalidate,
  });

  function closeForm() {
    setFormOpen(false);
    setEditing(null);
    setLine("");
    setInitialLine("");
    setFormError("");
    setPickedImages([]);
    setRemoveImage(false);
  }

  function openCreate() {
    closeForm();
    setFormOpen(true);
  }

  function openEdit(task: Task) {
    setEditing(task);
    const startLine =
      task.rawLine ||
      [task.name, "", "", "", "", task.description, String(task.price)].join("\t");
    setLine(startLine);
    setInitialLine(startLine);
    setFormError("");
    setPickedImages([]);
    setRemoveImage(false);
    setFormOpen(true);
  }

  async function onPickImages(event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.target.files ?? []);
    event.target.value = "";
    if (files.length === 0) return;
    try {
      const images: { dataBase64: string; mimeType: string; preview: string }[] = [];
      for (const file of files) {
        const image = await fileToImage(file);
        images.push({ ...image, preview: `data:image/jpeg;base64,${image.dataBase64}` });
      }
      // Editing replaces the single image; creating appends in pick order.
      setPickedImages((prev) => (editing ? images.slice(0, 1) : [...prev, ...images]));
      setRemoveImage(false);
      setFormError("");
    } catch {
      setFormError("有图片读不出来，换一张试试。");
    }
  }

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (batchLines.length === 0) {
      setFormError("先把商品信息粘贴进来，一行一件。");
      return;
    }
    if (editing) {
      if (effective.problems.length > 0 || effective.price === null) {
        setFormError(`这行还没读全：${effective.problems.join("；")}。按格式检查一下。`);
        return;
      }
      setFormError("");
      const first = pickedImages[0];
      save.mutate({
        name: effective.name,
        price: effective.price,
        category: effective.category,
        subcategory: effective.subcategory,
        description: effective.description,
        note: editing.note,
        rawLine: legacyUnchanged ? "" : (batchLines[0] ?? ""),
        image: first ? { dataBase64: first.dataBase64, mimeType: first.mimeType } : null,
      });
      return;
    }
    const badIndex = batchParsed.findIndex((item) => item.problems.length > 0 || item.price === null);
    if (badIndex >= 0) {
      const bad = batchParsed[badIndex];
      setFormError(
        `第 ${badIndex + 1} 件还没读全：${bad?.problems.join("；")}。改好再整批加入。`,
      );
      return;
    }
    setFormError("");
    saveBatch.mutate(
      batchParsed.map((item, i) => {
        const img = pickedImages[i];
        return {
          name: item.name,
          price: item.price ?? 0,
          category: item.category,
          subcategory: item.subcategory,
          description: item.description,
          note: "",
          rawLine: batchLines[i] ?? "",
          image: img ? { dataBase64: img.dataBase64, mimeType: img.mimeType } : null,
        };
      }),
    );
  }

  const tasks = tasksQuery.data?.tasks ?? [];
  const queue = tasks.filter((t) => t.status !== "published");
  const published = tasks
    .filter((t) => t.status === "published")
    .sort((a, b) => (b.publishedAt ?? "").localeCompare(a.publishedAt ?? ""));
  const visibleQueue = queueFilter === "all" ? queue : queue.filter((t) => t.status === queueFilter);
  const counts: Record<Status, number> = {
    pending: tasks.filter((t) => t.status === "pending").length,
    publishing: tasks.filter((t) => t.status === "publishing").length,
    published: published.length,
    cancelled: tasks.filter((t) => t.status === "cancelled").length,
  };

  const editingImage = editing ? taskImage(editing) : null;
  const formPreview = pickedImages[0]?.preview ?? (removeImage ? null : editingImage);
  const showPreview = batchLines.length > 0;
  const saving = save.isPending || saveBatch.isPending;

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--text)]">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      <main className="mx-auto w-full max-w-3xl px-4 pb-10">
        <p className="pt-4 text-sm text-[var(--dim)]">
          东兴数码 · 沈阳市大东区东北通讯市场北区一楼B19
        </p>

        {/* ---- 角色区 ---- */}
        <section aria-label="办公室角色" className="mt-3">
          <div className="rounded-[var(--radius)] bg-[var(--ink)] p-5 text-[var(--on-ink)]">
            <div className="flex items-start gap-4">
              <div
                aria-hidden="true"
                className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl bg-[var(--accent)] text-2xl font-bold text-[var(--on-accent)]"
              >
                发
              </div>
              <div className="min-w-0">
                <h1 className="text-xl font-bold">商品发布员</h1>
                <p className="mt-0.5 text-sm opacity-75">
                  负责把商品上架到「东兴数码」小程序
                  {counts.publishing > 0 ? ` · 正在发布 ${counts.publishing} 件` : ""}
                  {counts.pending > 0 ? ` · 待确认 ${counts.pending} 件` : ""}
                </p>
              </div>
              <span className="ml-auto shrink-0 rounded-full bg-[var(--green-bg)] px-2.5 py-1 text-xs font-semibold text-[var(--green)]">
                在岗
              </span>
            </div>
            <dl className="mt-4 space-y-2.5 text-sm leading-relaxed">
              <div>
                <dt className="font-semibold text-[var(--accent)]">职责</dt>
                <dd className="opacity-90">
                  你只给信息加图片，其余他自己填：拆字段、定大分类与子类、在管理后台发布，上架后截图核对首页效果。支持批量：多条信息加多张图片，他按顺序匹配文字和图片逐件发布。
                </dd>
              </div>
              <div>
                <dt className="font-semibold text-[var(--accent)]">怎么派活</dt>
                <dd className="opacity-90">
                  按这个格式给文字（一行一件，可多行），图片和文字一起给他，第几行配第几张图：
                  <span className="mt-1 block rounded-lg bg-white/10 px-3 py-2 font-medium">
                    {FORMAT_HINT}
                  </span>
                  <span className="mt-1 block opacity-75">
                    例：苹果 Ultra4　黑色　49MM　100%，27.9.18　A　系统27 全套　4800
                  </span>
                  在下面粘贴多行、一次选上多张图片就行；也可以直接在对话里把多张图片和多条信息一起发给 Muse，他按顺序匹配发布。
                </dd>
              </div>
              <div>
                <dt className="font-semibold text-[var(--accent)]">约定</dt>
                <dd className="opacity-90">
                  价格、成色不编造，没给的信息先问你；发布前先给你确认整理好的信息，你点头才真正上架。
                </dd>
              </div>
            </dl>
          </div>

          <div className="mt-3 grid grid-cols-2 gap-3">
            {[1, 2].map((n) => (
              <button
                key={n}
                type="button"
                aria-label={`空位 ${n}，后续可添加角色`}
                onClick={() => setNotice("想加新角色（比如客服、记账），直接在对话里告诉 Muse 就行。")}
                className="rounded-[var(--radius)] border-2 border-dashed border-[var(--border)] px-4 py-4 text-left text-sm text-[var(--dim)]"
              >
                <span className="block text-base font-semibold">空位</span>
                后续可添加角色
              </button>
            ))}
          </div>
        </section>

        {notice && (
          <p role="status" className="mt-4 rounded-[var(--radius)] bg-[var(--surface-alt)] px-4 py-3 text-sm">
            {notice}
          </p>
        )}

        {/* ---- 发布队列 ---- */}
        <section aria-label="商品发布任务队列" className="mt-8">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <h2 className="whitespace-nowrap text-lg font-bold">发布任务队列</h2>
            <span className="whitespace-nowrap text-sm text-[var(--dim)]">
              待确认 {counts.pending} · 发布中 {counts.publishing}
            </span>
            <button
              type="button"
              onClick={openCreate}
              className="ml-auto whitespace-nowrap rounded-full bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-[var(--on-accent)]"
            >
              ＋ 批量给发布员商品
            </button>
          </div>

          <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label="按状态筛选队列">
            {(
              [
                ["all", "全部"],
                ["pending", "待确认"],
                ["publishing", "发布中"],
                ["cancelled", "已取消"],
              ] as const
            ).map(([value, label]) => (
              <button
                key={value}
                type="button"
                aria-pressed={queueFilter === value}
                onClick={() => setQueueFilter(value)}
                className={`rounded-full px-3.5 py-1.5 text-sm font-medium ${
                  queueFilter === value
                    ? "bg-[var(--ink)] text-[var(--on-ink)]"
                    : "bg-[var(--surface)] text-[var(--dim)] border border-[var(--border)]"
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {formOpen && (
            <form
              onSubmit={onSubmit}
              className="mt-4 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4"
              aria-label={editing ? "编辑发布任务" : "批量给发布员商品"}
            >
              <h3 className="font-bold">
                {editing ? `编辑：${editing.name}` : "批量给发布员商品"}
              </h3>
              <p className="mt-1 text-sm text-[var(--dim)]">
                {editing
                  ? "改这一行文字，或更换图片，其余发布员自己填。"
                  : "粘贴多行信息（一行一件），再一次选上多张图片：第 1 行配第 1 张图，第 2 行配第 2 张，依次类推。只发一件也一样。"}
              </p>
              <p className="mt-2 rounded-lg bg-[var(--surface-alt)] px-3 py-2 text-xs leading-relaxed text-[var(--dim)]">
                格式：{FORMAT_HINT}
                <br />
                例：苹果 Ultra4　黑色　49MM　100%，27.9.18　A　系统27 全套　4800
              </p>
              <label className="mt-3 block text-sm">
                <span className="mb-1 block font-medium">
                  {editing ? "一行商品信息 *" : "商品信息（一行一件）*"}
                </span>
                <textarea
                  aria-label={editing ? "一行商品信息" : "商品信息，一行一件"}
                  rows={editing ? 3 : 6}
                  placeholder={
                    editing
                      ? EXAMPLE_LINE.replace(/\t/g, "　")
                      : `${EXAMPLE_LINE.replace(/\t/g, "　")}\n华为 Watch GT5　黑色　46MM　98%，26.5.1　A　全套　1299`
                  }
                  value={line}
                  onChange={(e) => setLine(e.target.value)}
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 leading-relaxed"
                />
              </label>
              {!editing && batchLines.length > 0 && (
                <p className="mt-1 text-xs text-[var(--dim)]">已读到 {batchLines.length} 件商品</p>
              )}

              {editing ? (
                <div className="mt-3 flex items-center gap-3">
                  {formPreview ? (
                    <img src={formPreview} alt="商品图片预览" className="h-20 w-20 rounded-lg object-cover" />
                  ) : (
                    <div className="flex h-20 w-20 items-center justify-center rounded-lg bg-[var(--surface-alt)] text-xs text-[var(--dim)]">
                      无图片
                    </div>
                  )}
                  <div className="flex flex-col gap-2">
                    <button
                      type="button"
                      onClick={() => fileRef.current?.click()}
                      className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 py-2 text-sm font-medium"
                    >
                      {formPreview ? "更换商品图片" : "选择商品图片"}
                    </button>
                    {formPreview && (
                      <button
                        type="button"
                        onClick={() => {
                          setPickedImages([]);
                          setRemoveImage(true);
                        }}
                        className="rounded-full px-4 py-1 text-sm text-[var(--danger)]"
                      >
                        移除图片
                      </button>
                    )}
                  </div>
                </div>
              ) : (
                <div className="mt-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => fileRef.current?.click()}
                      className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 py-2 text-sm font-medium"
                    >
                      {pickedImages.length > 0 ? "继续添加图片" : "选择商品图片（可多选）"}
                    </button>
                    <span className="text-sm text-[var(--dim)]">
                      已选 {pickedImages.length} 张
                      {batchLines.length > 0 ? ` / ${batchLines.length} 件商品` : ""}
                    </span>
                    {pickedImages.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setPickedImages([])}
                        className="rounded-full px-3 py-1 text-sm text-[var(--danger)]"
                      >
                        清空图片
                      </button>
                    )}
                  </div>
                  {pickedImages.length > 0 && (
                    <div className="mt-2 flex flex-wrap gap-2">
                      {pickedImages.map((img, i) => (
                        <div key={i} className="relative">
                          <img
                            src={img.preview}
                            alt={`第 ${i + 1} 张商品图片`}
                            className="h-16 w-16 rounded-lg object-cover"
                          />
                          <span className="absolute left-1 top-1 flex h-5 w-5 items-center justify-center rounded-full bg-[var(--accent)] text-xs font-bold text-[var(--on-accent)]">
                            {i + 1}
                          </span>
                          <button
                            type="button"
                            aria-label={`移除第 ${i + 1} 张图片`}
                            onClick={() =>
                              setPickedImages((prev) => prev.filter((_, j) => j !== i))
                            }
                            className="absolute -right-1.5 -top-1.5 flex h-6 w-6 items-center justify-center rounded-full bg-[var(--ink)] text-xs font-bold text-[var(--on-ink)]"
                          >
                            ✕
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
              <input
                ref={fileRef}
                type="file"
                accept="image/*"
                multiple={!editing}
                aria-label="上传商品图片"
                className="hidden"
                onChange={onPickImages}
              />

              {showPreview && !editing && (
                <div aria-label="配对预览" className="mt-4">
                  <p className="text-xs font-semibold text-[var(--dim)]">
                    发布员会按这个顺序逐件发布（共 {batchLines.length} 件）
                  </p>
                  {pickedImages.length !== batchLines.length && (
                    <p role="alert" className="mt-1.5 rounded-lg bg-[var(--amber-bg)] px-3 py-2 text-sm font-medium text-[var(--amber)]">
                      {pickedImages.length < batchLines.length
                        ? `图片比商品少 ${batchLines.length - pickedImages.length} 张：第 ${pickedImages.length + 1}–${batchLines.length} 件没有图片，确认后会先无图入队。`
                        : `图片比商品多 ${pickedImages.length - batchLines.length} 张：多出的第 ${batchLines.length + 1}–${pickedImages.length} 张不会被使用。`}
                    </p>
                  )}
                  <div className="mt-2 space-y-2">
                    {batchParsed.map((item, i) => {
                      const img = pickedImages[i];
                      return (
                        <div
                          key={i}
                          className="flex gap-3 rounded-lg border border-[var(--border)] bg-[var(--bg)] p-3"
                        >
                          <div className="relative shrink-0">
                            {img ? (
                              <img
                                src={img.preview}
                                alt={`第 ${i + 1} 件商品图片`}
                                className="h-16 w-16 rounded-lg object-cover"
                              />
                            ) : (
                              <div className="flex h-16 w-16 items-center justify-center rounded-lg bg-[var(--amber-bg)] text-xs font-medium text-[var(--amber)]">
                                缺图
                              </div>
                            )}
                            <span className="absolute left-1 top-1 flex h-5 w-5 items-center justify-center rounded-full bg-[var(--accent)] text-xs font-bold text-[var(--on-accent)]">
                              {i + 1}
                            </span>
                          </div>
                          <div className="min-w-0 text-sm">
                            {item.problems.length > 0 ? (
                              <p role="alert" className="font-medium text-[var(--danger)]">
                                第 {i + 1} 件还没读全：{item.problems.join("；")}
                              </p>
                            ) : (
                              <>
                                <p className="font-bold">
                                  {item.name}{" "}
                                  <span className="tabular-nums text-[var(--accent)]">
                                    {item.price !== null ? formatPrice(item.price) : ""}
                                  </span>
                                </p>
                                <p className="mt-0.5 text-[var(--dim)]">
                                  {item.category
                                    ? `${item.category}${item.subcategory ? ` / ${item.subcategory}` : ""}`
                                    : "分类待发布员判断"}
                                </p>
                                <p className="mt-0.5 leading-relaxed">{item.description}</p>
                              </>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {showPreview && editing && (
                <div aria-label="解析预览" className="mt-4 rounded-lg border border-[var(--border)] bg-[var(--bg)] p-3">
                  <p className="text-xs font-semibold text-[var(--dim)]">发布员会这样填</p>
                  {effective.problems.length > 0 ? (
                    <p role="alert" className="mt-1.5 text-sm font-medium text-[var(--danger)]">
                      还没读全：{effective.problems.join("；")}。按上面的格式检查一下。
                    </p>
                  ) : (
                    <div className="mt-1.5 flex gap-3">
                      {formPreview && (
                        <img src={formPreview} alt="商品图片预览" className="h-16 w-16 shrink-0 rounded-lg object-cover" />
                      )}
                      <div className="min-w-0 text-sm">
                        <p className="font-bold">
                          {effective.name}{" "}
                          <span className="tabular-nums text-[var(--accent)]">
                            {effective.price !== null ? formatPrice(effective.price) : ""}
                          </span>
                        </p>
                        <p className="mt-0.5 text-[var(--dim)]">
                          {effective.category
                            ? `${effective.category}${effective.subcategory ? ` / ${effective.subcategory}` : ""}`
                            : "分类待发布员判断"}
                        </p>
                        <p className="mt-0.5 leading-relaxed">{effective.description}</p>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {formError && (
                <p role="alert" className="mt-3 text-sm font-medium text-[var(--danger)]">
                  {formError}
                </p>
              )}
              <div className="mt-4 flex gap-2">
                <button
                  type="submit"
                  disabled={saving}
                  className="flex-1 rounded-full bg-[var(--accent)] px-4 py-2.5 font-semibold text-[var(--on-accent)] disabled:opacity-60"
                >
                  {saving
                    ? "保存中…"
                    : editing
                      ? "保存修改"
                      : batchLines.length > 1
                        ? `确认，整批加入队列（${batchLines.length} 件）`
                        : "确认，加入队列"}
                </button>
                <button
                  type="button"
                  onClick={closeForm}
                  className="rounded-full border border-[var(--border)] px-5 py-2.5 font-medium"
                >
                  取消
                </button>
              </div>
            </form>
          )}

          <div className="mt-4 space-y-3">
            {tasksQuery.isPending && <p className="text-sm text-[var(--dim)]">正在加载队列…</p>}
            {tasksQuery.isError && (
              <div className="rounded-[var(--radius)] bg-[var(--surface)] p-4 text-sm">
                <p>队列加载失败。</p>
                <button
                  type="button"
                  onClick={() => tasksQuery.refetch()}
                  className="mt-2 rounded-full bg-[var(--ink)] px-4 py-2 font-medium text-[var(--on-ink)]"
                >
                  重新加载
                </button>
              </div>
            )}
            {!tasksQuery.isPending && !tasksQuery.isError && visibleQueue.length === 0 && (
              <p className="rounded-[var(--radius)] border border-dashed border-[var(--border)] px-4 py-6 text-center text-sm text-[var(--dim)]">
                {queue.length === 0
                  ? "队列是空的。点「批量给发布员商品」，多行信息加多张图片，按顺序匹配。"
                  : "这个状态下暂时没有商品。"}
              </p>
            )}
            {visibleQueue.map((task) => (
              <TaskCard
                key={task.id}
                task={task}
                busy={setStatus.isPending || remove.isPending}
                confirmDelete={confirmDeleteId === task.id}
                onStatus={(status) => setStatus.mutate({ id: task.id, status })}
                onEdit={() => openEdit(task)}
                onAskDelete={() => setConfirmDeleteId(task.id)}
                onCancelDelete={() => setConfirmDeleteId(null)}
                onDelete={() => remove.mutate(task.id)}
              />
            ))}
          </div>
        </section>

        {/* ---- 已发布记录 ---- */}
        <section aria-label="已发布记录" className="mt-10">
          <h2 className="text-lg font-bold">
            已发布记录{" "}
            <span className="text-sm font-normal text-[var(--dim)]">共 {published.length} 件</span>
          </h2>
          <div className="mt-3 space-y-3">
            {published.length === 0 && (
              <p className="rounded-[var(--radius)] border border-dashed border-[var(--border)] px-4 py-6 text-center text-sm text-[var(--dim)]">
                还没有已发布的记录。商品上架后，把它标记为「已发布」就会出现在这里。
              </p>
            )}
            {published.map((task) => (
              <TaskCard
                key={task.id}
                task={task}
                busy={setStatus.isPending || remove.isPending}
                confirmDelete={confirmDeleteId === task.id}
                onStatus={(status) => setStatus.mutate({ id: task.id, status })}
                onEdit={() => openEdit(task)}
                onAskDelete={() => setConfirmDeleteId(task.id)}
                onCancelDelete={() => setConfirmDeleteId(null)}
                onDelete={() => remove.mutate(task.id)}
              />
            ))}
          </div>
        </section>
      </main>
    </div>
  );
}

function TaskCard({
  task,
  busy,
  confirmDelete,
  onStatus,
  onEdit,
  onAskDelete,
  onCancelDelete,
  onDelete,
}: {
  task: Task;
  busy: boolean;
  confirmDelete: boolean;
  onStatus: (status: Status) => void;
  onEdit: () => void;
  onAskDelete: () => void;
  onCancelDelete: () => void;
  onDelete: () => void;
}) {
  const meta = STATUS_META[task.status];
  const image = taskImage(task);
  const categoryLine = [task.category, task.subcategory].filter(Boolean).join(" / ");

  return (
    <article className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4">
      <div className="flex gap-3">
        {image ? (
          <img
            src={image}
            alt={`${task.name} 实拍图`}
            className="h-24 w-24 shrink-0 rounded-lg object-cover"
          />
        ) : (
          <div className="flex h-24 w-24 shrink-0 items-center justify-center rounded-lg bg-[var(--surface-alt)] text-xs text-[var(--dim)]">
            无图片
          </div>
        )}
        <div className="min-w-0 flex-1">
          <div className="flex items-start gap-2">
            <h3 className="min-w-0 flex-1 font-bold leading-snug">{task.name}</h3>
            <span
              className="shrink-0 rounded-full px-2.5 py-1 text-xs font-semibold"
              style={{ color: meta.color, backgroundColor: meta.bg }}
            >
              {meta.label}
            </span>
          </div>
          <p className="mt-1 text-xl font-bold tabular-nums text-[var(--accent)]">
            {formatPrice(task.price)}
          </p>
          {categoryLine && <p className="mt-0.5 text-sm text-[var(--dim)]">{categoryLine}</p>}
          {task.description && (
            <p className="mt-1 text-sm leading-relaxed">{task.description}</p>
          )}
          {task.note && (
            <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">备注：{task.note}</p>
          )}
          <p className="mt-1.5 text-xs text-[var(--dim)]">
            {task.status === "published" && task.publishedAt
              ? `发布于 ${formatTime(task.publishedAt)}`
              : `提交于 ${formatTime(task.createdAt)}`}
          </p>
        </div>
      </div>

      {confirmDelete ? (
        <div className="mt-3 flex items-center gap-2 rounded-lg bg-[var(--grey-bg)] px-3 py-2 text-sm">
          <span className="flex-1">确定删除「{task.name}」？</span>
          <button
            type="button"
            disabled={busy}
            onClick={onDelete}
            className="rounded-full bg-[var(--danger)] px-4 py-1.5 font-semibold text-white disabled:opacity-60"
          >
            删除
          </button>
          <button
            type="button"
            onClick={onCancelDelete}
            className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 py-1.5 font-medium"
          >
            不删
          </button>
        </div>
      ) : (
        <div className="mt-3 flex flex-wrap gap-2">
          {task.status === "pending" && (
            <button
              type="button"
              disabled={busy}
              onClick={() => onStatus("publishing")}
              className="rounded-full bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-[var(--on-accent)] disabled:opacity-60"
            >
              确认，开始发布
            </button>
          )}
          {task.status === "publishing" && (
            <>
              <button
                type="button"
                disabled={busy}
                onClick={() => onStatus("published")}
                className="rounded-full bg-[var(--green)] px-4 py-2 text-sm font-semibold text-white disabled:opacity-60"
              >
                已上架，标记已发布
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => onStatus("pending")}
                className="rounded-full border border-[var(--border)] px-4 py-2 text-sm font-medium disabled:opacity-60"
              >
                退回待确认
              </button>
            </>
          )}
          {task.status === "cancelled" && (
            <button
              type="button"
              disabled={busy}
              onClick={() => onStatus("pending")}
              className="rounded-full bg-[var(--ink)] px-4 py-2 text-sm font-semibold text-[var(--on-ink)] disabled:opacity-60"
            >
              恢复到待确认
            </button>
          )}
          {(task.status === "pending" || task.status === "publishing") && (
            <button
              type="button"
              disabled={busy}
              onClick={() => onStatus("cancelled")}
              className="rounded-full border border-[var(--border)] px-4 py-2 text-sm font-medium text-[var(--dim)] disabled:opacity-60"
            >
              取消发布
            </button>
          )}
          <button
            type="button"
            onClick={onEdit}
            aria-label={`编辑 ${task.name}`}
            className="rounded-full border border-[var(--border)] px-4 py-2 text-sm font-medium"
          >
            编辑
          </button>
          <button
            type="button"
            onClick={onAskDelete}
            aria-label={`删除 ${task.name}`}
            className="ml-auto rounded-full px-3 py-2 text-sm font-medium text-[var(--danger)]"
          >
            删除
          </button>
        </div>
      )}
    </article>
  );
}
