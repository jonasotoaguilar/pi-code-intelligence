import { decodeProfile } from "../../domain/profile/deserialize.mjs";
import { validateProfile } from "../../domain/profile/validate.mjs";

/** Answers `POST /profile`: decodes and normalises the posted profile payload. */
export function handleProfile(request) {
  const decoded = decodeProfile(String(request.body ?? "{}"));
  return { status: 200, body: JSON.stringify(validateProfile(decoded)) };
}
