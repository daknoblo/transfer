package web

import (
	"bytes"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/daknoblo/transfer/internal/config"
	"github.com/daknoblo/transfer/internal/store"
)

func testServer(t *testing.T) (*store.Store, http.Handler) {
	t.Helper()
	s, err := store.Open(t.TempDir(), "server test passphrase", config.DefaultMaxFileSize)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := s.Close(); err != nil {
			t.Error(err)
		}
	})
	handler, err := New(s, config.Config{MaxFileSize: config.DefaultMaxFileSize, UploadTimeout: time.Minute}, slog.New(slog.NewTextHandler(io.Discard, nil)))
	if err != nil {
		t.Fatal(err)
	}
	return s, handler
}

func request(t *testing.T, h http.Handler, method, path, body string) *httptest.ResponseRecorder {
	t.Helper()
	r := httptest.NewRequest(method, path, strings.NewReader(body))
	r.Header.Set("X-Transfer-Request", "1")
	r.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	return w
}

func TestExactSourceRawDownloadAndHeaders(t *testing.T) {
	_, handler := testServer(t)
	source := "\ufeffpackage main\r\n\t// trailing  \r\n\r\n"
	b, _ := json.Marshal(map[string]string{"type": "code", "title": "mein-code", "language": "go", "content": source})
	w := request(t, handler, "POST", "/api/entries", string(b))
	if w.Code != 201 {
		t.Fatalf("create: %d %s", w.Code, w.Body)
	}
	var e store.Entry
	if err := json.Unmarshal(w.Body.Bytes(), &e); err != nil {
		t.Fatal(err)
	}
	w = request(t, handler, "GET", "/raw/"+e.ID, "")
	if w.Code != 200 || w.Body.String() != source || w.Header().Get("Content-Type") != "text/plain; charset=utf-8" {
		t.Fatalf("raw response differs: %d %q", w.Code, w.Body.String())
	}
	w = request(t, handler, "GET", "/download/"+e.ID, "")
	if w.Body.String() != source || !strings.Contains(w.Header().Get("Content-Disposition"), "mein-code.go") {
		t.Fatalf("code download: %s", w.Header())
	}
	w = request(t, handler, "GET", "/", "")
	csp := w.Header().Get("Content-Security-Policy")
	if w.Code != 200 || strings.Contains(csp, "script-src 'self' 'unsafe-inline'") || !strings.Contains(csp, "frame-ancestors 'none'") || !strings.Contains(csp, "'nonce-") {
		t.Fatalf("invalid CSP: %s", csp)
	}
	for _, header := range []string{"X-Content-Type-Options", "Referrer-Policy", "X-Frame-Options", "Cache-Control"} {
		if w.Header().Get(header) == "" {
			t.Errorf("missing header %s", header)
		}
	}
	if strings.Contains(w.Body.String(), "<script>") || strings.Contains(w.Body.String(), "<style>") {
		t.Fatal("inline script or stylesheet")
	}
}

func TestCSRFAndInvalidInputs(t *testing.T) {
	_, handler := testServer(t)
	for _, test := range []struct {
		origin string
		header bool
	}{{"https://evil.example", true}, {"", false}, {"null", true}} {
		r := httptest.NewRequest("POST", "/api/entries", strings.NewReader(`{"type":"text"}`))
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("Origin", test.origin)
		if test.header {
			r.Header.Set("X-Transfer-Request", "1")
		}
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		if w.Code != 403 {
			t.Fatalf("accepted cross-origin or unprotected request: %d", w.Code)
		}
	}
	for _, body := range []string{`{"type":"unknown"}`, `{"type":"text","expires":"2000-01-01T00:00:00Z"}`, `{"type":"text","unexpected":true}`, `{} {}`} {
		if w := request(t, handler, "POST", "/api/entries", body); w.Code != 400 {
			t.Fatalf("accepted invalid input %s: %d", body, w.Code)
		}
	}
	if w := request(t, handler, "GET", "/api/entries/invalid-id", ""); w.Code != 404 {
		t.Fatal("accepted invalid ID")
	}
}

func TestRichContentIsSanitizedBeforePersistenceAndSearch(t *testing.T) {
	s, handler := testServer(t)
	w := request(t, handler, "POST", "/api/entries", `{"type":"rich","content":"<p><b>Hello</b> &amp; world</p><script>evil()</script><img src=x onerror=evil()>","title":"Formatierung"}`)
	if w.Code != 201 {
		t.Fatalf("create: %s", w.Body)
	}
	var e store.Entry
	if err := json.Unmarshal(w.Body.Bytes(), &e); err != nil {
		t.Fatal(err)
	}
	saved, err := s.Get(e.ID, time.Now())
	if err != nil || strings.Contains(saved.Content, "<script") || strings.Contains(saved.Content, "onerror") {
		t.Fatalf("unsafe persisted rich text: %s %v", saved.Content, err)
	}
	if got := s.List("hello & world", "created", false, time.Now()); len(got) != 1 {
		t.Fatal("search does not use rich text's visible content")
	}
	w = request(t, handler, "GET", "/api/entries", "")
	if strings.Contains(w.Body.String(), `"content"`) {
		t.Fatal("listing unnecessarily returned all raw contents")
	}
}

func TestFileUploadHTTPProtocol(t *testing.T) {
	_, handler := testServer(t)
	w := request(t, handler, "POST", "/api/entries", `{"type":"files"}`)
	var e store.Entry
	if err := json.Unmarshal(w.Body.Bytes(), &e); err != nil {
		t.Fatal(err)
	}
	w = request(t, handler, "POST", "/api/entries/"+e.ID+"/files", `{"name":"original.html","size":8}`)
	var f store.File
	if err := json.Unmarshal(w.Body.Bytes(), &f); err != nil {
		t.Fatal(err)
	}
	path := "/api/entries/" + e.ID + "/files/" + f.ID
	r := httptest.NewRequest("PUT", path, strings.NewReader("<script>"))
	r.Header.Set("Upload-Offset", "0")
	r.Header.Set("X-Transfer-Request", "1")
	w = httptest.NewRecorder()
	handler.ServeHTTP(w, r)
	if w.Code != 200 {
		t.Fatalf("upload: %d %s", w.Code, w.Body)
	}
	w = request(t, handler, "POST", path+"/complete", "")
	if w.Code != 200 {
		t.Fatalf("complete: %s", w.Body)
	}
	w = request(t, handler, "GET", path+"/download", "")
	if w.Code != 200 || !bytes.Equal(w.Body.Bytes(), []byte("<script>")) ||
		w.Header().Get("Content-Type") != "application/octet-stream" ||
		!strings.HasPrefix(w.Header().Get("Content-Disposition"), "attachment;") {
		t.Fatalf("file not safely delivered as attachment: %d %s", w.Code, w.Header())
	}
	r = httptest.NewRequest("PUT", path, strings.NewReader("x"))
	r.ContentLength = config.ChunkSize + 1
	r.Header.Set("Upload-Offset", "0")
	r.Header.Set("X-Transfer-Request", "1")
	w = httptest.NewRecorder()
	handler.ServeHTTP(w, r)
	if w.Code != 400 {
		t.Fatalf("accepted oversized chunk: %d", w.Code)
	}
}
