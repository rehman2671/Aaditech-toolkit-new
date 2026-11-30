package foundation

import (
	"context"
	"encoding/json"
	"net/http"
	"time"
)

type Readiness interface{ Ready(context.Context) error }

func Handler(store Readiness) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		if r.Method != "GET" {
			w.Header().Set("Allow", "GET")
			w.WriteHeader(http.StatusMethodNotAllowed)
			json.NewEncoder(w).Encode(map[string]string{"error": "method_not_allowed"})
			return
		}
		switch r.URL.Path {
		case "/health/live":
			json.NewEncoder(w).Encode(map[string]string{"status": "alive", "scope": "foundation_only"})
		case "/health/ready":
			ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
			defer cancel()
			if store == nil || store.Ready(ctx) != nil {
				w.WriteHeader(http.StatusServiceUnavailable)
				json.NewEncoder(w).Encode(map[string]string{"status": "not_ready", "scope": "foundation_only"})
				return
			}
			json.NewEncoder(w).Encode(map[string]string{"status": "ready", "scope": "foundation_only"})
		default:
			w.WriteHeader(http.StatusNotFound)
			json.NewEncoder(w).Encode(map[string]string{"error": "not_implemented"})
		}
	})
}
