package desktop

import (
	"context"
	"errors"
	"net"
	"strconv"
	"strings"

	"github.com/shanshuiapi/shanshui-zifang/internal/quickproxy"
	"github.com/shanshuiapi/shanshui-zifang/internal/route"
)

func nodePort(status route.Status) int {
	if !strings.HasPrefix(status.RouteID, route.NodeRoutePrefix) || status.State == string(route.StateStopped) || len(status.Hops) != 1 || status.Hops[0].Kind != route.HopProxy {
		return 0
	}
	host, raw, err := net.SplitHostPort(status.Hops[0].Address)
	if err != nil || host != "127.0.0.1" {
		return 0
	}
	port, _ := strconv.Atoi(raw)
	if !route.ValidPort(port) {
		return 0
	}
	return port
}

func (d *desktopApp) bindNode(ctx context.Context, id, name, nodeID, expected string, previousPort int) (route.Browser, error) {
	name = strings.TrimSpace(name)
	if name == "" || id == route.LocalBrowserID || (id == "" && expected != "") {
		return route.Browser{}, errors.New("请确认浏览器名称和节点")
	}
	create := id == ""
	if create {
		id = newRuntimeID("brw_")
	}
	unlock := d.lockBrowser(d.hostKeyForTunnel(id))
	defer unlock()
	browser, exists := d.findBrowser(id)
	if create && !exists {
		browser = route.Browser{ID: id, Name: name, SessionRestoreMode: route.SessionRestoreAsk}
	} else if create || !exists || browser.RouteID != expected || browser.Name != name {
		return route.Browser{}, errors.New("浏览器已更改，请重新选择")
	}
	changed := !create && browser.NodeID() != nodeID
	if changed {
		if err := d.prepareBrowserRebindLocked(id); err != nil {
			return route.Browser{}, err
		}
	}
	if ctx.Err() != nil || d.browserQuitting() {
		return route.Browser{}, errors.New("节点启动已取消")
	}
	saved, err := d.store.BindBrowserNode(browser, create, nodeID, previousPort)
	if err != nil {
		return route.Browser{}, err
	}
	if changed {
		d.retireBrowserBindingLocked(id)
	}
	if d.routeManager != nil {
		d.routeManager.SetSnapshot(d.routeSnapshot())
	}
	return saved, nil
}

// Only an active, matching browser session may check its node. A stopped core
// must never fall back to a system proxy or a recycled port number.
func (d *desktopApp) nodeExit(ctx context.Context, id, routeID string) (quickproxy.ExitInfo, error) {
	rt := d.browserRuntimeByID(id)
	b, exists := d.findBrowser(id)
	if !exists || b.NodeID() == "" || b.RouteID != routeID || rt == nil || rt.Browser().RouteID != routeID || rt.Session() == nil || rt.Status().State != string(route.StateReady) {
		return quickproxy.ExitInfo{}, errors.New("请先启动浏览器，等待节点连接后再检测")
	}
	info, err := quickproxy.LookupExit(ctx, rt.Session())
	if err != nil {
		return quickproxy.ExitInfo{}, err
	}
	if current, ok := d.findBrowser(id); !ok || current.RouteID != routeID || d.browserRuntimeByID(id) != rt || rt.Status().State != string(route.StateReady) {
		return quickproxy.ExitInfo{}, errors.New("节点连接已更改，请重新检测")
	}
	return info, nil
}
