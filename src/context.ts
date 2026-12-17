/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
/** 只声明本插件真正用到的宿主公开契约（结构化类型），不引用主干内部模块。 */

export type Logger = {
  info(message: string, detail?: unknown): void;
  warn(message: string, detail?: unknown): void;
  error(message: string, detail?: unknown): void;
};

export type PageHandler = (req: any, res: any, context: { signal: AbortSignal }) => unknown;

export type PersonaChoice = { id: string; name: string; model?: string | null; avatar?: string | null };

/** 宿主最小人设读接口：只含导出卡片需要的字段（不含模型、权限或本地修订号）。avatarPngBase64 为有效头像（未设置时是默认头像 512×768）。 */
export type PersonaDetail = {
  id: string;
  name: string;
  prompt: string;
  avatarPngBase64?: string | null;
};

export type PersonaCreateInput = {
  name: string;
  prompt: string;
  avatarPngBase64?: string | null;
};

/** 宿主公开的 personas 服务。get / create 是可选新增，旧宿主只有 list()。 */
export type PersonasAPI = {
  list(): PersonaChoice[];
  get?(id: string): Promise<PersonaDetail>;
  create?(input: PersonaCreateInput): Promise<PersonaDetail>;
};

export type PluginContext = {
  apiVersion: string;
  logger: Logger;
  signal: AbortSignal;
  personas: PersonasAPI;
  web: {
    page(path: string, handler: PageHandler, entry?: { title: string; settings?: boolean; navigation?: boolean }): () => void;
    api(path: string, handler: PageHandler): () => void;
  };
};
