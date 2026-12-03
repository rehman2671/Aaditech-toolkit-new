//go:build linux || windows

package foundation

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"github.com/jackc/pgx/v5"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"strings"
	"testing"
	"time"
)

func cliConfig(t *testing.T, c Config) string {
	t.Helper()
	b, e := json.Marshal(map[string]any{"version": 1, "listen": c.Address, "database_url": c.DatabaseURL, "installation_id": c.InstallationID, "database_ca_file": c.DatabaseCAFile, "database_ca_sha256": c.DatabaseCASHA256})
	if e != nil {
		t.Fatal(e)
	}
	defer clear(b)
	return integrationPrivateFile(t, b)
}
func cliCommand(t *testing.T, ctx context.Context, path, mode string) *exec.Cmd {
	t.Helper()
	binary := os.Getenv("AADITECH_FOUNDATION_TEST_BINARY")
	if binary == "" {
		t.Skip("actual CLI test binary not supplied")
	}
	cmd := exec.CommandContext(ctx, binary, mode)
	for _, v := range os.Environ() {
		if !strings.HasPrefix(strings.ToUpper(v), "AADITECH_") {
			cmd.Env = append(cmd.Env, v)
		}
	}
	cmd.Env = append(cmd.Env, "AADITECH_GO_CONFIG_FILE="+path)
	return cmd
}
func cliOnce(t *testing.T, c Config, mode string, wantSuccess bool) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	out, e := cliCommand(t, ctx, cliConfig(t, c), mode).CombinedOutput()
	if ctx.Err() != nil || (e == nil) != wantSuccess {
		t.Fatal("CLI mode exit did not match expected result:", mode)
	}
	u := c.DatabaseURL
	parsed, _ := url.Parse(u)
	password, _ := parsed.User.Password()
	if bytes.Contains(out, []byte(u)) || (password != "" && bytes.Contains(out, []byte(password))) {
		t.Fatal("CLI leaked database URL")
	}
	if !wantSuccess && !bytes.Contains(out, []byte("foundation_failed")) {
		t.Fatal("missing categorical failure")
	}
}
func cliInitialize(t *testing.T, c Config) {
	cliOnce(t, c, "init-empty", true)
	cliOnce(t, c, "verify-foundation", true)
	wrong := c
	wrong.InstallationID = "22345678-1234-4234-8234-123456789abc"
	cliOnce(t, wrong, "init-empty", false)
	cliOnce(t, c, "verify-foundation", true)
}
func cliLifecycle(t *testing.T, operator, runtime Config) {
	cliOnce(t, runtime, "init-empty", false)
	cliOnce(t, runtime, "verify-foundation", true)
	// Reserve a loopback port for collision refusal, then release before the real launch.
	l, e := net.Listen("tcp", "127.0.0.1:0")
	if e != nil {
		t.Fatal(e)
	}
	runtime.Address = l.Addr().String()
	cliOnce(t, runtime, "serve", false)
	l.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	cmd := cliCommand(t, ctx, cliConfig(t, runtime), "serve")
	logs, e := cmd.StderrPipe()
	if e != nil {
		t.Fatal(e)
	}
	if e = cmd.Start(); e != nil {
		t.Fatal("CLI start failed")
	}
	done := make(chan error, 1)
	announced := make(chan struct{}, 1)
	scanned := make(chan struct{})
	var captured bytes.Buffer
	go func() {
		defer close(scanned)
		scanner := bufio.NewScanner(logs)
		for scanner.Scan() {
			line := scanner.Text()
			captured.WriteString(line)
			if strings.Contains(line, "foundation_listening") {
				select {
				case announced <- struct{}{}:
				default:
				}
			}
		}
	}()
	go func() { done <- cmd.Wait() }()
	exited := false
	defer func() {
		if !exited {
			_ = cmd.Process.Kill()
			<-done
		}
		<-scanned
	}()
	select {
	case <-announced:
	case <-done:
		exited = true
		t.Fatal("CLI exited before binding")
	case <-ctx.Done():
		t.Fatal("CLI bind timeout")
	}
	client := &http.Client{Timeout: 4 * time.Second}
	defer client.CloseIdleConnections()
	for _, tc := range []struct {
		method, path string
		code         int
	}{{"GET", "/health/live", 200}, {"GET", "/health/ready", 200}, {"POST", "/health/ready", 405}, {"GET", "/api/v1/agent/enroll", 404}} {
		select {
		case <-done:
			exited = true
			t.Fatal("CLI exited during HTTP checks")
		default:
		}
		req, _ := http.NewRequest(tc.method, "http://"+runtime.Address+tc.path, nil)
		r, e := client.Do(req)
		if e != nil {
			t.Fatal("CLI HTTP request failed")
		}
		body, e := io.ReadAll(io.LimitReader(r.Body, 4096))
		r.Body.Close()
		if e != nil || r.StatusCode != tc.code || r.Header.Get("Cache-Control") != "no-store" {
			t.Fatal("CLI response contract failed", tc.path)
		}
		if bytes.Contains(body, []byte(runtime.DatabaseURL)) {
			t.Fatal("HTTP leaked configuration")
		}
	}
	owner, e := Open(ctx, operator)
	if e != nil {
		t.Fatal("owner fixture connection failed")
	}
	t.Cleanup(owner.Close)
	parsed, _ := url.Parse(runtime.DatabaseURL)
	role := pgx.Identifier{parsed.User.Username()}.Sanitize()
	query := func(sql string) {
		t.Helper()
		if _, e := owner.pool.Exec(ctx, sql); e != nil {
			t.Fatal("fixture privilege change failed")
		}
	}
	query("REVOKE SELECT ON aaditech.installation_identity FROM " + role)
	for _, code := range []int{503, 200} {
		if code == 200 {
			query("GRANT SELECT ON aaditech.installation_identity TO " + role)
		}
		r, e := client.Get("http://" + runtime.Address + "/health/ready")
		if e != nil {
			t.Fatal("CLI readiness recovery request failed")
		}
		body, e := io.ReadAll(io.LimitReader(r.Body, 4096))
		r.Body.Close()
		password, _ := parsed.User.Password()
		if e != nil || r.StatusCode != code || bytes.Contains(body, []byte(password)) {
			t.Fatal("CLI readiness did not reflect permission change safely")
		}
	}
	// Prove a real database wait remains bounded and does not block liveness.
	release, response := cliLockedRequest(t, ctx, owner, parsed.User.Username(), client, runtime.Address)
	select {
	case code := <-response:
		if code != 503 {
			t.Fatal("locked readiness did not return bounded 503")
		}
	case <-time.After(3500 * time.Millisecond):
		t.Fatal("locked readiness exceeded request budget")
	}
	release()
	recovered, e := client.Get("http://" + runtime.Address + "/health/ready")
	if e != nil {
		t.Fatal("post-lock readiness request failed")
	}
	recovered.Body.Close()
	if recovered.StatusCode != 200 {
		t.Fatal("post-lock readiness did not recover")
	}
	var draining <-chan int
	var releaseDrain func()
	if cliGracefulStopSupported() {
		unlock, pending := cliLockedRequest(t, ctx, owner, parsed.User.Username(), client, runtime.Address)
		defer unlock()
		releaseDrain = unlock
		draining = pending
	}
	graceful, e := cliStopProcess(cmd)
	if e != nil {
		t.Fatal("owned process stop failed")
	}
	if draining != nil {
		select {
		case <-done:
			exited = true
			t.Fatal("process exited before active readiness drained")
		case <-time.After(100 * time.Millisecond):
		}
		select {
		case code := <-draining:
			if code != 503 {
				t.Fatal("active readiness response lost during shutdown")
			}
		case <-time.After(3500 * time.Millisecond):
			t.Fatal("active readiness drain timeout")
		}
	}
	select {
	case e := <-done:
		exited = true
		if (e == nil) != graceful {
			t.Fatal("CLI stop exit result mismatch")
		}
	case <-ctx.Done():
		t.Fatal("CLI process stop timeout")
	}
	if releaseDrain != nil {
		releaseDrain()
	}
	<-scanned
	if strings.Contains(captured.String(), runtime.DatabaseURL) {
		t.Fatal("CLI logs leaked configuration")
	}
	probe, e := net.DialTimeout("tcp", runtime.Address, time.Second)
	if e == nil {
		probe.Close()
		t.Fatal("listener remained after process exit")
	}
	cliOnce(t, runtime, "verify-foundation", true)
}

// Hold only a fixture table lock, observe the child query waiting in PostgreSQL,
// then check its deadline through the real HTTP socket. No production DB is used.
func cliLockedRequest(t *testing.T, ctx context.Context, owner *Store, username string, client *http.Client, address string) (func(), <-chan int) {
	t.Helper()
	tx, e := owner.pool.Begin(ctx)
	if e != nil {
		t.Fatal("lock fixture transaction failed")
	}
	release := func() {
		end, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		_ = tx.Rollback(end)
	}
	t.Cleanup(release)
	if _, e := tx.Exec(ctx, "LOCK TABLE aaditech.installation_identity IN ACCESS EXCLUSIVE MODE"); e != nil {
		t.Fatal("fixture table lock failed")
	}
	response := make(chan int, 1)
	go func() {
		r, e := client.Get("http://" + address + "/health/ready")
		if e != nil {
			response <- 0
			return
		}
		defer r.Body.Close()
		b, e := io.ReadAll(io.LimitReader(r.Body, 4096))
		if e != nil || !bytes.Contains(b, []byte(`"not_ready"`)) {
			response <- 0
			return
		}
		response <- r.StatusCode
	}()
	deadline := time.Now().Add(time.Second)
	for {
		var waiting bool
		e = owner.pool.QueryRow(ctx, "SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE usename=$1 AND datname=current_database() AND wait_event_type='Lock')", username).Scan(&waiting)
		if e != nil {
			t.Fatal("fixture wait observation failed")
		}
		if waiting {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("child readiness query did not reach fixture lock")
		}
		time.Sleep(10 * time.Millisecond)
	}
	live, e := client.Get("http://" + address + "/health/live")
	if e != nil {
		t.Fatal("liveness blocked by database wait")
	}
	live.Body.Close()
	if live.StatusCode != 200 {
		t.Fatal("liveness changed during database wait")
	}
	return release, response
}
