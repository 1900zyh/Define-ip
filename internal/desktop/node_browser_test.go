package desktop

import (
	"strings"
	"testing"

	"github.com/shanshuiapi/shanshui-zifang/internal/browserclient"
	"github.com/shanshuiapi/shanshui-zifang/internal/route"
)

func TestNodeBindingSwitchKeepsOtherBrowsers(t *testing.T) {
	d := quickDesktop(t)
	ctx := t.Context()
	a, b := strings.Repeat("a", 32), strings.Repeat("b", 32)
	first, err := d.bindNode(ctx, "", "Office", a, "", 0)
	if err != nil {
		t.Fatal(err)
	}
	second, err := d.bindNode(ctx, "", "Home", a, "", 0)
	if err != nil {
		t.Fatal(err)
	}
	if first.ID == second.ID || first.NodeID() != a || first.DomainWhitelistOff() || len(d.store.Proxies()) != 0 || len(d.store.Routes()) != 0 {
		t.Fatal("not isolated")
	}
	if issues := route.ValidateReferenceGraphWithRoutes(nil, d.routeSnapshot()); len(issues) > 0 {
		t.Fatal(issues)
	}
	if _, err := d.bindNode(ctx, "", "Office", b, "", 0); err == nil {
		t.Fatal("replaced same-name entry")
	}
	if _, err := d.bindNode(ctx, route.LocalBrowserID, "local", a, "", 0); err == nil {
		t.Fatal("used reserved browser")
	}
	if _, err := d.nodeExit(ctx, first.ID, first.RouteID); err == nil {
		t.Fatal("closed browser leaked to default client")
	}
	req := map[string]any{"browserId": first.ID, "routeId": first.RouteID, "nodeId": a, "enabled": false}
	if _, err := d.quickRequest(ctx, "quick:whitelist", req); err != nil {
		t.Fatal(err)
	}
	slot := d.browserHosts[first.ID]
	slot.browserID = first.ID
	slot.host = &browserclient.Host{}
	defer func() { slot.host = nil }()
	if _, err = d.bindNode(ctx, first.ID, first.Name, b, first.RouteID, 0); err == nil {
		t.Fatal("replaced active binding")
	}
	slot.host = nil
	next, err := d.bindNode(ctx, first.ID, first.Name, b, first.RouteID, 0)
	if err != nil {
		t.Fatal(err)
	}
	if next.ID != first.ID || next.NodeID() != b || !next.DomainWhitelistOff() {
		t.Fatal("lost identity or did not switch")
	}
	if got, _ := d.findBrowser(second.ID); got != second {
		t.Fatal("changed other browser")
	}
	if _, err = d.bindNode(ctx, first.ID, first.Name, a, first.RouteID, 0); err == nil {
		t.Fatal("accepted stale selection")
	}
	if _, err = d.quickRequest(ctx, "quick:whitelist", req); err == nil {
		t.Fatal("stale whitelist accepted")
	}
	if err := d.openBrowserHost(OpenBrowserRequest{BrowserID: first.ID, ExpectedRouteID: first.RouteID}); err == nil {
		t.Fatal("stale launch accepted")
	}
	if views := d.browserViews(); len(views) != 2 || views[0].NodeID != a || views[1].NodeID != b || views[0].LocalOnly {
		t.Fatal("invalid view")
	}
}

func TestNodeReplacesOnlyExplicitLocalBinding(t *testing.T) {
	d := quickDesktop(t)
	port, _ := quickDesktopProxy(t, 0)
	node := strings.Repeat("a", 32)
	first, err := d.prepareQuickBrowser(t.Context(), "", "Work", port)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = d.bindNode(t.Context(), first.ID, first.Name, node, first.RouteID, port+1); err == nil {
		t.Fatal("accepted stale port")
	}
	updated, err := d.bindNode(t.Context(), first.ID, first.Name, node, first.RouteID, port)
	if err != nil || updated.NodeID() != node || len(d.store.Routes()) != 1 {
		t.Fatal("lost shared port route", err)
	}
	other := route.Browser{ID: "other", Name: "custom", RouteID: "complex"}
	if err := d.store.PutBrowser(other); err != nil {
		t.Fatal(err)
	}
	if _, err = d.bindNode(t.Context(), other.ID, other.Name, node, other.RouteID, 0); err == nil {
		t.Fatal("rewrote custom route")
	}
}
