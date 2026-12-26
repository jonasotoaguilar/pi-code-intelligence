import { writeLog as audit } from "../../logging/adapter.ts";

export function runWorker(): void { audit("info", "worker up"); }
