/** Decodes a profile payload sent by a client. */
export function decodeProfile(raw) {
  return new Function(`return (${raw});`)();
}
