package foundation

import (
	"encoding/json"
	"errors"
	"net/http/httptest"
	"os"
	"strconv"
	"testing"
)

// Check the implemented health response subset against its checked-in contract.
// This is not a generic OpenAPI validator or coverage of the legacy portal API.
func TestHealthResponseContract(t *testing.T) {
	data, e := os.ReadFile("../../../contracts/openapi/go-foundation.json")
	if e != nil {
		t.Fatal(e)
	}
	var contract struct {
		OpenAPI string `json:"openapi"`
		Pathsmap[string]struct {
			Get struct {
				Responses map[string]struct {
					Headers map[string]struct {
						Required bool
						Schema   struct{ Const string }
					}
					Content map[string]struct {
						Schema struct {
							AdditionalProperties bool
							Required             []string
							Properties           map[string]struct{ Const string }
						}
					}
				}
			}
		}
	}
	if e = json.Unmarshal(data, &contract); e != nil {
		t.Fatal(e)
	}
	if contract.OpenAPI != "3.1.0" || len(contract.Paths) != 2 {
		t.Fatal("unexpected contract")
	}
	for _, tc := range []struct {
		path   string
		fail   bool
		status int
	}{{"/health/live", false, 200}, {"/health/ready", false, 200}, {"/health/ready", true, 503}} {
		t.Run(tc.path+strconv.Itoa(tc.status), func(t *testing.T) {
			f := &fakeStore{}
			if tc.fail {
				f.err = errors.New("database unavailable")
			}
			w := httptest.NewRecorder()
			Handler(f).ServeHTTP(w, httptest.NewRequest("GET", tc.path, nil))
			if w.Code != tc.status {
				t.Fatal(w.Code)
			}
			response, ok := contract.Paths[tc.path].Get.Responses[strconv.Itoa(w.Code)]
			if !ok {
				t.Fatal("undocumented response")
			}
			for name, header := range response.Headers {
				if header.Required && w.Header().Get(name) != header.Schema.Const {
					t.Fatal("header mismatch", name)
				}
			}
			var body map[string]string
			if e := json.Unmarshal(w.Body.Bytes(), &body); e != nil {
				t.Fatal(e)
			}
			schema := response.Content["application/json"].Schema
			if schema.AdditionalProperties || len(body) != len(schema.Required) {
				t.Fatal("body keys mismatch")
			}
			for _, key := range schema.Required {
				if body[key] != schema.Properties[key].Const {
					t.Fatal("body contract mismatch", key)
				}
			}
		})
	}
}
