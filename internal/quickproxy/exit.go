package quickproxy

import (
	"context"
	"errors"
	"io"
	"net"
	"net/http"
	"net/netip"
	"strings"
	"time"

	"github.com/shanshuiapi/shanshui-zifang/internal/chain"
	"golang.org/x/text/language"
)

const (
	exitHost    = "www.cloudflare.com"
	exitTimeout = 10 * time.Second
	maxExitBody = 8 << 10
)

var (
	errExitLookup  = errors.New("无法检测出口 IP 和国家或地区，请检查代理连接后重试")
	errExitTimeout = errors.New("出口检测超时，请检查代理连接后重试")
)

// ExitInfo contains only the two public fields needed by the browser UI.
type ExitInfo struct {
	IP      string `json:"ip"`
	Country string `json:"country"`
}

// LookupExit checks the active route without reusing connections across routes.
func LookupExit(ctx context.Context, dialer chain.Dialer) (ExitInfo, error) {
	if dialer == nil || ctx == nil || ctx.Err() != nil {
		return ExitInfo{}, errExitLookup
	}
	ctx, cancel := context.WithTimeout(ctx, exitTimeout)
	defer cancel()
	transport := &http.Transport{
		Proxy: nil,
		DialContext: func(_ context.Context, network, address string) (net.Conn, error) {
			if network != "tcp" || address != exitHost+":443" {
				return nil, errExitLookup
			}
			// net/http detaches dials from request cancellation for pooling.
			// Keep the lookup deadline and pass the hostname to the route intact.
			return dialer.DialContext(ctx, network, address)
		},
		DisableKeepAlives:      true,
		DisableCompression:     true,
		TLSHandshakeTimeout:    exitTimeout,
		MaxResponseHeaderBytes: 16 << 10,
	}
	defer transport.CloseIdleConnections()
	info, err := queryExit(ctx, transport)
	if err != nil && errors.Is(ctx.Err(), context.DeadlineExceeded) {
		return ExitInfo{}, errExitTimeout
	}
	return info, err
}

func queryExit(ctx context.Context, transport http.RoundTripper) (ExitInfo, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://"+exitHost+"/cdn-cgi/trace", nil)
	if err != nil {
		return ExitInfo{}, errExitLookup
	}
	// One round trip only. Even same-origin redirects must never be followed.
	resp, err := transport.RoundTrip(req)
	if err != nil {
		return ExitInfo{}, errExitLookup
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK || resp.ContentLength > maxExitBody {
		return ExitInfo{}, errExitLookup
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, maxExitBody+1))
	if err != nil || len(body) > maxExitBody || ctx.Err() != nil {
		return ExitInfo{}, errExitLookup
	}
	return parseExitTrace(string(body))
}

func parseExitTrace(body string) (ExitInfo, error) {
	var info ExitInfo
	for line := range strings.SplitSeq(body, "\n") {
		key, value, _ := strings.Cut(strings.TrimSuffix(line, "\r"), "=")
		switch key {
		case "ip":
			ip, err := netip.ParseAddr(value)
			if info.IP != "" || err != nil || ip.Zone() != "" || !publicExitIP(ip.Unmap()) {
				return ExitInfo{}, errExitLookup
			}
			info.IP = ip.Unmap().String()
		case "loc":
			region, err := language.ParseRegion(value)
			if info.Country != "" || len(value) != 2 || err != nil || !region.IsCountry() {
				return ExitInfo{}, errExitLookup
			}
			info.Country = region.String()
		}
	}
	if info.IP == "" || info.Country == "" {
		return ExitInfo{}, errExitLookup
	}
	return info, nil
}

// IsGlobalUnicast also accepts shared, documentation and special-use ranges.
var reservedExitPrefixes = [...]netip.Prefix{
	netip.MustParsePrefix("0.0.0.0/8"),
	netip.MustParsePrefix("100.64.0.0/10"),
	netip.MustParsePrefix("192.0.0.0/24"),
	netip.MustParsePrefix("192.0.2.0/24"),
	netip.MustParsePrefix("192.88.99.0/24"),
	netip.MustParsePrefix("198.18.0.0/15"),
	netip.MustParsePrefix("198.51.100.0/24"),
	netip.MustParsePrefix("203.0.113.0/24"),
	netip.MustParsePrefix("240.0.0.0/4"),
	netip.MustParsePrefix("2001::/23"),
	netip.MustParsePrefix("2001:db8::/32"),
	netip.MustParsePrefix("2002::/16"),
	netip.MustParsePrefix("3fff::/20"),
}

var globalExitIPv6 = netip.MustParsePrefix("2000::/3")

func publicExitIP(ip netip.Addr) bool {
	if !ip.IsGlobalUnicast() || ip.IsPrivate() || (ip.Is6() && !globalExitIPv6.Contains(ip)) {
		return false
	}
	for _, prefix := range reservedExitPrefixes {
		if prefix.Contains(ip) {
			return false
		}
	}
	return true
}
