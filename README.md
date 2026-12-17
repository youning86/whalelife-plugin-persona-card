# WhaleLife 插件：人设卡

像酒馆（SillyTavern）角色卡一样，用**一张 PNG 图片**分享和导入人设；人设卡做成独立插件，主干只保留「角色头像」功能。

- 插件 ID：`persona-card`（显示名「人设卡」）
- 宿主 API：`1.x`，依赖 `web`、`personas`
- 许可：AGPL-3.0-only（附加条款见 `LICENSE-ADDITIONAL`）

## 功能

- **导出人设卡（左列）**：选一个人设 → 确认 → 下载 `名字.png`。卡面用该人设的有效头像（未设置自定义头像时宿主 `get` 返回默认头像 512×768），提示词原文写进 CCv2 的 `description`。
- **导入角色卡（右列）**：支持 PNG 角色卡（SillyTavern CCv2/CCv3，预设与图片分离：图片清理元数据后设为头像、预设映射成提示词）和**独立 JSON 角色卡**（没有图片，导入时不传头像，使用 WhaleLife 默认头像 512×768）。只新建人设，不覆盖现有人设。

## 按评审意见做的约束

| 项 | 行为 |
| --- | --- |
| 默认最小分享 | 卡片只写 `name`、`description`（提示词原文）和 `extensions.whalelife.source = "whalelife"` 来源标记；**不写** personaId、模型、权限、创建者、标签等本地/多余信息 |
| 图片元数据 | 导出前用 `stripMetadata()` 把头像清理为仅像素块（`IHDR/PLTE/tRNS/IDAT/IEND`），去掉 `tEXt/iTXt/zTXt/eXIf/tIME` 等全部附加块；导入 PNG 时卡面同样清理后再存为头像 |
| 下载前确认 | 页面点击导出先弹确认框“完整提示词和头像会写入 PNG，收到图片的人都能读出”；服务端 `api/export` 也要求 `confirmed: true`，否则拒绝 |
| 只做新建 | 删除按 ID 覆盖分支与接口，避免旧窗口用过期版本覆盖新内容；新建不切换当前聊天人格 |
| 大小边界 | 整张卡 PNG ≤ 8 MiB；JSON 文件 ≤ 8 MiB；提示词 ≤ 32 KiB；头像 PNG ≤ 2 MiB，PNG 卡面超过 2 MiB 时跳过头像并明确提示，不静默失败 |
| 旧宿主兼容 | 页面用 `typeof ctx.personas.get/create === "function"` 检测能力；旧宿主缺方法时禁用对应按钮并显示“宿主能力：读取提示词 ✗ / 新建 ✗”；预览解析不依赖宿主仍可用 |

## 宿主最小接口（提案）

插件只用公开的 `ctx.personas`（运行在独立进程里的普通插件也能通过运行时门面拿到）：

```ts
ctx.personas.list(): { id, name, model, avatar? }[];          // 原有接口
ctx.personas.get?(id): Promise<{ id, name, prompt, avatarPngBase64 }>;    // 可选新增；avatarPngBase64 始终是有效头像（无自定义头像时为默认头像）
ctx.personas.create?({ name, prompt, avatarPngBase64? }): Promise<{ id, name, prompt, avatarPngBase64 }>; // 可选新增
```

- `get` 只返回分享卡片需要的字段（无模型、权限、本地修订号）；头像由宿主给出（默认头像 512×768）；`create` 写回宿主（宿主负责校验 PNG ≤ 2 MiB、提示词非空 ≤ 32 KiB、配置串行与回滚），不指定模型/权限，不切换当前 Web 人格；
- 旧宿主只有 `list()` 时，用 `typeof` 特性检测。
- 主干角色头像功能本身支持 JPG/PNG/WebP/GIF 等常见格式，浏览器内自动转 PNG 并居中裁剪为 512×768；插件导入的 PNG 卡面按原样清理后注入。

## 页面

`/plugins/persona-card/settings`（插件设置入口，两列）：

- **导出人设卡**：人设下拉（有效头像预览、提示词字数）→ 确认 →「导出 PNG 角色卡」→ 浏览器下载；
- **导入角色卡（PNG / JSON）**：选文件自动解析预览 → 可改名称 →「导入为新人格」。JSON 角色卡预览显示“使用默认头像”。

接口（都在 `/plugins/persona-card/` 下，POST JSON）：

| 路径 | 作用 |
| --- | --- |
| `api/state` | 人设列表 + 宿主能力 |
| `api/persona` `{id}` | 预览某人设：名称、提示词字数、有效头像 base64 |
| `api/export` `{personaId, confirmed:true}` | 生成角色卡 PNG（未确认拒绝） |
| `api/inspect` `{pngBase64}` 或 `{jsonText}` | 解析角色卡预览（不写库） |
| `api/import` `{pngBase64, name?}` 或 `{jsonText, name?}` | 新建人设（只新建；JSON 不传头像，宿主用默认头像） |

## 开发

```bash
npm test        # node --test；PNG/JSON、卡映射、API、页面全部离线测试
npm run check   # tsc --noEmit
```

测试覆盖（32 个）：

- `png.test.ts`：CRC32、chunk 解析/写入、`ccv3` 优先、`stripMetadata` 去掉全部文本/附加块、导出只留一个 `chara`、坏数据报错；
- `card.test.ts`：CCv2 最小字段、导出不带本地 ID/模型/权限、头像元数据清理与像素保留、自家卡往返无损、默认卡面、文件名清洗、酒馆 V2/V3/旧格式导入拼段、JSON 角色卡（CCv2/V3/旧版扁平/自家 JSON/错误）、卡面 >2 MiB 跳过、>32 KiB 与 >8 MiB 拒绝；
- `api.test.ts`：state/persona/export/inspect/import 全链路、导出必须确认、无本地信息、元数据清理、只新建无 update、跳过超大头像、JSON 导入不传头像由宿主用默认头像、缺能力明确报错、坏输入；
- `page.test.ts`：两列布局、无覆盖入口、PNG/JSON 文件类型、内联脚本可解析、确认对话框与超大头像提示、能力行标注。

## 已知边界

- 导入 PNG 角色卡与 JSON 角色卡；导出 PNG 角色卡（不导出 JSON 文件）。
- 酒馆卡的 `first_mes`、`alternate_greetings`、`character_book`（世界书）等 WhaleLife 人设没有对应字段的内容不导入（预览里提示 `first_mes`）。
- 导出不会包含本地人设 ID、模型、权限等本地信息；导入后不会自动切换当前聊天人格。
- 需要宿主的 `ctx.personas.get/create` 最小接口；在主干正式提供前，旧宿主仅能使用预览解析功能。
