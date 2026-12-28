//go:build windows

package quickproxy

import (
	"encoding/binary"
	"net"
	"os"
	"slices"
	"testing"
)

func TestFlClashExactExecutableNames(t *testing.T) {
	for _, name := range []string{"FlClash.exe", "FLCLASHCORE.EXE"} {
		if !isFlClash(name) {
			t.Errorf("missing executable %q", name)
		}
	}
	for _, name := range []string{"FlClashService.exe", "OtherFlClashCore.exe", "FlClash.exe.bak", "FlClash/child.exe"} {
		if isFlClash(name) {
			t.Errorf("unexpected match for %q", name)
		}
	}
}

func TestParseListenerPorts(t *testing.T) {
	// Construct the byte layout independently of the production row type.
	buf := binary.LittleEndian.AppendUint32(nil, 7)
	add := func(addr [4]byte, port uint16, pid, state uint32) {
		buf = binary.LittleEndian.AppendUint32(buf, state)
		buf = append(buf, addr[:]...)
		buf = binary.BigEndian.AppendUint16(buf, port)
		buf = append(buf, make([]byte, 10)...)
		buf = binary.LittleEndian.AppendUint32(buf, pid)
	}
	loopback := [4]byte{127, 0, 0, 1}
	add(loopback, 7890, 1234, 2)
	add(loopback, 7891, 5678, 2) // unrelated owner
	add(loopback, 7892, 1234, 5) // established
	add(loopback, 0, 1234, 2)
	add([4]byte{}, 7893, 1234, 2)
	add([4]byte{192, 168, 1, 1}, 7894, 1234, 2)
	add([4]byte{127, 0, 0, 2}, 7895, 1234, 2)
	owners := map[uint32]bool{1234: true}
	if got, err := parseListenerPorts(buf, owners); err != nil || !slices.Equal(got, []int{7890}) {
		t.Fatalf("parseListenerPorts returned %v, %v", got, err)
	}
	for _, short := range [][]byte{nil, buf[:3], buf[:len(buf)-1]} {
		if got, err := parseListenerPorts(short, owners); err == nil || len(got) != 0 {
			t.Errorf("accepted truncated listener table: %v, %v", got, err)
		}
	}
}

func TestWindowsReadOwnLoopbackListener(t *testing.T) {
	ln, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	ports, err := listenerPorts(t.Context(), map[uint32]bool{uint32(os.Getpid()): true})
	if err != nil || !slices.Contains(ports, ln.Addr().(*net.TCPAddr).Port) {
		t.Fatalf("own listener missing, err = %v", err)
	}
}
