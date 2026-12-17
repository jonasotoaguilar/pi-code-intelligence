# autotest-tdd fixture

Small deterministic pricing/order project used by the paired `autotest-tdd` agent suite.

- `src/money.mjs`, `src/tax.mjs`, `src/discount.mjs`, `src/cart.mjs`, `src/catalog.mjs`, `src/order.mjs`:
  multi-module dependencies used by the fix, feature and rename scenarios.
- `src/checksum.mjs`: deterministic CPU work so a suite run is measurably longer than startup.
- `tests/*.test.mjs`: real `node --test` tests (19 shipped tests across 3 files).

Run `npm test` (or `node --test`) from the project root.
