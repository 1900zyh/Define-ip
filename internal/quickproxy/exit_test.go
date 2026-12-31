package quickproxy

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"
	"testing/iotest"
	"time"

	"github.com/shanshuiapi/shanshui-zifang/internal/chain"
)

type exitRoundTripFunc func(*http.Request) (*http.Response, error)

func (f exitRoundTripFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestLookupExitOnlyUsesSuppliedRoute(t *testing.T) {
	t.Setenv("HTTPS_PROXY", "http://127.0.0.1:1")
	var calls atomic.Int32
	dialer := chain.DialerFunc(func(ctx context.Context, network, address string) (net.Conn, error) {
		calls.Add(1)
		if network != "tcp" || address != "www.cloudflare.com:443" {
			t.Errorf("unexpected destination %s %s", network, address)
		}
		if deadline, ok := ctx.Deadline(); !ok || time.Until(deadline) > 10*time.Second {
			t.Error("dial has no bounded deadline")
		}
		return nil, errors.New("private route details")
	})
	got, err := LookupExit(t.Context(), dialer)
	if got != (ExitInfo{}) || err != errExitLookup || calls.Load() != 1 {
		t.Fatalf("result = %+v, err = %v, calls = %d", got, err, calls.Load())
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if _, err := LookupExit(ctx, dialer); err == nil || calls.Load() != 1 {
		t.Fatal("canceled lookup called the dialer")
	}
	if _, err := LookupExit(t.Context(), nil); err == nil {
		t.Fatal("missing route did not fail closed")
	}
}

func TestLookupExitCancelsInFlightDial(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	done := make(chan struct{})
	dialer := chain.DialerFunc(func(dialCtx context.Context, _, _ string) (net.Conn, error) {
		cancel()
		<-dialCtx.Done()
		close(done)
		return nil, dialCtx.Err()
	})
	if _, err := LookupExit(ctx, dialer); err != errExitLookup {
		t.Fatalf("unexpected cancellation error %v", err)
	}
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("dial continued after cancellation")
	}
}

func TestLookupExitReportsTimeoutWithoutRouteDetails(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 100*time.Millisecond)
	defer cancel()
	info, err := LookupExit(ctx, chain.DialerFunc(func(ctx context.Context, _, _ string) (net.Conn, error) {
		<-ctx.Done()
		return nil, errors.New("private route details")
	}))
	if info != (ExitInfo{}) || err != errExitTimeout {
		t.Fatalf("expected public timeout, got %+v and %v", info, err)
	}
}

func TestLookupExitTLSUsesFixedHostAndClosesOnCancel(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	client, peer := net.Pipe()
	defer client.Close()
	defer peer.Close()
	if err := peer.SetDeadline(time.Now().Add(2 * time.Second)); err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() {
		_, err := LookupExit(ctx, chain.DialerFunc(func(context.Context, string, string) (net.Conn, error) {
			return client, nil
		}))
		done <- err
	}()
	var host string
	server := tls.Server(peer, &tls.Config{
		GetConfigForClient: func(hello *tls.ClientHelloInfo) (*tls.Config, error) {
			host = hello.ServerName
			cancel()
			if _, err := peer.Read(make([]byte, 1)); err != io.EOF {
				t.Errorf("expected route to close after cancellation, got %v", err)
			}
			return nil, errors.New("test handshake stopped")
		},
	})
	_ = server.Handshake()
	if host != "www.cloudflare.com" {
		t.Fatalf("unexpected TLS server name %q", host)
	}
	if err := <-done; err != errExitLookup {
		t.Fatalf("unexpected error %v", err)
	}
}

func TestQueryExitOnlyReturnsPublicFields(t *testing.T) {
	transport := exitRoundTripFunc(func(req *http.Request) (*http.Response, error) {
		if req.Method != http.MethodGet || req.URL.String() != "https://www.cloudflare.com/cdn-cgi/trace" || req.Body != nil {
			t.Fatal("unexpected exit lookup request")
		}
		return &http.Response{
			StatusCode: http.StatusOK,
			Body:       io.NopCloser(strings.NewReader("h=example.invalid\r\nip=8.8.8.8\r\nuag=private\r\nloc=US\r\n")),
		}, nil
	})
	got, err := queryExit(t.Context(), transport)
	if err != nil {
		t.Fatal(err)
	}
	encoded, err := json.Marshal(got)
	if err != nil || string(encoded) != "{\"ip\":\"8.8.8.8\",\"country\":\"US\"}" {
		t.Fatalf("unexpected result %q (%v)", encoded, err)
	}
	got, err = parseExitTrace("loc=de\nip=2606:4700:4700:0:0:0:0:1111")
	if err != nil || got != (ExitInfo{IP: "2606:4700:4700::1111", Country: "DE"}) {
		t.Fatalf("IPv6 result = %+v, err = %v", got, err)
	}
}

func TestQueryExitRejectsRedirectAndInvalidBody(t *testing.T) {
	const valid = "ip=1.1.1.1\nloc=AU\n"
	for _, tc := range []struct {
		name   string
		status int
		body   io.Reader
	}{
		{"redirect", http.StatusFound, strings.NewReader(valid)},
		{"error status", http.StatusBadGateway, strings.NewReader(valid)},
		{"oversize", http.StatusOK, strings.NewReader(valid + strings.Repeat("x", maxExitBody))},
		{"read error", http.StatusOK, io.MultiReader(strings.NewReader(valid), iotest.ErrReader(errors.New("private response")))},
	} {
		t.Run(tc.name, func(t *testing.T) {
			calls := 0
			got, err := queryExit(t.Context(), exitRoundTripFunc(func(*http.Request) (*http.Response, error) {
				calls++
				return &http.Response{
					StatusCode:    tc.status,
					Header:        http.Header{"Location": {"https://example.invalid/private"}},
					ContentLength: -1,
					Body:          io.NopCloser(tc.body),
				}, nil
			}))
			if calls != 1 || got != (ExitInfo{}) || err != errExitLookup {
				t.Fatalf("result = %+v, err = %v, calls = %d", got, err, calls)
			}
		})
	}
}

func TestParseExitTraceRejectsInvalidFields(t *testing.T) {
	for _, ip := range []string{
		"", "example.invalid", "1.2.3.4:8080", "0.0.0.1", "10.1.1.1", "100.64.0.1", "127.0.0.1",
		"169.254.0.1", "172.16.0.1", "192.168.0.1", "192.0.2.1", "198.18.0.1", "198.51.100.1",
		"203.0.113.1", "224.0.0.1", "240.0.0.1", "::", "::1", "::ffff:192.168.0.1", "fc00::1",
		"fe80::1", "2001:db8::1", "3fff::1", "ff02::1", "2606:4700:4700::1111%private",
	} {
		if got, err := parseExitTrace("ip=" + ip + "\nloc=FR\n"); err != errExitLookup || got != (ExitInfo{}) {
			t.Errorf("accepted non-public address %q", ip)
		}
	}
	for _, body := range []string{
		"loc=FR", "ip=1.1.1.1", "ip=1.1.1.1\nloc=XX", "ip=1.1.1.1\nloc=ZZ", "ip=1.1.1.1\nloc=EU",
		"ip=1.1.1.1\nloc=T1", "ip=1.1.1.1\nloc=USA", "ip=1.1.1.1\nloc=DE=private",
		"ip=1.1.1.1\nloc=FR\nloc=GB", "ip=1.1.1.1\nloc=GB\nip=8.8.8.8",
	} {
		if got, err := parseExitTrace(body); err != errExitLookup || got != (ExitInfo{}) {
			t.Errorf("accepted invalid trace %q", body)
		}
	}
}
