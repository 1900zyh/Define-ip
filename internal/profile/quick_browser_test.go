package profile

import (
	"bytes"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/shanshuiapi/shanshui-zifang/internal/route"
)

func quickTestStore(t *testing.T) *Store {
	t.Helper()
	s, err := Open(filepath.Join(t.TempDir(), "profiles.dpapi"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)
	return s
}

func quickTestID(prefix string) string { return prefix + "new" }

func TestQuickBrowserCreateReopenAndReuse(t *testing.T) {
	s := quickTestStore(t)
	b := route.Browser{ID: "b", Name: "工作", TimeZone: "Asia/Shanghai", SessionRestoreMode: route.SessionRestoreAlways}
	got, err := s.EnsureQuickBrowser(b, 7890, quickTestID)
	b.RouteID = "rte_new"
	if err != nil || got != b {
		t.Fatalf("created browser = %+v, %v", got, err)
	}
	reopened, err := Open(s.Path())
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	proxy := route.Proxy{ID: "pxy_new", Name: "FlClash-7890", Type: route.ProxyTypeSOCKS5, Host: "127.0.0.1", Port: 7890}
	r := route.Route{ID: "rte_new", Name: "线路-7890", Hops: []route.RouteHop{{Kind: route.HopProxy, ID: proxy.ID}}}
	if !slices.Equal(reopened.Browsers(), []route.Browser{b}) || !slices.Equal(reopened.Proxies(), []route.Proxy{proxy}) ||
		!reflect.DeepEqual(reopened.Routes(), []route.Route{r}) {
		t.Fatal("expected one saved browser, route and direct proxy")
	}
	if port, ok := reopened.QuickBrowserPort(b.ID); !ok || port != 7890 {
		t.Fatalf("saved port = %d, %v", port, ok)
	}
	// Any attempted write here will fail because the parent is a regular file.
	reopened.path = filepath.Join(s.Path(), "blocked")
	if again, err := reopened.EnsureQuickBrowser(b, 7890, nil); err != nil || again != b {
		t.Fatalf("repeat launch = %+v, %v", again, err)
	}
}

func TestQuickBrowserReusesEntireRouteAndPreservesProfile(t *testing.T) {
	s := quickTestStore(t)
	b := route.Browser{ID: "legacy", Name: "旧浏览器", LegacyTunnelID: "legacy", TimeZone: "Asia/Tokyo",
		DisableDomainWhitelist: true, RestoreTemporaryTabs: true, SessionRestoreMode: route.SessionRestoreAlways}
	s.state.Browsers = []route.Browser{{ID: "other", Name: "其他", RouteID: "missing"}, b}
	s.state.Sites = []Site{{ID: "one", BrowserID: b.ID, AllowHosts: []string{"site.test"}}, {ID: "two", TunnelID: b.ID}}
	s.state.TunnelWhitelists = map[string][]string{b.ID: {"one.test", "two.test"}}
	s.state.TunnelWindows = map[string]WindowPlacement{b.ID: {Width: 960, Height: 720}}
	s.state.DeletedBrowserSessions = []string{"removed"}
	s.state.Settings = Settings{KeepAliveSet: true, KeepAliveSeconds: 42}
	s.state.Proxies = []route.Proxy{
		{ID: "first", Name: "空闲", Type: route.ProxyTypeSOCKS5, Host: "127.0.0.1", Port: 7890},
		{ID: "used", Name: "已有代理", Type: route.ProxyTypeSOCKS5, Host: "127.0.0.1", Port: 7890, LegacySavedID: "saved"},
	}
	s.state.Routes = []route.Route{{ID: "custom", Name: "已有线路", Hops: []route.RouteHop{{Kind: route.HopProxy, ID: "used"}}}}
	want := cloneState(s.state)
	want.Browsers[1].RouteID = "custom"
	got, err := s.EnsureQuickBrowser(b, 7890, nil)
	if err != nil || got != want.Browsers[1] || !reflect.DeepEqual(s.state, want) {
		t.Fatalf("binding changed existing data: %+v, %v", got, err)
	}
	if _, ok := s.QuickBrowserPort("other"); ok {
		t.Fatal("incorrectly reported another browser's port")
	}
	reopened, err := Open(s.Path())
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	if !reflect.DeepEqual(cloneState(reopened.state), want) {
		t.Fatal("existing profile changed on disk")
	}
	if _, err := reopened.EnsureQuickBrowser(b, 7890, quickTestID); err == nil {
		t.Fatal("accepted a stale, unbound browser after binding")
	}
	if again, err := reopened.EnsureQuickBrowser(got, 7890, nil); err != nil || again != got {
		t.Fatalf("failed to reuse saved custom route: %+v, %v", again, err)
	}
}

func TestQuickBrowserReusesProxyOnly(t *testing.T) {
	s := quickTestStore(t)
	p := route.Proxy{ID: "existing", Name: "自定义", Type: route.ProxyTypeSOCKS5, Host: "127.0.0.1", Port: 1080}
	s.state.Proxies = []route.Proxy{p}
	b, err := s.EnsureQuickBrowser(route.Browser{ID: "browser", Name: "A"}, p.Port, func(prefix string) string {
		if prefix != "rte_" {
			t.Fatalf("unexpected allocation %q", prefix)
		}
		return "route"
	})
	want := route.Route{ID: "route", Name: "线路-1080", Hops: []route.RouteHop{{Kind: route.HopProxy, ID: p.ID}}}
	if err != nil || b.RouteID != want.ID || !slices.Equal(s.Proxies(), []route.Proxy{p}) || !reflect.DeepEqual(s.Routes(), []route.Route{want}) {
		t.Fatalf("failed to reuse proxy: %+v, %v", b, err)
	}
}

func TestQuickBrowserRejectsConflictsWithoutChanges(t *testing.T) {
	b := route.Browser{ID: "b", Name: "Work"}
	for _, tc := range []struct {
		name    string
		edit    func(*State)
		message string
	}{
		{"stale settings", func(st *State) { st.Browsers[0].TimeZone = "Asia/Tokyo" }, "已更改"},
		{"stale route", func(st *State) { st.Browsers[0].RouteID = "changed" }, "已更改"},
		{"renamed", func(st *State) { st.Browsers[0].Name = "other" }, "已更改"},
		{"deleted", func(st *State) {
			st.Browsers = nil
			st.DeletedBrowserSessions = []string{b.ID}
		}, "不存在"},
		{"orphaned site", func(st *State) {
			st.Browsers = nil
			st.Sites = []Site{{ID: "site", TunnelID: b.ID}}
		}, "浏览器标识"},
		{"orphaned whitelist", func(st *State) {
			st.Browsers = nil
			st.TunnelWhitelists = map[string][]string{b.ID: {"site.test"}}
		}, "浏览器标识"},
		{"duplicate ID", func(st *State) { st.Browsers = append(st.Browsers, b) }, "标识重复"},
		{"duplicate name", func(st *State) { st.Browsers = append(st.Browsers, route.Browser{ID: "other", Name: " work "}) }, "同名"},
		{"proxy name", func(st *State) {
			st.Proxies = []route.Proxy{{ID: "p", Name: " flclash-7890 ", Type: route.ProxyTypeSOCKS5, Host: "127.0.0.1", Port: 7890, Password: "secret"}}
		}, "同名代理"},
		{"route name", func(st *State) {
			st.Routes = []route.Route{{ID: "r", Name: "线路-7890", Hops: []route.RouteHop{{Kind: route.HopProxy, ID: "missing"}}}}
		}, "同名链路"},
		{"proxy ID", func(st *State) { st.Proxies = []route.Proxy{{ID: "pxy_new"}} }, "代理标识"},
		{"route ID", func(st *State) { st.Routes = []route.Route{{ID: "rte_new"}} }, "链路标识"},
		{"referenced proxy ID", func(st *State) {
			st.Routes = []route.Route{{ID: "r", Hops: []route.RouteHop{{Kind: route.HopProxy, ID: "pxy_new"}}}}
		}, "代理标识"},
		{"referenced route ID", func(st *State) {
			st.Browsers = append(st.Browsers, route.Browser{ID: "old", Name: "Other", RouteID: "rte_new"})
		}, "链路标识"},
		{"referenced upstream", func(st *State) {
			st.Servers = []route.Server{{ID: "s", UpstreamRouteID: "rte_new"}}
		}, "链路标识"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s := quickTestStore(t)
			s.state.Browsers = []route.Browser{b}
			tc.edit(&s.state)
			before := cloneState(s.state)
			if _, err := s.EnsureQuickBrowser(b, 7890, quickTestID); err == nil || !strings.Contains(err.Error(), tc.message) {
				t.Fatalf("expected %q error, got %v", tc.message, err)
			}
			if !reflect.DeepEqual(cloneState(s.state), before) {
				t.Fatal("changed existing configuration")
			}
			if _, err := os.Stat(s.Path()); !os.IsNotExist(err) {
				t.Fatal("conflicting update wrote to disk")
			}
		})
	}
}

func TestQuickBrowserRefusesInvalidOrChangedBinding(t *testing.T) {
	s := quickTestStore(t)
	b, err := s.EnsureQuickBrowser(route.Browser{ID: "b", Name: "Work"}, 7890, quickTestID)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.EnsureQuickBrowser(b, 7891, quickTestID); err == nil {
		t.Fatal("switched existing browser to another port")
	}
	for name, edit := range map[string]func(*State){
		"local":           func(st *State) { st.Browsers[0].ID = route.LocalBrowserID },
		"missing route":   func(st *State) { st.Routes = nil },
		"duplicate route": func(st *State) { st.Routes = append(st.Routes, st.Routes[0]) },
		"multiple hops":   func(st *State) { st.Routes[0].Hops = append(st.Routes[0].Hops, st.Routes[0].Hops[0]) },
		"server":          func(st *State) { st.Routes[0].Hops[0].Kind = route.HopServer },
		"missing proxy":   func(st *State) { st.Proxies = nil },
		"duplicate proxy": func(st *State) { st.Proxies = append(st.Proxies, st.Proxies[0]) },
		"host":            func(st *State) { st.Proxies[0].Host = "localhost" },
		"port":            func(st *State) { st.Proxies[0].Port = 65536 },
		"type":            func(st *State) { st.Proxies[0].Type = "http" },
		"username":        func(st *State) { st.Proxies[0].Username = "user" },
		"password":        func(st *State) { st.Proxies[0].Password = "pass" },
		"entry":           func(st *State) { st.Proxies[0].UpstreamRouteID = "upstream" },
	} {
		t.Run(name, func(t *testing.T) {
			other := quickTestStore(t)
			other.state = cloneState(s.state)
			edit(&other.state)
			current := other.Browsers()[0]
			if port, ok := other.QuickBrowserPort(current.ID); ok || port != 0 {
				t.Fatal("reported an invalid binding")
			}
			if _, err := other.EnsureQuickBrowser(current, 7890, quickTestID); err == nil {
				t.Fatal("replaced or accepted invalid binding")
			}
		})
	}
}

func TestQuickBrowserRejectsInvalidInput(t *testing.T) {
	s := quickTestStore(t)
	for _, b := range []route.Browser{
		{Name: "A"}, {ID: "b", Name: " "}, {ID: "b", Name: "A", TimeZone: "invalid"}, {ID: "b", Name: "A", RouteID: "r"},
	} {
		if _, err := s.EnsureQuickBrowser(b, 7890, quickTestID); err == nil {
			t.Fatalf("accepted invalid browser %+v", b)
		}
	}
	b := route.Browser{ID: "b", Name: "A"}
	for _, port := range []int{-1, 0, 65536} {
		if _, err := s.EnsureQuickBrowser(b, port, quickTestID); err == nil {
			t.Fatalf("accepted port %d", port)
		}
	}
	if _, err := s.EnsureQuickBrowser(b, 7890, func(string) string { return "" }); err == nil {
		t.Fatal("accepted empty proxy ID")
	}
}

func TestQuickBrowserWriteFailureIsAtomic(t *testing.T) {
	s := quickTestStore(t)
	b := route.Browser{ID: "b", Name: "Work"}
	if err := s.PutBrowser(b); err != nil {
		t.Fatal(err)
	}
	path := s.Path()
	before, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	s.path = filepath.Join(path, "blocked")
	if _, err := s.EnsureQuickBrowser(b, 7890, quickTestID); err == nil {
		t.Fatal("expected a failed write")
	}
	after, err := os.ReadFile(path)
	if err != nil || !bytes.Equal(before, after) || len(s.Proxies()) != 0 || len(s.Routes()) != 0 || !slices.Equal(s.Browsers(), []route.Browser{b}) {
		t.Fatal("failed write published a partial configuration", err)
	}
}

func TestQuickBrowserConcurrentCreation(t *testing.T) {
	for _, sameName := range []bool{false, true} {
		s := quickTestStore(t)
		const count = 8
		start := make(chan struct{})
		results := make(chan error, count)
		for i := range count {
			go func() {
				id := fmt.Sprintf("b%d", i)
				name := id
				if sameName {
					name = "Work"
				}
				<-start
				_, err := s.EnsureQuickBrowser(route.Browser{ID: id, Name: name}, 7890, quickTestID)
				results <- err
			}()
		}
		close(start)
		success := 0
		for range count {
			if err := <-results; err == nil {
				success++
			} else if !sameName || !strings.Contains(err.Error(), "同名") {
				t.Error(err)
			}
		}
		want := count
		if sameName {
			want = 1
		}
		if success != want || len(s.Browsers()) != want || len(s.Routes()) != 1 || len(s.Proxies()) != 1 {
			t.Fatalf("sameName=%v: %d successful requests, %d browsers, %d routes, %d proxies", sameName, success, len(s.Browsers()), len(s.Routes()), len(s.Proxies()))
		}
	}
}
