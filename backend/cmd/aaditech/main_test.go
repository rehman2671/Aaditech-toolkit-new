package main

import (
	"context"
	"net"
	"net/http"
	"os"
	"testing"
	"time"
)

func TestServeBindFailure(t *testing.T) {
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	announced := false
	err = serve(context.Background(), &http.Server{Addr: l.Addr().String()}, time.Second, func() { announced = true })
	if err == nil || err.Error() != "listener_failed" || announced {
		t.Fatalf("bind failure announced=%v err=%v", announced, err)
	}
}

func TestServeDrain(t *testing.T) {
	for _, timeout := range []bool{false, true} {
		name := "waits_for_request"
		if timeout {
			name = "bounded_timeout"
		}
		t.Run(name, func(t *testing.T) {
			entered, release := make(chan struct{}), make(chan struct{})
			defer close(release)
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			l, err := net.Listen("tcp", "127.0.0.1:0")
			if err != nil {
				t.Fatal(err)
			}
			addr := l.Addr().String()
			l.Close()
			server := &http.Server{Addr: addr, Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { close(entered); <-release; w.WriteHeader(204) })}
			bound := make(chan struct{})
			done := make(chan error, 1)
			grace := 3 * time.Second
			if timeout {
				grace = 100 * time.Millisecond
			}
			go func() { done <- serve(ctx, server, grace, func() { close(bound) }) }()
			select {
			case <-bound:
			case err := <-done:
				t.Fatalf("start: %v", err)
			case <-time.After(5 * time.Second):
				t.Fatal("start timeout")
			}
			client := &http.Client{Timeout: 5 * time.Second}
			requestDone := make(chan struct{})
			go func() {
				defer close(requestDone)
				r, e := client.Get("http://" + addr)
				if e == nil {
					r.Body.Close()
				}
			}()
			select {
			case <-entered:
			case <-time.After(5 * time.Second):
				t.Fatal("request timeout")
			}
			cancel()
			if !timeout {
				select {
				case err := <-done:
					t.Fatalf("returned before drain: %v", err)
				case <-time.After(100 * time.Millisecond):
				}
				release <- struct{}{}
			}
			select {
			case err := <-done:
				if timeout && (err == nil || err.Error() != "shutdown_drain_failed") {
					t.Fatalf("timeout: %v", err)
				}
				if !timeout && err != nil {
					t.Fatal(err)
				}
			case <-time.After(5 * time.Second):
				t.Fatal("shutdown timeout")
			}
			if !timeout {
				<-requestDone
			}
		})
	}
}

func TestCheckConfigNoDatabase(t *testing.T) {
	previous := os.Args
	defer func() { os.Args = previous }()
	os.Args = []string{"aaditech", "check-config"}
	t.Setenv("AADITECH_GO_CONFIG_FILE", "")
	t.Setenv("AADITECH_GO_DATABASE_URL", "postgresql://fixture:secret@127.0.0.1:1/fixture?sslmode=disable")
	t.Setenv("AADITECH_GO_INSTALLATION_ID", "12345678-1234-4234-8234-123456789abc")
	t.Setenv("AADITECH_GO_LISTEN", "127.0.0.1:8081")
	t.Setenv("AADITECH_GO_LAB", "true")
	t.Setenv("AADITECH_GO_DATABASE_CA_FILE", "")
	t.Setenv("AADITECH_GO_DATABASE_CA_SHA256", "")
	if err := run(); err != nil {
		t.Fatal("configuration check attempted connectivity or rejected valid configuration", err)
	}
	t.Setenv("AADITECH_GO_LISTEN", "0.0.0.0:8081")
	if err := run(); err == nil {
		t.Fatal("invalid listener accepted")
	}
}
