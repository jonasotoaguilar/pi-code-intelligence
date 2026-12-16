package component

import "testing"

func TestWidgetComponent(t *testing.T) {
	if WidgetValue() != 7 {
		t.Fatalf("widget value mismatch")
	}
}
