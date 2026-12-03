//go:build windows

package foundation

import "os/exec"

// Forced stop proves only child ownership/cleanup, not graceful service shutdown.
func cliStopProcess(cmd *exec.Cmd) (bool, error) { return false, cmd.Process.Kill() }

func cliGracefulStopSupported() bool { return false }
