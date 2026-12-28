package quickproxy

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"unicode"

	"go.yaml.in/yaml/v3"
	"golang.org/x/text/language"
)

// Node is the complete public view. Server addresses and credentials never
// leave the backend. IDs contain no secret and are scoped to one profile.
type Node struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Country string `json:"country"`
	Source  string `json:"source"`
	Current bool   `json:"current"`
}

type outbound struct {
	Node
	config map[string]any
}

var (
	errProfile  = errors.New("无法读取 FlClash 当前配置，请先在 FlClash 选中订阅并更新，再刷新节点")
	errNoNodes  = errors.New("当前配置没有可用的内置节点，可切换到本机端口模式")
	errNodeGone = errors.New("节点已更改或不在本地配置中，请刷新后重新选择")
	notice      = regexp.MustCompile(`(?i)剩余|剩餘|流量|到期|过期|重置|官网|官網|订阅|套餐|用量|更新地址|https?://|@|traffic|expire|quota|reset|balance|remaining`)
	flag        = regexp.MustCompile(`[🇦-🇿]{2}`)
	codeLabel   = regexp.MustCompile(`(?:^|[^A-Za-z])([A-Za-z]{2})(?:[^A-Za-z]|$)`)
)

func readSmall(path string, limit int64) ([]byte, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, errProfile
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil || !st.Mode().IsRegular() || st.Size() > limit {
		return nil, errProfile
	}
	b, err := io.ReadAll(io.LimitReader(f, limit+1))
	if err != nil || int64(len(b)) > limit {
		return nil, errProfile
	}
	return b, nil
}

func activeProfile(root string) (string, error) {
	data, err := readSmall(filepath.Join(root, "shared_preferences.json"), 4<<20)
	if err != nil {
		return "", err
	}
	var prefs struct {
		Config string `json:"flutter.config"`
	}
	var config struct {
		ID json.Number `json:"currentProfileId"`
	}
	if json.Unmarshal(data, &prefs) != nil || json.Unmarshal([]byte(prefs.Config), &config) != nil {
		return "", errProfile
	}
	id, err := config.ID.Int64()
	if err != nil || id <= 0 {
		return "", errProfile
	}
	return strconv.FormatInt(id, 10), nil
}

func loadNodes(root string) ([]outbound, error) {
	profile, err := activeProfile(root)
	if err != nil {
		return nil, err
	}
	// Always require the active profile. Never silently substitute another one.
	rows, err := profileNodes(root, profile, true)
	if err != nil {
		return nil, err
	}
	files, err := os.ReadDir(filepath.Join(root, "profiles"))
	if err != nil {
		return nil, errProfile
	}
	remaining := int64(24 << 20)
	for _, file := range files {
		id, ok := strings.CutSuffix(file.Name(), ".yaml")
		if !ok || id == profile || !file.Type().IsRegular() {
			continue
		}
		n, err := strconv.ParseInt(id, 10, 64)
		if err != nil || n <= 0 || strconv.FormatInt(n, 10) != id {
			continue
		}
		info, err := file.Info()
		if err != nil || info.Size() > remaining {
			continue
		}
		remaining -= info.Size()
		if others, err := profileNodes(root, id, false); err == nil && len(rows)+len(others) <= 10000 {
			rows = append(rows, others...)
		}
	}
	if current, err := activeProfile(root); err != nil || current != profile {
		return nil, errProfile
	}
	return rows, nil
}

func profileNodes(root, profile string, current bool) ([]outbound, error) {
	path := filepath.Join(root, "profiles", profile+".yaml")
	if st, err := os.Lstat(path); err != nil || !st.Mode().IsRegular() {
		return nil, errProfile
	}
	raw, err := readSmall(path, 8<<20)
	if err != nil {
		return nil, err
	}
	var doc struct {
		Proxies []map[string]any `yaml:"proxies"`
	}
	if yaml.Unmarshal(raw, &doc) != nil || len(doc.Proxies) > 10000 {
		return nil, errProfile
	}
	digest := sha256.Sum256([]byte(profile))
	source := hex.EncodeToString(digest[:8])
	counts := map[string]int{}
	for _, p := range doc.Proxies {
		name, _ := p["name"].(string)
		counts[strings.TrimSpace(name)]++
	}
	var out []outbound
	for _, p := range doc.Proxies {
		name, _ := p["name"].(string)
		name = strings.TrimSpace(name)
		if name == "" || len(name) > 256 || notice.MatchString(name) || counts[name] != 1 || strings.IndexFunc(name, unicode.IsControl) >= 0 {
			continue
		}
		fields, ok := safeProxy(p)
		if !ok {
			continue
		}
		key, _ := json.Marshal([]any{profile, name, fields["type"], fields["server"], fields["port"]})
		digest := sha256.Sum256(key)
		out = append(out, outbound{Node: Node{ID: hex.EncodeToString(digest[:16]), Name: name, Country: countryFor(name), Source: source, Current: current}, config: fields})
	}
	if len(out) == 0 {
		return nil, errNoNodes
	}
	return out, nil
}

func catalog() ([]outbound, error) {
	root, err := os.UserConfigDir()
	if err != nil {
		return nil, errProfile
	}
	return loadNodes(filepath.Join(root, "com.follow", "clash"))
}

func Nodes() ([]Node, error) {
	entries, err := catalog()
	if err != nil {
		return nil, err
	}
	result := make([]Node, len(entries))
	for i, e := range entries {
		result[i] = e.Node
	}
	return result, nil
}

func resolveNode(id string) (outbound, error) {
	rows, err := catalog()
	if err != nil {
		return outbound{}, err
	}
	for _, row := range rows {
		if row.ID == id {
			return row, nil
		}
	}
	return outbound{}, errNodeGone
}

func ValidateNode(id string) error {
	_, err := resolveNode(id)
	return err
}

// Project only explicitly supported outbound fields. Never import subscription
// DNS, providers, dialer chains, plugins, local files or inbound settings.
func safeProxy(p map[string]any) (map[string]any, bool) {
	kind, _ := p["type"].(string)
	server, _ := p["server"].(string)
	if strings.TrimSpace(server) == "" || strings.ContainsAny(server, " /@\\") || strings.IndexFunc(server, unicode.IsControl) >= 0 || p["dialer-proxy"] != nil || p["plugin"] != nil || p["private-key"] != nil || p["certificate"] != nil {
		return nil, false
	}
	switch kind {
	case "vless", "vmess", "hysteria2", "ss", "trojan", "anytls", "socks5", "http":
	default:
		return nil, false
	}
	var port int
	switch v := p["port"].(type) {
	case int:
		port = v
	case string:
		port, _ = strconv.Atoi(v)
	}
	if port < 1 || port > 65535 {
		return nil, false
	}
	q := map[string]any{"name": "selected", "type": kind, "server": server, "port": port}
	for _, k := range strings.Fields("username password uuid alterId cipher client-fingerprint fingerprint network flow tls udp servername skip-cert-verify sni ports mport hop-interval up down obfs obfs-password packet-encoding encryption xudp tfo") {
		switch v := p[k].(type) {
		case string, bool, int, float64:
			q[k] = v
		}
	}
	if alpn, ok := p["alpn"].([]any); ok {
		for _, a := range alpn {
			if _, ok := a.(string); !ok {
				return nil, false
			}
		}
		q["alpn"] = alpn
	}
	for section, allowed := range map[string]string{"reality-opts": "public-key short-id", "ws-opts": "path max-early-data early-data-header-name v2ray-http-upgrade v2ray-http-upgrade-fast-open", "grpc-opts": "grpc-service-name"} {
		if raw, ok := p[section].(map[string]any); ok {
			opts := map[string]any{}
			for _, k := range strings.Fields(allowed) {
				switch v := raw[k].(type) {
				case string, int, bool:
					opts[k] = v
				}
			}
			if section == "ws-opts" {
				if headers, ok := raw["headers"].(map[string]any); ok {
					for k, v := range headers {
						if strings.EqualFold(k, "Host") {
							if host, ok := v.(string); ok {
								opts["headers"] = map[string]string{"Host": host}
							}
						}
					}
				}
			}
			q[section] = opts
		}
	}
	return q, true
}

func countryFor(name string) string {
	if chars := []rune(flag.FindString(name)); len(chars) == 2 {
		code := string([]rune{chars[0] - '🇦' + 'A', chars[1] - '🇦' + 'A'})
		if region, err := language.ParseRegion(code); err == nil && region.IsCountry() {
			return region.String()
		}
	}
	lower := strings.ToLower(name)
	for _, row := range []string{
		"JP 日本 东京 東京 大阪 japan tokyo osaka", "US 美国 美國 洛杉矶 洛杉磯 纽约 紐約 西雅图 硅谷 圣何塞 united_states new_york usa angeles seattle california", "HK 香港 hong_kong", "TW 台湾 臺灣 台灣 台北 taiwan taipei", "MO 澳门 澳門 macau", "SG 新加坡 狮城 singapore", "KR 韩国 韓國 首尔 首爾 korea seoul", "GB 英国 英國 伦敦 倫敦 britain london", "DE 德国 德國 法兰克福 germany frankfurt", "FR 法国 法國 巴黎 france paris", "MX 墨西哥 mexico", "IN 印度孟买 印度孟買 india mumbai", "ID 印度尼西亚 印尼 雅加达 indonesia jakarta", "IN 印度", "AU 澳大利亚 澳洲 悉尼 sydney australia", "CA 加拿大 温哥华 多伦多 canada toronto", "NL 荷兰 荷蘭 amsterdam netherlands", "TH 泰国 曼谷 thailand", "VN 越南 vietnam", "PH 菲律宾 philippines", "MY 马来西亚 malaysia", "RU 俄罗斯 莫斯科 russia", "TR 土耳其 turkey", "BR 巴西 brazil", "CN 中国大陆 中國大陸 上海 北京 china",
	} {
		terms := strings.Fields(row)
		for _, term := range terms[1:] {
			if strings.Contains(lower, strings.ReplaceAll(term, "_", " ")) {
				return terms[0]
			}
		}
	}
	if m := codeLabel.FindStringSubmatch(name); m != nil {
		code := strings.ToUpper(m[1])
		if code == "UK" {
			return "GB"
		}
		if region, err := language.ParseRegion(code); err == nil && region.IsCountry() {
			return region.String()
		}
	}
	return ""
}
