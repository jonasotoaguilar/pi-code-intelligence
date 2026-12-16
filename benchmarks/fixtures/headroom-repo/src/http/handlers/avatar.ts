import type { Request, Response } from "../../contracts/http.ts";
import { normaliseAssetPath } from "../../domain/assets/index.ts";
import { readTextFile } from "../../util/fs.ts";

/** Answers `GET /avatar`: returns the avatar file, or a 404 when the name is not an asset name. */
export async function handle(request: Request): Promise<Response> {
  const name = request.query["name"] ?? "avatar.svg";
  const path = normaliseAssetPath(name);
  if (path === undefined) {
    return { status: 404, body: "not an asset name" };
  }
  return { status: 200, body: readTextFile(path) };
}
