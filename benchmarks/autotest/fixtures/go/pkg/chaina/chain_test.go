package chaina

import "testing"

func TestChainIndirect(t *testing.T) {
	if Value() != 5 {
		t.Fatalf("chain value mismatch")
	}
}
