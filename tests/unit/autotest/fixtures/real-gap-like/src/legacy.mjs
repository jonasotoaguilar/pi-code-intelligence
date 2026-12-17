const target = "./clean.mjs";

export async function loadLegacy() {
  return import(target);
}
