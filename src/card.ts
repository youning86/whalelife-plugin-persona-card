/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
/**
 * WhaleLife 人设 ⇄ 角色卡（SillyTavern Character Card V2 兼容，导入同时认 V3 和 JSON 文件）。
 *
 * 导出（默认只保留分享必需内容）：
 *   - CCv2 里只写 name 与 description（人设提示词原文），以及一个 `extensions.whalelife.source = "whalelife"`
 *     标记用于自家卡片往返无损；不写 personaId、模型、权限、创建者、标签等本地或多余信息。
 *   - 头像图片先经 stripMetadata() 去掉全部文本/时间/EXIF 等附加信息，再写入 `chara` 段；像素数据不变。
 *   - 没有头像时现画一张 512×512 渐变卡面（宿主 get 通常已返回默认头像 512×768）。
 *
 * 导入：
 *   - 支持 PNG 角色卡（优先 `ccv3`，其次 `chara`，也认旧版扁平 JSON）与独立 JSON 角色卡文件。
 *   - PNG：图片与预设分离——图片清理元数据后作为头像，预设映射成提示词；卡面 > 2 MiB 时跳过头像只导入文字。
 *   - JSON：没有图片，导入时不传头像，使用 WhaleLife 默认头像。
 *   - 自家卡直接取 description 原文；酒馆卡把 description / personality / scenario / system_prompt /
 *     post_history_instructions / mes_example 按小节拼成提示词（`first_mes` 无对应字段，不导入）。
 */
import { isPng, readCardJson, stripMetadata, writeCardChunks } from "./png.ts";
import { makeCoverPng } from "./cover.ts";

/** WhaleLife 宿主对人格提示词的上限（core/model-config.ts savePersona）。 */
export const PROMPT_MAX_BYTES = 32768;
export const NAME_MAX = 100;
/** 宿主头像上限（解码后 PNG 字节数）；插件保留的卡面若超过则只导入文字。 */
export const AVATAR_MAX_BYTES = 2 * 1024 * 1024;
/** 整个角色卡 PNG 上限。 */
export const CARD_PNG_MAX_BYTES = 8 * 1024 * 1024;
/** JSON 角色卡文件上限。 */
export const CARD_JSON_MAX_BYTES = 8 * 1024 * 1024;

export type PersonaCardSource = {
  name: string;
  prompt: string;
  avatarPngBase64?: string | null;
};

export type CardV2 = {
  spec: "chara_card_v2";
  spec_version: "2.0";
  data: Record<string, unknown>;
};

/** 组成 CCv2 的 JSON（默认只含分享必需的 name + description 与自家来源标记）。 */
export function buildCardV2(persona: PersonaCardSource): CardV2 {
  return {
    spec: "chara_card_v2",
    spec_version: "2.0",
    data: {
      name: String(persona.name ?? "").slice(0, NAME_MAX),
      description: String(persona.prompt ?? ""),
      personality: "",
      scenario: "",
      first_mes: "",
      mes_example: "",
      creator_notes: "",
      system_prompt: "",
      post_history_instructions: "",
      alternate_greetings: [],
      tags: [],
      creator: "",
      character_version: "",
      extensions: { whalelife: { source: "whalelife" } },
    },
  };
}

export function safeFilename(name: string): string {
  const cleaned = String(name ?? "")
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_")
    .replace(/\s+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 60);
  return (cleaned || "persona") + ".png";
}

function decodeAvatar(base64: string | null | undefined): Uint8Array | null {
  if (typeof base64 !== "string" || !base64.trim()) return null;
  try {
    const bytes = new Uint8Array(Buffer.from(base64.replace(/\s+/g, ""), "base64"));
    return isPng(bytes) ? bytes : null;
  } catch {
    return null;
  }
}

export type ExportedCard = { png: Uint8Array; filename: string; card: CardV2 };

/** 导出：清理后的头像（或默认渐变卡面）+ 嵌入 `chara` 段。 */
export function exportCardPng(persona: PersonaCardSource): ExportedCard {
  const avatar = decodeAvatar(persona.avatarPngBase64);
  let base: Uint8Array;
  if (avatar) {
    try {
      base = stripMetadata(avatar);
    } catch {
      base = makeCoverPng(512);
    }
  } else {
    base = makeCoverPng(512);
  }
  const card = buildCardV2({ name: persona.name, prompt: persona.prompt });
  const payload = Buffer.from(JSON.stringify(card), "utf8").toString("base64");
  const png = writeCardChunks(base, { chara: payload });
  return { png, filename: safeFilename(persona.name), card };
}

export type ParsedCard = {
  /** 容器类型：png（预设与卡面在一起）或 json（没有卡面，导入用默认头像）。 */
  container: "png" | "json";
  format: "chara_card_v2" | "chara_card_v3" | "legacy";
  source: "whalelife" | "sillytavern" | "unknown";
  name: string;
  prompt: string;
  promptChars: number;
  /** PNG：清理掉角色卡数据与全部附加元数据后的卡面 PNG（base64）；JSON 或超过 2 MiB 被跳过时为 null。 */
  avatarPngBase64: string | null;
  /** PNG：清理后卡面 PNG 的字节数；JSON 为 0。 */
  avatarBytes: number;
  /** PNG：卡面超过宿主 2 MiB 头像上限，导入时不会带头像（宿主显示默认头像）。 */
  avatarSkipped: boolean;
  tags: string[];
  creator: string;
  hasFirstMessage: boolean;
  notes: string;
};

function textOf(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

type CardShape = {
  format: ParsedCard["format"];
  source: ParsedCard["source"];
  name: string;
  prompt: string;
  tags: string[];
  creator: string;
  hasFirstMessage: boolean;
  notes: string;
};

/** PNG 与 JSON 角色卡共用的预设字段映射（预设 → WhaleLife 人设名称/提示词）。 */
function parseCardObject(card: any, preferFormat?: ParsedCard["format"]): CardShape {
  if (!card || typeof card !== "object" || Array.isArray(card)) throw new Error("角色卡数据不是 JSON 对象");
  const data: any = card.data && typeof card.data === "object" && !Array.isArray(card.data) ? card.data : card;
  const format: ParsedCard["format"] = preferFormat
    ? preferFormat
    : card.spec === "chara_card_v2" ? "chara_card_v2" : (card.spec === "chara_card_v3" || card.spec_version === "3.0" ? "chara_card_v3" : "legacy");

  const name = (textOf(data.name) || textOf(card.name) || textOf(data.nickname) || "未命名人设").slice(0, NAME_MAX);
  const description = textOf(data.description);
  const wl = data.extensions?.whalelife ?? card.extensions?.whalelife;

  let prompt: string;
  let source: ParsedCard["source"];
  if (wl && typeof wl === "object" && wl.source === "whalelife" && description) {
    // 自家导出的卡：提示词就是 description 原文，不加小节标记。
    prompt = description;
    source = "whalelife";
  } else {
    const parts: string[] = [];
    const add = (label: string, value: string) => { if (value) parts.push(label ? "【" + label + "】\n" + value : value); };
    add("", description);
    add("性格", textOf(data.personality));
    add("场景", textOf(data.scenario));
    add("", textOf(data.system_prompt));
    add("附加要求", textOf(data.post_history_instructions));
    add("对话示例", textOf(data.mes_example));
    if (!parts.length) throw new Error("角色卡里没有可用的角色内容（description / personality / scenario / system_prompt 都为空）");
    prompt = parts.join("\n\n");
    source = format === "legacy" ? "unknown" : "sillytavern";
  }
  if (Buffer.byteLength(prompt) > PROMPT_MAX_BYTES) {
    throw new Error("角色内容超过 WhaleLife 人设的 32 KiB 上限，请精简卡片后再导入");
  }
  return {
    format, source, name, prompt,
    tags: Array.isArray(data.tags) ? data.tags.filter((t: unknown) => typeof t === "string").slice(0, 20) : [],
    creator: textOf(data.creator),
    hasFirstMessage: Boolean(textOf(data.first_mes)),
    notes: textOf(data.creator_notes),
  };
}

/** 读取一张角色卡 PNG：预设与图片分离；卡面清理元数据后作为头像（>2 MiB 跳过）。 */
export function readCard(png: Uint8Array): ParsedCard {
  if (png.length > CARD_PNG_MAX_BYTES) throw new Error("角色卡图片超过 8 MiB 上限");
  const found = readCardJson(png);
  if (!found) throw new Error("这张图片里没有人设卡数据（不是 WhaleLife / 酒馆角色卡 PNG）");
  const shapes = parseCardObject(found.card, found.keyword === "ccv3" ? "chara_card_v3" : (found.card.spec === "chara_card_v2" ? "chara_card_v2" : found.card.spec === "chara_card_v3" ? "chara_card_v3" : "legacy"));
  // 清理卡面：去掉 chara/ccv3 与全部附加元数据块，只留像素。
  const avatar = stripMetadata(png);
  const avatarSkipped = avatar.length > AVATAR_MAX_BYTES;
  return {
    container: "png",
    ...shapes,
    promptChars: Array.from(shapes.prompt).length,
    avatarPngBase64: avatarSkipped ? null : Buffer.from(avatar).toString("base64"),
    avatarBytes: avatar.length,
    avatarSkipped,
  };
}

/** 读取独立 JSON 角色卡文件：只有预设，没有图片，导入时使用 WhaleLife 默认头像。 */
export function readJsonCard(text: string): ParsedCard {
  if (typeof text !== "string" || !text.trim()) throw new Error("缺少 JSON 角色卡内容");
  if (Buffer.byteLength(text, "utf8") > CARD_JSON_MAX_BYTES) throw new Error("JSON 角色卡超过 8 MiB 上限");
  let card: any;
  try {
    card = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    throw new Error("JSON 角色卡不是合法的 JSON 文件");
  }
  const shapes = parseCardObject(card);
  return {
    container: "json",
    ...shapes,
    promptChars: Array.from(shapes.prompt).length,
    avatarPngBase64: null,
    avatarBytes: 0,
    avatarSkipped: false,
  };
}

/** 给页面预览用：解析但不抛（错误放在 error 里）。 */
export function tryReadCard(png: Uint8Array): { ok: true; card: ParsedCard } | { ok: false; error: string } {
  try {
    return { ok: true, card: readCard(png) };
  } catch (error: any) {
    return { ok: false, error: String(error?.message ?? error) };
  }
}

export function tryReadJsonCard(text: string): { ok: true; card: ParsedCard } | { ok: false; error: string } {
  try {
    return { ok: true, card: readJsonCard(text) };
  } catch (error: any) {
    return { ok: false, error: String(error?.message ?? error) };
  }
}

/** 解码 base64（允许 data: 前缀）并校验 PNG 大小。 */
export function decodeCardPngBase64(input: unknown): Uint8Array {
  if (typeof input !== "string" || !input.trim()) throw new Error("缺少角色卡 PNG 数据");
  const comma = input.startsWith("data:") ? input.indexOf(",") : -1;
  const raw = (comma >= 0 ? input.slice(comma + 1) : input).replace(/\s+/g, "");
  if (!/^[A-Za-z0-9+/=]+$/.test(raw)) throw new Error("角色卡数据不是合法的 base64");
  const bytes = new Uint8Array(Buffer.from(raw, "base64"));
  if (!bytes.length) throw new Error("角色卡图片为空");
  if (bytes.length > CARD_PNG_MAX_BYTES) throw new Error("角色卡图片超过 8 MiB 上限");
  return bytes;
}
