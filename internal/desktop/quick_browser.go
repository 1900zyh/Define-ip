package desktop

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/shanshuiapi/shanshui-zifang/internal/chain"
	"github.com/shanshuiapi/shanshui-zifang/internal/quickproxy"
	"github.com/shanshuiapi/shanshui-zifang/internal/route"
	"github.com/wailsapp/wails/v3/pkg/application"
)

// Only the management window requests these operations. No target URL, proxy
// host or credentials are accepted from the page.
func (d *desktopApp) onQuickBrowser(event *application.CustomEvent) {
	m, ok := eventMap(event.Data)
	if !ok || d.mainWindow == nil || event.Sender != d.mainWindow.Name() {
		return
	}
	requestID := stringValue(m["requestId"])
	ctx, cancel := context.WithTimeout(context.Background(), 12*time.Second)
	defer cancel()
	result, err := d.quickRequest(ctx, event.Name, m)
	// Keep proxy details and exit addresses out of logs and other windows.
	reply := event.Name + "-result"
	if err != nil {
		reply = event.Name + "-error"
		result = map[string]any{"message": err.Error()}
	}
	result["requestId"] = requestID
	d.mainWindow.DispatchWailsEvent(&application.CustomEvent{Name: reply, Data: result})
}

func quickPort(value any) int {
	port := intValue(value)
	if raw, ok := value.(float64); ok && raw != float64(port) {
		return 0
	}
	if !route.ValidPort(port) {
		return 0
	}
	return port
}

func (d *desktopApp) quickRequest(ctx context.Context, action string, m map[string]any) (map[string]any, error) {
	if d.store == nil {
		return nil, errors.New("请先解锁加密配置")
	}
	id, _ := m["browserId"].(string)
	port := quickPort(m["port"])
	routeID, _ := m["routeId"].(string)
	nodeID, _ := m["nodeId"].(string)
	if action == "quick:whitelist" || action == "quick:exit" {
		if strings.HasPrefix(routeID, route.NodeRoutePrefix) || nodeID != "" {
			if nodeID == "" || routeID != route.NodeRoutePrefix+nodeID || id == "" || port != 0 {
				return nil, errors.New("节点绑定已变更，请刷新后重试")
			}
		}
	}
	switch action {
	case "quick:nodes":
		nodes, err := quickproxy.Nodes()
		return map[string]any{"nodes": nodes}, err
	case "quick:ports":
		ports, err := quickproxy.Discover(ctx)
		return map[string]any{"ports": ports}, err
	case "quick:prepare":
		name, _ := m["name"].(string)
		var browser route.Browser
		var err error
		if _, specified := m["nodeId"]; specified {
			if nodeID == "" || port != 0 {
				return nil, errors.New("请先选择节点")
			}
			if err = quickproxy.ValidateNode(nodeID); err != nil {
				return nil, err
			}
			browser, err = d.bindNode(ctx, id, name, nodeID, routeID, quickPort(m["previousPort"]))
		} else {
			browser, err = d.prepareQuickBrowser(ctx, id, name, port)
		}
		if err != nil {
			return nil, err
		}
		d.emitRuntimeLists()
		return map[string]any{"id": browser.ID, "routeId": browser.RouteID}, nil
	case "quick:whitelist":
		enabled, ok := m["enabled"].(bool)
		if !ok {
			return nil, errors.New("域名白名单设置无效")
		}
		if err := d.setQuickWhitelist(id, routeID, port, enabled); err != nil {
			return nil, err
		}
		d.refreshTunnelProxyAllow(id)
		d.updateTunnelTabPolicy(id)
		if d.app != nil {
			d.app.Event.Emit("browser:list", d.browserViews())
		}
		return map[string]any{"id": id}, nil
	case "quick:exit":
		if nodeID != "" {
			info, err := d.nodeExit(ctx, id, routeID)
			return map[string]any{"ip": info.IP, "country": info.Country}, err
		}
		info, err := d.quickExit(ctx, id, routeID, port)
		return map[string]any{"ip": info.IP, "country": info.Country}, err
	}
	return nil, errors.New("未知的快捷浏览器操作")
}

func (d *desktopApp) prepareQuickBrowser(ctx context.Context, id, name string, port int) (route.Browser, error) {
	name = strings.TrimSpace(name)
	if name == "" || !route.ValidPort(port) {
		return route.Browser{}, errors.New("请填写浏览器名称和有效的本机端口")
	}
	if err := quickproxy.Check(ctx, port); err != nil {
		return route.Browser{}, err
	}
	// A row action is tied to its ID. Never recreate a deleted row or silently
	// switch to a different browser with a similar name.
	if id == "" {
		for _, b := range d.store.Browsers() {
			if strings.EqualFold(strings.TrimSpace(b.Name), name) {
				id = b.ID
				break
			}
		}
	}
	if id == route.LocalBrowserID {
		return route.Browser{}, errors.New("内置本机浏览器不能绑定外部链路，请换一个名称")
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
	} else if create || !exists || !strings.EqualFold(strings.TrimSpace(browser.Name), name) {
		return route.Browser{}, errors.New("浏览器已更改或删除，请刷新列表后重试")
	}
	rebind := exists && browser.RouteID == ""
	if rebind {
		if err := d.prepareBrowserRebindLocked(id); err != nil {
			return route.Browser{}, err
		}
	}
	if err := ctx.Err(); err != nil {
		return route.Browser{}, err
	}
	saved, err := d.store.EnsureQuickBrowser(browser, port, newRuntimeID)
	if err != nil {
		return route.Browser{}, err
	}
	if rebind {
		d.retireBrowserBindingLocked(id)
	}
	// Publish the complete binding before a waiting launch can acquire it.
	// No forwarding or auto-connect settings changed.
	if d.routeManager != nil {
		d.routeManager.SetSnapshot(d.routeSnapshot())
	}
	return saved, nil
}

func (d *desktopApp) setQuickWhitelist(id, routeID string, port int, enabled bool) error {
	unlock := d.lockBrowser(d.hostKeyForTunnel(id))
	defer unlock()
	return d.store.SetQuickBrowserWhitelist(id, routeID, port, enabled)
}

func (d *desktopApp) quickExit(ctx context.Context, id, routeID string, expectedPort int) (quickproxy.ExitInfo, error) {
	port, ok := d.store.QuickBrowserPort(id)
	b, exists := d.findBrowser(id)
	if !ok || !exists || b.RouteID != routeID || port != expectedPort {
		return quickproxy.ExitInfo{}, errors.New("本机代理配置已变更，请刷新后再检测")
	}
	// A closed instance has no session. Its saved single-hop SOCKS5 route can
	// be checked without opening a browser or changing any domain rules.
	address := fmt.Sprintf("127.0.0.1:%d", port)
	var dialer chain.Dialer = &chain.SOCKS5{ProxyAddr: address}
	if rt := d.browserRuntimeByID(id); rt != nil {
		status := rt.Status()
		if rt.Session() == nil || status.State != string(route.StateReady) || !matchesQuickRoute(status, routeID, port) {
			return quickproxy.ExitInfo{}, errors.New("浏览器链路尚未就绪，请连接后再检测")
		}
		dialer = rt.Session()
	}
	info, err := quickproxy.LookupExit(ctx, dialer)
	if err != nil {
		return quickproxy.ExitInfo{}, err
	}
	current, exists := d.findBrowser(id)
	if now, valid := d.store.QuickBrowserPort(id); !exists || !valid || now != port || current.RouteID != routeID {
		return quickproxy.ExitInfo{}, errors.New("检测期间链路已更改，请重新检测")
	}
	return info, nil
}
