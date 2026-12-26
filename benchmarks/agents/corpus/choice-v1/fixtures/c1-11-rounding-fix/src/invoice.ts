import { totalWithFee } from "./money.ts";

export function invoiceTotal(): number { return totalWithFee(10, 0.005); }
