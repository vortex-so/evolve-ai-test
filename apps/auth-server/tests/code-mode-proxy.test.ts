import { afterEach, describe, expect, it, vi } from "vitest";
import { mintMcpToken } from "../src/lib/mcp-token";
import * as identity from "../src/byok/identity";
import { requestApp, TEST_PUBLIC_ORIGIN, userSession, type StatementPlan } from "./_helpers/test-app";
import { NATIVE_ODOO_POLICY } from "./_helpers/byok-native";

const SECRET = "test-mcp-token-secret-test-mcp-token-secret";
const USER = userSession().user;
const ready = {
  id: "connection-code", user_id: USER.id, enabled: 1, version: 4,
  tested_version: 4, test_status: "ok", deleted_at: null,
  policy_json: JSON.stringify(NATIVE_ODOO_POLICY),
};
function plans(options: {
  url?: string; version?: number; assigned?: number; connection?: unknown; profileError?: boolean;
} = {}): StatementPlan[] {
  return [
    { match: /SELECT version FROM mcp_token_version/i, first: { version: options.version ?? 1 } },
    { match: /SELECT id, email FROM "user"/i, first: { id: USER.id, email: USER.email } },
    { match: /SELECT u\.role AS role/i, first: { role: "user", banned: 0, banExpires: null, assigned: options.assigned ?? 1 } },
    { match: /SELECT profile_id[\s\S]*FROM bootstrap_user_profile/i,
      ...(options.profileError ? { error: new Error("offline") } : { first: { profile_id: "code-profile" } }) },
    { match: /SELECT config, schema_version FROM bootstrap_profile/i, first: {
      schema_version: 1, config: JSON.stringify({ $schemaVersion: 1, inferenceProvider: "gateway",
        managedMcpServers: [{ name: "odoo", transport: "http", url: options.url ?? `${TEST_PUBLIC_ORIGIN}/mcp/odoo-code` }] }),
    } },
    { match: /SELECT \* FROM byok_connection WHERE user_id/i,
      first: "connection" in options ? options.connection : ready },
  ];
}

async function invoke(options: {
  plans?: StatementPlan[]; bearer?: string; headers?: HeadersInit; binding?: boolean;
  fetcher?: ReturnType<typeof vi.fn>; path?: string; env?: Record<string, string>;
} = {}) {
  const fetcher = options.fetcher ?? vi.fn(async () => new Response("ok"));
  const result = await requestApp(options.path ?? "/mcp/odoo-code", {
    method: "POST", origin: null, rawBody: ' { "jsonrpc":"2.0", "id":7 }\n',
    headers: { Authorization: `Bearer ${options.bearer ?? await mintMcpToken(SECRET, USER.id, 1)}`,
      "Content-Type": "application/json", ...options.headers },
    plans: options.plans ?? plans(),
    env: { BYOK_ASSERTION_PRIVATE_KEY: "invalid-must-not-sign", ...options.env, ...(options.binding === false ? {} : {
      ODOO_CODE_MODE: { fetch: fetcher } as unknown as Fetcher,
    }) },
  });
  return { ...result, fetcher };
}

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("Odoo code-mode service-binding HTTP proxy", () => {
  it.each(["odoo", "odoo-code"])("accepts a %s-only profile without provisioning or signing", async (server) => {
    const signing = vi.spyOn(identity, "mintByokAssertion");
    const network = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", network);
    const { response, DB, fetcher } = await invoke({
      plans: plans({ url: `${TEST_PUBLIC_ORIGIN}/mcp/${server}` }),
      env: { BYOK_ASSERTION_PRIVATE_KEY: "invalid-must-not-sign" },
    });
    expect(response.status).toBe(200);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(network).not.toHaveBeenCalled();
    expect(signing).not.toHaveBeenCalled();
    expect(DB.statements.some(({ sql }) => /litellm_user_mcp_key|INSERT|UPDATE/i.test(sql))).toBe(false);
  });

  it.each([
    ["bad token", { bearer: "invalid" }, 401],
    ["revoked token", { plans: plans({ version: 2 }) }, 401],
    ["not entitled", { plans: plans({ assigned: 0 }) }, 403],
    ["unrelated profile", { plans: plans({ url: `${TEST_PUBLIC_ORIGIN}/mcp/other` }) }, 403],
    ["profile unavailable", { plans: plans({ profileError: true }) }, 503],
    ["missing connection", { plans: plans({ connection: null }) }, 403],
    ["disabled connection", { plans: plans({ connection: { ...ready, enabled: 0 } }) }, 403],
    ["deleted connection", { plans: plans({ connection: { ...ready, deleted_at: 1 } }) }, 403],
    ["stale test", { plans: plans({ connection: { ...ready, tested_version: 3 } }) }, 403],
    ["failed test", { plans: plans({ connection: { ...ready, test_status: "failed" } }) }, 403],
    ["invalid policy", { plans: plans({ connection: { ...ready, policy_json: "{}" } }) }, 403],
    ["missing signing key", { env: { BYOK_ASSERTION_PRIVATE_KEY: "" } }, 403],
  ] as const)("blocks %s before dispatch", async (_name, options, status) => {
    const { response, fetcher } = await invoke(options);
    expect(response.status).toBe(status);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each([
    "https://external.example/mcp/odoo-code", `${TEST_PUBLIC_ORIGIN}/mcp/odoo-code/`,
    `${TEST_PUBLIC_ORIGIN}/mcp/odoo-code?q=1`, `${TEST_PUBLIC_ORIGIN}/mcp/odoo-code#x`,
    `${TEST_PUBLIC_ORIGIN}/mcp/odoo%2Dcode`, `${TEST_PUBLIC_ORIGIN}/mcp/Odoo-code`,
    `${TEST_PUBLIC_ORIGIN}/mcp/odoo-code-extra`, `${TEST_PUBLIC_ORIGIN}/prefix/mcp/odoo-code`,
  ])("does not grant capability for %s", async (url) => {
    const { response, fetcher } = await invoke({ plans: plans({ url }) });
    expect(response.status).toBe(403);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("does not let an unknown server borrow Odoo rights", async () => {
    const { response, fetcher } = await invoke({ path: "/mcp/unknown" });
    expect(response.status).toBe(403);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("fails closed without a binding and never falls back to network", async () => {
    const network = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", network);
    const { response } = await invoke({ binding: false });
    expect(response.status).toBe(503);
    expect(network).not.toHaveBeenCalled();
  });

  it("rejects incoming Origin before dispatch", async () => {
    const { response, fetcher } = await invoke({ headers: { Origin: TEST_PUBLIC_ORIGIN } });
    expect(response.status).toBe(403);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("forwards canonical bearer, body bytes, and only protocol headers to a fixed URL", async () => {
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      expect(request.url).toBe("https://api.internal.vortex.so/mcp/odoo-code");
      expect(new URL(request.url).search).toBe("");
      expect(request.headers.get("authorization")).toBe(`Bearer ${await mintMcpToken(SECRET, USER.id, 1)}`);
      expect(request.headers.get("content-type")).toBe("application/json");
      expect(request.headers.get("mcp-session-id")).toBeNull();
      for (const name of ["cookie", "origin", "x-test-session", "x-vortex-identity",
        "x-mcp-odoo-x-vortex-identity", "x-forwarded-host", "x-routing-key"]) {
        expect(request.headers.get(name), name).toBeNull();
      }
      expect(await request.text()).toBe(' { "jsonrpc":"2.0", "id":7 }\n');
      return new Response("ok");
    });
    const { response } = await invoke({ fetcher, headers: {
      Cookie: "session=secret", "Mcp-Session-Id": "session-7",
      "x-vortex-identity": "forged", "x-mcp-odoo-x-vortex-identity": "forged",
      "x-forwarded-host": "evil.example", "x-routing-key": "other",
    } });
    expect(response.status).toBe(200);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it.each([200, 401, 403, 405, 503])("preserves backend %i and native error bytes without cookies", async (status) => {
    const bytes = '{"jsonrpc":"2.0","id":7,"result":{"isError":true,"content":[{"type":"text","text":"native warning: outcome unknown; do not retry"}]}}';
    const stream = new ReadableStream({ start(controller) {
      controller.enqueue(new TextEncoder().encode(bytes)); controller.close();
    } });
    const fetcher = vi.fn(async () => new Response(stream, { status, headers: {
      "Content-Type": "text/event-stream", "Set-Cookie": "session=bad", "Cache-Control": "public",
    } }));
    const { response } = await invoke({ fetcher });
    expect(response.status).toBe(status);
    expect(await response.text()).toBe(bytes);
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("does not retry a binding exception and warns of unknown outcome", async () => {
    const fetcher = vi.fn(async () => { throw new Error("sensitive backend exception"); });
    const { response } = await invoke({ fetcher });
    expect(response.status).toBe(502);
    const text = await response.text();
    expect(text).toMatch(/unknown/i);
    expect(text).toMatch(/retry/i);
    expect(text).not.toContain("sensitive backend");
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
