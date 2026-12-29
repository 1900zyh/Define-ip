package desktop

import (
	"path/filepath"
	"slices"
	"testing"

	"github.com/shanshuiapi/shanshui-zifang/internal/browseridentity"
	"github.com/shanshuiapi/shanshui-zifang/internal/browserpolicy"
	"github.com/shanshuiapi/shanshui-zifang/internal/browsersession"
	"github.com/shanshuiapi/shanshui-zifang/internal/profile"
	"github.com/shanshuiapi/shanshui-zifang/internal/route"
)

func startPageFixture(t *testing.T) *desktopApp {
	t.Helper()
	store, err := profile.Open(filepath.Join(t.TempDir(), "profiles.dpapi"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(store.Close)
	for _, browser := range []route.Browser{
		{ID: "bound", Name: "代理浏览器", RouteID: "route"},
		{ID: "unbound", Name: "未绑定浏览器"},
	} {
		if err := store.PutBrowser(browser); err != nil {
			t.Fatal(err)
		}
	}
	return &desktopApp{store: store}
}

func TestBrowserStartPageOnlyOnFreshPlainRouteLaunch(t *testing.T) {
	d := startPageFixture(t)
	for _, test := range []struct {
		id   string
		open bool
		want bool
	}{
		{"bound", false, true}, {"bound", true, false},
		{"unbound", false, false}, {browseridentity.LocalID, false, false},
		{"missing", false, false}, {"", false, false},
	} {
		requests := d.browserOpeningRequests(test.id, test.open, nil)
		if (len(requests) == 1) != test.want {
			t.Fatalf("id=%q open=%t requests=%+v", test.id, test.open, requests)
		}
		if test.want {
			r := requests[0]
			if browserRequestDestination(r) != defaultBrowserStartNavigationURL {
				t.Fatal("automatic search omitted the global Google entry")
			}
			if r.BrowserID != test.id || r.TunnelID != test.id || r.URL != "https://www.google.com/" || r.SiteName != "Google 搜索" {
				t.Fatalf("wrong start page request %+v", r)
			}
		}
	}
	explicit := []OpenBrowserRequest{{BrowserID: "bound", SiteID: "saved", SiteName: "办公", URL: "https://work.test/"}}
	for _, open := range []bool{true, false} {
		if got := d.browserOpeningRequests("bound", open, explicit); !slices.Equal(got, explicit) {
			t.Fatalf("explicit site request replaced %+v", got)
		}
	}
	if browserRequestDestination(explicit[0]) != explicit[0].URL {
		t.Fatal("explicit destination changed")
	}
}

func TestBrowserStartPageAddsOnlySearchDomains(t *testing.T) {
	d := startPageFixture(t)
	if err := d.store.SetBrowserWhitelist("bound", []string{"work.test"}); err != nil {
		t.Fatal(err)
	}
	hosts := d.browserAllowedHosts("bound")
	if !slices.Equal(hosts, []string{"work.test", "google.com", "gstatic.com"}) {
		t.Fatalf("unexpected effective hosts %v", hosts)
	}
	rules := make([]browserpolicy.Rule, 0, len(hosts))
	for _, host := range hosts {
		rules = append(rules, browserpolicy.NewRule(host))
	}
	for _, host := range []string{"www.google.com", "accounts.google.com", "ssl.gstatic.com", "encrypted-tbn0.gstatic.com"} {
		if !browserpolicy.Allows(rules, host) {
			t.Errorf("search host blocked %q", host)
		}
	}
	for _, host := range []string{"google.com.attacker.test", "notgoogle.com", "other.test", "127.0.0.1", "169.254.169.254"} {
		if browserpolicy.Allows(rules, host) {
			t.Errorf("unrelated host allowed %q", host)
		}
	}
	if !slices.Equal(d.store.BrowserWhitelist("bound"), []string{"work.test"}) || d.browserTabOptions("bound").DisableDomainWhitelist {
		t.Fatal("start page modified the saved whitelist or disabled domain checks")
	}
	for _, id := range []string{"unbound", browseridentity.LocalID, "missing", ""} {
		if slices.Contains(d.browserAllowedHosts(id), "google.com") || d.browserTabOptions(id).AllowExternal {
			t.Errorf("local or unknown browser acquired search access %q", id)
		}
	}
}

func TestBrowserStartPagePreservesSavedGoogleLoginPolicy(t *testing.T) {
	d := startPageFixture(t)
	home := d.homeDataForBrowser("bound", nil)
	if len(home.Bookmarks) != 1 || home.Bookmarks[0].URL != defaultBrowserStartNavigationURL {
		t.Fatal("missing built-in search entry", home)
	}
	if len(d.homeDataForBrowser("unbound", nil).Bookmarks) != 0 {
		t.Fatal("local browser received a remote search entry")
	}
	site := profile.Site{ID: "private-google", BrowserID: "bound", Name: "我的搜索", URL: "https://www.google.com", LoginMode: "ephemeral"}
	if err := d.store.PutSite(site); err != nil {
		t.Fatal(err)
	}
	requests := d.browserOpeningRequests("bound", false, nil)
	if len(requests) != 1 || requests[0].SiteID != site.ID || requests[0].SiteName != site.Name || requests[0].URL != site.URL {
		t.Fatal("existing Google preset identity lost", requests)
	}
	if d.siteBrowserOptions(requests[0], true).KeepLogin {
		t.Fatal("temporary Google preset promoted to persistent")
	}
	home = d.homeDataForBrowser("bound", nil)
	if len(home.Bookmarks) != 1 || home.Bookmarks[0].Site == nil || home.Bookmarks[0].Site.ID != site.ID {
		t.Fatal("duplicate or unscoped Google entry", home)
	}
}

func TestBrowserStartPageWaitsForRouteAndRestoreChoice(t *testing.T) {
	d := startPageFixture(t)
	requests := d.browserOpeningRequests("bound", false, nil)
	for _, status := range []string{"connecting", "retrying", "failed", "stopped"} {
		slot := &browserHostSlot{browserID: "bound", startup: &browserStartup{requests: requests}}
		if err := d.advanceBrowserStartupLocked(slot, status); err != nil || slot.startup == nil || len(slot.startup.requests) != 1 {
			t.Fatalf("start page was consumed before route readiness %s: %v", status, err)
		}
	}
	slot := &browserHostSlot{browserID: "bound", startup: &browserStartup{requests: requests, promptTabs: []browsersession.Tab{{URL: "https://work.test/"}}}}
	if err := d.advanceBrowserStartupLocked(slot, "connected"); err != nil || slot.startup == nil || len(slot.startup.promptTabs) != 1 {
		t.Fatal("search startup bypassed the existing session choice", err)
	}
}
