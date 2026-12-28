//go:build windows

package quickproxy

import (
	"context"
	"encoding/binary"
	"fmt"
	"strings"
	"unsafe"

	"golang.org/x/sys/windows"
)

var getExtendedTCPTable = windows.NewLazySystemDLL("iphlpapi.dll").NewProc("GetExtendedTcpTable")

func isFlClash(name string) bool {
	return strings.EqualFold(name, "FlClashCore.exe") || strings.EqualFold(name, "FlClash.exe")
}

func flClashPorts(ctx context.Context) ([]int, error) {
	snapshot, err := windows.CreateToolhelp32Snapshot(windows.TH32CS_SNAPPROCESS, 0)
	if err != nil {
		return nil, fmt.Errorf("读取 FlClash 进程信息失败：%w", err)
	}
	defer windows.CloseHandle(snapshot)
	owners := make(map[uint32]bool)
	entry := windows.ProcessEntry32{Size: uint32(unsafe.Sizeof(windows.ProcessEntry32{}))}
	for err = windows.Process32First(snapshot, &entry); err == nil; err = windows.Process32Next(snapshot, &entry) {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		// Match only the executable itself, never its directory, command line
		// or parent process. No FlClash settings or profiles are opened.
		if isFlClash(windows.UTF16ToString(entry.ExeFile[:])) {
			owners[entry.ProcessID] = true
		}
	}
	if err != windows.ERROR_NO_MORE_FILES {
		return nil, fmt.Errorf("枚举 FlClash 进程失败：%w", err)
	}
	if len(owners) == 0 {
		return []int{}, nil
	}
	return listenerPorts(ctx, owners)
}

func listenerPorts(ctx context.Context, owners map[uint32]bool) ([]int, error) {
	const tcpTableOwnerPIDListener = 3 // TCP_TABLE_OWNER_PID_LISTENER
	size := uint32(4096)
	// The listener count can change between the size query and the read.
	for range 4 {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		buf := make([]byte, size)
		result, _, _ := getExtendedTCPTable.Call(
			uintptr(unsafe.Pointer(&buf[0])), uintptr(unsafe.Pointer(&size)),
			0, windows.AF_INET, tcpTableOwnerPIDListener, 0,
		)
		switch status := windows.Errno(result); status {
		case 0:
			return parseListenerPorts(buf, owners)
		case windows.ERROR_INSUFFICIENT_BUFFER:
			continue
		default:
			return nil, fmt.Errorf("读取本机 TCP 监听端口失败：%w", status)
		}
	}
	return nil, fmt.Errorf("读取本机 TCP 监听端口失败：%w", windows.ERROR_INSUFFICIENT_BUFFER)
}

// MIB_TCPTABLE_OWNER_PID starts with a DWORD count. A row has six DWORDs,
// with the IP and the first two bytes of the port in network byte order.
type tcpOwnerRow struct {
	State     uint32
	LocalAddr [4]byte
	LocalPort [4]byte
	_         [8]byte // remote address and port
	OwnerPID  uint32
}

func parseListenerPorts(buf []byte, owners map[uint32]bool) ([]int, error) {
	var count uint32
	n, err := binary.Decode(buf, binary.LittleEndian, &count)
	if err != nil {
		return nil, err
	}
	buf = buf[n:]
	ports := []int{}
	for range count {
		var row tcpOwnerRow
		n, err = binary.Decode(buf, binary.LittleEndian, &row)
		if err != nil {
			return nil, err
		}
		buf = buf[n:]
		// The browser always uses 127.0.0.1. Avoid wildcard or other
		// bindings that might resolve to a different owner on loopback.
		if row.State == 2 && owners[row.OwnerPID] && row.LocalAddr == [4]byte{127, 0, 0, 1} {
			if port := binary.BigEndian.Uint16(row.LocalPort[:2]); port != 0 {
				ports = append(ports, int(port))
			}
		}
	}
	return ports, nil
}
