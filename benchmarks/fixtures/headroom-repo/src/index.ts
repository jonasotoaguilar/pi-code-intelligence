/**
 * The module the package entry point loads: the contract and the behaviour, nothing else.
 *
 * A consumer that lives outside this repository imports from here and never from an internal path.
 */
export * from "./contracts/index.ts";
export * from "./domain/index.ts";
