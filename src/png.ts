/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
/**
 * 最小 PNG chunk 读写（纯 Node，无依赖）：只做角色卡需要的 tEXt 块增删、遍历与元数据清理。
 *
 * 角色卡约定（SillyTavern / Character Card V2/V3）：
 *   - `tEXt` chunk，keyword 为 `chara`（V2）或 `ccv3`（V3），文本是 UTF-8 JSON 的 base64；
 *   - 图片本身（像素数据）不做任何解码，原样保留。
 *   - 导出/导入做头像时先调用 `stripMetadata()`：只留像素相关块，避免把图片原有的附加信息带进分享卡或宿主头像。
 */

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
export const CARD_KEYWORDS = ["chara", "ccv3"] as const;
/** 保留的像素相关 chunk：其余（tEXt/iTXt/zTXt/eXIf/tIME/... 等附加信息）全部丢弃。 */
const PIXEL_CHUNKS = new Set(["IHDR", "PLTE", "tRNS", "IDAT", "IEND"]);

let crcTable: Uint32Array | null = null;
function table(): Uint32Array {
  if (crcTable) return crcTable;
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  crcTable = t;
  return t;
}

/** 标准 PNG CRC-32（覆盖 type + data）。 */
export function crc32(bytes: Uint8Array): number {
  const t = table();
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) c = t[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export function isPng(bytes: Uint8Array): boolean {
  if (bytes.length < 8) return false;
  for (let i = 0; i < 8; i += 1) if (bytes[i] !== PNG_SIGNATURE[i]) return false;
  return true;
}

export type PngChunk = { type: string; data: Uint8Array };

/** 拆出全部 chunk 并校验长度/CRC；不是合法 PNG 时抛出可读错误。 */
export function parseChunks(png: Uint8Array): PngChunk[] {
  if (!isPng(png)) throw new Error("不是有效的 PNG 图片");
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const chunks: PngChunk[] = [];
  let offset = 8;
  while (offset + 12 <= png.length) {
    const length = view.getUint32(offset, false);
    if (offset + 12 + length > png.length) throw new Error("PNG 数据不完整（chunk 越界）");
    const type = String.fromCharCode(png[offset + 4], png[offset + 5], png[offset + 6], png[offset + 7]);
    const data = png.subarray(offset + 8, offset + 8 + length);
    const expected = view.getUint32(offset + 8 + length, false);
    if (crc32(png.subarray(offset + 4, offset + 8 + length)) !== expected) throw new Error("PNG 校验失败（" + type + " chunk CRC 不对）");
    chunks.push({ type, data });
    offset += 12 + length;
    if (type === "IEND") break;
  }
  if (!chunks.some((chunk) => chunk.type === "IHDR")) throw new Error("PNG 缺少 IHDR");
  if (!chunks.some((chunk) => chunk.type === "IDAT")) throw new Error("PNG 缺少像素数据（IDAT）");
  if (chunks[chunks.length - 1]?.type !== "IEND") throw new Error("PNG 缺少结束块（IEND）");
  return chunks;
}

export function buildPng(chunks: PngChunk[]): Uint8Array {
  const parts: Uint8Array[] = [Uint8Array.from(PNG_SIGNATURE)];
  for (const chunk of chunks) {
    const typeBytes = Buffer.from(chunk.type, "latin1");
    const body = Buffer.concat([typeBytes, Buffer.from(chunk.data)]);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(chunk.data.length, 0);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body), 0);
    parts.push(length, body, crc);
  }
  return new Uint8Array(Buffer.concat(parts));
}

/** 构造一个 tEXt chunk（keyword 与 text 按 latin1 编码）。 */
export function textChunk(keyword: string, text: string): PngChunk {
  const key = Buffer.from(keyword, "latin1");
  if (key.length < 1 || key.length > 79) throw new Error("tEXt keyword 长度必须在 1–79 之间");
  return { type: "tEXt", data: new Uint8Array(Buffer.concat([key, Buffer.from([0]), Buffer.from(text, "latin1")])) };
}

function splitText(data: Uint8Array): { keyword: string; text: string } | null {
  const zero = data.indexOf(0);
  if (zero < 0) return null;
  return { keyword: Buffer.from(data.subarray(0, zero)).toString("latin1"), text: Buffer.from(data.subarray(zero + 1)).toString("latin1") };
}

/** 读取所有 tEXt（同名取第一条）。 */
export function readTextChunks(png: Uint8Array): Record<string, string> {
  const out: Record<string, string> = {};
  for (const chunk of parseChunks(png)) {
    if (chunk.type !== "tEXt") continue;
    const pair = splitText(chunk.data);
    if (pair && !(pair.keyword in out)) out[pair.keyword] = pair.text;
  }
  return out;
}

/** 角色卡 JSON：优先 `ccv3`（V3），其次 `chara`（V2）。找不到返回 null。 */
export function readCardJson(png: Uint8Array): { keyword: string; card: any } | null {
  const texts = readTextChunks(png);
  for (const keyword of ["ccv3", "chara"]) {
    const raw = texts[keyword];
    if (!raw) continue;
    let json: any;
    try {
      json = JSON.parse(Buffer.from(raw, "base64").toString("utf8"));
    } catch {
      throw new Error("角色卡数据不是合法的 base64 JSON（" + keyword + " 段）");
    }
    if (!json || typeof json !== "object") throw new Error("角色卡数据不是 JSON 对象（" + keyword + " 段）");
    return { keyword, card: json };
  }
  return null;
}

/** 只保留像素相关块（IHDR/PLTE/tRNS/IDAT/IEND），去掉全部文本、时间、EXIF 等附加信息。像素数据原样保留。 */
export function stripMetadata(png: Uint8Array): Uint8Array {
  return buildPng(parseChunks(png).filter((chunk) => PIXEL_CHUNKS.has(chunk.type)));
}

/** 去掉角色卡数据块（含其他附加元数据），得到干净的图片（导入后作为头像存储）。 */
export function stripCardChunks(png: Uint8Array): Uint8Array {
  return stripMetadata(png);
}

/** 写入角色卡：先清除原有全部附加元数据块，再把新块插在 IEND 之前；像素数据原样保留。 */
export function writeCardChunks(png: Uint8Array, entries: Record<string, string>): Uint8Array {
  const kept = parseChunks(stripMetadata(png));
  const iend = kept.pop()!;
  for (const [keyword, text] of Object.entries(entries)) kept.push(textChunk(keyword, text));
  kept.push(iend);
  return buildPng(kept);
}

/** 读取 PNG 宽高（给页面预览用）；不是 PNG 返回 null。 */
export function pngSize(png: Uint8Array): { width: number; height: number } | null {
  if (!isPng(png) || png.length < 24) return null;
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  if (String.fromCharCode(png[12], png[13], png[14], png[15]) !== "IHDR") return null;
  return { width: view.getUint32(16, false), height: view.getUint32(20, false) };
}
