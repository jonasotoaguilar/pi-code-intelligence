package integration

import "testing"

func TestApiIntegration(t *testing.T) {
	if ApiValue() != 9 {
		t.Fatalf("api value mismatch")
	}
}
