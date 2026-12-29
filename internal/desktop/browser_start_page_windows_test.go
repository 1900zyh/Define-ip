//go:build windows

package desktop

import (
	"context"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"testing"
	"time"

	"github.com/shanshuiapi/shanshui-zifang/internal/browserclient"
	"github.com/shanshuiapi/shanshui-zifang/internal/route"
)

// This opt-in smoke test visits Google through an explicitly supplied loopback
// SOCKS proxy using a fresh profile. Ordinary unit tests never access Google.
func TestPackagedBrowserStartPageGoogle(t *testing.T) {
	exe := os.Getenv("SHANSHUI_PACKAGED_TEST_EXE")
	runtimeDir := os.Getenv("SHANSHUI_STANDALONE_TEST_RUNTIME")
	proxy := os.Getenv("SHANSHUI_START_PAGE_TEST_PROXY")
	if exe == "" || runtimeDir == "" || proxy == "" {
		t.Skip("requires a packaged executable, verified runtime and explicit test proxy")
	}
	hostname, portText, err := net.SplitHostPort(proxy)
	if err != nil || hostname != "127.0.0.1" {
		t.Fatal("test proxy must be on IPv4 loopback")
	}
	port, err := strconv.Atoi(portText)
	if err != nil || !route.ValidPort(port) {
		t.Fatal("invalid test proxy port")
	}
	d := quickDesktop(t)
	ctx, cancel := context.WithTimeout(t.Context(), 90*time.Second)
	defer cancel()
	browser, err := d.prepareQuickBrowser(ctx, "", "Search startup fixture", port)
	if err != nil {
		t.Fatal(err)
	}
	d.browserMu.Lock()
	rt, err := d.ensureBrowserRuntimeLocked(browser)
	d.browserMu.Unlock()
	if err != nil {
		t.Fatal(err)
	}
	rt.SetHosts(d.browserAllowedHosts(browser.ID))
	for rt.Status().State != string(route.StateReady) {
		select {
		case <-ctx.Done():
			t.Fatal("test route did not connect")
		case <-time.After(50 * time.Millisecond):
		}
	}
	proxyURL, _ := url.Parse("http://" + rt.ProxyAddr())
	transport := &http.Transport{Proxy: http.ProxyURL(proxyURL)}
	defer transport.CloseIdleConnections()
	client := &http.Client{Transport: transport, Timeout: 25 * time.Second}
	response, err := client.Get(defaultBrowserStartNavigationURL)
	if err != nil {
		t.Fatal("search is unreachable through the browser route", err)
	}
	response.Body.Close()
	t.Log("search route HTTP status", response.StatusCode)
	root := t.TempDir()
	data, err := os.ReadFile(exe)
	if err != nil {
		t.Fatal(err)
	}
	manager := filepath.Join(root, "shanshui.exe")
	if err := os.WriteFile(manager, data, 0600); err != nil {
		t.Fatal(err)
	}
	controller, err := ensureBrowserExecutable(manager)
	if err != nil {
		t.Fatal(err)
	}
	host, err := browserclient.StartWithOptions(controller, browserclient.Options{
		InstanceID: browser.ID, UserData: filepath.Join(root, "profile"), RuntimeDir: runtimeDir, ProxyAddr: rt.ProxyAddr(), Visible: true,
		OnLog: func(line string) { t.Log(line) },
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(host.Close)
	options := d.browserTabOptions(browser.ID)
	if err := host.OpenTunnelWithOptions(browser.ID, browser.Name, "connecting", options); err != nil {
		t.Fatal(err)
	}
	slot := &browserHostSlot{browserID: browser.ID, host: host, startup: &browserStartup{requests: d.browserOpeningRequests(browser.ID, false, nil)}}
	d.browserMu.Lock()
	err = d.advanceBrowserStartupLocked(slot, "connecting")
	d.browserMu.Unlock()
	if err != nil || slot.startup == nil {
		t.Fatal("start page did not wait for the route", err)
	}
	if err := host.UpdateTunnelStatus(browser.ID, "connected"); err != nil {
		t.Fatal(err)
	}
	d.browserMu.Lock()
	err = d.advanceBrowserStartupLocked(slot, "connected")
	d.browserMu.Unlock()
	if err != nil || slot.startup != nil {
		t.Fatal("automatic start page request failed", err)
	}
	for {
		select {
		case <-ctx.Done():
			stats, _ := host.Stats()
			t.Logf("blocked requests=%d target=%q reason=%q", stats.Blocked, stats.LastTarget, stats.LastReason)
			t.Fatal("Google did not finish loading through the selected route")
		case state, ok := <-host.TunnelStates():
			if !ok {
				t.Fatal("browser controller exited")
			}
			t.Logf("start page state url=%q loading=%t status=%q tabs=%d", state.URL, state.Loading, state.Status, len(state.Tabs))
			u, _ := url.Parse(state.URL)
			if u != nil && u.Scheme == "https" && u.Hostname() == "www.google.com" && !state.Loading {
				t.Log("Google search loaded automatically through the supplied proxy, with the domain whitelist enabled")
				return
			}
		}
	}
}
