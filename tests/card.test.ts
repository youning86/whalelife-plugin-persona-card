/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { deflateSync } from "node:zlib";
import { buildCardV2, decodeCardPngBase64, exportCardPng, readCard, readJsonCard, safeFilename, tryReadCard, tryReadJsonCard } from "../src/card.ts";
import { makeCoverPng } from "../src/cover.ts";
import { buildPng, crc32, parseChunks, pngSize, readCardJson, readTextChunks, stripMetadata, textChunk, writeCardChunks } from "../src/png.ts";

const b64 = (value: unknown) => Buffer.from(JSON.stringify(value), "utf8").toString("base64");
const embed = (card: unknown, image = makeCoverPng(16)) => writeCardChunks(image, { chara: b64(card) });

function chunk(type: string, data: Buffer): Buffer {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  Buffer.from(type, "latin1").copy(out, 4);
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

/** 生成指定尺寸的合法 PNG（level 0 近似原始大小），用于构造 >2 MiB 卡面的测试卡。 */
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

test("buildCardV2：默认只写名称、提示词与自家来源标记，不带本地 ID/模型/权限", () => {
  const card = buildCardV2({ name: "小鲸", prompt: "你是小鲸。" });
  assert.equal(card.spec, "chara_card_v2");
  assert.equal(card.spec_version, "2.0");
  assert.deepEqual(Object.keys(card.data).sort(), [
    "alternate_greetings", "character_version", "creator", "creator_notes", "description", "extensions",
    "first_mes", "mes_example", "name", "personality", "post_history_instructions", "scenario",
    "system_prompt", "tags",
  ]);
  const data: any = card.data;
  assert.equal(data.name, "小鲸");
  assert.equal(data.description, "你是小鲸。");
  assert.deepEqual(data.tags, []);
  assert.equal(data.creator, "");
  assert.equal(data.creator_notes, "");
  assert.deepEqual(data.extensions, { whalelife: { source: "whalelife" } });
  const raw = JSON.stringify(card);
  for (const forbidden of ["personaId", "persona_", "permission", "\"model\""]) {
    assert.ok(!raw.includes(forbidden), "卡片不应包含本地字段：" + forbidden);
  }
});

test("导出：有头像用清理后的头像做卡面；头像原有元数据不会进入分享卡；提示词往返无损", () => {
  const base = makeCoverPng(48);
  const dirtyAvatar = buildPng([
    ...parseChunks(base).slice(0, -1),
    textChunk("Comment", "/home/secret/path"),
    textChunk("chara", b64({ spec: "chara_card_v2", data: { name: "旧卡", description: "旧内容" } })),
    parseChunks(base).at(-1)!,
  ]);
  const prompt = "你是林华华。\n\n说话简短、带点俏皮。\n喜欢用「～」结尾。";
  const { png, filename, card } = exportCardPng({
    name: "林华华", prompt, avatarPngBase64: Buffer.from(dirtyAvatar).toString("base64"),
  });
  assert.equal(filename, "林华华.png");
  assert.deepEqual(pngSize(png), { width: 48, height: 48 }, "卡面就是头像");
  assert.deepEqual(Object.keys(readTextChunks(png)), ["chara"], "只应有一个 chara 段，不带 Comment/旧卡数据");
  const rawText = Buffer.from(readTextChunks(png).chara, "base64").toString("utf8");
  assert.ok(!rawText.includes("/home/secret/path"));
  assert.deepEqual(parseChunks(png).find((c) => c.type === "IDAT")!.data, parseChunks(base).find((c) => c.type === "IDAT")!.data);
  assert.deepEqual((card.data as any).extensions, { whalelife: { source: "whalelife" } });

  const parsed = readCard(png);
  assert.equal(parsed.source, "whalelife");
  assert.equal(parsed.format, "chara_card_v2");
  assert.equal(parsed.name, "林华华");
  assert.equal(parsed.prompt, prompt, "原样往返，不加小节标记");
  assert.equal(parsed.hasFirstMessage, false);
  assert.equal(parsed.avatarSkipped, false);
  // 导入后的头像：去掉卡数据与全部附加元数据后的干净 PNG（与 stripMetadata 结果一致）
  assert.equal(parsed.avatarPngBase64, Buffer.from(stripMetadata(png)).toString("base64"));
  assert.equal(parsed.avatarPngBase64, Buffer.from(base).toString("base64"));
  assert.deepEqual(readTextChunks(Buffer.from(parsed.avatarPngBase64!, "base64")), {});
});

test("导出：没有头像时自动生成 512×512 渐变卡面", () => {
  const { png, filename } = exportCardPng({ name: "无名", prompt: "一段提示词" });
  assert.equal(filename, "无名.png");
  assert.deepEqual(pngSize(png), { width: 512, height: 512 });
  assert.equal(readCard(png).prompt, "一段提示词");
});

test("文件名清洗：非法字符与空白变下划线，空名回退 persona", () => {
  assert.equal(safeFilename('a/b\\c:d*e?f"g<h>i|j'), "a_b_c_d_e_f_g_h_i_j.png");
  assert.equal(safeFilename("  林 华 华  "), "林_华_华.png");
  assert.equal(safeFilename(""), "persona.png");
  assert.ok(safeFilename("长".repeat(200)).length <= 64);
});

test("导入酒馆 CCv2 卡：各字段按小节拼成提示词，开场白只提示不导入", () => {
  const stCard = {
    spec: "chara_card_v2", spec_version: "2.0",
    data: {
      name: "艾莉丝", description: "一位银发精灵药师。", personality: "温柔、毒舌。", scenario: "王都的草药店。",
      first_mes: "欢迎光临。", mes_example: "<START>\n{{user}}: 你好\n{{char}}: 嗯。",
      system_prompt: "", post_history_instructions: "回答不超过三句。",
      creator: "someone", tags: ["fantasy", "healer"], creator_notes: "示例卡",
    },
  };
  const parsed = readCard(embed(stCard));
  assert.equal(parsed.source, "sillytavern");
  assert.equal(parsed.format, "chara_card_v2");
  assert.equal(parsed.name, "艾莉丝");
  assert.equal(parsed.prompt, [
    "一位银发精灵药师。",
    "【性格】\n温柔、毒舌。",
    "【场景】\n王都的草药店。",
    "【附加要求】\n回答不超过三句。",
    "【对话示例】\n<START>\n{{user}}: 你好\n{{char}}: 嗯。",
  ].join("\n\n"));
  assert.equal(parsed.hasFirstMessage, true);
  assert.equal(parsed.creator, "someone");
  assert.deepEqual(parsed.tags, ["fantasy", "healer"]);
  assert.equal(parsed.notes, "示例卡");
});

test("导入 CCv3 卡：优先 ccv3 段，格式识别为 v3；旧版扁平 JSON 也能认", () => {
  const v3 = { spec: "chara_card_v3", spec_version: "3.0", data: { name: "V3 角色", description: "V3 的描述", nickname: "小V" } };
  const both = writeCardChunks(makeCoverPng(16), {
    chara: b64({ spec: "chara_card_v2", data: { name: "旧的", description: "旧" } }),
    ccv3: b64(v3),
  });
  const parsed3 = readCard(both);
  assert.equal(parsed3.format, "chara_card_v3");
  assert.equal(parsed3.name, "V3 角色");
  assert.equal(parsed3.prompt, "V3 的描述");

  const legacy = embed({ name: "旧格式", description: "平铺的 description" });
  const old = readCard(legacy);
  assert.equal(old.format, "legacy");
  assert.equal(old.source, "unknown");
  assert.equal(old.prompt, "平铺的 description");
});

test("导入：卡面里的全部附加元数据都被清理，只留像素作为头像", () => {
  const base = makeCoverPng(20);
  const dirty = buildPng([
    ...parseChunks(base).slice(0, -1),
    textChunk("Comment", "hidden"),
    parseChunks(base).at(-1)!,
  ]);
  const card = embed({ spec: "chara_card_v2", data: { name: "带数据", description: "描述文本" } }, dirty);
  const parsed = readCard(card);
  const avatar = Buffer.from(parsed.avatarPngBase64!, "base64");
  assert.deepEqual(parseChunks(avatar).map((c) => c.type), ["IHDR", "IDAT", "IEND"]);
  assert.deepEqual(readTextChunks(avatar), {});
  assert.deepEqual(pngSize(avatar), { width: 20, height: 20 });
  assert.equal(parsed.avatarBytes, base.length);
});

test("导入边界：卡片 <8 MiB 但卡面 >2 MiB 时跳过头像、仍可导入提示词", () => {
  const bigImage = makeBigPng(900, 800);
  assert.ok(bigImage.length > 2 * 1024 * 1024 && bigImage.length < 8 * 1024 * 1024);
  const card = embed({ spec: "chara_card_v2", data: { name: "大卡面", description: "只要文字也能导入。" } }, bigImage as Uint8Array);
  assert.ok(card.length < 8 * 1024 * 1024);
  const parsed = readCard(card);
  assert.equal(parsed.name, "大卡面");
  assert.equal(parsed.prompt, "只要文字也能导入。");
  assert.equal(parsed.avatarSkipped, true);
  assert.equal(parsed.avatarPngBase64, null);
  assert.ok(parsed.avatarBytes > 2 * 1024 * 1024);
});

test("导入错误：无卡数据 / 内容为空 / 超 32 KiB / 超 8 MiB / 非法 base64 / 坏 PNG", () => {
  assert.throws(() => readCard(makeCoverPng(8)), /没有人设卡数据/);
  const empty = embed({ spec: "chara_card_v2", data: { name: "空", description: "  " } });
  assert.throws(() => readCard(empty), /没有可用的角色内容/);
  const huge = embed({ spec: "chara_card_v2", data: { name: "大", description: "字".repeat(12000) } });
  assert.throws(() => readCard(huge), /32 KiB/);
  const badJson = writeCardChunks(makeCoverPng(8), { chara: "!!!not-base64!!!" });
  assert.throws(() => readCard(badJson), /不是合法的 base64 JSON/);
  assert.throws(() => readCard(Buffer.from("not a png")), /不是有效的 PNG/);
  assert.throws(() => readCard(new Uint8Array(8 * 1024 * 1024 + 1)), /8 MiB/);

  assert.throws(() => decodeCardPngBase64(""), /缺少角色卡 PNG 数据/);
  assert.throws(() => decodeCardPngBase64("not base64!!!"), /不是合法的 base64/);
  assert.throws(() => decodeCardPngBase64(Buffer.alloc(8 * 1024 * 1024 + 1).toString("base64")), /8 MiB/);
  const cover = makeCoverPng(4);
  const ok = decodeCardPngBase64("data:image/png;base64," + Buffer.from(cover).toString("base64"));
  assert.equal(ok.length, cover.length);

  const failed = tryReadCard(makeCoverPng(8));
  assert.equal(failed.ok, false);
  assert.match(!failed.ok ? failed.error : "", /没有人设卡数据/);
});

test("导入：名字缺省回退「未命名人设」，过长截到 100 字", () => {
  const noName = embed({ spec: "chara_card_v2", data: { description: "只有描述" } });
  assert.equal(readCard(noName).name, "未命名人设");
  const long = embed({ spec: "chara_card_v2", data: { name: "名".repeat(150), description: "有描述" } });
  assert.equal(Array.from(readCard(long).name).length, 100);
});

test("JSON 角色卡：支持 CCv2/V3/旧版扁平/自家 JSON，container=json 且头像为空（导入用默认头像）", () => {
  const st = {
    spec: "chara_card_v2", spec_version: "2.0",
    data: { name: "JSON 角色", description: "来自 JSON。", personality: "冷静", first_mes: "你好。", tags: ["json"] },
  };
  const parsed = readJsonCard(JSON.stringify(st));
  assert.equal(parsed.container, "json");
  assert.equal(parsed.format, "chara_card_v2");
  assert.equal(parsed.source, "sillytavern");
  assert.equal(parsed.name, "JSON 角色");
  assert.equal(parsed.prompt, "来自 JSON。\n\n【性格】\n冷静");
  assert.equal(parsed.avatarPngBase64, null);
  assert.equal(parsed.avatarBytes, 0);
  assert.equal(parsed.avatarSkipped, false);
  assert.equal(parsed.hasFirstMessage, true);

  const v3 = readJsonCard("﻿" + JSON.stringify({ spec: "chara_card_v3", spec_version: "3.0", data: { name: "V3", description: "V3 描述" } }));
  assert.equal(v3.format, "chara_card_v3");
  assert.equal(v3.prompt, "V3 描述");

  const legacy = readJsonCard(JSON.stringify({ name: "旧版", description: "平铺描述" }));
  assert.equal(legacy.format, "legacy");
  assert.equal(legacy.source, "unknown");

  const own = readJsonCard(JSON.stringify({ spec: "chara_card_v2", data: { name: "自家", description: "原文<保留>", extensions: { whalelife: { source: "whalelife" } } } }));
  assert.equal(own.source, "whalelife");
  assert.equal(own.prompt, "原文<保留>");
});

test("JSON 角色卡错误：缺内容 / 非法 JSON / 非对象 / 无可用文字 / 超 32 KiB / 超 8 MiB", () => {
  assert.throws(() => readJsonCard("   "), /缺少 JSON 角色卡内容/);
  assert.throws(() => readJsonCard("{bad json"), /不是合法的 JSON/);
  assert.throws(() => readJsonCard("[]"), /不是 JSON 对象/);
  assert.throws(() => readJsonCard(JSON.stringify({ spec: "chara_card_v2", data: { name: "空", description: "" } })), /没有可用的角色内容/);
  assert.throws(() => readJsonCard(JSON.stringify({ spec: "chara_card_v2", data: { name: "大", description: "字".repeat(12000) } })), /32 KiB/);
  assert.throws(() => readJsonCard("a".repeat(8 * 1024 * 1024 + 1)), /8 MiB/);
  const failed = tryReadJsonCard("not json");
  assert.equal(failed.ok, false);
  assert.match(!failed.ok ? failed.error : "", /不是合法的 JSON/);
});
