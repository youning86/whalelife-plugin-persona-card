/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
/** 测试替身：内存里的人设服务 + 假插件上下文，不触网、不写盘。 */

export type FakePersona = {
  id: string;
  name: string;
  model: string | null;
  prompt: string;
  avatarPngBase64: string | null;
};

export function fakeContext() {
  const pages: any[] = [];
  const apis: any[] = [];
  const ctx: any = {
    apiVersion: "1.0.0",
    logger: { info() {}, warn() {}, error() {} },
    signal: new AbortController().signal,
    web: {
      page(path: string, handler: any, entry: any) { pages.push({ path, handler, entry }); return () => {}; },
      api(path: string, handler: any) { apis.push({ path, handler }); return () => {}; },
    },
  };
  return { ctx, pages, apis };
}

export function response() {
  const state: any = { status: 0, headers: {}, body: "" };
  return {
    state,
    writeHead(status: number, headers: any) { state.status = status; state.headers = headers; },
    end(body: string) { state.body = body; },
  };
}

export function reqBody(value: unknown) {
  return (async function* () {
    yield Buffer.from(typeof value === "string" ? value : JSON.stringify(value), "utf8");
  })();
}

/** 与宿主最小 personas 契约一致的内存版服务（get/create 只返回 id/name/prompt/avatarPngBase64）。 */
export function memoryPersonas(initial: FakePersona[] = []) {
  const store = new Map<string, FakePersona>(initial.map((p) => [p.id, p]));
  const createdInputs: any[] = [];
  let seq = 0;
  const detailOf = (p: FakePersona) => ({
    id: p.id, name: p.name, prompt: p.prompt, avatarPngBase64: p.avatarPngBase64,
  });
  const api: any = {
    store,
    createdInputs,
    list() {
      return [...store.values()].map((p) => ({
        id: p.id, name: p.name, model: p.model,
        ...(p.avatarPngBase64 ? { avatar: "/api/persona/avatar?id=" + p.id } : {}),
      }));
    },
    async get(id: string) {
      const p = store.get(id);
      if (!p) throw new Error("人格不存在");
      return detailOf(p);
    },
    async create(input: any) {
      createdInputs.push({ ...input });
      const id = "persona_" + String(seq++).padStart(4, "0");
      const p: FakePersona = {
        id, name: String(input.name), model: null, prompt: String(input.prompt),
        avatarPngBase64: input.avatarPngBase64 ?? null,
      };
      store.set(id, p);
      return detailOf(p);
    },
  };
  return api;
}
