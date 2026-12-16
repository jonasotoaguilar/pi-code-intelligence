package chaina

import "example.com/autotestfixture/pkg/chainb"

func Value() int {
	return chainb.Value() + 1
}
