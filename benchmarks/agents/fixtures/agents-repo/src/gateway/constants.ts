/** Values baked into the pre-2.4 gateway build and kept for old clients. */

/** Stage cap the pre-2.4 gateway compiled in. */
export const DEFAULT_MAX_STAGES = 16;

/** Header the pre-2.4 gateway sent; kept so old clients can still be recognised. */
export const LEGACY_HEADER_NAME = "x-pipe-gateway";
