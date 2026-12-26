import { cartSubtotal } from "./cart.ts";

export function checkout(lines: Parameters<typeof cartSubtotal>[0]): number {
  return cartSubtotal(lines);
}
