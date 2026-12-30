# Data Plan

## Context provenance
- `你在资源库里创建一个东兴数码办公室，把发布这个角色加里面` (verbatim request; office workspace containing the 商品发布员 role)
- `你能创建个自动发布商品的角色吗，我需要他帮我发布商品，我给他提供图片和商品信息，他自动发布` (prior user statement; role workflow: user supplies image + info, publisher publishes)
- `苹果 Ultra4 黑色 49MM 100%，27.9.18 A 系统27 全套 4800` + 实拍图 (prior user submission; the one real in-flight item, seeded once as 发布中)
- `是另一台，新增发布` (prior user confirmation; Ultra4 is a new listing, not a price change)
- Parent handoff: 店铺为沈阳市大东区东北通讯市场北区一楼B19，卖二手苹果/华为手表、平板等；发布前用户确认、发布后截图验证；约定不编造价格成色。队列除 Ultra4 外初始为空，不编造已发布数据。

## Tested sources
### User-supplied Ultra4 photo
**Used by**: seeded 发布中 record thumbnail (client asset import)
**Test command**: `ls -lh + gm identify ~/workspace/user/files/85266378-31A6-4C4A-94E6-4D611CD4B544-photo-CFBC9EB4-CCA6-4930-BAEE-8E016A14D68E.jpg`
**Sample output**: JPEG 1320x1760, 632K — black Apple Watch Ultra with purple strap in box, matches submitted item
**Processing**: copy into `client/src/assets/ultra4.jpg`, import in client, show for the seeded record (seed_key match). New tasks accept user image uploads stored via ctx.blobs (base64 through action, blob key in DB, URL resolved on list).

## Long-term data behavior
- **Refresh policy**: none; all data is user-entered in this office. No external fetch.
- **Growth**: one row per publish task; statuses 待确认 → 发布中 → 已发布 / 已取消. 已发布记录 is the same table filtered by status=published.
- **Ordering**: queue newest first within status groups; published list by published_at desc.
- **Time semantics**: created/updated/published instants stored as timestamp_ms, rendered viewer-local.

## Rejected approaches
- **Tried**: seeding sample published products to fill the page
  **Why rejected**: parent explicitly said 不要编造已发布商品数据；only the real Ultra4 in-flight item is seeded, once, idempotently via post_submit_action.

## Edit 2026-12-30: one-line intake format
- User: `这太麻烦了，还不如我自己发布呢，我只提供信息，这些都需要他自己填写` + format `产品型号 颜色 尺寸 电池·保修 成色 详情，系统，版本 零售价`, example `苹果 Ultra4 黑色 49MM 100%，27.9.18 A 系统27 全套 4800`, image and text together.
- New-task form replaced by one-line paste + image upload; client parses (tab/|/2+space separated), infers category/subcategory from model, shows preview before queueing. Raw line stored in `raw_line` (migration 0003) so editing reuses the same one-line form. Existing rows preserved.

## Edit 2026-12-30: batch intake
- User: `现在他只能单条发布，我要批量发布，给他多条信息，给他多张图片，他按顺序匹配文字和图片去发布`.
- Create form: multi-line textarea (one product per line) + multi-image upload numbered in pick order; line N pairs with image N; per-item pairing preview with missing/extra image warnings; whole batch queued via `createTasksBatch` (max 50). Single line + single image still works. Editing stays single-item.

## Edit 2026-12-31: no product name, 简介 carries everything
- User: `办公室的发布员是不是也需要适配一下` — mini-program products dropped the 名称 field; all info lives in 简介.
- Removed `name` everywhere: DB column dropped (migration 0004), actions no longer accept/return it, `description` is now required. Batch parse + pairing preview + edit preview + task cards show only 简介/价格/分类/图片; parse拼齐型号+颜色+尺寸+电池+保修+成色+详情 into 简介. Existing rows keep their 简介/价格/分类/图片.

## Edit 2026-12-31: immersive office scene
- User sent a reference screenshot: night high-rise office illustration on top, members as floating labels (avatar+name+green 待命 dot), dark member strip below (selected highlighted), then selected member info card. Members: 甜甜·总控、商品发布员， plus empty seats. Clicking scene label or strip switches member; publisher shows existing batch intake + queue + published records, data untouched.
- Scene image generated with media.image_gen (anime-style night office, floor-to-ceiling windows/city night, multi-monitor desks, warm light, no text), saved as `client/src/assets/office-scene.jpg (converted from generated webp; the CSS scanner chokes on webp binaries)` (2048x1152), imported by client. 6 members: 甜甜·总控 (center desk), 商品发布员 (right-front desk, default selected so queue shows on open), 4 空位 at empty desks/sofa. Whole page switched to a dark navy theme to blend with the scene. No server/schema changes.
