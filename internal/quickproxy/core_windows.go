//go:build windows

package quickproxy

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
	"unsafe"

	"github.com/shanshuiapi/shanshui-zifang/internal/chain"
	"github.com/shanshuiapi/shanshui-zifang/internal/route"
	"golang.org/x/sys/windows"
)

const coreSHA256 = "b52a72e207ada0074425e75e7bdf8c0cfdf30d5db507a6d9bc52acd7efa1a74b"

var errCore = errors.New("独立节点内核启动失败，请检查节点配置或重新选择节点")
var errListenerTimeout = errors.New("节点端口未就绪，请重新启动")
var errMissingCore = errors.New("缺少已验证的节点内核，请解压完整便携包后重试")

// Keep a read-only handle, denying writers and replacements until the child starts.
func openCore(path string) (*os.File, error) {
	p, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return nil, errMissingCore
	}
	h, err := windows.CreateFile(p, windows.GENERIC_READ, windows.FILE_SHARE_READ, nil, windows.OPEN_EXISTING, windows.FILE_FLAG_OPEN_REPARSE_POINT, 0)
	if err != nil {
		return nil, errMissingCore
	}
	f := os.NewFile(uintptr(h), path)
	digest := sha256.New()
	if n, err := io.Copy(digest, io.LimitReader(f, 67561985)); err != nil || n != 67561984 || hex.EncodeToString(digest.Sum(nil)) != coreSHA256 {
		f.Close()
		return nil, errMissingCore
	}
	return f, nil
}

func coreJob() (windows.Handle, error) {
	job, err := windows.CreateJobObject(nil, nil)
	if err != nil {
		return 0, errCore
	}
	var limits windows.JOBOBJECT_EXTENDED_LIMIT_INFORMATION
	limits.BasicLimitInformation.LimitFlags = windows.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
	if _, err = windows.SetInformationJobObject(job, windows.JobObjectExtendedLimitInformation, uintptr(unsafe.Pointer(&limits)), uint32(unsafe.Sizeof(limits))); err != nil {
		windows.CloseHandle(job)
		return 0, errCore
	}
	return job, nil
}

// One process per active browser. The core receives exactly one outbound via
// stdin, has no controller, no global group to mutate and no direct fallback.
type NodeCore struct {
	proxy     *chain.SOCKS5
	done      chan struct{}
	closeOnce sync.Once
	job       windows.Handle
	session   *route.Session
	cancel    context.CancelFunc
}

// FlClash TUN uses more specific routes to capture outgoing node connections.
// Bind only the helper to the unambiguous Windows default adapter in that case.
// Never change system routes or let a website fall back to a direct connection.
func nodeAdapter(routes []windows.MibIpForwardRow2, adapters []net.Interface) string {
	up := make(map[uint32]string)
	for _, iface := range adapters {
		if iface.Flags&(net.FlagUp|net.FlagLoopback) == net.FlagUp {
			up[uint32(iface.Index)] = iface.Name
		}
	}
	var name string
	var tun bool
	for _, row := range routes {
		adapter := up[row.InterfaceIndex]
		if adapter == "" || row.Loopback != 0 {
			continue
		}
		if strings.EqualFold(adapter, "FlClash") {
			if row.DestinationPrefix.PrefixLength < 4 {
				tun = true
			}
		} else if row.DestinationPrefix.PrefixLength == 0 {
			if name != "" && name != adapter {
				return ""
			}
			name = adapter
		}
	}
	if !tun {
		return ""
	}
	return name
}

func defaultNodeAdapter() string {
	var table *windows.MibIpForwardTable2
	if windows.GetIpForwardTable2(windows.AF_INET, &table) != nil {
		return ""
	}
	defer windows.FreeMibTable(unsafe.Pointer(table))
	adapters, _ := net.Interfaces()
	return nodeAdapter(table.Rows(), adapters)
}

func nodeConfig(node outbound, port int, password string) ([]byte, error) {
	cfg := map[string]any{
		"mode": "rule", "log-level": "silent", "allow-lan": false, "ipv6": false,
		"socks-port": port, "authentication": []string{"browser:" + password},
		"proxies": []any{node.config}, "rules": []string{"MATCH,selected"},
		"profile": map[string]bool{"store-selected": false, "store-fake-ip": false},
	}
	if adapter := defaultNodeAdapter(); adapter != "" {
		cfg["interface-name"] = adapter
	}
	return json.Marshal(cfg)
}

func OpenNode(id string) (*NodeCore, error) {
	node, err := resolveNode(id)
	if err != nil {
		return nil, err
	}
	exe, err := os.Executable()
	if err != nil {
		return nil, errMissingCore
	}
	return startNode(filepath.Join(filepath.Dir(exe), "components", "mihomo.exe"), node)
}

func startNode(path string, node outbound) (*NodeCore, error) {
	pin, err := openCore(path)
	if err != nil {
		return nil, err
	}
	defer pin.Close()
	// The port cannot stay reserved while Mihomo binds it. On timeout retire
	// that process and try one fresh port, with the same selected outbound.
	core, err := launchNode(path, node)
	if errors.Is(err, errListenerTimeout) {
		return launchNode(path, node)
	}
	return core, err
}

func launchNode(path string, node outbound) (*NodeCore, error) {
	dir, err := os.MkdirTemp("", "shanshui-node-")
	if err != nil {
		return nil, errCore
	}
	started := false
	defer func() {
		if !started {
			os.RemoveAll(dir)
		}
	}()
	// Allocate on loopback only. Confirm the actual listener's PID before
	// sending even the disposable SOCKS credentials to this port.
	ln, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		return nil, errCore
	}
	defer ln.Close()
	port := ln.Addr().(*net.TCPAddr).Port
	pass := rand.Text()
	config, err := nodeConfig(node, port, pass)
	if err != nil {
		return nil, errCore
	}
	defer clear(config)
	cmd := exec.Command(path, "-d", dir, "-f", "-")
	cmd.Dir = dir
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
	cmd.Env = []string{"SystemRoot=" + os.Getenv("SystemRoot"), "TEMP=" + dir, "TMP=" + dir, "USERPROFILE=" + dir, "APPDATA=" + dir, "LOCALAPPDATA=" + dir}
	// Hold stdin open until the Windows job owns the child.
	input, err := cmd.StdinPipe()
	if err != nil {
		return nil, errCore
	}
	defer input.Close()
	job, err := coreJob()
	if err != nil {
		return nil, err
	}
	if err = cmd.Start(); err != nil {
		windows.CloseHandle(job)
		return nil, errCore
	}
	started = true
	c := &NodeCore{job: job, done: make(chan struct{})}
	go func() { _ = cmd.Wait(); close(c.done); os.RemoveAll(dir) }()
	pid := uint32(cmd.Process.Pid)
	handle, err := windows.OpenProcess(windows.PROCESS_SET_QUOTA|windows.PROCESS_TERMINATE, false, pid)
	if err == nil {
		err = windows.AssignProcessToJobObject(job, handle)
		windows.CloseHandle(handle)
	}
	if err != nil {
		cmd.Process.Kill()
		c.Close()
		return nil, errCore
	}
	ln.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 7*time.Second)
	defer cancel()
	stop := context.AfterFunc(ctx, func() { cmd.Process.Kill() })
	_, err = input.Write(config)
	input.Close()
	stop()
	if err != nil {
		c.Close()
		return nil, errCore
	}
	addr := "127.0.0.1:" + strconv.Itoa(port)
	c.proxy = &chain.SOCKS5{ProxyAddr: addr, Username: "browser", Password: pass, RequireAuth: true, HandshakeTimeout: 10 * time.Second,
		Base: chain.DialerFunc(func(ctx context.Context, network, address string) (net.Conn, error) {
			if address != addr || network != "tcp" {
				return nil, errCore
			}
			select {
			case <-c.done:
				return nil, errCore
			default:
			}
			conn, err := (&net.Dialer{}).DialContext(ctx, "tcp4", addr)
			if err != nil {
				return nil, errCore
			}
			// Confirm the connected listener still belongs to this process even
			// if a different application reuses the port while Wait is pending.
			ports, err := listenerPorts(ctx, map[uint32]bool{pid: true})
			if err != nil || !slices.Contains(ports, port) {
				conn.Close()
				return nil, errCore
			}
			// No traffic may follow a replacement process after a core crash.
			select {
			case <-c.done:
				conn.Close()
				return nil, errCore
			default:
			}
			return conn, nil
		})}
	for {
		ports, err := listenerPorts(ctx, map[uint32]bool{pid: true})
		if err == nil && slices.Contains(ports, port) && c.proxy.Probe(ctx) == nil {
			return c, nil
		}
		select {
		case <-ctx.Done():
			c.Close()
			return nil, errListenerTimeout
		case <-c.done:
			c.Close()
			return nil, errCore
		case <-time.After(55 * time.Millisecond):
		}
	}
}

func (c *NodeCore) Acquire(key, routeID string, onStatus func(route.Status)) (*route.Session, error) {
	if c.session != nil {
		return nil, errCore
	}
	s, err := route.NewPrivateProxySession(key, routeID, c.proxy, onStatus)
	if err != nil {
		return nil, errCore
	}
	ctx, cancel := context.WithCancel(context.Background())
	c.session = s
	c.cancel = cancel
	s.Start(ctx)
	go func() { <-c.done; cancel() }()
	return s, nil
}
func (c *NodeCore) Release(_ string) { c.Close() }
func (c *NodeCore) Close() {
	c.closeOnce.Do(func() {
		if c.cancel != nil {
			c.cancel()
		}
		windows.CloseHandle(c.job)
		if c.session != nil {
			c.session.Stop()
		}
	})
}
