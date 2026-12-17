/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
/**
 * 默认卡面：导出时如果人设没有头像，就现画一张 512×512 的渐变 PNG 当角色卡的底图。
 * 纯 Node（zlib 压缩扫描线），不依赖任何图像库。
 */
import { deflateSync } from "node:zlib";
import { buildPng, type PngChunk } from "./png.ts";

function i32(value: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(value >>> 0, 0);
  return b;
}

/** 生成一张 512×512、RGB 8 位、对角线渐变的 PNG。 */
export function makeCoverPng(size = 512): Uint8Array {
  const width = size;
  const height = size;
  const raw = Buffer.alloc((width * 3 + 1) * height);
  // 从紫到暖白的对角渐变，带一点柔和的暗角。
  const from = [135, 115, 186];
  const to = [245, 243, 238];
  let p = 0;
  for (let y = 0; y < height; y += 1) {
    raw[p++] = 0; // filter: none
    for (let x = 0; x < width; x += 1) {
      const t = (x + y) / (width + height - 2);
      const dx = (x / (width - 1)) * 2 - 1;
      const dy = (y / (height - 1)) * 2 - 1;
      const vignette = 1 - 0.18 * Math.min(1, dx * dx + dy * dy);
      for (let c = 0; c < 3; c += 1) raw[p++] = Math.round((from[c] + (to[c] - from[c]) * t) * vignette);
    }
  }
  const ihdr: PngChunk = { type: "IHDR", data: new Uint8Array(Buffer.concat([i32(width), i32(height), Buffer.from([8, 2, 0, 0, 0])])) };
  const idat: PngChunk = { type: "IDAT", data: new Uint8Array(deflateSync(raw, { level: 9 })) };
  const iend: PngChunk = { type: "IEND", data: new Uint8Array(0) };
  return buildPng([ihdr, idat, iend]);
}
