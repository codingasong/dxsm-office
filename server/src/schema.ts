import { integer, real, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const publishTasks = sqliteTable("publish_tasks", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  seedKey: text("seed_key").unique(),
  name: text("name").notNull(),
  price: real("price").notNull(),
  category: text("category").notNull().default(""),
  subcategory: text("subcategory").notNull().default(""),
  description: text("description").notNull().default(""),
  note: text("note").notNull().default(""),
  rawLine: text("raw_line").notNull().default(""),
  status: text("status", { enum: ["pending", "publishing", "published", "cancelled"] })
    .notNull()
    .default("pending"),
  imageBlobKey: text("image_blob_key"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  publishedAt: integer("published_at", { mode: "timestamp_ms" }),
});
