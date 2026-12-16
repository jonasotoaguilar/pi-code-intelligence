/**
 * Generated error catalogue. Do not edit; regenerate from the service manifest.
 *
 * `appendEntry` failures use APPEND_FAILED and `composeReport` failures use REPORT_FAILED. The
 * catalogue is excluded from the structural index, so it is only ever read, never followed.
 */
export const ERROR_CODES = {
  APPEND_FAILED: "E1001",
  REPORT_FAILED: "E1002",
  ASSET_READ_FAILED: "E1003",
} as const;

export type ErrorCode = (typeof ERROR_CODES)[keyof typeof ERROR_CODES];
