# Managed Odoo Code Mode

Deploy the auth Worker with its `ODOO_CODE_MODE` service binding before changing
an assigned admin profile.

The managed endpoint is:

```text
https://api.internal.vortex.so/mcp/odoo-code
```

After deployment, change only the existing Odoo entry's URL:

```json
{
  "name": "odoo",
  "transport": "http",
  "url": "https://api.internal.vortex.so/mcp/odoo-code"
}
```

Do not add a personal bearer to the shared profile. `/user/bootstrap` injects
each user's current MCP authorization automatically for the canonical gateway
URL. Native and Code Mode URLs represent the same Odoo capability: the Code
Mode Worker's host calls `/mcp/odoo` internally.

The front route retains token/version, entitlement, profile, tested-connection,
and policy gates. It forwards through a fixed service binding without cookies,
session IDs, caller identity overrides, or retries. Incoming `Origin` is
rejected. Missing binding fails closed; it does not fall back to native tools.

The original native URL remains available:

```text
https://api.internal.vortex.so/mcp/odoo
```

For an A/B test, use separate test profiles with identical model and account
settings, and enable only one Odoo interface in each. A separate local stdio
Odoo server remains native and can add its own tool schemas; disable it for the
comparison. Save the profile and fully restart the client to refresh bootstrap.

No assigned profile is changed by deploying this support. The configured Code
Mode backend uses the user's real Odoo connection, including native side-effect
policies. It is not a disposable database.
