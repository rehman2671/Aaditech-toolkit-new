package main

import (
	"context"
	"crypto/rand"
	"fmt"
	"github.com/rehman2671/Aaditech-toolkit-new/backend/internal/foundation"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"
)

func main() {
	if e := run(); e != nil {
		slog.Error("foundation_failed", "code", e.Error())
		os.Exit(1)
	}
}
func run() error {
	if len(os.Args) != 2 {
		return fmt.Errorf("expected_serve_init_empty_verify_foundation_check_config_or_new_id")
	}
	if os.Args[1] == "new-id" {
		b := make([]byte, 16)
		if _, e := rand.Read(b); e != nil {
			return fmt.Errorf("identity_generation_failed")
		}
		b[6] = (b[6] & 15) | 64
		b[8] = (b[8] & 63) | 128
		fmt.Printf("%x-%x-%x-%x-%x\n", b[:4], b[4:6], b[6:8], b[8:10], b[10:])
		return nil
	}
	if os.Args[1] != "serve" && os.Args[1] != "init-empty" && os.Args[1] != "verify-foundation" && os.Args[1] != "check-config" {
		return fmt.Errorf("unsupported_mode")
	}
	c, e := foundation.LoadConfig(os.Getenv)
	if e != nil {
		return e
	}
	if os.Args[1] == "check-config" {
		slog.Info("foundation_configuration_valid", "scope", "configuration_only_no_database_or_tls_connectivity_check")
		return nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	store, e := foundation.Open(ctx, c)
	if e != nil {
		return e
	}
	defer store.Close()
	if os.Args[1] == "init-empty" {
		if e = store.Initialize(ctx); e != nil {
			return e
		}
		slog.Info("foundation_initialized", "scope", "empty_postgresql_only")
		return nil
	}
	if os.Args[1] == "verify-foundation" {
		if e = store.Verify(ctx); e != nil {
			return e
		}
		slog.Info("foundation_verified", "scope", "metadata_only_not_runtime_readiness")
		return nil
	}
	server := &http.Server{Addr: c.Address, Handler: foundation.Handler(store), ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 10 * time.Second, WriteTimeout: 5 * time.Second, IdleTimeout: 30 * time.Second, MaxHeaderBytes: 16 * 1024}
	shutdown, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	return serve(shutdown, server, 5*time.Second, func() {
		slog.Info("foundation_listening", "address", c.Address, "lab", c.Lab, "scope", "foundation_only")
	})
}

// Bind before announcing readiness, and finish draining before the caller closes dependencies.
func serve(ctx context.Context, server *http.Server, grace time.Duration, listening func()) error {
	listener, err := net.Listen("tcp", server.Addr)
	if err != nil {
		return fmt.Errorf("listener_failed")
	}
	defer listener.Close()
	listening()
	result := make(chan error, 1)
	go func() { result <- server.Serve(listener) }()
	select {
	case err = <-result:
		if err != nil {
			return fmt.Errorf("listener_failed")
		}
		return nil
	case <-ctx.Done():
		end, cancel := context.WithTimeout(context.Background(), grace)
		defer cancel()
		err = server.Shutdown(end)
		if err != nil {
			_ = server.Close()
		}
		<-result
		if err != nil {
			return fmt.Errorf("shutdown_drain_failed")
		}
		return nil
	}
}
