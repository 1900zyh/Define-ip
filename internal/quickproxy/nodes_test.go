package quickproxy

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func nodeFixture(t *testing.T, text string) string {
	t.Helper()
	root := t.TempDir()
	if err := os.Mkdir(filepath.Join(root, "profiles"), 0700); err != nil {
		t.Fatal(err)
	}
	cfg, _ := json.Marshal(map[string]string{"flutter.config": `{"currentProfileId":123}`})
	for path, data := range map[string]string{"shared_preferences.json": string(cfg), "profiles/123.yaml": text, "config.yaml": "proxies: []"} {
		if err := os.WriteFile(filepath.Join(root, path), []byte(data), 0600); err != nil {
			t.Fatal(err)
		}
	}
	return root
}
func TestNodeCatalogUsesOnlyActiveSafeProxies(t *testing.T) {
	raw := `proxies:
  - {name: '剩余流量 5 GB', type: vless, server: test.invalid, port: 443}
  - {name: '🇯🇵 东京 A', type: vless, uuid: dummy-value, server: test.invalid, port: 443, tls: true, ws-opts: {headers: {Host: test.invalid}, path: /demo}, extra: unused}
  - {name: '新加坡', type: hysteria2, password: placeholder, server: test.invalid, port: 8443}
  - {name: 'UK-3', type: socks5, server: test.invalid, port: 8080}
  - {name: 'India', type: direct, server: test.invalid, port: 8081}
  - {name: 'bad', type: trojan, server: test.invalid, port: 8081, dialer-proxy: bypass}
  - {name: 'dup', type: socks5, server: test.invalid, port: 80}
  - {name: 'dup', type: socks5, server: test.invalid, port: 81}
rules: ['MATCH,DIRECT']`
	entries, err := loadNodes(nodeFixture(t, raw))
	if err != nil || len(entries) != 3 {
		t.Fatal(len(entries), err)
	}
	for i, want := range []string{"JP", "SG", "GB"} {
		row := entries[i]
		if row.Country != want || len(row.ID) != 32 || row.config["extra"] != nil || row.config["name"] != "selected" {
			t.Fatalf("bad node %d", i)
		}
		data, _ := json.Marshal(row.Node)
		for _, private := range []string{"placeholder", "test.invalid", "dummy-value", "server", "password"} {
			if strings.Contains(string(data), private) {
				t.Fatal("leaked private field")
			}
		}
	}
	next, err := loadNodes(nodeFixture(t, strings.ReplaceAll(raw, "test.invalid", "new.invalid")))
	if err != nil || next[0].ID == entries[0].ID {
		t.Fatal("endpoint edit retained id")
	}
	for name, want := range map[string]string{"台湾-1": "TW", "🇺🇸 西部": "US", "香港": "HK", "印度尼西亚": "ID", "🇩🇪-DE": "DE", "Tokyo 2": "JP", "x-123": ""} {
		if countryFor(name) != want {
			t.Fatal(name)
		}
	}
}
func TestNodeProfileFailClosed(t *testing.T) {
	root := nodeFixture(t, "proxies: [private-invalid")
	if _, err := loadNodes(root); err != errProfile {
		t.Fatal("unsafe parse error")
	}
	if err := os.WriteFile(filepath.Join(root, "shared_preferences.json"), []byte("{}"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := loadNodes(root); err != errProfile {
		t.Fatal("used stale fallback")
	}
}

func TestNodeSourcesDoNotAlias(t *testing.T) {
	const raw = "proxies: [{name: JP-1, type: socks5, server: test.invalid, port: 8080}]"
	root := nodeFixture(t, raw)
	for _, name := range []string{"99.yaml", "not-a-profile.yaml", "00.yaml"} {
		if err := os.WriteFile(filepath.Join(root, "profiles", name), []byte(raw), 0600); err != nil {
			t.Fatal(err)
		}
	}
	items, err := loadNodes(root)
	if err != nil || len(items) != 2 || !items[0].Current || items[1].Current || items[0].Source == items[1].Source || items[0].ID == items[1].ID {
		t.Fatal("ambiguous profile", err)
	}
	if err := os.Remove(filepath.Join(root, "profiles", "123.yaml")); err != nil {
		t.Fatal(err)
	}
	if _, err := loadNodes(root); err != errProfile {
		t.Fatal("silently selected alternate profile")
	}
}
