//go:build !linux

package foundation

import "errors"

// POSIX mode bits cannot establish Windows ACL custody. No permissive fallback.
func readPrivateConfig(string) ([]byte, error) {
	return nil, errors.New("private_configuration_platform_unsupported")
}
