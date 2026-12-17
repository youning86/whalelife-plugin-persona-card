/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { registerSettingsPage } from "../src/page.ts";
import { fakeContext, memoryPersonas, response } from "./helpers.ts";

function harness(features = { get: true, create: true }) {
  const { ctx, pages, apis } = fakeContext();
  const memory = memoryPersonas([{ id: "persona_a", name: "林华华", model: null, prompt: "提示词", avatarPngBase64: null }]);
  ctx.personas = { list: memory.list, ...(features.get ? { get: memory.get } : {}), ...(features.create ? { create: memory.create } : {}) };
  registerSettingsPage(ctx, { list: true, ...features });
  return { pages, apis };
}

function scriptOf(body: string) {
  const m = body.match(/<script>([\s\S]*)<\/script>/);
  assert.ok(m, "页面应包含内联脚本");
  return m[1];
}

test("设置页注册为 settings 入口：两列导出/导入，导入只有新建，无覆盖入口", async () => {
  const h = harness();
  const settings = h.pages.find((item) => item.path.endsWith("settings"));
  assert.ok(settings);
  assert.equal(settings.entry.settings, true);
  assert.equal(settings.entry.title, "人设卡");
  const res = response();
  await settings.handler({}, res);
  const body = res.state.body;
  assert.equal(res.state.status, 200);
  assert.match(body, /class="cols"/);
  for (const id of ["exportId", "exportAvatar", "exportName", "exportMeta", "exportBtn", "file", "importPreview", "cardImage", "cardDefaultAvatar", "cardPrompt", "importName", "importBtn", "cardWarning", "exportLinkRow", "exportLink"]) {
    assert.ok(body.includes('id="' + id + '"'), "页面缺少 #" + id);
  }
  assert.ok(!body.includes("overwriteId") && !body.includes("overwriteBtn") && !body.includes("覆盖所选人设"));
  assert.match(body, /新建人设/);
  assert.match(body, /完整提示词/);
  assert.match(body, /accept="\.png,\.json,image\/png,application\/json"/);
  assert.match(body, /JSON 角色卡/);
  assert.match(body, /使用 WhaleLife 默认头像/);
  assert.match(body, /只写入人格名称、完整提示词和头像/);
  assert.doesNotMatch(body, /宿主能力|id="caps"/);
  assert.match(body, /选择人设（共 <span id="count">…<\/span> 个）/);
});

test("内联脚本能被浏览器解析，且导出前有确认对话框", async () => {
  const h = harness();
  const res = response();
  await h.pages.find((item) => item.path.endsWith("settings")).handler({}, res);
  const script = res.state.body.match(/<script>([\s\S]*)<\/script>/);
  assert.ok(script);
  assert.doesNotThrow(() => new Function(script![1]));
  assert.match(script![1], /window\.confirm\(/);
  assert.match(script![1], /完整提示词和头像写入 PNG 角色卡/);
  assert.match(script![1], /confirmed: true/);
  assert.match(script![1], /avatarSkipped/);
  assert.match(script![1], /jsonText/);
  assert.match(script![1], /showPreview/);
  assert.match(script![1], /offerDownload/);
  assert.match(script![1], /r\.downloadPath/);
  assert.match(script![1], /点击下载/);
  assert.match(script![1], /超过 2 MiB 头像上限/);
});

test("宿主缺能力时页面明确标注（能力行显示 ✗）", async () => {
  const h = harness({ get: false, create: false });
  const res = response();
  await h.pages.find((item) => item.path.endsWith("settings")).handler({}, res);
  assert.match(res.state.body, /当前宿主缺少 personas\.get（读取提示词） \/ personas\.create（新建）/);
  assert.match(scriptOf(res.state.body), /当前宿主缺少 personas\.get，无法导出提示词/);
  assert.match(scriptOf(res.state.body), /当前宿主缺少 personas\.create，无法导入/);
});
