/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import type { PluginContext } from "./context.ts";
import { decodeCardPngBase64, exportCardPng, readCard, readJsonCard, tryReadCard, tryReadJsonCard } from "./card.ts";
import { pngSize } from "./png.ts";
import { randomBytes } from "node:crypto";

export const BASE = "/plugins/persona-card/";
const MAX_PNG_BYTES = 8 * 1024 * 1024;

type Features = { list: boolean; get: boolean; create: boolean };

function escapeHtml(value: unknown): string {
  return String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function json(res: any, status: number, value: unknown) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(value));
}

async function readBody(req: any, limit = 16 * 1024 * 1024): Promise<any> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new Error("请求体过大（PNG 不超过 8 MiB）");
    chunks.push(Buffer.from(chunk));
  }
  if (!chunks.length) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); }
  catch { throw new Error("请求体不是合法 JSON"); }
}

/** base64（允许带 data: 前缀）→ 校验 PNG 且不超 8 MiB。 */
export function decodePngBase64(input: unknown): Uint8Array {
  if (typeof input !== "string" || !input.trim()) throw new Error("缺少 PNG 图片（pngBase64）");
  const comma = input.startsWith("data:") ? input.indexOf(",") : -1;
  const raw = (comma >= 0 ? input.slice(comma + 1) : input).replace(/\s+/g, "");
  if (!/^[A-Za-z0-9+/=]+$/.test(raw)) throw new Error("PNG 数据不是合法的 base64");
  const bytes = new Uint8Array(Buffer.from(raw, "base64"));
  if (!bytes.length) throw new Error("PNG 图片为空");
  if (bytes.length > MAX_PNG_BYTES) throw new Error("PNG 图片超过 8 MiB 上限");
  return bytes;
}

const STYLE = [
  ":root{color-scheme:light dark}",
  "body{margin:0;font:14px/1.6 system-ui,-apple-system,'Segoe UI',sans-serif;background:Canvas;color:CanvasText}",
  "main{max-width:1080px;margin:0 auto;padding:24px 20px 64px}",
  "h1{font-size:20px;margin:0 0 4px}",
  ".muted{color:GrayText}",
  ".card{border:1px solid color-mix(in srgb,CanvasText 15%,transparent);border-radius:12px;padding:14px 16px;margin:16px 0}",
  ".cols{display:grid;grid-template-columns:1fr 1fr;gap:16px;align-items:start}",
  "@media (max-width:780px){.cols{grid-template-columns:1fr}}",
  "fieldset.col{border:1px solid color-mix(in srgb,CanvasText 15%,transparent);border-radius:12px;padding:10px 16px 16px;margin:0;min-width:0}",
  "fieldset.col legend{font-weight:700;padding:0 6px}",
  ".row{display:flex;gap:8px;align-items:center;flex-wrap:wrap}",
  "label{display:block;margin:12px 0 4px;font-weight:600}",
  "input[type=text],select,textarea{width:100%;box-sizing:border-box;padding:8px 10px;border-radius:8px;border:1px solid color-mix(in srgb,CanvasText 25%,transparent);background:Canvas;color:CanvasText;font:inherit}",
  "textarea{min-height:120px;font-family:ui-monospace,monospace;font-size:12px}",
  "button{padding:8px 14px;border-radius:8px;border:1px solid color-mix(in srgb,CanvasText 25%,transparent);background:color-mix(in srgb,CanvasText 8%,Canvas);color:CanvasText;font:inherit;cursor:pointer}",
  "button.primary{background:#1f6feb;border-color:#1f6feb;color:#fff}",
  "button:disabled{opacity:.5;cursor:default}",
  "a.btn{display:inline-block;text-decoration:none;box-sizing:border-box;padding:8px 14px;border-radius:8px;border:1px solid color-mix(in srgb,CanvasText 25%,transparent);background:color-mix(in srgb,CanvasText 8%,Canvas);color:CanvasText;font:inherit;cursor:pointer}",
  ".ok{color:#1a7f37}.bad{color:#cf222e}.warn{color:#9a6700}",
  ".hint{font-size:12px;color:GrayText;margin-top:2px}",
  "code{font-family:ui-monospace,monospace;font-size:12px}",
  ".pv{display:flex;gap:12px;align-items:center;margin:12px 0}",
  ".pav{width:56px;height:56px;border-radius:50%;overflow:hidden;display:grid;place-items:center;background:#efeafb;color:#8773ba;font-weight:700;font-size:20px;flex:none}",
  ".pav img{width:100%;height:100%;object-fit:cover;display:block}",
  ".cardimg{width:120px;height:120px;object-fit:cover;border-radius:12px;border:1px solid color-mix(in srgb,CanvasText 15%,transparent);float:left;margin:0 12px 8px 0}",
  ".cardimg.card-empty{box-sizing:border-box;display:grid;place-items:center;text-align:center;background:#efeafb;color:#8773ba;font-weight:700;font-size:12px;line-height:1.5}",
  ".tag{display:inline-block;padding:0 6px;border-radius:6px;background:color-mix(in srgb,CanvasText 10%,transparent);font-size:12px;margin-left:6px}",
  ".clear{clear:both}",
].join("");

function html(features: Features): string {
  const missing = [];
  if (!features.list) missing.push("personas.list（列表）");
  if (!features.get) missing.push("personas.get（读取提示词）");
  if (!features.create) missing.push("personas.create（新建）");
  return [
    "<!DOCTYPE html><html lang=\"zh-CN\"><head><meta charset=\"utf-8\">",
    "<meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">",
    "<title>人设卡</title><style>", STYLE, "</style></head><body><main>",
    "<h1>人设卡</h1>",
    "<p class=\"muted\">用一张 PNG 角色卡分享或导入人设（SillyTavern Character Card V2/V3 兼容）：导出时只写入人格名称、完整提示词和头像，不带模型、权限等本地信息；导入时上传这样的 PNG，新建 WhaleLife 人设。</p>",
    ...(missing.length ? [`<p class=\"hint bad\" id=\"hostHint\">当前宿主缺少 ${escapeHtml(missing.join(" / "))}，对应功能已禁用；需要支持人设读写的 WhaleLife。</p>`] : []),
    "<div class=\"cols\">",
    // ── 左：导出 ──
    "<fieldset class=\"col\"><legend>导出人设卡</legend>",
    "<label for=\"exportId\">选择人设（共 <span id=\"count\">…</span> 个）</label><select id=\"exportId\"></select>",
    "<div class=\"pv\"><span class=\"pav\" id=\"exportAvatar\">?</span><div><strong id=\"exportName\">—</strong><br><small class=\"muted\" id=\"exportMeta\"></small></div></div>",
    "<p class=\"hint\">导出前会再次确认：卡片会把该人设的<strong>完整提示词</strong>和头像写入 PNG，收到图片的人都能读出这些内容。头像会先清理掉额外元数据；未设置自定义头像时使用 WhaleLife 默认头像（512×768）。</p>",
    "<button class=\"primary\" id=\"exportBtn\" type=\"button\">导出 PNG 角色卡</button>",
    "<p class=\"hint\" id=\"exportResult\"></p>",
    "<p id=\"exportLinkRow\" hidden><a id=\"exportLink\" class=\"btn\" download>点击下载 PNG</a></p>",
    "</fieldset>",
    // ── 右：导入 ──
    "<fieldset class=\"col\"><legend>导入角色卡（PNG）</legend>",
    "<input type=\"file\" id=\"file\" accept=\".png,.json,image/png,application/json\">",
    "<p class=\"hint\">支持 WhaleLife / 酒馆 CCv2 / CCv3 的 PNG 角色卡（<code>chara</code> / <code>ccv3</code> 段），也支持独立的 <strong>JSON 角色卡</strong>（没有图片，导入时使用 WhaleLife 默认头像）。导入只会<strong>新建人设</strong>，不会修改现有人设；PNG 的卡面图片会清理元数据后设为头像（超过 2 MiB 时跳过头像，只导入文字内容）。</p>",
    "<div id=\"importPreview\" hidden>",
    "<img id=\"cardImage\" class=\"cardimg\" alt=\"卡面\"><div id=\"cardDefaultAvatar\" class=\"cardimg card-empty\" hidden>JSON 角色卡<br>使用默认头像</div><div><strong id=\"cardName\"></strong><span class=\"tag\" id=\"cardMeta\"></span></div><div class=\"clear\"></div>",
    "<p class=\"hint warn\" id=\"cardWarning\"></p>",
    "<label for=\"cardPrompt\">提示词预览</label><textarea id=\"cardPrompt\" readonly></textarea>",
    "<p class=\"hint\" id=\"cardNote\"></p>",
    "<label for=\"importName\">人格名称</label><input id=\"importName\" type=\"text\" maxlength=\"100\">",
    "<div class=\"row\" style=\"margin-top:12px\"><button class=\"primary\" id=\"importBtn\" type=\"button\">导入为新人格</button></div>",
    "</div>",
    "<p class=\"hint\" id=\"importResult\"></p>",
    "</fieldset>",
    "</div>",
    "</main><script>", SCRIPT, "</script></body></html>",
  ].join("");
}

const SCRIPT = [
  "const api = (p, b) => fetch(p, {method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify(b||{})}).then(r => r.json());",
  "const $ = (id) => document.getElementById(id);",
  "function say(id, text, kind) { const el = $(id); el.className = 'hint ' + (kind || ''); el.textContent = text; }",
  "function esc(v) { return String(v == null ? '' : v).replace(/[&<>\"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','\"':'&quot;',\"'\":'&#39;'}[c])); }",
  "const state = { features: {}, personas: [], pngBase64: '', jsonText: '', card: null };",
  "function fillSelect(sel, personas) {",
  "  const prev = sel.value;",
  "  sel.innerHTML = personas.map(p => '<option value=\"' + esc(p.id) + '\">' + esc(p.name) + ' · ' + esc(p.id) + '</option>').join('');",
  "  if (prev && personas.some(p => p.id === prev)) sel.value = prev;",
  "}",
  "async function refresh() {",
  "  const r = await api('/plugins/persona-card/api/state');",
  "  if (!r.ok) { say('exportResult', r.error || '读取人设列表失败', 'bad'); return; }",
  "  state.features = r.features; state.personas = r.personas || [];",
  "  $('count').textContent = state.personas.length;",
  "  const f = r.features;",
  "  $('exportBtn').disabled = !f.get || !state.personas.length;",
  "  $('importBtn').disabled = !f.create;",
  "  if (!f.get) say('exportResult', '当前宿主缺少 personas.get，无法导出提示词', 'bad');",
  "  if (!f.create) say('importResult', '当前宿主缺少 personas.create，无法导入', 'bad');",
  "  fillSelect($('exportId'), state.personas);",
  "  paintPersona();",
  "}",
  "async function paintPersona() {",
  "  const id = $('exportId').value;",
  "  const p = state.personas.find(x => x.id === id);",
  "  const av = $('exportAvatar');",
  "  if (!p) { $('exportName').textContent = '—'; $('exportMeta').textContent = ''; av.textContent = '?'; return; }",
  "  $('exportName').textContent = p.name;",
  "  $('exportMeta').textContent = 'ID ' + p.id;",
  "  if (p.avatar) { av.innerHTML = '<img src=\"' + esc(p.avatar) + '\" alt=\"\">'; } else { av.textContent = (p.name || '?').slice(0, 1); }",
  "  if (!state.features.get) { $('exportMeta').textContent += ' · 宿主不支持读取提示词'; return; }",
  "  const r = await api('/plugins/persona-card/api/persona', { id });",
  "  if (r.ok) { $('exportMeta').textContent += ' · 提示词 ' + r.persona.promptChars + ' 字';",
  "    if (r.persona.avatarPngBase64) av.innerHTML = '<img src=\"data:image/png;base64,' + esc(r.persona.avatarPngBase64) + '\" alt=\"\">'; }",
  "}",
  "$('exportId').onchange = () => { void paintPersona(); };",
  "function offerDownload(filename, downloadPath) {",
  "  const link = $('exportLink'); link.href = downloadPath; link.download = filename; link.textContent = '点击下载 ' + filename;",
  "  $('exportLinkRow').hidden = false;",
  "  const a = document.createElement('a'); a.href = downloadPath; a.download = filename; a.rel = 'noopener'; document.body.appendChild(a); a.click(); a.remove();",
  "}",
  "$('exportBtn').onclick = async () => {",
  "  const personaId = $('exportId').value; if (!personaId) return;",
  "  const p = state.personas.find(x => x.id === personaId);",
  "  if (!window.confirm('将把「' + (p ? p.name : personaId) + '」的完整提示词和头像写入 PNG 角色卡，收到图片的人都能读出这些内容。\\n\\n确定导出？')) return;",
  "  $('exportBtn').disabled = true; say('exportResult', '正在生成角色卡…', '');",
  "  $('exportLinkRow').hidden = true;",
  "  try {",
  "    const r = await api('/plugins/persona-card/api/export', { personaId, confirmed: true });",
  "    if (!r.ok) { say('exportResult', r.error || '导出失败', 'bad'); return; }",
  "    offerDownload(r.filename, r.downloadPath);",
  "    say('exportResult', '已生成：' + r.filename + '（' + Math.round(r.bytes / 1024) + ' KB）。如果浏览器没有自动开始下载，请点下方「点击下载 ' + r.filename + '」。', 'ok');",
  "  } catch (error) { say('exportResult', error.message || '导出失败，请刷新页面后重试', 'bad'); }",
  "  finally { $('exportBtn').disabled = !state.features.get || !state.personas.length; }",
  "};",
  "function showPreview(r, imageSrc) {",
  "  state.card = r.card;",
  "  const isJson = r.card.container === 'json';",
  "  $('cardImage').hidden = isJson;",
  "  $('cardDefaultAvatar').hidden = !isJson;",
  "  if (!isJson) $('cardImage').src = imageSrc;",
  "  $('cardName').textContent = r.card.name;",
  "  $('cardMeta').textContent = (isJson ? 'json' : r.card.source) + ' · ' + r.card.format + ' · ' + r.card.promptChars + ' 字';",
  "  $('cardPrompt').value = r.card.prompt;",
  "  const notes = [];",
  "  if (r.card.hasFirstMessage) notes.push('卡里有开场白（first_mes）：WhaleLife 人设没有这个字段，不会导入。');",
  "  if (r.card.tags && r.card.tags.length) notes.push('标签：' + r.card.tags.join('、'));",
  "  $('cardNote').textContent = notes.join(' ');",
  "  if (isJson) $('cardWarning').textContent = 'JSON 角色卡没有图片：导入时会使用 WhaleLife 默认头像（512×768）。';",
  "  else if (r.card.avatarSkipped) $('cardWarning').textContent = '卡面图片 ' + Math.round(r.card.avatarBytes / 1024) + ' KiB，超过 2 MiB 头像上限：导入时不会设置头像，只导入提示词。';",
  "  else $('cardWarning').textContent = '';",
  "  $('importName').value = r.card.name;",
  "  $('importPreview').hidden = false;",
  "  say('importResult', '解析成功，确认后点「导入为新人格」。', 'ok');",
  "}",
  "$('file').onchange = async () => {",
  "  const file = $('file').files && $('file').files[0]; if (!file) return;",
  "  say('importResult', '正在解析角色卡…', ''); $('importPreview').hidden = true; state.card = null; state.pngBase64 = ''; state.jsonText = ''; $('cardWarning').textContent = '';",
  "  try {",
  "    const isJson = /\\.json$/i.test(file.name) || file.type === 'application/json' || file.type === 'text/json';",
  "    if (isJson) {",
  "      const text = await file.text();",
  "      state.jsonText = text;",
  "      const r = await api('/plugins/persona-card/api/inspect', { jsonText: text });",
  "      if (!r.ok) { say('importResult', r.error || '不是有效的 JSON 角色卡', 'bad'); return; }",
  "      showPreview(r, '');",
  "    } else {",
  "      const dataUrl = await new Promise((resolve, reject) => { const fr = new FileReader(); fr.onload = () => resolve(String(fr.result)); fr.onerror = () => reject(new Error('读取文件失败')); fr.readAsDataURL(file); });",
  "      state.pngBase64 = dataUrl.slice(dataUrl.indexOf(',') + 1);",
  "      const r = await api('/plugins/persona-card/api/inspect', { pngBase64: state.pngBase64 });",
  "      if (!r.ok) { say('importResult', r.error || '不是有效的角色卡', 'bad'); return; }",
  "      showPreview(r, dataUrl);",
  "    }",
  "  } catch (error) { say('importResult', error.message || '读取文件失败', 'bad'); }",
  "};",
  "$('importBtn').onclick = async () => {",
  "  if (!state.pngBase64 && !state.jsonText) return;",
  "  $('importBtn').disabled = true; say('importResult', '正在导入…', '');",
  "  try {",
  "    const payload = state.jsonText ? { jsonText: state.jsonText, name: $('importName').value.trim() } : { pngBase64: state.pngBase64, name: $('importName').value.trim() };",
  "    const r = await api('/plugins/persona-card/api/import', payload);",
  "    if (!r.ok) { say('importResult', r.error || '导入失败', 'bad'); return; }",
  "    const avatarMsg = r.avatarSkipped ? '，卡面超过 2 MiB 未设置头像' : (r.container === 'json' ? '，已使用默认头像' : '，头像已保存');",
  "    say('importResult', '已导入「' + r.persona.name + '」（' + r.persona.id + '）' + avatarMsg + '。', 'ok');",
  "    await refresh();",
  "  } finally { $('importBtn').disabled = !state.features.create; }",
  "};",
  "void refresh();",
].join("\n");

export function registerSettingsPage(ctx: PluginContext, features: Features): void {
  const listPersonas = () => {
    try { return ctx.personas.list(); } catch { return []; }
  };
  // 导出文件下载令牌：浏览器原生 GET 附件下载，比 Blob 自动点击更可靠（手机/内嵌浏览器）。
  const downloads = new Map<string, { bytes: Buffer; filename: string; expires: number }>();
  const pruneDownloads = () => {
    const now = Date.now();
    for (const [token, entry] of downloads) if (entry.expires <= now) downloads.delete(token);
  };
  ctx.web.page(BASE + "download", async (req: any, res: any) => {
    const token = new URL(req.url, "http://localhost").searchParams.get("token") || "";
    pruneDownloads();
    const entry = downloads.get(token);
    if (!entry) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
      res.end("下载链接已失效，请重新导出");
      return;
    }
    res.writeHead(200, {
      "Content-Type": "image/png",
      "Content-Length": entry.bytes.length,
      "Content-Disposition": `attachment; filename="persona.png"; filename*=UTF-8''${encodeURIComponent(entry.filename)}`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    });
    res.end(entry.bytes);
  });

  ctx.web.page(BASE + "settings", async (_req: any, res: any) => {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
    res.end(html(features));
  }, { title: "人设卡", settings: true, navigation: true });

  ctx.web.api(BASE + "api/state", async (_req: any, res: any) => {
    json(res, 200, { ok: true, personas: listPersonas(), features });
  });

  /** 导出页预览：只返回提示词字数，不把提示词内容送到预览接口。 */
  ctx.web.api(BASE + "api/persona", async (req: any, res: any) => {
    try {
      if (!features.get) throw new Error("当前宿主不支持 personas.get");
      const body = await readBody(req, 64 * 1024);
      const id = String(body?.id ?? "").trim();
      if (!id) throw new Error("缺少人设 ID");
      const detail = await ctx.personas.get!(id);
      json(res, 200, {
        ok: true,
        persona: {
          id: detail.id, name: detail.name,
          promptChars: Array.from(String(detail.prompt ?? "")).length,
          avatarPngBase64: detail.avatarPngBase64 ?? null,
        },
      });
    } catch (error: any) {
      json(res, 200, { ok: false, error: String(error?.message ?? error) });
    }
  });

  ctx.web.api(BASE + "api/export", async (req: any, res: any) => {
    try {
      if (!features.get) throw new Error("当前宿主不支持读取人设（缺少 personas.get），无法导出提示词");
      const body = await readBody(req, 64 * 1024);
      if (body?.confirmed !== true) throw new Error("导出前请确认：完整提示词会随图片一起分享");
      const id = String(body?.personaId ?? "").trim();
      if (!id) throw new Error("缺少 personaId");
      const detail = await ctx.personas.get!(id);
      const { png, filename, card } = exportCardPng({
        name: detail.name, prompt: detail.prompt, avatarPngBase64: detail.avatarPngBase64 ?? null,
      });
      const size = pngSize(png);
      pruneDownloads();
      const token = randomBytes(24).toString("hex");
      downloads.set(token, { bytes: Buffer.from(png), filename, expires: Date.now() + 5 * 60 * 1000 });
      json(res, 200, {
        ok: true, filename, downloadPath: BASE + "download?token=" + token,
        pngBase64: Buffer.from(png).toString("base64"), bytes: png.length,
        width: size?.width ?? null, height: size?.height ?? null,
        card: { spec: card.spec, name: card.data.name, promptChars: Array.from(String(card.data.description ?? "")).length },
      });
    } catch (error: any) {
      json(res, 200, { ok: false, error: String(error?.message ?? error) });
    }
  });

  ctx.web.api(BASE + "api/inspect", async (req: any, res: any) => {
    try {
      const body = await readBody(req);
      const parsed = typeof body?.jsonText === "string"
        ? tryReadJsonCard(body.jsonText)
        : tryReadCard(decodePngBase64(body?.pngBase64));
      if (!parsed.ok) { json(res, 200, { ok: false, error: parsed.error }); return; }
      const { avatarPngBase64: _avatar, ...preview } = parsed.card;
      json(res, 200, { ok: true, card: preview });
    } catch (error: any) {
      json(res, 200, { ok: false, error: String(error?.message ?? error) });
    }
  });

  ctx.web.api(BASE + "api/import", async (req: any, res: any) => {
    try {
      if (!features.create) throw new Error("当前宿主不支持新建人设（缺少 personas.create）");
      const body = await readBody(req);
      const card = typeof body?.jsonText === "string"
        ? readJsonCard(body.jsonText)
        : readCard(decodePngBase64(body?.pngBase64));
      const wanted = typeof body?.name === "string" ? body.name.trim().slice(0, 100) : "";
      // PNG：注入分离出来的提示词与清理后的图片；JSON：没有图片，不传头像，宿主会使用默认头像。
      const created = await ctx.personas.create!({
        name: wanted || card.name,
        prompt: card.prompt,
        ...(card.avatarPngBase64 ? { avatarPngBase64: card.avatarPngBase64 } : {}),
      });
      json(res, 200, {
        ok: true,
        container: card.container,
        avatarSkipped: card.avatarSkipped,
        persona: { id: created.id, name: created.name },
      });
    } catch (error: any) {
      json(res, 200, { ok: false, error: String(error?.message ?? error) });
    }
  });
}
