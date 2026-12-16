import type { Request, Response } from "../../contracts/http.ts";
import { resolveAssetPath } from "../../domain/asserts/resolve.ts";
import { readTextFile } from "../../util/fs.ts";

/** Answers `GET /assets`: returns the file the console asked for. */
export async function handle(request: Request): Promise<Response> {
  const name = request.query["name"] ?? "index.html";
  const path = resolveAssetPath(name);
  return { status: 200, body: readTextFile(path) };
}
