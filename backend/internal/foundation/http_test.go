package foundation

import (
	"context"
	"errors"
	"net/http/httptest"
	"strings"
	"testing"
)

type fakeStore struct {
	err   error
	calls int
}

func (f *fakeStore) Ready(ctx context.Context) error {
	f.calls++
	if _, ok := ctx.Deadline(); !ok {
		panic("readiness timeout missing")
	}
	return f.err
}
func TestHealthBoundary(t *testing.T) {
	for _, tc := range []struct {
		path, method  string
		status, calls int
	}{{"/health/live", "GET", 200, 0}, {"/health/ready", "GET", 200, 1}, {"/api/v1/devices", "GET", 404, 0}, {"/health/ready", "POST", 405, 0}} {
		f := &fakeStore{}
		w := httptest.NewRecorder()
		Handler(f).ServeHTTP(w, httptest.NewRequest(tc.method, tc.path, nil))
		if w.Code != tc.status || f.calls != tc.calls {
			t.Fatalf("%s: %d calls=%d", tc.path, w.Code, f.calls)
		}
		if w.Header().Get("Cache-Control") != "no-store" {
			t.Fatal("cache enabled")
		}
	}
	f := &fakeStore{err: errors.New("postgresql://secret:password@db")}
	w := httptest.NewRecorder()
	Handler(f).ServeHTTP(w, httptest.NewRequest("GET", "/health/ready", nil))
	if w.Code != 503 || strings.Contains(w.Body.String(), "password") {
		t.Fatal("failure leaked or ready")
	}
}
