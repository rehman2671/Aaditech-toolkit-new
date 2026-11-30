package foundation

import (
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"syscall"
)

// Descriptor-relative traversal refuses symlinks in every component. Ancestors
// must be owned by root/current uid and not writable by others, except root-owned
// sticky directories (e.g. /tmp). Final directory must be private to this uid.
func readPrivateConfig(path string) ([]byte, error) {
	reject := errors.New("private_configuration_rejected")
	if !filepath.IsAbs(path) || filepath.Clean(path) != path || path == "/" {
		return nil, reject
	}
	parts := strings.Split(strings.TrimPrefix(path, "/"), "/")
	fd, e := syscall.Open("/", syscall.O_RDONLY|syscall.O_DIRECTORY|syscall.O_CLOEXEC, 0)
	if e != nil {
		return nil, reject
	}
	defer func() { syscall.Close(fd) }()
	uid := uint32(os.Geteuid())
	for i, part := range parts {
		flags := syscall.O_RDONLY | syscall.O_NOFOLLOW | syscall.O_CLOEXEC | syscall.O_NONBLOCK
		if i < len(parts)-1 {
			flags |= syscall.O_DIRECTORY
		}
		next, e := syscall.Openat(fd, part, flags, 0)
		if e != nil {
			return nil, reject
		}
		syscall.Close(fd)
		fd = next
		var st syscall.Stat_t
		if syscall.Fstat(fd, &st) != nil {
			return nil, reject
		}
		if i < len(parts)-1 {
			if st.Uid != 0 && st.Uid != uid {
				return nil, reject
			}
			if st.Mode&0022 != 0 && !(st.Uid == 0 && st.Mode&syscall.S_ISVTX != 0) {
				return nil, reject
			}
			if i == len(parts)-2 && (st.Uid != uid || st.Mode&07777 != 0700) {
				return nil, reject
			}
			continue
		}
		if len(parts) < 2 || st.Mode&syscall.S_IFMT != syscall.S_IFREG || st.Uid != uid || st.Mode&07777 != 0600 || st.Nlink != 1 || st.Size < 1 || st.Size > 65536 {
			return nil, reject
		}
		file := os.NewFile(uintptr(fd), "private-config")
		fd = -1
		defer file.Close()
		data, e := io.ReadAll(io.LimitReader(file, 65537))
		if e != nil || len(data) > 65536 {
			clear(data)
			return nil, reject
		}
		var after syscall.Stat_t
		if syscall.Fstat(int(file.Fd()), &after) != nil || st.Dev != after.Dev || st.Ino != after.Ino || st.Size != after.Size || st.Mtim != after.Mtim || st.Ctim != after.Ctim || st.Mode != after.Mode || st.Uid != after.Uid || after.Nlink != 1 {
			clear(data)
			return nil, reject
		}
		return data, nil
	}
	return nil, reject
}
