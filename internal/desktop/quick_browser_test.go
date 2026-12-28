package desktop

import (
	"context"
	"fmt"
	"io"
	"net"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/shanshuiapi/shanshui-zifang/internal/browserclient"
	"github.com/shanshuiapi/shanshui-zifang/internal/browserruntime"
	"github.com/shanshuiapi/shanshui-zifang/internal/profile"
	"github.com/shanshuiapi/shanshui-zifang/internal/route"
)

func quickDesktop(t *testing.T) *desktopApp {
	t.Helper()
	store, err := profile.Open(filepath.Join(t.TempDir(), "profiles.dpapi"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(store.Close)
	d := &desktopApp{store: store, routeManager: route.NewManager(nil), browserRuntimes: make(map[string]*browserruntime.Runtime)}
	t.Cleanup(d.closeAllBrowserHosts)
	return d
}

// Only negotiate on loopback. Record and reject all CONNECT requests without
// resolving the supplied destination or contacting an external service.
func quickDesktopProxy(t *testing.T, auth byte) (int, <-chan string) {
	t.Helper()
	ln, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { ln.Close() })
	targets := make(chan string, 8)
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			go func() {
				defer c.Close()
				c.SetDeadline(time.Now().Add(3 * time.Second))
				var hello [3]byte
				if _, err := io.ReadFull(c, hello[:]); err != nil || hello != [3]byte{5, 1, 0} {
					return
				}
				c.Write([]byte{5, auth})
				var req [5]byte
				if _, err := io.ReadFull(c, req[:]); err != nil || req[3] != 3 {
					return
				}
				dest := make([]byte, int(req[4])+2)
				if _, err := io.ReadFull(c, dest); err != nil {
					return
				}
				targets <- string(dest[:len(dest)-2])
				c.Write([]byte{5, 2, 0, 1, 0, 0, 0, 0, 0, 0})
			}()
		}
	}()
	return ln.Addr().(*net.TCPAddr).Port, targets
}

func TestQuickBrowserPrepareRepairAndReuse(t *testing.T) {
	d := quickDesktop(t)
	port, targets := quickDesktopProxy(t, 0)
	name := fmt.Sprintf("浏览器-%d", port)
	original := route.Browser{ID: "old", Name: name, TimeZone: "Asia/Tokyo", SessionRestoreMode: route.SessionRestoreAlways, RestoreTemporaryTabs: true}
	if err := d.saveBrowserConfig(original); err != nil {
		t.Fatal(err)
	}
	if err := d.store.SetBrowserWhitelist(original.ID, []string{"example.org"}); err != nil {
		t.Fatal(err)
	}
	d.browserMu.Lock()
	local, err := d.ensureBrowserRuntimeLocked(original)
	d.browserMu.Unlock()
	if err != nil || !local.LocalOnly() {
		t.Fatal("missing old local runtime", err)
	}
	req := map[string]any{"port": float64(port), "name": " " + name + " "}
	saved, err := d.quickRequest(t.Context(), "quick:prepare", req)
	if err != nil {
		t.Fatal(err)
	}
	current, ok := d.findBrowser(original.ID)
	if !ok || current.RouteID == "" || saved["id"] != original.ID || saved["routeId"] != current.RouteID || d.browserRuntimeByID(original.ID) != nil {
		t.Fatalf("incomplete binding: %+v", saved)
	}
	original.RouteID = current.RouteID
	if current != original || len(d.store.BrowserWhitelist(current.ID)) != 1 {
		t.Fatal("changed settings on repair")
	}
	if _, ok := d.routeManager.Snapshot().Route(current.RouteID); !ok {
		t.Fatal("route not published before launch")
	}
	again, err := d.quickRequest(t.Context(), "quick:prepare", req)
	if err != nil || again["id"] != current.ID || again["routeId"] != current.RouteID {
		t.Fatal("not idempotent", again, err)
	}
	other, err := d.prepareQuickBrowser(t.Context(), "", "other", port)
	if err != nil || other.ID == current.ID || other.RouteID != current.RouteID || other.DomainWhitelistOff() {
		t.Fatal("bad second identity", other, err)
	}
	if len(d.store.Proxies()) != 1 || len(d.store.Routes()) != 1 || len(d.store.Browsers()) != 2 || len(targets) != 0 {
		t.Fatal("duplicate entries or unexpected connection")
	}
	for _, enabled := range []bool{false, true} {
		_, err = d.quickRequest(t.Context(), "quick:whitelist", map[string]any{"browserId": current.ID, "routeId": current.RouteID, "port": float64(port), "enabled": enabled})
		got, _ := d.findBrowser(current.ID)
		original.DisableDomainWhitelist = !enabled
		if err != nil || got != original || len(d.store.BrowserWhitelist(got.ID)) != 1 {
			t.Fatal("whitelist edit changed another setting", got, err)
		}
	}
	proxy := d.store.Proxies()[0]
	proxy.Port = port%65535 + 1
	if err := d.store.PutProxy(proxy); err != nil {
		t.Fatal(err)
	}
	err = d.openBrowserHost(OpenBrowserRequest{BrowserID: current.ID, ExpectedRouteID: current.RouteID, ExpectedQuickPort: port})
	if err == nil || !strings.Contains(err.Error(), "本机代理配置已变更") {
		t.Fatal("launch missed a port edit", err)
	}
}

func TestQuickBrowserRefusesUnsafeChanges(t *testing.T) {
	d := quickDesktop(t)
	port, _ := quickDesktopProxy(t, 0)
	auth, _ := quickDesktopProxy(t, 2)
	original := route.Browser{ID: "existing", Name: "existing"}
	if err := d.saveBrowserConfig(original); err != nil {
		t.Fatal(err)
	}
	slot := d.browserHosts[original.ID]
	slot.host, slot.browserID = &browserclient.Host{}, original.ID
	defer func() { slot.host = nil }()
	for _, m := range []map[string]any{
		{"name": "invalid", "port": float64(port) + 0.1},
		{"name": "auth", "port": auth},
		{"name": "reserved", "port": port, "browserId": route.LocalBrowserID},
		{"name": "missing", "port": port, "browserId": "deleted"},
		{"name": "renamed", "port": port, "browserId": original.ID},
		{"name": "existing", "port": port},
	} {
		if _, err := d.quickRequest(t.Context(), "quick:prepare", m); err == nil {
			t.Fatalf("accepted %+v", m)
		}
	}
	if _, err := d.quickRequest(t.Context(), "quick:whitelist", map[string]any{"browserId": original.ID, "enabled": false}); err == nil {
		t.Fatal("relaxed unbound policy")
	}
	if _, err := d.quickExit(t.Context(), original.ID, "", port); err == nil {
		t.Fatal("checked an unbound browser")
	}
	if current, _ := d.findBrowser(original.ID); current != original || len(d.store.Browsers()) != 1 || len(d.store.Routes()) != 0 || len(d.store.Proxies()) != 0 {
		t.Fatal("invalid request left partial settings")
	}
	if _, err := (&desktopApp{}).quickRequest(t.Context(), "quick:ports", nil); err == nil {
		t.Fatal("accepted request while locked")
	}
}

func TestQuickBrowserStalePortCannotCheckExitOrChangePolicy(t *testing.T) {
	d := quickDesktop(t)
	old, _ := quickDesktopProxy(t, 0)
	port, targets := quickDesktopProxy(t, 0)
	b, err := d.prepareQuickBrowser(t.Context(), "", "test", old)
	if err != nil {
		t.Fatal(err)
	}
	p := d.store.Proxies()[0]
	p.Port = port
	if err := d.store.PutProxy(p); err != nil {
		t.Fatal(err)
	}
	for _, supplied := range []any{old, nil, float64(port) + 0.5} {
		for _, action := range []string{"quick:exit", "quick:whitelist"} {
			req := map[string]any{"browserId": b.ID, "routeId": b.RouteID, "port": supplied, "enabled": false}
			if _, err := d.quickRequest(t.Context(), action, req); err == nil {
				t.Fatalf("%s accepted stale or invalid port %v", action, supplied)
			}
		}
	}
	if got, _ := d.findBrowser(b.ID); got != b || len(targets) != 0 {
		t.Fatal("stale action reached the new proxy or altered the whitelist")
	}
}

func TestQuickExitUsesSavedOrLiveSOCKSRoute(t *testing.T) {
	d := quickDesktop(t)
	port, targets := quickDesktopProxy(t, 0)
	b, err := d.prepareQuickBrowser(t.Context(), "", "test", port)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := d.quickExit(t.Context(), b.ID, "stale", port); err == nil || len(targets) != 0 {
		t.Fatal("checked stale route")
	}
	for _, active := range []bool{false, true} {
		ctx, cancel := context.WithTimeout(t.Context(), 4*time.Second)
		defer cancel()
		if active {
			d.browserMu.Lock()
			rt, err := d.ensureBrowserRuntimeLocked(b)
			d.browserMu.Unlock()
			if err != nil {
				t.Fatal(err)
			}
			for rt.Status().State != string(route.StateReady) {
				if ctx.Err() != nil {
					t.Fatal("local SOCKS session not ready", rt.Status())
				}
				time.Sleep(5 * time.Millisecond)
			}
		}
		if _, err := d.quickExit(ctx, b.ID, b.RouteID, port); err == nil {
			t.Fatal("unexpected success after SOCKS rejection")
		}
		select {
		case host := <-targets:
			if host != "www.cloudflare.com" {
				t.Fatalf("wrong host %q", host)
			}
		default:
			t.Fatalf("request missed saved proxy, active=%v", active)
		}
	}
}
