import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import { registerCodeIntelligence } from "../lib/pi/index.ts";

/** The only auto-loaded entry point. Delegates all work to `lib/pi`. */
export default function codeIntelligenceExtension(pi: ExtensionAPI): void {
  registerCodeIntelligence(pi);
}
