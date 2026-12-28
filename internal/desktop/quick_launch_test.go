package desktop

import (
	"testing"

	"github.com/shanshuiapi/shanshui-zifang/internal/browserclient"
	"github.com/shanshuiapi/shanshui-zifang/internal/route"
)

func TestQuickLaunchChecksLiveHost(t *testing.T) {
	d := quickDesktop(t)
	port, _ := quickDesktopProxy(t, 0)
	b, err := d.prepareQuickBrowser(t.Context(), "", "live", port)
	if err != nil {
		t.Fatal(err)
	}
	req := OpenBrowserRequest{BrowserID: b.ID, ExpectedRouteID: b.RouteID, ExpectedQuickPort: port}
	slot := d.browserHosts[b.ID]
	slot.host = &browserclient.Host{}
	defer func() { slot.host = nil }()
	if err := d.openBrowserHost(req); err == nil {
		t.Fatal("accepted a live host without a runtime")
	}
	unlock := d.lockBrowser(b.ID)
	defer unlock()
	rt, err := d.launchRuntimeLocked(b, req)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := d.ensureBrowserHostLocked(req); err == nil {
		t.Fatal("accepted a host using a different local gate")
	}
	slot.proxyAddr = rt.ProxyAddr()
	if host, err := d.ensureBrowserHostLocked(req); err != nil || host != slot.host {
		t.Fatal("matching host was not reused", err)
	}
	p := d.store.Proxies()[0]
	p.Port = port%65535 + 1
	if err := d.store.PutProxy(p); err != nil {
		t.Fatal(err)
	}
	if _, err := d.ensureBrowserHostLocked(req); err == nil {
		t.Fatal("missed a saved port edit during startup")
	}
	req.ExpectedQuickPort = p.Port
	if _, err := d.ensureBrowserHostLocked(req); err == nil || d.browserRuntimeByID(b.ID) != rt {
		t.Fatal("stale live host was reused or disturbed")
	}
	if _, err := d.ensureBrowserHostLocked(OpenBrowserRequest{BrowserID: b.ID}); err != nil {
		t.Fatal("ordinary launch was blocked", err)
	}
}

func TestQuickLaunchReleasesMismatchedSession(t *testing.T) {
	d := quickDesktop(t)
	port, _ := quickDesktopProxy(t, 0)
	b, err := d.prepareQuickBrowser(t.Context(), "", "new", port)
	if err != nil {
		t.Fatal(err)
	}
	// A new saved port can reach the store before the manager sees it.
	p := d.store.Proxies()[0]
	p.Port, _ = quickDesktopProxy(t, 0)
	if err := d.store.PutProxy(p); err != nil {
		t.Fatal(err)
	}
	unlock := d.lockBrowser(b.ID)
	defer unlock()
	req := OpenBrowserRequest{BrowserID: b.ID, ExpectedRouteID: b.RouteID, ExpectedQuickPort: port}
	if _, err := d.launchRuntimeLocked(b, req); err == nil {
		t.Fatal("accepted a stale request after preparation")
	}
	req.ExpectedQuickPort = p.Port
	if _, err := d.launchRuntimeLocked(b, req); err == nil {
		t.Fatal("accepted a stale route snapshot")
	}
	if _, ok := d.routeManager.Session("brw:" + b.ID); ok || d.browserRuntimeByID(b.ID) != nil {
		t.Fatal("rejected launch retained a session or runtime")
	}
	d.routeManager.SetSnapshot(d.routeSnapshot())
	if _, err := d.launchRuntimeLocked(b, req); err != nil {
		t.Fatal("fresh binding could not launch", err)
	}
}

func TestQuickLaunchRequiresSingleLocalProxy(t *testing.T) {
	hop := route.HopStatus{Kind: route.HopProxy, Address: "127.0.0.1:7890"}
	for _, status := range []route.Status{
		{RouteID: "other", Hops: []route.HopStatus{hop}},
		{RouteID: "r"},
		{RouteID: "r", Hops: []route.HopStatus{hop, hop}},
		{RouteID: "r", Hops: []route.HopStatus{{Kind: route.HopServer, Address: hop.Address}}},
		{RouteID: "r", Hops: []route.HopStatus{{Kind: route.HopProxy, Address: "127.0.0.2:7890"}}},
	} {
		if matchesQuickRoute(status, "r", 7890) {
			t.Fatalf("accepted unexpected route: %+v", status)
		}
	}
}
