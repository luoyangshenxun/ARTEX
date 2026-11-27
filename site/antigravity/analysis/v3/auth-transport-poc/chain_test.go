package authtransport

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"
)

type memoryStore struct {
	mu      sync.Mutex
	tokens  map[string]Credential
	saves   map[string]int
	failure error
}

func (s *memoryStore) Load(_ context.Context, ref string) (Credential, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	token, ok := s.tokens[ref]
	if !ok {
		return Credential{}, errors.New("fixture credential absent")
	}
	return token, nil
}

func (s *memoryStore) CompareAndSwap(_ context.Context, ref string, revision uint64, next Credential) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.failure != nil {
		return s.failure
	}
	if s.tokens[ref].Revision != revision {
		return ErrStoreConflict
	}
	s.tokens[ref] = next
	s.saves[ref]++
	return nil
}

type observedRequest struct {
	Account       string          `json:"account"`
	Model         string          `json:"model"`
	RequestID     string          `json:"request_id"`
	Project       string          `json:"project"`
	TokenRevision string          `json:"fixture_token_revision"`
	Route         string          `json:"proxy_route"`
	Request       json.RawMessage `json:"-"`
}

type fixture struct {
	server   *httptest.Server
	mu       sync.Mutex
	refresh  map[string]int
	requests []observedRequest
	rejected map[string][]byte
	started  chan struct{}
	release  chan struct{}
	cancel   chan struct{}
	// generate, when set, serves validated generation requests instead of the
	// default script.
	generate func(w http.ResponseWriter, requestID string, request json.RawMessage)
}

func newFixture(t *testing.T) *fixture {
	t.Helper()
	f := &fixture{
		refresh: map[string]int{}, rejected: map[string][]byte{},
		started: make(chan struct{}, 1), release: make(chan struct{}), cancel: make(chan struct{}, 2),
	}
	f.server = httptest.NewServer(http.HandlerFunc(f.serve))
	t.Cleanup(f.server.Close)
	return f
}

func (f *fixture) serve(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path == "/token" {
		if err := r.ParseForm(); err != nil || r.Form.Get("grant_type") != "refresh_token" || r.Form.Get("client_id") != "fixture-public-client" {
			http.Error(w, "invalid fixture refresh", 400)
			return
		}
		ref := strings.Split(r.Form.Get("refresh_token"), ".")[0]
		if ref == "blocked" {
			select {
			case f.started <- struct{}{}:
			default:
			}
			select {
			case <-f.release:
			case <-r.Context().Done():
				return
			}
		}
		f.mu.Lock()
		f.refresh[ref]++
		n := f.refresh[ref]
		f.mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		if ref == "revoked" {
			w.WriteHeader(400)
			fmt.Fprint(w, `{"error":"invalid_grant"}`)
			return
		}
		if r.Header.Get("X-Fixture-Route") != ref {
			http.Error(w, "refresh route mismatch", 400)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]interface{}{
			"access_token":  fmt.Sprintf("%s.access.%d", ref, n),
			"refresh_token": fmt.Sprintf("%s.refresh.%d", ref, n),
			"token_type":    "Bearer", "expires_in": 3600,
		})
		return
	}
	if r.Method != http.MethodPost || r.URL.Path != "/v1internal:streamGenerateContent" || r.URL.Query().Get("alt") != "sse" {
		http.Error(w, "unexpected fixture endpoint", 404)
		return
	}
	body, _ := io.ReadAll(io.LimitReader(r.Body, 1<<20))
	var envelope struct {
		Project   string          `json:"project"`
		RequestID string          `json:"requestId"`
		Model     string          `json:"model"`
		Request   json.RawMessage `json:"request"`
	}
	if json.Unmarshal(body, &envelope) != nil {
		http.Error(w, "invalid fixture envelope", 400)
		return
	}
	token := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
	ref := strings.Split(token, ".")[0]
	record := observedRequest{
		Account: ref, Model: envelope.Model, RequestID: envelope.RequestID,
		Project: envelope.Project, TokenRevision: strings.TrimPrefix(token, ref+".access."),
		Route: r.Header.Get("X-Fixture-Route"), Request: envelope.Request,
	}
	f.mu.Lock()
	f.requests = append(f.requests, record)
	f.mu.Unlock()
	if envelope.Project != "project-"+ref || record.Route != ref ||
		r.Header.Get("Content-Type") != "application/json" || r.Header.Get("Accept") != "text/event-stream" {
		http.Error(w, "account/project/route/header mismatch", 400)
		return
	}
	if f.generate != nil {
		f.generate(w, envelope.RequestID, envelope.Request)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	if envelope.Model == "always-401" || envelope.Model == "retry" && strings.HasSuffix(token, ".stale") {
		f.mu.Lock()
		f.rejected[envelope.RequestID] = append([]byte(nil), body...)
		f.mu.Unlock()
		w.WriteHeader(401)
		fmt.Fprint(w, `{"error":{"status":"UNAUTHENTICATED"}}`)
		return
	}
	if envelope.Model == "forbidden" {
		w.WriteHeader(403)
		fmt.Fprint(w, `{"error":{"status":"TOS_VIOLATION"}}`)
		return
	}
	if envelope.Model == "retry" {
		f.mu.Lock()
		previous := f.rejected[envelope.RequestID]
		f.mu.Unlock()
		if !bytes.Equal(previous, body) {
			http.Error(w, "retry body or id changed", 400)
			return
		}
	}
	w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
	w.WriteHeader(200)
	flusher := w.(http.Flusher)
	if envelope.Model == "cancel" {
		fmt.Fprint(w, "data: {\"part\":\"first\"}\n\n")
		flusher.Flush()
		<-r.Context().Done()
		f.cancel <- struct{}{}
		return
	}
	if envelope.Model == "partial" {
		fmt.Fprint(w, "data: {\"partial\":")
		flusher.Flush()
		return
	}
	// Deliberately split a single event across HTTP writes and include a
	// heartbeat, CRLF, multiline data, an ID and usage in the same event.
	for _, chunk := range []string{
		": heartbeat\r\n\r\nevent: message\r\nid: fixture-event\r\nda",
		"ta: {\"response\":\r\n",
		fmt.Sprintf("data: {\"text\":%q,\"usageMetadata\":{\"totalTokenCount\":3}}}\r\n\r\n", ref),
		"data: [DONE]\n\n",
	} {
		fmt.Fprint(w, chunk)
		flusher.Flush()
	}
}

type proxyRequest struct {
	Route string `json:"route"`
	Path  string `json:"path"`
}

type proxyLog struct {
	mu       sync.Mutex
	requests []proxyRequest
}

func routeClient(t *testing.T, route string, log *proxyLog) *http.Client {
	t.Helper()
	direct := http.DefaultTransport.(*http.Transport).Clone()
	direct.Proxy = nil
	proxy := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		log.mu.Lock()
		log.requests = append(log.requests, proxyRequest{Route: route, Path: r.URL.Path})
		log.mu.Unlock()
		out := r.Clone(r.Context())
		out.RequestURI = ""
		out.Header = out.Header.Clone()
		out.Header.Set("X-Fixture-Route", route)
		res, err := direct.RoundTrip(out)
		if err != nil {
			http.Error(w, "fixture forward failed", 502)
			return
		}
		defer res.Body.Close()
		for key, values := range res.Header {
			w.Header()[key] = append([]string(nil), values...)
		}
		w.WriteHeader(res.StatusCode)
		buffer := make([]byte, 4096)
		for {
			n, err := res.Body.Read(buffer)
			if n > 0 {
				if _, writeErr := w.Write(buffer[:n]); writeErr != nil {
					return
				}
				w.(http.Flusher).Flush()
			}
			if err != nil {
				return
			}
		}
	}))
	t.Cleanup(proxy.Close)
	proxyURL, _ := url.Parse(proxy.URL)
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.Proxy = http.ProxyURL(proxyURL)
	t.Cleanup(transport.CloseIdleConnections)
	t.Cleanup(direct.CloseIdleConnections)
	return &http.Client{Transport: transport}
}

func setup(t *testing.T, f *fixture, refs ...string) (*AuthProvider, *UpstreamTransport, *memoryStore, *proxyLog) {
	t.Helper()
	store := &memoryStore{tokens: map[string]Credential{}, saves: map[string]int{}}
	log := &proxyLog{}
	accounts := map[string]Account{}
	for _, ref := range refs {
		store.tokens[ref] = Credential{RefreshToken: ref + ".refresh.0"}
		accounts[ref] = Account{
			TokenURL: f.server.URL + "/token", BaseURL: f.server.URL, ClientID: "fixture-public-client",
			Project: "project-" + ref, Client: routeClient(t, ref, log),
		}
	}
	auth, err := NewAuthProvider(store, accounts)
	if err != nil {
		t.Fatal(err)
	}
	return auth, NewUpstreamTransport(auth), store, log
}

func input(model, id string) Input {
	return Input{
		Model: model, RequestID: id,
		Request: json.RawMessage(`{"contents":[{"parts":[{"functionCall":{"name":"fixture_tool","args":{}},"thoughtSignature":"fixture-signature"}]}]}`),
	}
}

func consume(ctx context.Context, transport *UpstreamTransport, ref string, in Input) error {
	stream, err := transport.Generate(ctx, ref, in)
	if err != nil {
		return err
	}
	defer stream.Close()
	event, err := stream.Next()
	if err != nil {
		return err
	}
	var decoded struct {
		Response struct {
			Text  string `json:"text"`
			Usage struct {
				Total int `json:"totalTokenCount"`
			} `json:"usageMetadata"`
		} `json:"response"`
	}
	if json.Unmarshal(event.Data, &decoded) != nil || decoded.Response.Text != ref ||
		decoded.Response.Usage.Total != 3 || event.ID != "fixture-event" || event.Type != "message" {
		return errors.New("SSE event mismatch")
	}
	if _, err := stream.Next(); err != io.EOF {
		return fmt.Errorf("expected fixture DONE, got %v", err)
	}
	if _, err := stream.Next(); err != io.EOF {
		return fmt.Errorf("terminal stream did not retain EOF: %v", err)
	}
	return nil
}

func TestConcurrentRefreshRoutesAndSSE(t *testing.T) {
	f := newFixture(t)
	_, transport, store, proxy := setup(t, f, "A", "B")
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	const callersPerAccount = 16
	start := make(chan struct{})
	results := make(chan error, callersPerAccount*2)
	for _, ref := range []string{"A", "B"} {
		for i := 0; i < callersPerAccount; i++ {
			ref, i := ref, i
			go func() {
				<-start
				results <- consume(ctx, transport, ref, input("normal", fmt.Sprintf("%s-%02d", ref, i)))
			}()
		}
	}
	close(start)
	for i := 0; i < callersPerAccount*2; i++ {
		if err := <-results; err != nil {
			t.Fatal(err)
		}
	}
	for _, ref := range []string{"A", "B"} {
		credential, _ := store.Load(ctx, ref)
		if f.refresh[ref] != 1 || store.saves[ref] != 1 || credential.RefreshToken != ref+".refresh.1" || credential.Revision != 1 {
			t.Fatal("refresh was not coalesced and persisted per account")
		}
	}
	if len(f.requests) != 32 || len(proxy.requests) != 34 {
		t.Fatalf("unexpected request count: generated=%d proxy=%d", len(f.requests), len(proxy.requests))
	}
	for _, request := range f.requests {
		if !bytes.Contains(request.Request, []byte(`"thoughtSignature":"fixture-signature"`)) ||
			request.Route != request.Account || request.Project != "project-"+request.Account {
			t.Fatal("signature or account isolation mismatch")
		}
	}
	t.Logf("OBSERVED local_concurrency=32 generated=32 refresh_A=1 refresh_B=1 persisted_rotation=2 proxy_requests=34 signatures_preserved=32")
}

func TestExpiredCredentialsReloadAfterProviderRestart(t *testing.T) {
	f := newFixture(t)
	auth, transport, store, _ := setup(t, f, "A")
	if err := consume(context.Background(), transport, "A", input("normal", "before-restart")); err != nil {
		t.Fatal(err)
	}
	store.mu.Lock()
	credential := store.tokens["A"]
	credential.Expiry = time.Now().Add(-time.Second)
	store.tokens["A"] = credential
	store.mu.Unlock()
	restarted, err := NewAuthProvider(store, auth.accounts)
	if err != nil {
		t.Fatal(err)
	}
	if err := consume(context.Background(), NewUpstreamTransport(restarted), "A", input("normal", "after-restart")); err != nil {
		t.Fatal(err)
	}
	current, _ := store.Load(context.Background(), "A")
	if f.refresh["A"] != 2 || current.RefreshToken != "A.refresh.2" || current.Revision != 2 {
		t.Fatal("persisted refresh token not reloaded")
	}
	t.Log("OBSERVED provider_restart_reloaded_saved_refresh=true refresh_calls=2 revision=2")
}

func Test401RetryIsBoundedAndBodyStable(t *testing.T) {
	for _, model := range []string{"retry", "always-401"} {
		t.Run(model, func(t *testing.T) {
			f := newFixture(t)
			_, transport, store, _ := setup(t, f, "A")
			store.tokens["A"] = Credential{AccessToken: "A.access.stale", RefreshToken: "A.refresh.0", Expiry: time.Now().Add(time.Hour)}
			err := consume(context.Background(), transport, "A", input(model, "stable-request"))
			if model == "retry" && err != nil {
				t.Fatal(err)
			}
			if model == "always-401" {
				var status *HTTPError
				if !errors.As(err, &status) || status.Status != 401 {
					t.Fatalf("expected final 401: %v", err)
				}
			}
			if f.refresh["A"] != 1 || len(f.requests) != 2 {
				t.Fatal("401 retried more than once")
			}
			t.Logf("OBSERVED model=%s generation_attempts=2 refresh_calls=1 stable_request_id=true", model)
		})
	}
}

func Test403DoesNotRefreshOrReplay(t *testing.T) {
	f := newFixture(t)
	_, transport, store, _ := setup(t, f, "A")
	store.tokens["A"] = Credential{AccessToken: "A.access.current", RefreshToken: "A.refresh.0", Expiry: time.Now().Add(time.Hour)}
	_, err := transport.Generate(context.Background(), "A", input("forbidden", "403-case"))
	var status *HTTPError
	if !errors.As(err, &status) || status.Status != 403 || status.Code != "TOS_VIOLATION" || f.refresh["A"] != 0 || len(f.requests) != 1 {
		t.Fatalf("403 changed credentials or replayed: %v", err)
	}
	t.Log("OBSERVED status=403 code=TOS_VIOLATION refresh_calls=0 generation_attempts=1")
}

func TestStreamCancellationReachesUpstream(t *testing.T) {
	f := newFixture(t)
	_, transport, _, _ := setup(t, f, "A")
	ctx, cancel := context.WithCancel(context.Background())
	stream, err := transport.Generate(ctx, "A", input("cancel", "cancel-case"))
	if err != nil {
		t.Fatal(err)
	}
	defer stream.Close()
	if _, err := stream.Next(); err != nil {
		t.Fatal(err)
	}
	cancel()
	if _, err := stream.Next(); !errors.Is(err, context.Canceled) {
		t.Fatalf("expected cancellation: %v", err)
	}
	select {
	case <-f.cancel:
	case <-time.After(3 * time.Second):
		t.Fatal("upstream connection did not receive cancellation")
	}
	t.Log("OBSERVED first_event_received=true canceled_reader=true upstream_context_canceled=true")
}

func TestPartialStreamIsNotReplayed(t *testing.T) {
	f := newFixture(t)
	_, transport, _, _ := setup(t, f, "A")
	stream, err := transport.Generate(context.Background(), "A", input("partial", "partial-case"))
	if err != nil {
		t.Fatal(err)
	}
	defer stream.Close()
	if _, err := stream.Next(); !errors.Is(err, io.ErrUnexpectedEOF) {
		t.Fatalf("expected truncated event error: %v", err)
	}
	if len(f.requests) != 1 {
		t.Fatal("partial stream was replayed")
	}
	t.Log("OBSERVED partial_event=unexpected_EOF generation_attempts=1")
}

func TestRefreshWaitIsCancelableAndAccountsIndependent(t *testing.T) {
	f := newFixture(t)
	auth, _, _, _ := setup(t, f, "blocked", "B")
	first := make(chan error, 1)
	go func() {
		_, err := auth.access(context.Background(), "blocked", "")
		first <- err
	}()
	select {
	case <-f.started:
	case <-time.After(3 * time.Second):
		t.Fatal("fixture refresh did not start")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 80*time.Millisecond)
	defer cancel()
	if _, err := auth.access(ctx, "blocked", ""); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("waiting caller did not respect its deadline: %v", err)
	}
	otherCtx, otherCancel := context.WithTimeout(context.Background(), time.Second)
	defer otherCancel()
	if _, err := auth.access(otherCtx, "B", ""); err != nil {
		t.Fatalf("one account blocked another: %v", err)
	}
	close(f.release)
	if err := <-first; err != nil {
		t.Fatal(err)
	}
	t.Log("OBSERVED refresh_wait_deadline=true other_account_completed_while_first_blocked=true")
}

func TestCredentialFailureStopsDispatch(t *testing.T) {
	for _, scenario := range []string{"revoked", "store-failure", "store-conflict"} {
		t.Run(scenario, func(t *testing.T) {
			f := newFixture(t)
			ref := "A"
			if scenario == "revoked" {
				ref = "revoked"
			}
			_, transport, store, _ := setup(t, f, ref)
			var expected error
			switch scenario {
			case "revoked":
				expected = ErrLoginRequired
			case "store-conflict":
				expected = ErrStoreConflict
				store.failure = expected
			default:
				expected = errors.New("fixture persistence unavailable")
				store.failure = expected
			}
			_, err := transport.Generate(context.Background(), ref, input("normal", scenario))
			if !errors.Is(err, expected) || len(f.requests) != 0 {
				t.Fatalf("credential failure did not stop generation: %v", err)
			}
			t.Logf("OBSERVED scenario=%s generation_attempts=0 credential_error_returned=true", scenario)
		})
	}
}

func TestRedirectsDoNotReceiveCredentials(t *testing.T) {
	var mu sync.Mutex
	targetHits := 0
	target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		targetHits++
		mu.Unlock()
	}))
	defer target.Close()
	source := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Location", target.URL+"/unexpected")
		w.WriteHeader(307)
	}))
	defer source.Close()
	store := &memoryStore{
		tokens: map[string]Credential{"A": {AccessToken: "A.access.current", RefreshToken: "A.refresh.0", Expiry: time.Now().Add(time.Hour)}},
		saves:  map[string]int{},
	}
	auth, err := NewAuthProvider(store, map[string]Account{"A": {
		TokenURL: source.URL + "/token", BaseURL: source.URL,
		Project: "project-A", ClientID: "fixture-public-client", Client: &http.Client{},
	}})
	if err != nil {
		t.Fatal(err)
	}
	_, err = NewUpstreamTransport(auth).Generate(context.Background(), "A", input("normal", "redirect"))
	var status *HTTPError
	if !errors.As(err, &status) || status.Status != 307 {
		t.Fatalf("expected nonfollowed redirect: %v", err)
	}
	mu.Lock()
	defer mu.Unlock()
	if targetHits != 0 {
		t.Fatal("redirect target received a request")
	}
	t.Log("OBSERVED redirect_status=307 redirected_requests=0")
}

func TestOnlyLiteralLoopbackEndpointsAreAccepted(t *testing.T) {
	values := []string{
		"https://cloudcode-pa.googleapis.com", "http://localhost:8080", "http://127.0.0.1:8080/?x=1",
		"http://user:password@127.0.0.1:8080", "http://192.0.2.1:8080", "file:///fixture",
	}
	sort.Strings(values)
	for _, value := range values {
		if err := checkLoopbackURL(value); err == nil {
			t.Fatal("nonfixture endpoint accepted")
		}
	}
	for _, value := range []string{"http://127.0.0.1:8080", "http://[::1]:8080/token"} {
		if err := checkLoopbackURL(value); err != nil {
			t.Fatal(err)
		}
	}
	t.Log("OBSERVED rejected_endpoints=6 accepted_literal_loopback_endpoints=2")
}

func TestLate401UsesAlreadyRefreshedToken(t *testing.T) {
	f := newFixture(t)
	auth, _, store, _ := setup(t, f, "A")
	store.tokens["A"] = Credential{AccessToken: "A.access.stale", RefreshToken: "A.refresh.0", Expiry: time.Now().Add(time.Hour)}
	first, err := auth.access(context.Background(), "A", "A.access.stale")
	if err != nil {
		t.Fatal(err)
	}
	start := make(chan struct{})
	results := make(chan error, 16)
	for i := 0; i < 16; i++ {
		go func() {
			<-start
			credential, err := auth.access(context.Background(), "A", "A.access.stale")
			if err == nil && credential.Revision != first.Revision {
				err = errors.New("late 401 refreshed an already replaced token")
			}
			results <- err
		}()
	}
	close(start)
	for i := 0; i < 16; i++ {
		if err := <-results; err != nil {
			t.Fatal(err)
		}
	}
	if f.refresh["A"] != 1 {
		t.Fatal("stale responses caused redundant refreshes")
	}
	t.Log("OBSERVED delayed_401_callers=16 additional_refresh_calls=0")
}

func TestCanceledRefreshDoesNotPersistAndReleasesAccount(t *testing.T) {
	f := newFixture(t)
	auth, _, store, _ := setup(t, f, "blocked")
	ctx, cancel := context.WithCancel(context.Background())
	result := make(chan error, 1)
	go func() {
		_, err := auth.access(ctx, "blocked", "")
		result <- err
	}()
	select {
	case <-f.started:
	case <-time.After(3 * time.Second):
		t.Fatal("fixture refresh did not start")
	}
	cancel()
	select {
	case err := <-result:
		if !errors.Is(err, context.Canceled) {
			t.Fatalf("refresh not canceled: %v", err)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("refresh did not return after cancellation")
	}
	current, _ := store.Load(context.Background(), "blocked")
	if current.Revision != 0 {
		t.Fatal("canceled refresh persisted credentials")
	}
	close(f.release)
	nextCtx, nextCancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer nextCancel()
	if _, err := auth.access(nextCtx, "blocked", ""); err != nil {
		t.Fatalf("canceled leader retained the account gate: %v", err)
	}
	t.Log("OBSERVED canceled_refresh_persisted=false next_refresh_completed=true")
}

func TestSSEUTF8BoundAndTerminalState(t *testing.T) {
	for _, scenario := range []string{"utf8-split", "oversize-event"} {
		t.Run(scenario, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "text/event-stream")
				if scenario == "oversize-event" {
					for i := 0; i < 1025; i++ {
						fmt.Fprint(w, "data: "+strings.Repeat("x", 1024)+"\n")
					}
					fmt.Fprint(w, "\n")
					return
				}
				// Split a multibyte UTF-8 code point across flushed HTTP writes.
				raw := []byte("data: {\"text\":\"\u4f60\u597d\"}\r\n\r\ndata: [DONE]\n\n")
				at := bytes.Index(raw, []byte("\u4f60")) + 1
				w.Write(raw[:at])
				w.(http.Flusher).Flush()
				w.Write(raw[at:])
			}))
			defer server.Close()
			store := &memoryStore{
				tokens: map[string]Credential{"A": {AccessToken: "fixture", Expiry: time.Now().Add(time.Hour)}},
				saves:  map[string]int{},
			}
			auth, err := NewAuthProvider(store, map[string]Account{"A": {
				TokenURL: server.URL + "/token", BaseURL: server.URL,
				Project: "fixture-project", ClientID: "fixture-client", Client: &http.Client{},
			}})
			if err != nil {
				t.Fatal(err)
			}
			stream, err := NewUpstreamTransport(auth).Generate(context.Background(), "A", input("fixture", scenario))
			if err != nil {
				t.Fatal(err)
			}
			defer stream.Close()
			event, err := stream.Next()
			if scenario == "oversize-event" {
				if err == nil || !strings.Contains(err.Error(), "exceeds fixture limit") {
					t.Fatalf("oversize event was not rejected: %v", err)
				}
			} else {
				if err != nil || string(event.Data) != "{\"text\":\"\u4f60\u597d\"}" {
					t.Fatalf("UTF-8 split corrupted SSE: %v", err)
				}
				if _, err := stream.Next(); err != io.EOF {
					t.Fatal("DONE did not end stream")
				}
				if _, err := stream.Next(); err != io.EOF {
					t.Fatal("terminal state changed")
				}
			}
			t.Logf("OBSERVED sse_scenario=%s passed=true", scenario)
		})
	}
}
