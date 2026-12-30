ALTER TABLE publish_tasks ADD COLUMN raw_line TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
UPDATE publish_tasks SET raw_line = '苹果 Ultra4	黑色	49MM	100%，27.9.18	A	系统27 全套	4800' WHERE seed_key = 'ultra4-4800';
