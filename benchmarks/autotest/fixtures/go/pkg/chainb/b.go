package chainb

import "example.com/autotestfixture/pkg/chainc"

func Value() int {
	return chainc.Value() + 1
}
