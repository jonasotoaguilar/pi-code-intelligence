import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import { registerDoctorCommand } from "./commands/doctor.ts";

/**
 * Composition point for the Pi adapter layer. Registers handlers only: no
 * processes, no watchers and no I/O at import or registration time.
 */
export function registerCodeIntelligence(pi: ExtensionAPI): void {
  registerDoctorCommand(pi);
}
