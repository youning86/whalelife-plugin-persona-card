/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import type { PluginContext } from "./src/context.ts";
import { registerSettingsPage } from "./src/page.ts";

/**
 * 插件入口：注册设置页 + 接口。
 * 需要宿主 personas 服务提供 get / create（可选新增，旧宿主只有 list()）：
 *   - 缺 get：只能解析/预览，不能导出（读不到提示词和头像）；
 *   - 缺 create：只能预览，不能导入。
 * 页面会按能力提示，不静默失败。
 */
export function apply(ctx: PluginContext): void {
  const p = ctx.personas;
  const features = {
    list: typeof p?.list === "function",
    get: typeof p?.get === "function",
    create: typeof p?.create === "function",
  };
  registerSettingsPage(ctx, features);
  ctx.logger.info("人设卡插件已启动", features);
}
