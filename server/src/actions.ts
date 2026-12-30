// 东兴数码办公室：商品发布员的发布任务队列。
// 用户提交商品图片与信息 -> 待确认 -> 确认后发布中 -> 已发布 / 已取消。
import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { desc, eq } from "drizzle-orm";
import * as schema from "./schema";

const statusSchema = z.enum(["pending", "publishing", "published", "cancelled"]);

const taskFields = {
  name: z.string().trim().min(1, "请填写商品名称").max(80),
  price: z.number().nonnegative("价格不能为负数").max(10_000_000),
  category: z.string().trim().max(30).default(""),
  subcategory: z.string().trim().max(40).default(""),
  description: z.string().trim().max(500).default(""),
  note: z.string().trim().max(500).default(""),
  rawLine: z.string().trim().max(500).default(""),
};

const imageInput = z
  .object({
    dataBase64: z.string().min(1).max(8_000_000),
    mimeType: z.string().max(60),
  })
  .nullable()
  .optional();

const taskOut = z.object({
  id: z.number(),
  seedKey: z.string().nullable(),
  name: z.string(),
  price: z.number(),
  category: z.string(),
  subcategory: z.string(),
  description: z.string(),
  note: z.string(),
  rawLine: z.string(),
  status: statusSchema,
  imageUrl: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  publishedAt: z.string().nullable(),
});

type TaskRow = typeof schema.publishTasks.$inferSelect;

async function toOut(ctx: Ctx, row: TaskRow): Promise<z.infer<typeof taskOut>> {
  let imageUrl: string | null = null;
  if (row.imageBlobKey) {
    imageUrl = await ctx.blobs.getUrl(row.imageBlobKey).catch(() => null);
  }
  return {
    id: row.id,
    seedKey: row.seedKey,
    name: row.name,
    price: row.price,
    category: row.category,
    subcategory: row.subcategory,
    description: row.description,
    note: row.note,
    rawLine: row.rawLine,
    status: row.status,
    imageUrl,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    publishedAt: row.publishedAt ? row.publishedAt.toISOString() : null,
  };
}

async function storeImage(
  ctx: Ctx,
  image: { dataBase64: string; mimeType: string },
): Promise<string> {
  if (!/^image\/(jpeg|png|webp|gif)$/.test(image.mimeType)) {
    throw new Error("图片格式不支持，请换 JPG 或 PNG 图片");
  }
  const bytes = Uint8Array.from(atob(image.dataBase64), (c) => c.charCodeAt(0));
  const key = `task-images/${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  await ctx.blobs.put(key, bytes, { contentType: image.mimeType });
  return key;
}

export const Actions = {
  listTasks: defineAction({
    description: "列出全部商品发布任务（队列与已发布记录），最新在前。",
    request: z.object({}),
    response: z.object({ tasks: z.array(taskOut) }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.publishTasks)
        .orderBy(desc(schema.publishTasks.id));
      return { tasks: await Promise.all(rows.map((r) => toOut(ctx, r))) };
    },
  }),

  createTask: defineAction({
    description: "新增一件待发布商品到发布员队列，状态为待确认。",
    request: z.object({ ...taskFields, image: imageInput }),
    response: z.object({ task: taskOut }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const imageBlobKey = args.image ? await storeImage(ctx, args.image) : null;
      const now = new Date();
      const [row] = await db
        .insert(schema.publishTasks)
        .values({
          name: args.name,
          price: args.price,
          category: args.category,
          subcategory: args.subcategory,
          description: args.description,
          note: args.note,
          rawLine: args.rawLine,
          status: "pending",
          imageBlobKey,
          createdAt: now,
          updatedAt: now,
        })
        .returning();
      if (!row) throw new Error("添加失败，请重试");
      ctx.invalidateQueries();
      return { task: await toOut(ctx, row) };
    },
  }),

  createTasksBatch: defineAction({
    description: "批量新增待发布商品：多行信息与多张图片已按顺序配对，每件一条待确认任务。",
    request: z.object({
      items: z
        .array(z.object({ ...taskFields, image: imageInput }))
        .min(1)
        .max(50),
    }),
    response: z.object({ created: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const now = new Date();
      for (const item of args.items) {
        const imageBlobKey = item.image ? await storeImage(ctx, item.image) : null;
        await db.insert(schema.publishTasks).values({
          name: item.name,
          price: item.price,
          category: item.category,
          subcategory: item.subcategory,
          description: item.description,
          note: item.note,
          rawLine: item.rawLine,
          status: "pending",
          imageBlobKey,
          createdAt: now,
          updatedAt: now,
        });
      }
      ctx.invalidateQueries();
      return { created: args.items.length };
    },
  }),

  updateTask: defineAction({
    description: "修改一件发布任务的商品信息，可同时更换或移除图片。",
    request: z.object({
      id: z.number().int().positive(),
      ...taskFields,
      image: imageInput,
      removeImage: z.boolean().default(false),
    }),
    response: z.object({ task: taskOut }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [existing] = await db
        .select()
        .from(schema.publishTasks)
        .where(eq(schema.publishTasks.id, args.id));
      if (!existing) throw new Error("这件商品已不存在");
      let imageBlobKey = existing.imageBlobKey;
      if (args.image) {
        imageBlobKey = await storeImage(ctx, args.image);
        if (existing.imageBlobKey) {
          await ctx.blobs.delete(existing.imageBlobKey).catch(() => undefined);
        }
      } else if (args.removeImage && existing.imageBlobKey) {
        await ctx.blobs.delete(existing.imageBlobKey).catch(() => undefined);
        imageBlobKey = null;
      }
      const [row] = await db
        .update(schema.publishTasks)
        .set({
          name: args.name,
          price: args.price,
          category: args.category,
          subcategory: args.subcategory,
          description: args.description,
          note: args.note,
          rawLine: args.rawLine,
          imageBlobKey,
          updatedAt: new Date(),
        })
        .where(eq(schema.publishTasks.id, args.id))
        .returning();
      if (!row) throw new Error("保存失败，请重试");
      ctx.invalidateQueries();
      return { task: await toOut(ctx, row) };
    },
  }),

  setTaskStatus: defineAction({
    description: "流转发布任务状态：待确认、发布中、已发布或已取消。",
    request: z.object({ id: z.number().int().positive(), status: statusSchema }),
    response: z.object({ task: taskOut }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const now = new Date();
      const [row] = await db
        .update(schema.publishTasks)
        .set({
          status: args.status,
          updatedAt: now,
          publishedAt: args.status === "published" ? now : undefined,
        })
        .where(eq(schema.publishTasks.id, args.id))
        .returning();
      if (!row) throw new Error("这件商品已不存在");
      ctx.invalidateQueries();
      return { task: await toOut(ctx, row) };
    },
  }),

  deleteTask: defineAction({
    description: "从队列中删除一件发布任务及其图片。",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [existing] = await db
        .select()
        .from(schema.publishTasks)
        .where(eq(schema.publishTasks.id, args.id));
      if (existing?.imageBlobKey) {
        await ctx.blobs.delete(existing.imageBlobKey).catch(() => undefined);
      }
      await db
        .delete(schema.publishTasks)
        .where(eq(schema.publishTasks.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  seedInitialTask: defineAction({
    description: "首次打开时放入用户已提交、正在发布的那台苹果 Ultra4（仅一次）。",
    request: z.object({}),
    response: z.object({ seeded: z.boolean() }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const [existing] = await db
        .select()
        .from(schema.publishTasks)
        .where(eq(schema.publishTasks.seedKey, "ultra4-4800"));
      if (existing) return { seeded: false };
      const now = new Date();
      await db.insert(schema.publishTasks).values({
        seedKey: "ultra4-4800",
        name: "苹果Ultra4",
        price: 4800,
        category: "苹果手表",
        subcategory: "Ultra4",
        description: "苹果 Ultra4 黑色 49MM，电池100%，保修到27.9.18，A，系统27，全套",
        note: "另一台，新增发布（店里已有一台同款 ¥4899 在售）",
        rawLine: "苹果 Ultra4\t黑色\t49MM\t100%，27.9.18\tA\t系统27 全套\t4800",
        status: "publishing",
        createdAt: now,
        updatedAt: now,
      });
      ctx.invalidateQueries();
      return { seeded: true };
    },
  }),
} satisfies ActionsModule;
