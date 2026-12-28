package quickproxy

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"slices"
	"strconv"
	"sync"
	"time"
)

// Discover returns sorted, distinct local FlClash ports that accept SOCKS5
// without authentication. FlClash may also own HTTP and control listeners.
func Discover(ctx context.Context) ([]int, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	ports, err := flClashPorts(ctx)
	if err != nil {
		return nil, err
	}
	return checkedPorts(ctx, ports)
}

func checkedPorts(ctx context.Context, ports []int) ([]int, error) {
	slices.Sort(ports)
	ports = slices.Compact(ports)
	// Bound concurrent greetings even if a core has many listeners. Each
	// worker owns disjoint indices, so filtering preserves the port order.
	workers := min(4, len(ports))
	var group sync.WaitGroup
	for i := range workers {
		group.Go(func() {
			for j := i; j < len(ports) && ctx.Err() == nil; j += workers {
				if Check(ctx, ports[j]) != nil {
					ports[j] = 0
				}
			}
		})
	}
	group.Wait()
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	return slices.DeleteFunc(ports, func(p int) bool { return p == 0 }), nil
}

// Check verifies a single user-selected IPv4 loopback port. Unlike a full
// proxy negotiation, never answer a request for credentials or send CONNECT.
func Check(ctx context.Context, port int) error {
	if port < 1 || port > 65535 {
		return errors.New("本机代理端口必须在 1 到 65535 之间")
	}
	ctx, cancel := context.WithTimeout(ctx, time.Second)
	defer cancel()
	addr := "127.0.0.1:" + strconv.Itoa(port)
	conn, err := (&net.Dialer{}).DialContext(ctx, "tcp4", addr)
	if err != nil {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		return fmt.Errorf("无法连接本机代理 %s：%w", addr, err)
	}
	defer conn.Close()
	stop := context.AfterFunc(ctx, func() { _ = conn.Close() })
	defer stop()
	var reply [2]byte
	if _, err = conn.Write([]byte{5, 1, 0}); err == nil {
		_, err = io.ReadFull(conn, reply[:])
	}
	if ctx.Err() != nil {
		return ctx.Err()
	}
	if err != nil {
		return fmt.Errorf("本机代理 %s 的 SOCKS5 握手失败：%w", addr, err)
	}
	if reply != [2]byte{5, 0} {
		return fmt.Errorf("本机代理 %s 不支持免认证 SOCKS5", addr)
	}
	return nil
}
