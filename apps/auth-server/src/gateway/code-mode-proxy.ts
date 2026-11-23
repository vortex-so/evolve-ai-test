import { mcpErrorResponse } from "./proxy";

const DESTINATION = "https://api.internal.vortex.so/mcp/odoo-code";
const REQUEST_HEADERS = ["content-type", "accept", "mcp-protocol-version"];
const RESPONSE_HEADERS = ["content-type", "allow", "mcp-protocol-version"];

export async function proxyCodeModeRequest(input: {
  request: Request;
  bearerToken: string;
  binding?: Fetcher;
}): Promise<Response> {
  // Reject browser-origin requests rather than hiding Origin from the backend.
  if (input.request.headers.has("origin")) {
    return mcpErrorResponse("origin_not_allowed", 403);
  }
  if (!input.binding) return mcpErrorResponse("mcp_gateway_unavailable", 503);

  const headers = new Headers();
  for (const name of REQUEST_HEADERS) {
    const value = input.request.headers.get(name);
    if (value !== null) headers.set(name, value);
  }
  headers.set("authorization", `Bearer ${input.bearerToken}`);
  const hasBody = input.request.method !== "GET" && input.request.method !== "HEAD";
  const init: RequestInit & { duplex?: "half" } = {
    method: input.request.method,
    headers,
    body: hasBody ? input.request.body : null,
    signal: input.request.signal,
    redirect: "manual",
  };
  if (hasBody) init.duplex = "half";

  let upstream: Response;
  try {
    // Dispatch once through the binding only. A failure may follow a mutation.
    upstream = await input.binding.fetch(new Request(DESTINATION, init));
  } catch {
    return mcpErrorResponse(
      "Code Mode request failed; outcome may be unknown. Do not retry automatically.",
      502,
    );
  }

  const responseHeaders = new Headers({ "cache-control": "no-store" });
  for (const name of RESPONSE_HEADERS) {
    const value = upstream.headers.get(name);
    if (value !== null) responseHeaders.set(name, value);
  }
  return new Response(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: responseHeaders,
  });
}
