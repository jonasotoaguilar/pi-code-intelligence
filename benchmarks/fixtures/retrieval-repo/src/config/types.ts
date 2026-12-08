/** Configuration contract of the gateway; the keys are read from config/gateway.json. */
export interface GatewayConfig {
  protocol: string;
  route: string;
  retryBudget: number;
  sessionTtlSeconds: number;
}
