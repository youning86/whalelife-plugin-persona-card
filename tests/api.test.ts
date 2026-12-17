/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { deflateSync } from "node:zlib";
import { registerSettingsPage } from "../src/page.ts";
import { makeCoverPng } from "../src/cover.ts";
import { buildPng, crc32, parseChunks, pngSize, readCardJson, readTextChunks, textChunk, writeCardChunks } from "../src/png.ts";
import { fakeContext, memoryPersonas, reqBody, response, type FakePersona } from "./helpers.ts";

const b64 = (value: unknown) => Buffer.from(JSON.stringify(value), "utf8").toString("base64");
const embed = (card: unknown, image = makeCoverPng(16)) => Buffer.from(writeCardChunks(image, { chara: b64(card) })).toString("base64");

function chunk(type: string, data: Buffer): Buffer {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  Buffer.from(type, "latin1").copy(out, 4);
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}
function makeBigPng(width: number, height: number): Uint8Array {
  const raw = Buffer.alloc((width * 3 + 1) * height);
  let state = 0x2468ace1;
  let p = 0;
  for (let y = 0; y < height; y += 1) {
    raw[p++] = 0;
    for (let x = 0; x < width * 3; x += 1) {
      state = (Math.imul(state, 1103515245) + 12345) >>> 0;
      raw[p++] = (state >>> 16) & 0xff;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 2;
  return new Uint8Array(Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 0 })),
    chunk("IEND", Buffer.alloc(0)),
  ]));
}
function setup(features = { get: true, create: true }, initial?: FakePersona[]) {
  const { ctx, pages, apis } = fakeContext();
  const memory = memoryPersonas(initial ?? [{
    id: "persona_a", name: "林华华", model: "chat-1", prompt: "你是林华华，说话简短。", avatarPngBase64: null,
  }]);
  ctx.personas = {
    list: memory.list,
    ...(features.get ? { get: memory.get } : {}),
    ...(features.create ? { create: memory.create } : {}),
  };
  registerSettingsPage(ctx, { list: true, ...features });
  const call = async (suffix: string, body: unknown) => {
    const api = apis.find((item) => item.path.endsWith(suffix));
    assert.ok(api, "缺少接口 " + suffix);
    const res = response();
    await api.handler(reqBody(body), res);
    return JSON.parse(res.state.body);
  };
  return { call, memory, pages, apis };
}

test("api/state 列出人设与宿主能力（不含 update）", async () => {
  const h = setup();
  const r = await h.call("api/state", {});
  assert.equal(r.ok, true);
  assert.deepEqual(r.features, { list: true, get: true, create: true });
  assert.equal(r.personas.length, 1);
  assert.equal(r.personas[0].name, "林华华");
  assert.ok(!h.apis.some((a) => a.path.endsWith("api/update")), "不再提供覆盖更新接口");
});

test("api/persona 预览：只返回提示词字数，不返回提示词内容", async () => {
  const h = setup();
  const r = await h.call("api/persona", { id: "persona_a" });
  assert.equal(r.ok, true);
  assert.equal(r.persona.promptChars, Array.from("你是林华华，说话简短。").length);
  assert.equal(r.persona.prompt, undefined);
  assert.equal((await h.call("api/persona", { id: "missing" })).ok, false);
});

test("api/export：必须确认后才导出；卡片只含名称/提示词/来源标记，不带本地信息", async () => {
  const h = setup();
  const unconfirmed = await h.call("api/export", { personaId: "persona_a" });
  assert.equal(unconfirmed.ok, false);
  assert.match(unconfirmed.error, /确认/);

  const r = await h.call("api/export", { personaId: "persona_a", confirmed: true });
  assert.equal(r.ok, true);
  assert.equal(r.filename, "林华华.png");
  assert.equal(r.card.spec, "chara_card_v2");
  assert.equal(r.width, 512);
  const png = Buffer.from(r.pngBase64, "base64");
  assert.equal(png.length, r.bytes);
  const card = readCardJson(new Uint8Array(png))!.card;
  assert.equal(card.spec, "chara_card_v2");
  assert.equal(card.data.name, "林华华");
  assert.equal(card.data.description, "你是林华华，说话简短。");
  assert.deepEqual(card.data.extensions, { whalelife: { source: "whalelife" } });
  const raw = JSON.stringify(card);
  for (const forbidden of ["persona_a", "chat-1", "permission", "personaId"]) {
    assert.ok(!raw.includes(forbidden), "导出卡不应带本地信息：" + forbidden);
  }
  assert.deepEqual(Object.keys(readTextChunks(new Uint8Array(png))), ["chara"]);
});

test("api/export 返回原生下载链接；GET download 用附件方式返回 PNG，坏令牌 404", async () => {
  const h = setup();
  const r = await h.call("api/export", { personaId: "persona_a", confirmed: true });
  assert.equal(r.ok, true);
  assert.match(r.downloadPath, /^\/plugins\/persona-card\/download\?token=[a-f0-9]{48}$/);
  const downloadPage = h.pages.find((item) => item.path.endsWith("download"));
  assert.ok(downloadPage, "应注册 download 页面路由");
  assert.equal(downloadPage.entry, undefined);
  const res = response();
  await downloadPage.handler({ url: r.downloadPath }, res);
  assert.equal(res.state.status, 200);
  assert.match(res.state.headers["Content-Type"], /image\/png/);
  assert.match(res.state.headers["Content-Disposition"], /^attachment; filename="persona\.png"; filename\*=UTF-8''/);
  assert.deepEqual(Buffer.from(res.state.body), Buffer.from(r.pngBase64, "base64"));

  const bad = response();
  await downloadPage.handler({ url: "/plugins/persona-card/download?token=deadbeef" }, bad);
  assert.equal(bad.state.status, 404);
});

test("api/export：头像原有元数据被清理后再嵌入；有头像时用头像尺寸", async () => {
  const image = makeCoverPng(40);
  const dirty = buildPng([
    ...parseChunks(image).slice(0, -1),
    textChunk("Comment", "private-note"),
    textChunk("chara", b64({ name: "旧", description: "旧" })),
    parseChunks(image).at(-1)!,
  ]);
  const h = setup(undefined, [{
    id: "persona_b", name: "有头像", model: null, prompt: "提示词",
    avatarPngBase64: Buffer.from(dirty).toString("base64"),
  }]);
  const r = await h.call("api/export", { personaId: "persona_b", confirmed: true });
  assert.equal(r.ok, true);
  const png = new Uint8Array(Buffer.from(r.pngBase64, "base64"));
  assert.deepEqual(pngSize(png), { width: 40, height: 40 });
  assert.deepEqual(Object.keys(readTextChunks(png)), ["chara"]);
  assert.ok(!Buffer.from(readTextChunks(png).chara, "base64").toString("utf8").includes("private-note"));
});

test("api/inspect：解析角色卡返回预览（不写库、不回传头像 base64）", async () => {
  const h = setup();
  const pngBase64 = embed({
    spec: "chara_card_v2",
    data: { name: "艾莉丝", description: "银发精灵药师。", personality: "温柔", first_mes: "欢迎光临。", tags: ["fantasy"] },
  });
  const r = await h.call("api/inspect", { pngBase64 });
  assert.equal(r.ok, true);
  assert.equal(r.card.name, "艾莉丝");
  assert.equal(r.card.source, "sillytavern");
  assert.equal(r.card.hasFirstMessage, true);
  assert.equal(r.card.avatarPngBase64, undefined);
  assert.equal(r.card.avatarSkipped, false);
  assert.equal(r.card.avatarBytes, makeCoverPng(16).length);
  assert.match(r.card.prompt, /银发精灵药师。[\s\S]*【性格】\n温柔/);
  assert.equal(h.memory.store.size, 1, "预览不应创建人设");
});

test("api/import：只新建人设；头像用清理后的干净 PNG；支持改名与空名回退", async () => {
  const h = setup();
  const image = makeCoverPng(24);
  const dirty = buildPng([
    ...parseChunks(image).slice(0, -1),
    textChunk("Comment", "hidden"),
    parseChunks(image).at(-1)!,
  ]);
  const pngBase64 = embed({ spec: "chara_card_v2", data: { name: "艾莉丝", description: "银发精灵药师。", personality: "温柔" } }, dirty);
  const r = await h.call("api/import", { pngBase64 });
  assert.equal(r.ok, true);
  assert.equal(r.avatarSkipped, false);
  assert.equal(r.persona.name, "艾莉丝");
  assert.match(r.persona.id, /^persona_/);
  const created = h.memory.store.get(r.persona.id)!;
  assert.equal(created.prompt, "银发精灵药师。\n\n【性格】\n温柔");
  assert.equal(created.avatarPngBase64, Buffer.from(image).toString("base64"), "头像应清理为原始像素 PNG");
  assert.deepEqual(readTextChunks(Buffer.from(created.avatarPngBase64!, "base64")), {});
  assert.equal(h.memory.createdInputs[0].avatarPngBase64, Buffer.from(image).toString("base64"));

  const renamed = await h.call("api/import", { pngBase64, name: "  新名字  " });
  assert.equal(renamed.persona.name, "新名字");
  const blank = await h.call("api/import", { pngBase64, name: "   " });
  assert.equal(blank.persona.name, "艾莉丝");
});

test("api/import：卡片 <8 MiB 但卡面 >2 MiB 时不带头像导入，并在结果中说明", async () => {
  const h = setup();
  const bigImage = makeBigPng(900, 800);
  const pngBase64 = Buffer.from(writeCardChunks(bigImage, { chara: b64({ spec: "chara_card_v2", data: { name: "大卡面", description: "提示词仍可导入" } }) })).toString("base64");
  const inspected = await h.call("api/inspect", { pngBase64 });
  assert.equal(inspected.ok, true);
  assert.equal(inspected.card.avatarSkipped, true);
  assert.ok(inspected.card.avatarBytes > 2 * 1024 * 1024);

  const r = await h.call("api/import", { pngBase64 });
  assert.equal(r.ok, true);
  assert.equal(r.avatarSkipped, true);
  const created = h.memory.store.get(r.persona.id)!;
  assert.equal(created.prompt, "提示词仍可导入");
  assert.equal(created.avatarPngBase64, null);
  assert.equal("avatarPngBase64" in h.memory.createdInputs[0], false, "超过 2 MiB 时不向宿主传头像字段");
});

test("宿主缺能力时明确报错而不是静默成功；inspect 不依赖宿主仍可用", async () => {
  const host = setup({ get: false, create: false });
  assert.match((await host.call("api/export", { personaId: "persona_a", confirmed: true })).error, /不支持读取人设/);
  assert.match((await host.call("api/import", { pngBase64: embed({ spec: "chara_card_v2", data: { name: "x", description: "y" } }) })).error, /不支持新建人设/);
  const state = await host.call("api/state", {});
  assert.deepEqual(state.features, { list: true, get: false, create: false });
  const inspected = await host.call("api/inspect", { pngBase64: embed({ spec: "chara_card_v2", data: { name: "x", description: "y" } }) });
  assert.equal(inspected.ok, true);
});

test("坏输入：缺参 / 非 PNG / 不是角色卡 / 非法 base64", async () => {
  const h = setup();
  assert.match((await h.call("api/export", { confirmed: true })).error, /缺少 personaId/);
  assert.match((await h.call("api/inspect", { pngBase64: "not-base64!!!" })).error, /base64/);
  assert.match((await h.call("api/inspect", { pngBase64: Buffer.from("not a png").toString("base64") })).error, /PNG/);
  const plainPng = Buffer.from(makeCoverPng(8)).toString("base64");
  assert.match((await h.call("api/inspect", { pngBase64: plainPng })).error, /没有人设卡数据/);
  assert.match((await h.call("api/import", { pngBase64: plainPng })).error, /没有人设卡数据/);
});

test("JSON 角色卡：inspect 标注 json；import 只传提示词，不传头像（宿主使用默认头像）", async () => {
  const h = setup();
  const jsonText = JSON.stringify({
    spec: "chara_card_v2", spec_version: "2.0",
    data: { name: "JSON 角色", description: "来自 JSON 的角色。", personality: "冷静" },
  });
  const inspected = await h.call("api/inspect", { jsonText });
  assert.equal(inspected.ok, true);
  assert.equal(inspected.card.container, "json");
  assert.equal(inspected.card.source, "sillytavern");
  assert.equal(inspected.card.name, "JSON 角色");
  assert.equal(inspected.card.prompt, "来自 JSON 的角色。\n\n【性格】\n冷静");
  assert.equal(inspected.card.avatarPngBase64, undefined);
  assert.equal(inspected.card.avatarSkipped, false);
  assert.equal(inspected.card.avatarBytes, 0);
  assert.equal(h.memory.store.size, 1, "预览不应创建人设");

  const imported = await h.call("api/import", { jsonText, name: "改名 JSON" });
  assert.equal(imported.ok, true);
  assert.equal(imported.container, "json");
  assert.equal(imported.avatarSkipped, false);
  assert.equal(imported.persona.name, "改名 JSON");
  const created = h.memory.store.get(imported.persona.id)!;
  assert.equal(created.prompt, "来自 JSON 的角色。\n\n【性格】\n冷静");
  assert.equal(created.avatarPngBase64, null);
  assert.equal("avatarPngBase64" in h.memory.createdInputs[0], false, "JSON 卡片不传头像，宿主自动用默认头像");
});

test("JSON 角色卡坏输入：非法 JSON / 不是对象", async () => {
  const h = setup();
  assert.match((await h.call("api/inspect", { jsonText: "{bad" })).error, /不是合法的 JSON/);
  assert.match((await h.call("api/import", { jsonText: "[]" })).error, /不是 JSON 对象/);
  assert.equal(h.memory.store.size, 1);
});
