package profile

import (
	"errors"
	"fmt"
	"slices"
	"strings"

	"github.com/shanshuiapi/shanshui-zifang/internal/route"
)

// EnsureQuickBrowser binds the selected browser to a direct local SOCKS5
// endpoint in one write. The caller supplies the exact browser it inspected
// before checking the endpoint, or a fresh identity with no route.
func (s *Store) EnsureQuickBrowser(browser route.Browser, port int, newID func(string) string) (route.Browser, error) {
	if !route.ValidPort(port) {
		return route.Browser{}, errors.New("代理端口必须在 1 到 65535 之间")
	}
	if err := browser.ValidateShape(); err != nil {
		return route.Browser{}, err
	}
	if strings.TrimSpace(browser.Name) == "" {
		return route.Browser{}, errors.New("请输入浏览器名称")
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	index, err := quickBrowserIndex(s.state.Browsers, browser.ID, browser.Name)
	if err != nil {
		return route.Browser{}, err
	}
	if index < 0 {
		if browser.RouteID != "" || slices.Contains(s.state.DeletedBrowserSessions, browser.ID) {
			return route.Browser{}, errors.New("浏览器已不存在，请刷新后重试")
		}
		_, hasWhitelist := s.state.TunnelWhitelists[browser.ID]
		_, hasWindow := s.state.TunnelWindows[browser.ID]
		if hasWhitelist || hasWindow || slices.ContainsFunc(s.state.Sites, func(site Site) bool { return SiteBrowserID(site) == browser.ID }) {
			return route.Browser{}, errors.New("浏览器标识已关联其他资料，请重试")
		}
	} else if s.state.Browsers[index] != browser {
		return route.Browser{}, errors.New("浏览器配置已更改，请刷新后重试")
	}
	if browser.RouteID != "" {
		_, routes := quickPorts(&s.state)
		if routes[browser.RouteID] != port {
			return route.Browser{}, errors.New("浏览器已绑定其他链路或端口，请使用其他浏览器名称")
		}
		return browser, nil
	}

	next := cloneState(s.state)
	browser.RouteID, err = ensureQuickRoute(&next, port, newID)
	if err != nil {
		return route.Browser{}, err
	}
	if index < 0 {
		next.Browsers = append(next.Browsers, browser)
	} else {
		next.Browsers[index].RouteID = browser.RouteID
	}
	if err := s.commitLocked(next); err != nil {
		return route.Browser{}, err
	}
	return browser, nil
}

// BindBrowserNode persists only an opaque profile-scoped node ID. The listener
// and its random password are private to the runtime, including on restart.
func (s *Store) BindBrowserNode(b route.Browser, create bool, nodeID string, previousPort int) (route.Browser, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	index, err := quickBrowserIndex(s.state.Browsers, b.ID, b.Name)
	if err != nil {
		return route.Browser{}, err
	}
	if strings.TrimSpace(b.Name) == "" || create != (index < 0) || (!create && s.state.Browsers[index] != b) || (create && (b.RouteID != "" || slices.Contains(s.state.DeletedBrowserSessions, b.ID))) {
		return route.Browser{}, errors.New("浏览器已更改，请刷新后重试")
	}
	if b.RouteID != "" && b.NodeID() == "" {
		if _, port := s.quickBindingLocked(b.ID); port == 0 || port != previousPort {
			return route.Browser{}, errors.New("原链路已更改或不属于快捷浏览器")
		}
	}
	if b.NodeID() != "" && b.NodeID() == nodeID {
		return b, nil
	}
	b.RouteID = route.NodeRoutePrefix + nodeID
	if err := b.ValidateShape(); err != nil {
		return route.Browser{}, err
	}
	next := cloneState(s.state)
	if create {
		next.Browsers = append(next.Browsers, b)
	} else {
		next.Browsers[index] = b
	}
	if err := s.commitLocked(next); err != nil {
		return route.Browser{}, err
	}
	return b, nil
}

// QuickBrowserPort reports the actual endpoint of this identity's saved
// binding. Display names never determine the endpoint.
func (s *Store) QuickBrowserPort(browserID string) (int, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	_, port := s.quickBindingLocked(browserID)
	return port, port != 0
}

// Check the endpoint and update only the switch under the same store lock.
// A route or proxy may have been edited without changing its identifier.
func (s *Store) SetQuickBrowserWhitelist(browserID, routeID string, port int, enabled bool) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	index, currentPort := s.quickBindingLocked(browserID)
	isNode := index >= 0 && s.state.Browsers[index].NodeID() != "" && port == 0
	if (!isNode && (currentPort == 0 || currentPort != port)) || s.state.Browsers[index].RouteID != routeID {
		return errors.New("本机代理配置已变更，请刷新后再设置白名单")
	}
	if s.state.Browsers[index].DisableDomainWhitelist == !enabled {
		return nil
	}
	next := cloneState(s.state)
	next.Browsers[index].DisableDomainWhitelist = !enabled
	return s.commitLocked(next)
}

func (s *Store) quickBindingLocked(browserID string) (index, port int) {
	index, err := quickBrowserIndex(s.state.Browsers, browserID, "")
	if err != nil || index < 0 {
		return -1, 0
	}
	browser := s.state.Browsers[index]
	if browser.RouteID == "" || browser.ValidateShape() != nil {
		return -1, 0
	}
	_, routes := quickPorts(&s.state)
	return index, routes[browser.RouteID]
}

func sameQuickName(a, b string) bool {
	return strings.EqualFold(strings.TrimSpace(a), strings.TrimSpace(b))
}

func quickBrowserIndex(browsers []route.Browser, id, name string) (int, error) {
	if id == route.LocalBrowserID {
		return -1, errors.New("内置本机浏览器不能绑定外部链路")
	}
	index := -1
	for i, b := range browsers {
		if b.ID == id {
			if index >= 0 {
				return -1, errors.New("浏览器标识重复，无法确定目标")
			}
			index = i
		} else if name != "" && sameQuickName(b.Name, name) {
			return -1, errors.New("存在同名浏览器，请先修改名称或刷新后重试")
		}
	}
	return index, nil
}

// Zero marks an unusable or ambiguous ID. Check only the references needed
// for this binding so unrelated legacy routes can remain untouched.
func quickPorts(st *State) (proxies, routes map[string]int) {
	proxies = make(map[string]int, len(st.Proxies))
	for _, p := range st.Proxies {
		_, duplicate := proxies[p.ID]
		proxies[p.ID] = 0
		if !duplicate && p.Type == route.ProxyTypeSOCKS5 && p.Host == "127.0.0.1" &&
			p.Username == "" && p.Password == "" && p.UpstreamRouteID == "" && p.ValidateShape() == nil {
			proxies[p.ID] = p.Port
		}
	}
	routes = make(map[string]int, len(st.Routes))
	for _, r := range st.Routes {
		_, duplicate := routes[r.ID]
		routes[r.ID] = 0
		if !duplicate && r.ValidateShape() == nil && len(r.Hops) == 1 && r.Hops[0].Kind == route.HopProxy {
			routes[r.ID] = proxies[r.Hops[0].ID]
		}
	}
	return proxies, routes
}

func ensureQuickRoute(st *State, port int, newID func(string) string) (string, error) {
	proxies, routes := quickPorts(st)
	routeName := fmt.Sprintf("线路-%d", port)
	nameTaken := false
	for _, r := range st.Routes {
		if routes[r.ID] == port {
			return r.ID, nil
		}
		nameTaken = nameTaken || sameQuickName(r.Name, routeName)
	}
	if nameTaken {
		return "", fmt.Errorf("同名链路“%s”配置不同，请先修改链路名称", routeName)
	}
	proxyName := fmt.Sprintf("FlClash-%d", port)
	proxyID := ""
	nameTaken = false
	for _, p := range st.Proxies {
		if proxies[p.ID] == port {
			proxyID = p.ID
			break
		}
		nameTaken = nameTaken || sameQuickName(p.Name, proxyName)
	}
	if proxyID == "" && nameTaken {
		return "", fmt.Errorf("同名代理“%s”配置不同，请先修改代理名称", proxyName)
	}
	if newID == nil {
		return "", errors.New("无法生成链路标识")
	}
	if proxyID == "" {
		proxyID = newID("pxy_")
		p := route.Proxy{ID: proxyID, Name: proxyName, Type: route.ProxyTypeSOCKS5, Host: "127.0.0.1", Port: port}
		if err := p.ValidateShape(); err != nil {
			return "", err
		}
		// A fresh ID must never activate a dangling reference in another route.
		if _, exists := proxies[p.ID]; exists || slices.ContainsFunc(st.Routes, func(r route.Route) bool {
			return slices.Contains(r.Hops, route.RouteHop{Kind: route.HopProxy, ID: p.ID})
		}) {
			return "", errors.New("代理标识已存在，请重试")
		}
		st.Proxies = append(st.Proxies, p)
	}
	r := route.Route{ID: newID("rte_"), Name: routeName, Hops: []route.RouteHop{{Kind: route.HopProxy, ID: proxyID}}}
	if err := r.ValidateShape(); err != nil {
		return "", err
	}
	if _, exists := routes[r.ID]; exists ||
		slices.ContainsFunc(st.Browsers, func(b route.Browser) bool { return b.RouteID == r.ID }) ||
		slices.ContainsFunc(st.Proxies, func(p route.Proxy) bool { return p.UpstreamRouteID == r.ID }) ||
		slices.ContainsFunc(st.Servers, func(s route.Server) bool { return s.UpstreamRouteID == r.ID }) {
		return "", errors.New("链路标识已存在，请重试")
	}
	st.Routes = append(st.Routes, r)
	return r.ID, nil
}
