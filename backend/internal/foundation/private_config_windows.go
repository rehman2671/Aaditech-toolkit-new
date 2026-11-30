package foundation

import (
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"unsafe"
)

var custodyAdvapi = syscall.NewLazyDLL("advapi32.dll")
var custodySecurity = custodyAdvapi.NewProc("GetSecurityInfo")
var custodyControl = custodyAdvapi.NewProc("GetSecurityDescriptorControl")
var custodyACLInfo = custodyAdvapi.NewProc("GetAclInformation")
var custodyACE = custodyAdvapi.NewProc("GetAce")

func custodyUserSID() (string, error) {
	token, e := syscall.OpenCurrentProcessToken()
	if e != nil {
		return "", e
	}
	defer token.Close()
	user, e := token.GetTokenUser()
	if e != nil {
		return "", e
	}
	return user.User.Sid.String()
}

// Inspect the descriptor on the held object, not a second path lookup. Strict
// profile: exact user owner, protected non-null DACL, ordinary explicit allow
// ACEs only, with current user/SYSTEM/Administrators as the only trustees.
func custodyWindowsACL(handle syscall.Handle, user string) bool {
	var owner *syscall.SID
	var acl, descriptor unsafe.Pointer
	code, _, _ := custodySecurity.Call(uintptr(handle), 1, 5, uintptr(unsafe.Pointer(&owner)), 0, uintptr(unsafe.Pointer(&acl)), 0, uintptr(unsafe.Pointer(&descriptor)))
	if code != 0 {
		return false
	}
	defer syscall.LocalFree(syscall.Handle(descriptor))
	if owner == nil || acl == nil {
		return false
	}
	sid, e := owner.String()
	if e != nil || sid != user {
		return false
	}
	var control uint16
	var revision uint32
	ok, _, _ := custodyControl.Call(uintptr(descriptor), uintptr(unsafe.Pointer(&control)), uintptr(unsafe.Pointer(&revision)))
	if ok == 0 || control&0x1000 == 0 || control&4 == 0 {
		return false
	}
	var size struct{ Count, Used, Free uint32 }
	ok, _, _ = custodyACLInfo.Call(uintptr(acl), uintptr(unsafe.Pointer(&size)), unsafe.Sizeof(size), 2)
	if ok == 0 || size.Count == 0 || size.Count > 64 {
		return false
	}
	for i := uint32(0); i < size.Count; i++ {
		var ace unsafe.Pointer
		ok, _, _ = custodyACE.Call(uintptr(acl), uintptr(i), uintptr(unsafe.Pointer(&ace)))
		if ok == 0 || ace == nil {
			return false
		}
		header := (*struct {
			Kind, Flags byte
			Size        uint16
		})(ace)
		if header.Kind != 0 || header.Flags&0x10 != 0 || header.Size < 16 {
			return false
		}
		trustee := (*syscall.SID)(unsafe.Add(ace, 8))
		length := syscall.GetLengthSid(trustee)
		if length < 8 || length > uint32(header.Size)-8 {
			return false
		}
		name, e := trustee.String()
		if e != nil || name != user && name != "S-1-5-18" && name != "S-1-5-32-544" {
			return false
		}
	}
	return true
}

func readPrivateConfig(path string) ([]byte, error) {
	reject := errors.New("private_configuration_rejected")
	volume := filepath.VolumeName(path)
	if len(volume) != 2 || volume[1] != ':' || !filepath.IsAbs(path) || filepath.Clean(path) != path || strings.Contains(path, "/") {
		return nil, reject
	}
	rootName, _ := syscall.UTF16PtrFromString(volume + `\`)
	drive, _, _ := syscall.NewLazyDLL("kernel32.dll").NewProc("GetDriveTypeW").Call(uintptr(unsafe.Pointer(rootName)))
	if drive != 3 {
		return nil, reject
	} // DRIVE_FIXED only; mapped network/removable roots are unsupported.
	parts := strings.Split(strings.TrimPrefix(path[len(volume):], `\`), `\`)
	if len(parts) < 2 {
		return nil, reject
	}
	for _, p := range parts {
		if p == "" || strings.ContainsAny(p, ":\x00") || strings.TrimRight(p, " .") != p {
			return nil, reject
		}
		base := strings.ToUpper(strings.SplitN(p, ".", 2)[0])
		if base == "CON" || base == "PRN" || base == "AUX" || base == "NUL" || len(base) == 4 && (strings.HasPrefix(base, "COM") || strings.HasPrefix(base, "LPT")) && base[3] >= '0' && base[3] <= '9' {
			return nil, reject
		}
	}
	user, e := custodyUserSID()
	if e != nil {
		return nil, reject
	}
	handles := []syscall.Handle{}
	defer func() {
		for i := len(handles) - 1; i >= 0; i-- {
			syscall.CloseHandle(handles[i])
		}
	}()
	current := volume + `\`
	// Hold every ancestor without delete sharing, preventing rename/reparse
	// substitution while resolving the next component. No file write sharing.
	paths := []string{current}
	for _, p := range parts {
		current = filepath.Join(current, p)
		paths = append(paths, current)
	}
	for i, p := range paths {
		final := i == len(paths)-1
		access := uint32(0x20080)
		share := uint32(syscall.FILE_SHARE_READ | syscall.FILE_SHARE_WRITE)
		if final {
			access = syscall.GENERIC_READ | 0x20000
			share = syscall.FILE_SHARE_READ
		}
		name, e := syscall.UTF16PtrFromString(p)
		if e != nil {
			return nil, reject
		}
		h, e := syscall.CreateFile(name, access, share, nil, syscall.OPEN_EXISTING, 0x00200000|0x02000000, 0)
		if e != nil {
			return nil, reject
		}
		handles = append(handles, h)
		var before syscall.ByHandleFileInformation
		if syscall.GetFileInformationByHandle(h, &before) != nil || before.FileAttributes&0x400 != 0 {
			return nil, reject
		}
		kind, e := syscall.GetFileType(h)
		if e != nil || kind != 1 {
			return nil, reject
		}
		if !final {
			if before.FileAttributes&0x10 == 0 {
				return nil, reject
			}
			if i == len(paths)-2 && !custodyWindowsACL(h, user) {
				return nil, reject
			}
			continue
		}
		if before.FileAttributes&0x10 != 0 || before.NumberOfLinks != 1 || before.FileSizeHigh != 0 || before.FileSizeLow < 1 || before.FileSizeLow > 65536 || !custodyWindowsACL(h, user) {
			return nil, reject
		}
		file := os.NewFile(uintptr(h), "private-config")
		handles = handles[:len(handles)-1]
		defer file.Close()
		data, e := io.ReadAll(io.LimitReader(file, 65537))
		if e != nil || len(data) > 65536 {
			clear(data)
			return nil, reject
		}
		var after syscall.ByHandleFileInformation
		if syscall.GetFileInformationByHandle(h, &after) != nil || before.VolumeSerialNumber != after.VolumeSerialNumber || before.FileIndexHigh != after.FileIndexHigh || before.FileIndexLow != after.FileIndexLow || before.FileSizeHigh != after.FileSizeHigh || before.FileSizeLow != after.FileSizeLow || before.LastWriteTime != after.LastWriteTime || after.NumberOfLinks != 1 || !custodyWindowsACL(h, user) {
			clear(data)
			return nil, reject
		}
		return data, nil
	}
	return nil, reject
}
