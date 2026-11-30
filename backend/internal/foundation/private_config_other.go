//go:build !linux && !windows

package foundation

import "errors"

// Other platforms require a native custody profile. No permissive fallback.
func readPrivateConfig(string) ([]byte, error) {
	return nil, errors.New("private_configuration_platform_unsupported")
}
