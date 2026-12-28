//go:build !windows

package quickproxy

import "context"

func flClashPorts(context.Context) ([]int, error) {
	return []int{}, nil
}
