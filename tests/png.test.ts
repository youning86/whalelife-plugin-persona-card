/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { inflateSync } from "node:zlib";
import {
  buildPng, crc32, isPng, parseChunks, pngSize, readCardJson, readTextChunks,
  stripCardChunks, stripMetadata, textChunk, writeCardChunks,
} from "../src/png.ts";
import { makeCoverPng } from "../src/cover.ts";

const b64 = (value: unknown) => Buffer.from(JSON.stringify(value), "utf8").toString("base64");

test("CRC32 与已知值一致", () => {
  assert.equal(crc32(Buffer.from("123456789")), 0xcbf43926);
});

test("默认卡面：合法 PNG、指定尺寸、RGB、像素能解开", () => {
  const png = makeCoverPng(64);
  assert.equal(isPng(png), true);
  assert.deepEqual(pngSize(png), { width: 64, height: 64 });
  const chunks = parseChunks(png);
  assert.deepEqual(chunks.map((c) => c.type), ["IHDR", "IDAT", "IEND"]);
  const ihdr = chunks[0].data;
  assert.equal(ihdr[8], 8, "位深 8");
  assert.equal(ihdr[9], 2, "颜色类型 RGB");
  const raw = inflateSync(Buffer.from(chunks[1].data));
  assert.equal(raw.length, (64 * 3 + 1) * 64);
});

test("写入 chara 段：读出同一份 JSON，像素数据原样保留，再写一次只留一份", () => {
  const base = makeCoverPng(32);
  const card = { spec: "chara_card_v2", spec_version: "2.0", data: { name: "测试", description: "你好" } };
  const png = writeCardChunks(base, { chara: b64(card) });
  assert.equal(readCardJson(png)?.keyword, "chara");
  assert.deepEqual(readCardJson(png)?.card, card);
  const before = parseChunks(base).find((c) => c.type === "IDAT")!.data;
  const after = parseChunks(png).find((c) => c.type === "IDAT")!.data;
  assert.deepEqual(after, before, "像素数据不能被改动");

  const again = writeCardChunks(png, { chara: b64({ ...card, data: { name: "第二次" } }) });
  const texts = parseChunks(again).filter((c) => c.type === "tEXt");
  assert.equal(texts.length, 1, "旧 chara 段应被替换而不是叠加");
  assert.equal(readCardJson(again)?.card.data.name, "第二次");
  assert.equal(parseChunks(again).at(-1)?.type, "IEND", "IEND 必须在最后");
});

test("ccv3 优先于 chara；strip 后只掉角色卡块、像素保留", () => {
  const base = makeCoverPng(16);
  const v2 = { spec: "chara_card_v2", data: { name: "v2" } };
  const v3 = { spec: "chara_card_v3", data: { name: "v3" } };
  const png = writeCardChunks(base, { chara: b64(v2), ccv3: b64(v3) });
  assert.equal(readCardJson(png)?.keyword, "ccv3");
  assert.equal(readCardJson(png)?.card.data.name, "v3");

  const clean = stripCardChunks(png);
  assert.equal(readCardJson(clean), null);
  assert.deepEqual(readTextChunks(clean), {});
  assert.deepEqual(parseChunks(clean).find((c) => c.type === "IDAT")!.data, parseChunks(base).find((c) => c.type === "IDAT")!.data);
  assert.equal(isPng(clean), true);
});

test("stripMetadata 去掉全部文本/附加块，只留像素块；普通 tEXt 也不例外", () => {
  const base = makeCoverPng(8);
  const withText = buildPng([
    ...parseChunks(base).slice(0, -1),
    textChunk("Comment", "private-note"),
    textChunk("chara", b64({ name: "旧" })),
    parseChunks(base).at(-1)!,
  ]);
  assert.equal(readTextChunks(withText).Comment, "private-note");
  const clean = stripMetadata(withText);
  assert.deepEqual(parseChunks(clean).map((c) => c.type), ["IHDR", "IDAT", "IEND"]);
  assert.deepEqual(readTextChunks(clean), {});
  assert.deepEqual(parseChunks(clean).find((c) => c.type === "IDAT")!.data, parseChunks(base).find((c) => c.type === "IDAT")!.data);

  // 导出写卡时也会先清掉原有 tEXt（例如头像里带的 Comment）
  const exported = writeCardChunks(withText, { chara: b64({ spec: "chara_card_v2", data: { name: "新" } }) });
  assert.deepEqual(Object.keys(readTextChunks(exported)), ["chara"]);
  assert.equal(readTextChunks(exported).Comment, undefined);
});

test("坏数据：非 PNG / 截断 / CRC 错 / 缺 IDAT / 非 base64 JSON", () => {
  assert.equal(isPng(Buffer.from("not a png")), false);
  assert.throws(() => parseChunks(Buffer.from("not a png")), /不是有效的 PNG/);
  const good = makeCoverPng(8);
  assert.throws(() => parseChunks(good.subarray(0, good.length - 6)), /不完整|CRC|结束块/);
  const corrupt = Uint8Array.from(good);
  corrupt[corrupt.length - 2] ^= 0xff; // 改 IEND 的 CRC
  assert.throws(() => parseChunks(corrupt), /CRC/);
  const card = writeCardChunks(good, { chara: "!!!not-base64-json!!!" });
  assert.throws(() => readCardJson(card), /不是合法的 base64 JSON/);
});
