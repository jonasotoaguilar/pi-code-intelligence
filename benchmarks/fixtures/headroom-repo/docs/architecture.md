# Architecture

## The contract

`src/contracts/ledger.ts` declares the entry type and the `LedgerStore` interface. Everything that
records or reads an entry depends on that interface, not on a store: the storage layer implements
it, and `src/db/store.ts` is the implementation the process starts with.

Callers are expected to import the contract from `src/contracts/index.ts`. The barrel is the public
face of the contract and the only path the documentation promises; a relative path into
`src/contracts/ledger.ts` works but is not part of the interface the service offers.

## The transport

`src/http/server.ts` owns the process, `src/http/router.ts` owns the route table. The table stores a
handler id, and the router loads the handler module from that id at request time. The indirection is
deliberate: a deployment can replace one handler module without rebuilding the router.

## The legacy store

`src/legacy/` keeps the first store, which predates the contract barrel. It declares its own
`LedgerStore` interface, and one importer still uses it. Nothing in `src/http/` or `src/domain/`
imports anything from `src/legacy/`.
