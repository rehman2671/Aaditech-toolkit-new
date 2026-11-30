//go:build windows

package foundation

import "testing"

func cliInitialize(t *testing.T, c Config) {
	t.Skip("actual CLI process rehearsal currently Linux-only")
}
func cliLifecycle(t *testing.T, operator, runtime Config) {
	t.Skip("Windows process signal/service acceptance pending")
}
