//go:build windows

package browserhost

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"runtime"
	"sync/atomic"
	"testing"
	"time"

	"github.com/shanshuiapi/shanshui-zifang/internal/browserprotocol"
	"github.com/shanshuiapi/shanshui-zifang/internal/mullvad"
)

func TestStandaloneRestoreStartsBoundedGroups(t *testing.T) {
	now := time.Now()
	b := &standaloneBrowser{}
	for range 3 {
		if !b.restoreSlotAvailable(now) {
			t.Fatal("restore stalled before reaching the initial group size")
		}
		b.tabs = append(b.tabs, &standaloneTab{loading: true, restoreStarted: now})
	}
	if b.restoreSlotAvailable(now) || !b.restoreSlotAvailable(now.Add(time.Second)) {
		t.Fatal("a full group must yield and a slow site must release its slot")
	}
	b.tabs[0].url = "https://loaded.test/"
	if !b.restoreSlotAvailable(now) {
		t.Fatal("waiting for assets stalled the next document")
	}
	b.tabs[0].url = ""
	b.tabs[0].panel.Kind = "domain"
	if !b.restoreSlotAvailable(now) {
		t.Fatal("waiting for domain permission stalled the next document")
	}
}

func TestStandaloneRestoreRestartsOnlyAnEmptyWindow(t *testing.T) {
	for _, scenario := range []string{"initial", "already restarted", "recorded", "home selected", "POST", "started", "committed", "private", "other profile", "other pages"} {
		b, first := standaloneFixture(t, "restore")
		first.method = "GET"
		home := &standaloneTab{home: true, profile: first.profile}
		b.tabs = []*standaloneTab{home, first}
		switch scenario {
		case "already restarted":
			b.restartedForRestore = true
		case "recorded":
			b.sessionRecorded = true
		case "home selected":
			b.active = home
		case "POST":
			first.method = "POST"
		case "started":
			first.navigation = "sent"
		case "committed":
			first.url = first.entry
		case "private":
			first.keep = false
		case "other profile":
			first.profile = &standaloneProfile{}
		case "other pages":
			b.tabs = append(b.tabs, &standaloneTab{})
		}
		if b.canRestartForRestore() != (scenario == "initial") {
			t.Errorf("unexpected renderer recovery decision for %s", scenario)
		}
	}
}

// Reopen a populated profile in a new Gecko process. Each visit has a unique
// title so a cached tab label cannot stand in for a loaded background page.
func TestStandaloneGeckoRestoreMany(t *testing.T) {
	dir := os.Getenv("SHANSHUI_STANDALONE_TEST_RUNTIME")
	if dir == "" {
		t.Skip("requires the pinned runtime on a disposable Windows desktop")
	}
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	t.Setenv("SHANSHUI_MULLVAD_DIR", dir)
	t.Setenv("SHANSHUI_BROWSERHOST_FAIL_CLOSED", "1")

	const count = 15
	var visits [count]atomic.Int32
	pagePath := func(i int) string { return fmt.Sprintf("/page/%d", i) }
	title := func(i int, visit int32) string { return fmt.Sprintf("页面 %d · 访问 %d", i, visit) }
	mux := http.NewServeMux()
	for i := range count {
		serve := func(w http.ResponseWriter, r *http.Request) {
			// Slow and fast documents finish out of order during restoration.
			time.Sleep(time.Duration(4-i%4) * 150 * time.Millisecond)
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			w.Header().Set("Cache-Control", "no-store")
			fmt.Fprintf(w, "<!doctype html><title>%[1]s</title><h1>%[1]s</h1>", title(i, visits[i].Add(1)))
		}
		mux.HandleFunc(pagePath(i), func(w http.ResponseWriter, r *http.Request) {
			if i%4 == 0 && visits[i].Load() > 0 {
				http.Redirect(w, r, "/moved"+pagePath(i), http.StatusFound)
				return
			}
			serve(w, r)
		})
		mux.HandleFunc("/moved"+pagePath(i), serve)
	}
	fixture := httptest.NewServer(mux)
	defer fixture.Close()
	root := t.TempDir()
	var output bytes.Buffer
	var saved []browserprotocol.RestoreTab
	run := func(restoring bool) {
		t.Helper()
		b := standaloneBrowser{id: "restore-many", ctx: t.Context(), visible: true, profiles: make(map[string]*standaloneProfile), out: &output}
		if err := b.engine.enableMullvad("shanshui-browser.exe", root); err != nil {
			t.Fatal(err)
		}
		defer b.engine.mullvadRejectProxy.Close()
		defer b.releaseProfiles()
		command := func(c controlCommand) {
			t.Helper()
			c.Identity = b.id
			if _, err := b.command(c); err != nil {
				t.Fatalf("%s: %v", c.Cmd, err)
			}
		}
		command(controlCommand{Cmd: "tunnel-open", Status: "local", LocalOrigins: []string{fixture.URL}})
		if restoring {
			command(controlCommand{Cmd: "session-restore", RestoreTabs: saved})
		} else {
			for i := range count {
				if err := b.openTab(fmt.Sprintf("站点 %d", i), fixture.URL+pagePath(i), PageOptions{KeepLogin: true}, false); err != nil {
					t.Fatalf("initial tab %d: %v", i, err)
				}
			}
		}
		wait := func() {
			t.Helper()
			err := pumpUntil(func() bool {
				if err := b.poll(); err != nil {
					t.Fatal(err)
				}
				if len(b.failedRestore) != 0 {
					t.Fatalf("restore failed before navigation: %+v", b.failedRestore)
				}
				ready := len(b.pendingRestore) == 0 && len(b.tabs) == count+1
				for _, tab := range b.tabs[1:] {
					if tab.panel.Kind != "" {
						t.Fatalf("restoring=%t tab=%q panel=%+v", restoring, tab.name, tab.panel)
					}
					if tab.loading || tab.url == "" || tab.title == "" {
						ready = false
					}
				}
				return ready
			}, 45*time.Second)
			if err != nil {
				t.Fatalf("restoring=%t tabs=%d pending=%d: %v", restoring, len(b.tabs), len(b.pendingRestore), err)
			}
		}
		wait()
		if !restoring {
			// Consume the actual final snapshot emitted by closing the window.
			output.Reset()
			command(controlCommand{Cmd: "tunnel-close"})
			decoder := json.NewDecoder(&output)
			for decoder.More() {
				var ev controlEvent
				if err := decoder.Decode(&ev); err != nil {
					t.Fatal(err)
				}
				if ev.Event == "tabs-snapshot" {
					for _, row := range ev.Tabs {
						saved = append(saved, browserprotocol.RestoreTab{TabSnapshot: row})
					}
				}
			}
			if len(saved) != count {
				t.Fatalf("saved %d tabs, want %d", len(saved), count)
			}
			return
		}
		for i, tab := range b.tabs[1:] {
			command(controlCommand{Cmd: "tab-activate", Site: saved[i].Name})
			want := fixture.URL + pagePath(i)
			if i%4 == 0 {
				want = fixture.URL + "/moved" + pagePath(i)
			}
			var doc mullvad.Document
			if err := b.call(tab.profile, "tab.document", map[string]string{"context": tab.context}, &doc); err != nil {
				t.Fatal(err)
			}
			if b.active != tab || tab.url != want || tab.title != title(i, 2) || doc.URL != want || doc.Title != tab.title {
				t.Fatalf("tab %d: active=%t url=%q title=%q document=%+v", i, b.active == tab, tab.url, tab.title, doc)
			}
		}
		command(controlCommand{Cmd: "nav-reload"})
		wait()
		if b.active.title != title(count-1, 3) {
			t.Fatalf("reload left stale title %q", b.active.title)
		}
	}
	run(false)
	run(true)
}
