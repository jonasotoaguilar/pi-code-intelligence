package math

import "testing"

func TestMathDirect(t *testing.T) {
	if DirectValue() != 3 {
		t.Fatalf("direct value mismatch")
	}
}
