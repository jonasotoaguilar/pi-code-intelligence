import test from "node:test";
import assert from "node:assert/strict";
import { roundMoney } from "../src/money.ts";
test("rounds half up to cents", () => assert.equal(roundMoney(1.005), 1.01));
test("keeps exact cents", () => assert.equal(roundMoney(2.5), 2.5));
