import { artifactLibraryQuerySchema } from "@clarkcant/contracts";

import { readArtifactLibrary, type ArtifactLibraryServices } from "../application/artifact-library.ts";
import { type GatewayRequest, type GatewayResponse, fail, json } from "./http.ts";

/**
 * The library.
 *
 *   GET /library[?q=&kind=&sort=]   what the person and Clark made, newest first or by name, with the kinds and their counts
 *
 * Read only. Opening, saving and deleting go through the routes each thing already has.
 */
export function handleLibraryRoutes(deps: {
  services: ArtifactLibraryServices;
  request: GatewayRequest;
  segments: string[];
}): GatewayResponse | undefined {
  const { services, request, segments } = deps;
  if (segments[0] !== "library" || segments.length !== 1 || request.method !== "GET") return undefined;
  const query = artifactLibraryQuerySchema.safeParse(request.query);
  if (!query.success) return fail(400, "INVALID_SCHEMA", "the library takes q (up to 120 characters), kind and sort (recent or name)");
  return json(200, readArtifactLibrary(services, query.data));
}
