import config from "../config/app.json" with { type: "json" };

export function retryLimit(): number { return config.limits.retry; }
