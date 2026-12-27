//go:build windows

package browserhost

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// Exercise real Gecko user activation and navigation, including a provider
// URL that arrives after the merchant has already opened an empty tab.
func TestStandaloneGeckoCheckout(t *testing.T) {
	dir := os.Getenv("SHANSHUI_STANDALONE_TEST_RUNTIME")
	if dir == "" {
		t.Skip("requires the pinned runtime on a disposable Windows desktop")
	}
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	t.Setenv("SHANSHUI_MULLVAD_DIR", dir)
	t.Setenv("SHANSHUI_BROWSERHOST_FAIL_CLOSED", "1")
	scenarios := []struct {
		name, handler string
		popup, post   bool
	}{
		{"redirect", `location.href='/redirect'`, false, false},
		{"direct", `window.open('/pay/direct', '_blank')`, true, false},
		{"callback", `window.open('/pay/callback#invoice', '_blank')`, true, false},
		{"delayed", `const child=window.open('about:blank','checkout'); setTimeout(()=>{ if(child && !child.closed) child.location.href='/pay/delayed'; else document.title='窗口已关闭'; },1300)`, true, false},
		{"slow", `const child=window.open('about:blank','checkout'); setTimeout(()=>{ if(child && !child.closed) child.location.href='/pay/slow'; else document.title='窗口已关闭'; },2200)`, true, false},
		{"post", `document.forms[0].submit()`, true, true},
		{"pending", `const form=document.forms[0]; form.target='_self'; form.submit()`, false, true},
		{"cross", `document.forms[0].submit()`, true, true},
		{"reset", `document.forms[0].submit()`, true, true},
		{"partial", `document.forms[0].submit()`, true, true},
		{"close", `window.open('/pay/close', '_blank')`, true, false},
		{"link", ``, true, false},
		{"empty", `window.open('/pay/empty', '_blank')`, true, false},
		{"automatic", `window.open('/pay/automatic','_blank')`, true, false},
	}
	var hits, invalid atomic.Int32
	pendingForm, replyToForm := context.WithCancel(t.Context())
	receive := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.HasPrefix(r.URL.Path, "/pay/") {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		hits.Add(1)
		if r.URL.Path == "/pay/empty" {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		if r.URL.Path == "/pay/link" {
			if r.Referer() != "" {
				t.Error("noreferrer checkout sent referrer")
			}
			io.WriteString(w, `<!doctype html><title>收银台</title><script>if(window.opener)document.title='错误的来源窗口'</script>`)
			return
		}
		switch r.URL.Path {
		case "/pay/post", "/pay/pending", "/pay/cross", "/pay/reset", "/pay/partial":
			if r.Method != http.MethodPost || r.PostFormValue("order") != "local-fixture" {
				invalid.Add(1)
			}
			if r.URL.Path == "/pay/pending" {
				select {
				case <-pendingForm.Done():
				case <-r.Context().Done():
					return
				}
			}
			// The merchant has already received the order. Losing the reply
			// before or after the headers must not trigger another submission.
			if r.URL.Path == "/pay/partial" {
				w.WriteHeader(http.StatusOK)
				w.(http.Flusher).Flush()
				panic(http.ErrAbortHandler)
			}
			if r.URL.Path == "/pay/reset" {
				panic(http.ErrAbortHandler)
			}
		}
		io.WriteString(w, `<!doctype html><title>收银台</title><h1>已进入收银台</h1>
			<script>
			  if (window.opener) window.opener.postMessage('paid'+location.hash,location.origin);
			  if (location.pathname==='/pay/close') setTimeout(()=>window.close(),1000);
			</script>`)
	})
	provider := httptest.NewServer(receive)
	defer provider.Close()
	fixture := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		switch {
		case r.URL.Path == "/redirect":
			http.Redirect(w, r, "/pay/redirect", http.StatusFound)
		case r.URL.Path == "/merchant/link":
			io.WriteString(w, `<!doctype html><title>订单确认</title><a style="position:fixed;inset:0" href="/pay/link" target="_blank" rel="noopener noreferrer">收银台</a>`)
		case strings.HasPrefix(r.URL.Path, "/pay/"):
			receive.ServeHTTP(w, r)
		default:
			for _, s := range scenarios {
				if r.URL.Path == "/merchant/"+s.name {
					action := "/pay/" + s.name
					if s.name == "cross" {
						action = provider.URL + "/pay/cross"
					}
					fmt.Fprintf(w, `<!doctype html><title>订单确认</title>
                    <button style="position:fixed;inset:0;width:100%%;height:100%%;font-size:22px">前往收银台</button>
                    <form target="_blank" method="post" action="%s"><input type="hidden" name="order" value="local-fixture"></form>
                    <script>
                    const button=document.querySelector('button');
                    window.addEventListener('message', e=>{ if (e.origin===location.origin && e.data==='paid#invoice') document.title='付款回调'; });
                    button.onclick=function(){ document.title='跳转中'; this.textContent='正在重定向到支付页面...'; %s };
                    if (location.pathname === '/merchant/automatic') setTimeout(()=>button.click(),700);
                    </script>`, action, s.handler)
					return
				}
			}
			http.NotFound(w, r)
		}
	}))
	defer fixture.Close()
	defer replyToForm()
	b := standaloneBrowser{id: "checkout-test", ctx: t.Context(), visible: true, profiles: make(map[string]*standaloneProfile), out: io.Discard}
	if err := b.engine.enableMullvad("shanshui-browser.exe", t.TempDir()); err != nil {
		t.Fatal(err)
	}
	defer b.engine.mullvadRejectProxy.Close()
	defer b.releaseProfiles()
	if _, err := b.command(controlCommand{Identity: b.id, Cmd: "tunnel-open", TunnelName: "支付测试", Status: "local", LocalOrigins: []string{fixture.URL, provider.URL}}); err != nil {
		t.Fatal(err)
	}
	hwnd := b.active.profile.session.WindowHandle()
	setWindowPos(hwnd, 50, 50, 1000, 680)
	wait := func(url, title string) bool {
		t.Helper()
		return pumpUntil(func() bool {
			if err := b.poll(); err != nil {
				t.Fatal(err)
			}
			return b.active.url == url && b.active.title == title && !b.active.loading && b.active.panel.Kind == ""
		}, 12*time.Second) == nil
	}
	for _, s := range scenarios {
		target := fixture.URL + "/merchant/" + s.name
		if err := b.openTab("订单", target, PageOptions{KeepLogin: true}, false); err != nil {
			t.Fatal(err)
		}
		if !wait(target, "订单确认") {
			frameScreenshot(t, hwnd, "merchant-"+s.name)
			t.Fatalf("%s: merchant title=%q panel=%q url=%q loading=%t", s.name, b.active.title, b.active.panel.Kind, b.active.url, b.active.loading)
		}
		merchant := b.active
		waitQuiet(300)
		before := hits.Load()
		// The only control fills the viewport, including on letterboxed pages.
		x, y := clientToScreen(hwnd, 500, 340)
		if s.name != "automatic" {
			clickGeckoControl(t, hwnd, point{X: x, Y: y})
		} else {
			if !wait(target, "跳转中") {
				t.Fatal("automatic popup did not run")
			}
			waitQuiet(500)
			frameScreenshot(t, hwnd, "checkout-blocked")
			if hits.Load() != before || b.active != merchant || len(b.tabs) != 2 {
				t.Fatal("automatic popup opened before approval")
			}
			label := "打开弹窗 · " + strings.TrimPrefix(fixture.URL, "http://")
			clickGeckoControl(t, hwnd, geckoControlCenters(t, hwnd, label)[0])
		}
		destination := fixture.URL + "/pay/" + s.name
		if s.name == "pending" {
			if err := pumpUntil(func() bool {
				if err := b.poll(); err != nil {
					t.Fatal(err)
				}
				return hits.Load() > before && merchant.loading && merchant.method == "POST" && merchant.requested == destination
			}, 6*time.Second); err != nil {
				t.Fatal("same-tab form did not reach the server", err)
			}
			if !merchant.view(merchant.profile, true).PostOnly {
				t.Error("duplicate menu enabled while the same-tab POST is in flight")
			}
			if err := b.duplicateTab(merchant); err != nil || len(b.tabs) != 2 || b.active != merchant {
				t.Fatal("duplicate opened a new tab for a pending form", err)
			}
			replyToForm()
		}
		if s.name == "cross" {
			destination = provider.URL + "/pay/cross"
		}
		if s.name == "callback" {
			destination += "#invoice"
		}
		var loaded bool
		if s.name == "empty" || s.name == "reset" || s.name == "partial" {
			kind := "error"
			if s.name == "empty" {
				kind = "no-content"
			}
			loaded = pumpUntil(func() bool {
				if err := b.poll(); err != nil {
					t.Fatal(err)
				}
				panel := b.active.panel
				return panel.Kind == kind && panel.URL == destination && !panel.CanRetry && !b.active.loading
			}, 6*time.Second) == nil
		} else {
			loaded = wait(destination, "收银台")
		}
		if s.name == "callback" && loaded {
			loaded = pumpUntil(func() bool {
				if err := b.poll(); err != nil {
					t.Fatal(err)
				}
				return merchant.title == "付款回调"
			}, 2*time.Second) == nil
		}
		// The controller can finish a navigation before Gecko paints the tab.
		waitQuiet(250)
		frameScreenshot(t, hwnd, "checkout-"+s.name)
		expected := 2
		if s.popup {
			expected++
		}
		wrongForm := s.post && (invalid.Load() != 0 || !b.active.postOnly())
		if !loaded || hits.Load()-before != 1 || len(b.tabs) != expected || (merchant != b.active) != s.popup || b.active.profile != merchant.profile || wrongForm {
			t.Errorf("%s: loaded=%t requests=%d invalidPOST=%d tabs=%d merchant=%q active=%q panel=%q actualURL=%q", s.name, loaded, hits.Load()-before, invalid.Load(), len(b.tabs), merchant.title, b.active.title, b.active.panel.Kind, b.active.url)
		} else {
			t.Logf("%s: one arrival, tabs=%d, method=%s", s.name, expected, b.active.method)
		}
		if s.name == "close" && loaded {
			if err := pumpUntil(func() bool {
				if err := b.poll(); err != nil {
					t.Fatal(err)
				}
				return len(b.tabs) == 2 && b.active == merchant
			}, 5*time.Second); err != nil {
				t.Error("window.close() did not restore the merchant tab")
			}
		}
		for len(b.tabs) > 1 {
			if err := b.closeTab(b.tabs[len(b.tabs)-1], false); err != nil {
				t.Fatal(err)
			}
		}
	}
}
