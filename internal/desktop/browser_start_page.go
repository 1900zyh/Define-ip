package desktop

import (
	"strings"

	"github.com/shanshuiapi/shanshui-zifang/internal/browseridentity"
	"github.com/shanshuiapi/shanshui-zifang/internal/profile"
)

const defaultBrowserStartURL = "https://www.google.com/"
const defaultBrowserStartNavigationURL = defaultBrowserStartURL + "?gws_rd=cr"
const defaultBrowserStartName = "Google 搜索"

// A start page uses the same route and host checks as an ordinary site. Local
// browsers keep their internal directory and never acquire external access.
func (d *desktopApp) browserStartRequest(browserID string) (OpenBrowserRequest, bool) {
	browser, ok := d.browserByID(browserID)
	if !ok || browser.ID == browseridentity.LocalID || browser.RouteID == "" {
		return OpenBrowserRequest{}, false
	}
	request := OpenBrowserRequest{BrowserID: browserID, TunnelID: browserID, SiteName: defaultBrowserStartName, URL: defaultBrowserStartURL, defaultStartPage: true}
	for _, site := range d.store.Sites() {
		if profile.SiteBrowserID(site) == browserID && strings.TrimSuffix(site.URL, "/") == strings.TrimSuffix(defaultBrowserStartURL, "/") {
			request.SiteID, request.SiteName, request.URL = site.ID, site.Name, site.URL
			break
		}
	}
	return request, true
}

// Keep the original preset URL for identity and login-policy lookup, while
// asking Google to stay on its global search origin for this automatic launch.
func browserRequestDestination(request OpenBrowserRequest) string {
	if request.defaultStartPage {
		return defaultBrowserStartNavigationURL
	}
	return request.URL
}

// Only a fresh, plain window launch gets a search tab. Focusing a live window
// or opening a specific site must preserve the user's current destination.
func (d *desktopApp) browserOpeningRequests(browserID string, alreadyOpen bool, requests []OpenBrowserRequest) []OpenBrowserRequest {
	if alreadyOpen || len(requests) != 0 {
		return requests
	}
	if request, ok := d.browserStartRequest(browserID); ok {
		return []OpenBrowserRequest{request}
	}
	return requests
}

// Google and its static assets are narrow built-in grants for the default
// search page. Unrelated sites still require the browser's existing allowlist.
func (d *desktopApp) browserStartHosts(browserID string) []string {
	if _, ok := d.browserStartRequest(browserID); ok {
		return []string{"google.com", "gstatic.com"}
	}
	return nil
}
