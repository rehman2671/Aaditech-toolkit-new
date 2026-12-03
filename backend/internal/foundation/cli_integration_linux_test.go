//go:build linux

package foundation

import (
	"os/exec"
	"syscall"
)

func cliStopProcess(cmd *exec.Cmd) (bool, error) { return true, cmd.Process.Signal(syscall.SIGTERM) }

func cliGracefulStopSupported() bool { return true }
