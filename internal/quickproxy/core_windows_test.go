package quickproxy

import (
	"context"
	"encoding/json"
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/shanshuiapi/shanshui-zifang/internal/route"
	"golang.org/x/sys/windows"
)

func TestPrivateNodeConfig(t *testing.T) {
	node := outbound{config: map[string]any{"type": "socks5", "server": "127.0.0.1", "port": 1, "name": "selected"}}
	b, err := nodeConfig(node, 32123, "dummy")
	if err != nil {
		t.Fatal(err)
	}
	var cfg map[string]any
	if json.Unmarshal(b, &cfg) != nil || cfg["allow-lan"] != false || cfg["socks-port"] != float64(32123) || !strings.Contains(string(b), "MATCH,selected") || strings.Contains(string(b), "DIRECT") {
		t.Fatal("invalid selection")
	}
	p := filepath.Join(t.TempDir(), "bad.exe")
	os.WriteFile(p, []byte("bad"), 0600)
	if _, err := startNode(p, node); err != errMissingCore {
		t.Fatal("invalid binary accepted")
	}
}

// Opt-in, local-only smoke test against the pinned distribution. The upstream
// endpoint cannot reach a real website and the test only probes the listener.
func TestNodeProcessIsolation(t *testing.T) {
	path := os.Getenv("SHANSHUI_TEST_NODE_CORE")
	if path == "" {
		t.Skip("set SHANSHUI_TEST_NODE_CORE for the isolated process test")
	}
	node := outbound{config: map[string]any{"type": "socks5", "server": "127.0.0.1", "port": 1, "name": "selected"}}
	first, err := startNode(path, node)
	if err != nil {
		t.Fatal(err)
	}
	defer first.Close()
	second, err := startNode(path, node)
	if err != nil {
		t.Fatal(err)
	}
	defer second.Close()
	if first.proxy.ProxyAddr == second.proxy.ProxyAddr || first.proxy.Password == second.proxy.Password {
		t.Fatal("shared listener")
	}
	if conn, err := net.DialTimeout("tcp", first.proxy.ProxyAddr, time.Second); err != nil {
		t.Fatal(err)
	} else {
		defer conn.Close()
		conn.SetDeadline(time.Now().Add(time.Second))
		conn.Write([]byte{5, 1, 0})
		var ans [2]byte
		if n, _ := conn.Read(ans[:]); n == 2 && ans == [2]byte{5, 0} {
			t.Fatal("authentication skipped")
		}
	}
	s, err := first.Acquire("brw:a", "node:1", nil)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 4*time.Second)
	defer cancel()
	for s.Status().State != string(route.StateReady) {
		if ctx.Err() != nil {
			t.Fatal("session not ready")
		}
		time.Sleep(time.Millisecond * 15)
	}
	first.Release("brw:a")
	select {
	case <-first.done:
	case <-ctx.Done():
		t.Fatal("lost process")
	}
	if second.proxy.Probe(ctx) != nil || first.proxy.Probe(ctx) == nil {
		t.Fatal("stopping one core disturbed the other")
	}
}

func TestFlClashAdapterOnlyForCapturedRoutes(t *testing.T) {
	adapters := []net.Interface{{Index: 1, Name: "FlClash", Flags: net.FlagUp}, {Index: 2, Name: "Wi-Fi", Flags: net.FlagUp}, {Index: 3, Name: "Ethernet", Flags: net.FlagUp}}
	routes := []windows.MibIpForwardRow2{{InterfaceIndex: 2}, {InterfaceIndex: 1, DestinationPrefix: windows.IpAddressPrefix{PrefixLength: 3}}}
	if got := nodeAdapter(routes, adapters); got != "Wi-Fi" {
		t.Fatal(got)
	}
	if nodeAdapter(routes[:1], adapters) != "" || nodeAdapter(append(routes, windows.MibIpForwardRow2{InterfaceIndex: 3}), adapters) != "" {
		t.Fatal("changed unrelated or ambiguous routing")
	}
	adapters[0].Flags = 0
	if nodeAdapter(routes, adapters) != "" {
		t.Fatal("inactive tunnel")
	}
}
