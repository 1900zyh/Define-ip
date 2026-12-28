package quickproxy

import (
	"context"
	"errors"
	"io"
	"net"
	"slices"
	"testing"
	"time"
)

// greetingServer handles one greeting on an ephemeral loopback port and
// fails if the client sends credentials, a CONNECT request or any other data.
func greetingServer(t *testing.T, reply []byte, afterGreeting func()) int {
	t.Helper()
	ln, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	done := make(chan struct{})
	t.Cleanup(func() {
		_ = ln.Close()
		<-done
	})
	go func() {
		defer close(done)
		conn, err := ln.Accept()
		if err != nil {
			t.Error(err)
			return
		}
		defer conn.Close()
		_ = conn.SetDeadline(time.Now().Add(3 * time.Second))
		var greeting [3]byte
		if _, err := io.ReadFull(conn, greeting[:]); err != nil || greeting != [3]byte{5, 1, 0} {
			t.Errorf("SOCKS5 greeting %v, err = %v", greeting, err)
			return
		}
		if afterGreeting != nil {
			afterGreeting()
		}
		if reply != nil {
			if _, err := conn.Write(reply); err != nil {
				t.Error(err)
				return
			}
		}
		if n, err := conn.Read(greeting[:]); n != 0 || err != io.EOF {
			t.Errorf("expected close after greeting, got %d bytes, err = %v", n, err)
		}
	}()
	return ln.Addr().(*net.TCPAddr).Port
}

func TestCheckOnlyAcceptsNoAuthSOCKS5(t *testing.T) {
	for _, tc := range []struct {
		name  string
		reply []byte
		ok    bool
	}{
		{"no auth", []byte{5, 0}, true},
		{"password", []byte{5, 2}, false},
		{"rejected", []byte{5, 255}, false},
		{"wrong version", []byte{4, 0}, false},
		{"HTTP control", []byte("HT"), false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			port := greetingServer(t, tc.reply, nil)
			if err := Check(t.Context(), port); (err == nil) != tc.ok {
				t.Fatalf("Check returned %v", err)
			}
		})
	}
}

func TestCheckPortRangeAndCancellation(t *testing.T) {
	for _, port := range []int{-1, 0, 65536} {
		if err := Check(t.Context(), port); err == nil {
			t.Errorf("accepted invalid port %d", port)
		}
	}
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	if err := Check(ctx, greetingServer(t, nil, cancel)); !errors.Is(err, context.Canceled) {
		t.Fatalf("cancel during greeting: %v", err)
	}
	if _, err := Discover(ctx); !errors.Is(err, context.Canceled) {
		t.Fatalf("canceled discovery: %v", err)
	}
}

func TestCheckHonorsDeadline(t *testing.T) {
	port := greetingServer(t, nil, nil)
	ctx, cancel := context.WithTimeout(t.Context(), 200*time.Millisecond)
	defer cancel()
	if err := Check(ctx, port); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("timeout: %v", err)
	}
}

func TestCheckedPortsFiltersAndSorts(t *testing.T) {
	a := greetingServer(t, []byte{5, 0}, nil)
	b := greetingServer(t, []byte{5, 0}, nil)
	control := greetingServer(t, []byte("HT"), nil)
	got, err := checkedPorts(t.Context(), []int{b, a, control, a, b})
	if err != nil || !slices.Equal(got, []int{min(a, b), max(a, b)}) {
		t.Fatalf("checkedPorts returned %v, %v", got, err)
	}
}
