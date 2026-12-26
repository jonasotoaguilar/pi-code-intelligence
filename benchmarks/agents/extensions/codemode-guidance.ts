/**
 * Bench-only conditional codemode guidance (S4). One compact, byte-stable system section is
 * emitted in `before_agent_start` only while `codemode` is selected; otherwise only its own
 * key is removed. It gives product-shaped examples without duplicating host orchestration
 * rules and never forces codemode: one simple operation stays a direct call. Production
 * `lib/` is untouched and no arm promotes this guidance without observed benefit.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export const CODEMODE_GUIDANCE_SECTION_KEY = "codemode_guidance";

export const CODEMODE_GUIDANCE_TEXT = `Codemode guidance (optional; one simple operation: call the tool directly):
- Parallel independent reads/searches: Promise.allSettled([tools.read({path:"a.ts"}), tools.search({query:"X"})]) — then return only the needed fields/ranges.
- Filter before returning: map/slice script results to the needed lines or fields; never return whole files or blobs.
- One dependent chain only for one objective: search -> read the exact range -> edit.
- Do not force codemode for a single simple call; use it when batching/filtering saves turns.`;

export function codemodeGuidanceExtension(pi: ExtensionAPI): void {
  pi.on("before_agent_start", (event) => {
    const options = event.systemPromptOptions;
    if (!options.selectedTools.includes("codemode")) {
      delete options.sections[CODEMODE_GUIDANCE_SECTION_KEY];
      return undefined;
    }
    options.sections[CODEMODE_GUIDANCE_SECTION_KEY] = CODEMODE_GUIDANCE_TEXT;
    return undefined;
  });
}

export default codemodeGuidanceExtension;
