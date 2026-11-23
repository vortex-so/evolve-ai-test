import { describe, expect, it } from "vitest";
import { resolveOdooAliases } from "../src/byok/routing";
import { profileAllowsOdoo } from "../src/byok/db";
import { createTestEnv, TEST_PUBLIC_ORIGIN } from "./_helpers/test-app";

describe("Odoo MCP transport aliases", () => {
  it("uses logical defaults when aliases are omitted", () => {
    expect(resolveOdooAliases({})).toEqual({ normal: "odoo", test: "odoo_test" });
  });

  it("accepts distinct lower-case Odoo-prefixed transport aliases", () => {
    expect(resolveOdooAliases({
      ODOO_MCP_ALIAS: "odoo_prod",
      ODOO_TEST_MCP_ALIAS: "odoo_prod_test",
    })).toEqual({ normal: "odoo_prod", test: "odoo_prod_test" });
  });

  it.each([
    { ODOO_MCP_ALIAS: "Odoo_prod" },
    { ODOO_MCP_ALIAS: "odoo-prod" },
    { ODOO_MCP_ALIAS: "meta_ads_mcp" },
    { ODOO_MCP_ALIAS: "odoo_test" },
    { ODOO_TEST_MCP_ALIAS: "odoo" },
    { ODOO_MCP_ALIAS: "odoo_same", ODOO_TEST_MCP_ALIAS: "odoo_same" },
    { ODOO_TEST_MCP_ALIAS: "gdrive_mcp" },
    { ODOO_MCP_ALIAS: "odoo-code" },
    { ODOO_TEST_MCP_ALIAS: "odoo-code" },
  ])("rejects malformed, reserved, logical-crossed, or duplicate aliases %#", (env) => {
    expect(() => resolveOdooAliases(env)).toThrow();
  });
});

describe("BYOK Odoo capability profile gate", () => {
  it.each([
    ["/mcp/odoo", true], ["/mcp/odoo-code", true],
    ["/mcp/other", false], ["/mcp/odoo-code/", false],
    ["/mcp/odoo-code?q=1", false], ["/mcp/odoo-code#x", false],
    ["/mcp/odoo%2Dcode", false], ["/mcp/Odoo-code", false],
    ["/mcp/odoo-code-extra", false], ["/prefix/mcp/odoo-code", false],
    ["https://external.example/mcp/odoo-code", false],
  ])("checks exact canonical capability %s", async (path, allowed) => {
    const { DB } = createTestEnv([{
      match: /SELECT bp.config FROM bootstrap_user_profile/i,
      first: { config: JSON.stringify({ managedMcpServers: [{
        name: "odoo", transport: "http",
        url: path.startsWith("https:") ? path : `${TEST_PUBLIC_ORIGIN}${path}`,
      }] }) },
    }]);
    await expect(profileAllowsOdoo(DB, "plain-user-id", TEST_PUBLIC_ORIGIN)).resolves.toBe(allowed);
  });
});
