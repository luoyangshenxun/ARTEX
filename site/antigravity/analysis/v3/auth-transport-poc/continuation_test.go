package authtransport

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"sync"
	"testing"
	"time"
)

const baseRequest = `{"contents":[{"role":"user","parts":[{"text":"hi"}]}],"tools":[{"functionDeclarations":[{"name":"t"}]}],` +
	`"systemInstruction":{"parts":[{"text":"sys"}]},"generationConfig":{"maxOutputTokens":1000}}`

func sseChunk(text, token, finish string, prompt, thoughts, candidates int) string {
	candidate := map[string]any{"content": map[string]any{"role": "model", "parts": []any{map[string]any{"text": text}}}}
	if token != "" {
		candidate["continuationToken"] = []byte(token)
	}
	if finish != "" {
		candidate["finishReason"] = finish
	}
	body, _ := json.Marshal(map[string]any{"response": map[string]any{
		"candidates":    []any{candidate},
		"usageMetadata": map[string]any{"promptTokenCount": prompt, "thoughtsTokenCount": thoughts, "candidatesTokenCount": candidates},
	}})
	return "data: " + string(body) + "\n\n"
}

type legLog struct {
	mu       sync.Mutex
	ids      []string
	requests []map[string]json.RawMessage
}

func (l *legLog) record(id string, request json.RawMessage) int {
	var fields map[string]json.RawMessage
	_ = json.Unmarshal(request, &fields)
	l.mu.Lock()
	defer l.mu.Unlock()
	l.ids = append(l.ids, id)
	l.requests = append(l.requests, fields)
	return len(l.ids) - 1
}

func continuationSetup(t *testing.T, legs ...func(w http.ResponseWriter)) (LegOpener, *legLog) {
	t.Helper()
	f := newFixture(t)
	log := &legLog{}
	f.generate = func(w http.ResponseWriter, id string, request json.RawMessage) {
		n := log.record(id, request)
		if n >= len(legs) {
			http.Error(w, "unexpected leg", 500)
			return
		}
		legs[n](w)
	}
	_, transport, _, _ := setup(t, f, "alpha")
	open := func(ctx context.Context, id string, request json.RawMessage) (EventStream, error) {
		return transport.Generate(ctx, "alpha", Input{RequestID: id, Model: "m", Request: request})
	}
	return open, log
}

func writeSSE(w http.ResponseWriter, chunks ...string) {
	w.Header().Set("Content-Type", "text/event-stream")
	w.WriteHeader(200)
	for _, chunk := range chunks {
		fmt.Fprint(w, chunk)
		w.(http.Flusher).Flush()
	}
}

func idSequence() func() string {
	n := 0
	return func() string { n++; return fmt.Sprintf("workspace/leg-%d", n) }
}

func drain(t *testing.T, s *ContinuationStream) ([]ContinuationChunk, error) {
	t.Helper()
	var chunks []ContinuationChunk
	for {
		chunk, err := s.Next()
		if err != nil {
			return chunks, err
		}
		chunks = append(chunks, chunk)
		if chunk.Synthetic {
			return chunks, nil
		}
	}
}

func visibleFinishes(chunks []ContinuationChunk) []FinishReasonKind {
	var out []FinishReasonKind
	for _, c := range chunks {
		if c.FinishReason != FinishNone && !c.Suppressed {
			out = append(out, c.FinishReason)
		}
	}
	return out
}

func continuationOptions(sleeps *[]time.Duration) ContinuationOptions {
	return ContinuationOptions{
		Config:        ContinuationConfig{MaxContinuationAttempts: 32, MaxMidStreamRetries: 3, MidStreamRetryBaseBackoff: 400 * time.Millisecond},
		NextRequestID: idSequence(), Classify: retryAll(), Jitter: func(int64) int64 { return 0 },
		Sleep: func(_ context.Context, d time.Duration) error { *sleeps = append(*sleeps, d); return nil },
	}
}

func TestFinishReasonAndCandidateMapping(t *testing.T) {
	for raw, want := range map[string]FinishReasonKind{
		`"MAX_TOKENS"`: FinishMaxTokens, `"CONTINUATION"`: FinishContinuation, `2`: FinishMaxTokens, `18`: FinishContinuation,
		`"STOP"`: FinishOther, `1`: FinishOther, `"FINISH_REASON_UNSPECIFIED"`: FinishNone, `0`: FinishNone, ``: FinishNone,
	} {
		if got := finishReasonKind(json.RawMessage(raw)); got != want {
			t.Errorf("%s: %d, want %d", raw, got, want)
		}
	}
	in, ok, err := CandidateFromResponse([]byte(`{"response":{"candidates":[{"content":{"parts":[{"text":"","thought":true,"thoughtSignature":"c2ln"}]},`+
		`"continuationToken":"dDE="}],"usageMetadata":{"promptTokenCount":9,"cachedContentTokenCount":4,"thoughtsTokenCount":2,"candidatesTokenCount":3}}}`), false)
	if err != nil || !ok || in.HasContent || string(in.ContinuationToken) != "t1" || !in.HasUsage ||
		in.PromptTokens != 9 || in.CachedTokens != 4 || in.ThoughtsTokens != 2 || in.CandidatesTokens != 3 {
		t.Fatalf("empty thought part: %+v %v %v", in, ok, err)
	}
	if in, _, _ := CandidateFromResponse([]byte(`{"response":{"candidates":[{"content":{"parts":[{"functionCall":{"name":"t"}}]}}]}}`), false); !in.HasContent {
		t.Fatal("function call part is content")
	}
	if in, ok, _ := CandidateFromResponse([]byte(`{"response":{"promptFeedback":{"blockReason":"SAFETY"}}}`), false); !ok || !in.HasContent || in.FinishReason != FinishOther {
		t.Fatalf("blocked prompt: %+v", in)
	}
	if _, ok, _ := CandidateFromResponse([]byte(`{"response":{"usageMetadata":{"promptTokenCount":1}}}`), false); ok {
		t.Fatal("usage-only chunk before any candidate is not recorded")
	}
}

func TestCloneRequestKeepsContextAndSetsToken(t *testing.T) {
	clone, err := CloneRequestWithContinuationToken(json.RawMessage(baseRequest), []byte("t1"))
	if err != nil {
		t.Fatal(err)
	}
	var fields, base map[string]json.RawMessage
	_ = json.Unmarshal(clone, &fields)
	_ = json.Unmarshal([]byte(baseRequest), &base)
	for key, value := range base {
		if string(fields[key]) != string(value) {
			t.Errorf("%s changed: %s", key, fields[key])
		}
	}
	if string(fields["continuationToken"]) != `"dDE="` {
		t.Fatalf("token %s", fields["continuationToken"])
	}
}

func TestServerContinuationSpansLegsWithCumulativeUsage(t *testing.T) {
	open, log := continuationSetup(t,
		func(w http.ResponseWriter) {
			writeSSE(w, sseChunk("a", "", "", 100, 5, 10), sseChunk("b", "t1", "CONTINUATION", 100, 8, 20))
		},
		func(w http.ResponseWriter) {
			writeSSE(w, sseChunk("c", "t2", "STOP", 140, 2, 7))
		},
	)
	var sleeps []time.Duration
	s, err := OpenContinuationStream(context.Background(), "workspace/leg-0", json.RawMessage(baseRequest), open, continuationOptions(&sleeps))
	if err != nil {
		t.Fatal(err)
	}
	chunks, err := drain(t, s)
	if err != io.EOF || len(chunks) != 3 {
		t.Fatalf("chunks=%d err=%v", len(chunks), err)
	}
	if !chunks[1].Suppressed || chunks[1].FinishReason != FinishContinuation {
		t.Fatalf("CONTINUATION is hidden: %+v", chunks[1])
	}
	if got := visibleFinishes(chunks); len(got) != 1 || got[0] != FinishOther {
		t.Fatalf("visible finishes %v", got)
	}
	last := chunks[2].Usage
	if last.InputTokens != 100 || last.ThinkingOutputTokens != 10 || last.ResponseOutputTokens != 27 || !last.ReuseInitialDetails {
		t.Fatalf("usage %+v", last)
	}
	if len(sleeps) != 0 {
		t.Fatalf("server-driven continuation does not back off: %v", sleeps)
	}
	if len(log.ids) != 2 || log.ids[0] == log.ids[1] {
		t.Fatalf("leg IDs %v", log.ids)
	}
	if _, ok := log.requests[0]["continuationToken"]; ok {
		t.Fatal("first leg has no token")
	}
	second := log.requests[1]
	if string(second["continuationToken"]) != `"dDE="` || string(second["contents"]) != string(log.requests[0]["contents"]) ||
		string(second["tools"]) != string(log.requests[0]["tools"]) || string(second["systemInstruction"]) != string(log.requests[0]["systemInstruction"]) {
		t.Fatalf("second leg request %v", second)
	}
}

func TestMidStreamCutResumesFromCheckpoint(t *testing.T) {
	open, log := continuationSetup(t,
		func(w http.ResponseWriter) {
			writeSSE(w, sseChunk("a", "t1", "", 50, 0, 30), `data: {"response":`)
		},
		func(w http.ResponseWriter) {
			writeSSE(w, sseChunk("b", "t2", "STOP", 90, 0, 12))
		},
	)
	var sleeps []time.Duration
	s, err := OpenContinuationStream(context.Background(), "workspace/leg-0", json.RawMessage(baseRequest), open, continuationOptions(&sleeps))
	if err != nil {
		t.Fatal(err)
	}
	chunks, err := drain(t, s)
	if err != io.EOF || len(chunks) != 2 || chunks[1].Leg != 1 {
		t.Fatalf("chunks=%+v err=%v", chunks, err)
	}
	if u := chunks[1].Usage; u.InputTokens != 50 || u.ResponseOutputTokens != 42 {
		t.Fatalf("resumed usage is not double counted: %+v", u)
	}
	if len(sleeps) != 1 || sleeps[0] != 200*time.Millisecond {
		t.Fatalf("backoff %v", sleeps)
	}
	if string(log.requests[1]["continuationToken"]) != `"dDE="` {
		t.Fatal("resume carries the checkpoint token")
	}
}

func TestMidStreamCutAfterUncheckpointedOutputFails(t *testing.T) {
	open, log := continuationSetup(t, func(w http.ResponseWriter) {
		writeSSE(w, sseChunk("a", "t1", "", 50, 0, 30), sseChunk("b", "", "", 50, 0, 40), `data: {"response":`)
	})
	var sleeps []time.Duration
	s, _ := OpenContinuationStream(context.Background(), "workspace/leg-0", json.RawMessage(baseRequest), open, continuationOptions(&sleeps))
	if _, err := drain(t, s); err == nil || err == io.EOF {
		t.Fatalf("expected the stream error, got %v", err)
	}
	if len(log.ids) != 1 {
		t.Fatal("output after the checkpoint is never replayed")
	}
}

func TestContinuationLegDialRetryKeepsToken(t *testing.T) {
	open, log := continuationSetup(t,
		func(w http.ResponseWriter) { writeSSE(w, sseChunk("a", "t1", "MAX_TOKENS", 10, 0, 5)) },
		func(w http.ResponseWriter) { w.Header().Set("Content-Type", "application/json"); w.WriteHeader(503) },
		func(w http.ResponseWriter) { writeSSE(w, sseChunk("b", "t2", "STOP", 10, 0, 3)) },
	)
	var sleeps []time.Duration
	s, _ := OpenContinuationStream(context.Background(), "workspace/leg-0", json.RawMessage(baseRequest), open, continuationOptions(&sleeps))
	chunks, err := drain(t, s)
	if err != io.EOF || len(chunks) != 2 {
		t.Fatalf("chunks=%d err=%v", len(chunks), err)
	}
	if len(log.ids) != 3 || string(log.requests[2]["continuationToken"]) != `"dDE="` {
		t.Fatalf("legs %v", log.ids)
	}
	if len(sleeps) != 1 || s.Orchestrator().continuationCount != 1 {
		t.Fatalf("dial retry backs off once and does not count as a continuation: sleeps=%v count=%d", sleeps, s.Orchestrator().continuationCount)
	}
	if u := chunks[1].Usage; u.ResponseOutputTokens != 8 {
		t.Fatalf("usage %+v", u)
	}
}

func TestBudgetExhaustedOnContinuationLegEndsWithSyntheticMaxTokens(t *testing.T) {
	legs := 0
	open := func(ctx context.Context, id string, request json.RawMessage) (EventStream, error) {
		legs++
		if legs == 1 {
			return &scriptedStream{events: []string{sseChunk("a", "t1", "MAX_TOKENS", 10, 0, 5)}}, nil
		}
		return nil, &TransportError{HTTPStatus: 400, Message: "max_output_tokens has already been exhausted"}
	}
	var sleeps []time.Duration
	s, _ := OpenContinuationStream(context.Background(), "workspace/leg-0", json.RawMessage(baseRequest), open, continuationOptions(&sleeps))
	chunks, err := drain(t, s)
	if err != nil || len(chunks) != 2 || !chunks[1].Synthetic || chunks[1].FinishReason != FinishMaxTokens || chunks[1].Usage.ResponseOutputTokens != 5 {
		t.Fatalf("chunks=%+v err=%v", chunks, err)
	}
}

func TestOutputBudgetLetsMaxTokensThrough(t *testing.T) {
	open, log := continuationSetup(t, func(w http.ResponseWriter) {
		writeSSE(w, sseChunk("a", "t1", "MAX_TOKENS", 10, 0, 300))
	})
	opts := continuationOptions(new([]time.Duration))
	opts.Config.InitialMaxOutputTokens = 300
	s, _ := OpenContinuationStream(context.Background(), "workspace/leg-0", json.RawMessage(baseRequest), open, opts)
	chunks, err := drain(t, s)
	if err != io.EOF || len(log.ids) != 1 {
		t.Fatalf("err=%v legs=%d", err, len(log.ids))
	}
	if got := visibleFinishes(chunks); len(got) != 1 || got[0] != FinishMaxTokens {
		t.Fatalf("visible %v", got)
	}
}

type scriptedStream struct {
	events []string
	n      int
}

func (s *scriptedStream) Next() (Event, error) {
	if s.n >= len(s.events) {
		return Event{}, io.EOF
	}
	data := s.events[s.n][len("data: ") : len(s.events[s.n])-2]
	s.n++
	return Event{Data: []byte(data)}, nil
}

func (s *scriptedStream) Close() error { return nil }
