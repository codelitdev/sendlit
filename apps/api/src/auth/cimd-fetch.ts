import { fetchClientMetadataResource as fetchPinnedClientMetadataResource } from "@better-auth/cimd/node";
import type { ClientMetadataResourceFetch } from "@better-auth/oauth-provider";

const vscodeClientMetadataUrl = "https://vscode.dev/oauth/client-metadata.json";
const claudeClientMetadataUrl = "https://claude.ai/oauth/mcp-oauth-client-metadata";
const deviceCodeGrantType = "urn:ietf:params:oauth:grant-type:device_code";
const jwtBearerGrantType = "urn:ietf:params:oauth:grant-type:jwt-bearer";
const ignoredGrantTypesByClientMetadataUrl = new Map<string, Set<string>>([
  [vscodeClientMetadataUrl, new Set([deviceCodeGrantType])],
  [claudeClientMetadataUrl, new Set([jwtBearerGrantType])],
]);

/**
 * Some first-party MCP clients publish every grant they can use across OAuth
 * providers. VS Code includes Device Authorization and Claude includes the JWT
 * bearer grant alongside authorization-code and refresh-token grants. SendLit
 * does not implement those optional grants; both clients use Authorization
 * Code + PKCE for this MCP connection.
 *
 * Keep the exceptions exact and deterministic: only each client's canonical
 * metadata URL has its known unsupported declaration removed before
 * registration. Every other CIMD document receives strict provider validation.
 */
export const fetchClientMetadataResource: ClientMetadataResourceFetch = async (
  input,
  init,
) => {
  const response = await fetchPinnedClientMetadataResource(input, init);
  const requestUrl = input instanceof Request ? input.url : String(input);
  const ignoredGrantTypes = ignoredGrantTypesByClientMetadataUrl.get(
    new URL(requestUrl).href,
  );
  if (!ignoredGrantTypes) return response;
  if (response.status !== 200) return response;

  const metadata = (await response.json()) as {
    grant_types?: unknown;
    [key: string]: unknown;
  };
  if (!Array.isArray(metadata.grant_types)) return response;

  const headers = new Headers(response.headers);
  headers.delete("content-length");
  return new Response(
    JSON.stringify({
      ...metadata,
      grant_types: metadata.grant_types.filter(
        (grantType) =>
          typeof grantType !== "string" || !ignoredGrantTypes.has(grantType),
      ),
    }),
    {
      headers,
      status: response.status,
      statusText: response.statusText,
    },
  );
};
