package authtransport

import (
	"context"
	"errors"
	"fmt"
	"io"
	"testing"
	"time"
)

// retryAll binds the classifier the way ClassifyAPIErrorStrictMidStream does:
// strictMidStream is the constant 1 and assumeMidStream is the caller's own
// mid-stream check.
func retryAll() func(error) (bool, time.Duration) {
	return StreamRetryClassifier(func(err error) Classification {
		c, _ := ClassifyTransportStatus(err, false, true, IsMidStreamError(err))
		return c
	})
}

func midStream503() error {
	return &TransportError{HTTPStatus: 503, Message: "upstream reset", MidStream: true}
}

func newOrchestrator() *Orchestrator {
	return NewOrchestrator(ContinuationConfig{
		InitialMaxOutputTokens: 1000, MaxContinuationAttempts: 3, MaxMidStreamRetries: 2,
		MidStreamRetryBaseBackoff: 200 * time.Millisecond,
	})
}

func usage(prompt, cached, thoughts, candidates int32) CandidateInput {
	return CandidateInput{HasUsage: true, PromptTokens: prompt, CachedTokens: cached, ThoughtsTokens: thoughts, CandidatesTokens: candidates}
}

func TestHTTPStatusCanonicalCodes(t *testing.T) {
	want := map[int]int{
		400: CodeInvalidArgument, 401: CodeUnauthenticated, 403: CodePermissionDenied, 404: CodeNotFound,
		408: CodeDeadlineExceeded, 409: CodeAborted, 412: CodeFailedPrecondition, 429: CodeResourceExhausted,
		499: CodeCanceled, 500: CodeInternal, 501: CodeUnimplemented, 502: CodeUnavailable,
		503: CodeUnavailable, 504: CodeDeadlineExceeded, 418: CodeUnknown, 505: CodeUnknown,
	}
	for status, code := range want {
		if got := CodeForHTTPStatus(status); got != code {
			t.Errorf("status %d: code %d, want %d", status, got, code)
		}
	}
	for status, allowed := range map[int]bool{408: true, 429: true, 502: true, 503: true, 504: true, 500: true, 400: false, 401: false, 501: false} {
		if got := AllowsRateLimitExceededHTTPStatus(status, false); got != allowed {
			t.Errorf("status %d: allows %v", status, got)
		}
	}
	if AllowsRateLimitExceededHTTPStatus(500, true) {
		t.Fatal("strict mode must not allow HTTP 500")
	}
}

func TestTransportStatusClassification(t *testing.T) {
	cases := []struct {
		name   string
		err    error
		strict bool
		want   Classification
	}{
		{"4xx terminal", &TransportError{HTTPStatus: 400}, false, Classification{}},
		{"403 terminal", &TransportError{HTTPStatus: 403}, false, Classification{}},
		{"408 deadline", &TransportError{HTTPStatus: 408}, false, Classification{Retryable: true, Reason: ReasonDeadline}},
		{"429 overloaded", &TransportError{HTTPStatus: 429}, false, Classification{Retryable: true, Reason: ReasonOverloaded}},
		{"500 internal", &TransportError{HTTPStatus: 500}, false, Classification{Retryable: true, Reason: ReasonInternal}},
		{"500 strict", &TransportError{HTTPStatus: 500}, true, Classification{}},
		{"503 unreachable", &TransportError{HTTPStatus: 503}, false, Classification{Retryable: true, Reason: ReasonUnreachable}},
		{"503 rate limit reason", &TransportError{HTTPStatus: 503, Reasons: []string{"RATE_LIMIT_EXCEEDED"}}, false, Classification{Retryable: true, Reason: ReasonOverloaded}},
		{"mid-stream 503", midStream503(), false, Classification{Retryable: true, Reason: ReasonStreamInterrupted}},
		{"retry info raises delay", &TransportError{HTTPStatus: 503, RetryDelay: 7 * time.Second, HasRetryDelay: true}, false, Classification{Retryable: true, Reason: ReasonUnreachable, Delay: 7 * time.Second}},
		{"retry info above 240s", &TransportError{HTTPStatus: 503, RetryDelay: 241 * time.Second, HasRetryDelay: true}, false, Classification{}},
	}
	for _, c := range cases {
		got, handled := ClassifyTransportStatus(c.err, c.strict, false, false)
		if !handled || got != c.want {
			t.Errorf("%s: got %+v handled=%v, want %+v", c.name, got, handled, c.want)
		}
	}
	if _, handled := ClassifyTransportStatus(errors.New("plain"), false, false, false); handled {
		t.Fatal("non-transport errors must be left to the caller")
	}
	if got, _ := ClassifyTransportStatus(midStream503(), false, true, true); got.Reason != ReasonStreamInterrupted {
		t.Fatalf("strict mid-stream binding still reports an interrupted stream: %+v", got)
	}
	if got, _ := ClassifyTransportStatus(&TransportError{HTTPStatus: 500, MidStream: true}, true, true, true); got.Retryable {
		t.Fatalf("strict transport rejects mid-stream 500: %+v", got)
	}
}

func TestQuotaAndBudgetMessages(t *testing.T) {
	if !IsHardQuotaExhaustedMessage("Quota exceeded: requests PER DAY") || IsHardQuotaExhaustedMessage("try again soon") {
		t.Fatal("hard quota markers")
	}
	if !IsPlainText502Error("HTTP 502 Bad Gateway") || IsPlainText502Error("HTTP 503") {
		t.Fatal("plain text 502 markers")
	}
	exhausted := &TransportError{HTTPStatus: 400, Message: "max_output_tokens budget has already been exhausted"}
	if !IsContinuationBudgetExhaustedError(exhausted) {
		t.Fatal("budget exhaustion on InvalidArgument")
	}
	if IsContinuationBudgetExhaustedError(&TransportError{HTTPStatus: 503, Message: exhausted.Message}) {
		t.Fatal("budget exhaustion requires InvalidArgument or OutOfRange")
	}
	if IsContinuationBudgetExhaustedError(&TransportError{HTTPStatus: 400, Message: "max_output_tokens is invalid"}) {
		t.Fatal("both max_output_tokens markers are required")
	}
	if !IsContinuationBudgetExhaustedError(&TransportError{Code: CodeOutOfRange, Message: "The input token count exceeds the maximum number of tokens allowed"}) {
		t.Fatal("input token limit on OutOfRange")
	}
}

func TestStreamRetryClassifierRejectsQuotaAndTakesLargestDelay(t *testing.T) {
	classify := StreamRetryClassifier(func(error) Classification { return Classification{Retryable: true, Delay: 2 * time.Second} })
	if ok, _ := classify(&TransportError{HTTPStatus: 429}); ok {
		t.Fatal("RESOURCE_EXHAUSTED is never retried by the stream")
	}
	if ok, d := classify(&TransportError{HTTPStatus: 503, RetryDelay: 9 * time.Second, HasRetryDelay: true}); !ok || d != 9*time.Second {
		t.Fatalf("got %v %v", ok, d)
	}
	if ok, d := classify(&TransportError{HTTPStatus: 503, RetryDelay: time.Second, HasRetryDelay: true}); !ok || d != 2*time.Second {
		t.Fatalf("got %v %v", ok, d)
	}
}

func TestMidStreamBackoffBounds(t *testing.T) {
	low := func(int64) int64 { return 0 }
	high := func(n int64) int64 { return n - 1 }
	base := 200 * time.Millisecond
	for attempt, want := range map[int]time.Duration{0: 100 * time.Millisecond, 1: 100 * time.Millisecond, 2: 200 * time.Millisecond, 4: 800 * time.Millisecond, 9: 2500 * time.Millisecond} {
		if got := MidStreamRetryDelay(attempt, base, 0, low); got != want {
			t.Errorf("attempt %d low: %v, want %v", attempt, got, want)
		}
	}
	if got := MidStreamRetryDelay(20, base, 0, high); got >= maxBackoff || got < maxBackoff/2 {
		t.Fatalf("cap: %v", got)
	}
	if got := MidStreamRetryDelay(1, base, 3*time.Second, high); got != 3*time.Second {
		t.Fatalf("server delay floor: %v", got)
	}
	if got := MidStreamRetryDelay(3, 0, 0, high); got != 0 {
		t.Fatalf("zero base: %v", got)
	}
}

func TestMidStreamResumeCountsOnlyCheckpointedUsage(t *testing.T) {
	ctx := context.Background()
	o := newOrchestrator()
	first := usage(120, 20, 10, 100)
	first.ContinuationToken, first.HasContent = []byte("t1"), true
	if out := o.RecordCandidate(first); !out.Usage.CapturedInitialDetails || out.Usage.InputTokens != 100 || out.Usage.OutputTokens != 110 {
		t.Fatalf("first leg usage %+v", out.Usage)
	}
	d := o.EvaluateLegEnd(ctx, midStream503(), retryAll())
	if !d.Continue || !d.FromMidStreamError || o.MidStreamRetryCount() != 1 {
		t.Fatalf("decision %+v", d)
	}
	// The resumed leg restarts at the checkpoint and reports its own usage.
	second := usage(500, 50, 5, 40)
	second.ContinuationToken, second.HasContent = []byte("t2"), true
	out := o.RecordCandidate(second)
	want := UsageSnapshot{
		InputTokens: 100, CacheReadTokens: 20, PinnedPromptTokenCount: 120, PinnedCachedContentTokenCount: 20,
		ThinkingOutputTokens: 15, ResponseOutputTokens: 140, OutputTokens: 155, TotalTokenCount: 275, ReuseInitialDetails: true,
	}
	if out.Usage != want {
		t.Fatalf("resumed usage %+v, want %+v", out.Usage, want)
	}
	if o.MidStreamRetryCount() != 0 {
		t.Fatal("a new checkpoint token resets the mid-stream retry budget")
	}
	if d := o.EvaluateLegEnd(ctx, io.EOF, retryAll()); d != (LegDecision{}) {
		t.Fatalf("clean end %+v", d)
	}
	if last, ok := o.LastUsage(); !ok || last != want {
		t.Fatal("usage is a cumulative snapshot; consumers must replace, not add")
	}
}

func TestUncheckpointedOutputIsNotResumed(t *testing.T) {
	o := newOrchestrator()
	first := usage(10, 0, 0, 5)
	first.ContinuationToken, first.HasContent = []byte("t1"), true
	o.RecordCandidate(first)
	o.RecordCandidate(CandidateInput{HasContent: true})
	d := o.EvaluateLegEnd(context.Background(), midStream503(), retryAll())
	if d.Continue || d.Err == nil {
		t.Fatalf("output after the checkpoint would be duplicated: %+v", d)
	}
}

func TestResumeRejections(t *testing.T) {
	setup := func() *Orchestrator {
		o := newOrchestrator()
		in := usage(10, 0, 0, 5)
		in.ContinuationToken, in.HasContent = []byte("t1"), true
		o.RecordCandidate(in)
		return o
	}
	canceled, cancel := context.WithCancel(context.Background())
	cancel()
	cases := []struct {
		name string
		ctx  context.Context
		err  error
	}{
		{"context canceled", canceled, midStream503()},
		{"canceled error", context.Background(), fmt.Errorf("wrapped: %w", context.Canceled)},
		{"resource exhausted", context.Background(), &TransportError{HTTPStatus: 429, MidStream: true}},
		{"terminal 4xx", context.Background(), &TransportError{HTTPStatus: 400, MidStream: true}},
		{"delay above 60s", context.Background(), &TransportError{HTTPStatus: 503, MidStream: true, RetryDelay: 61 * time.Second, HasRetryDelay: true}},
	}
	for _, c := range cases {
		if d := setup().EvaluateLegEnd(c.ctx, c.err, retryAll()); d.Continue || d.Err == nil {
			t.Errorf("%s: %+v", c.name, d)
		}
	}
	if d := setup().EvaluateLegEnd(context.Background(), &TransportError{HTTPStatus: 503, MidStream: true, RetryDelay: 60 * time.Second, HasRetryDelay: true}, retryAll()); !d.Continue || d.Delay != 60*time.Second {
		t.Fatalf("60s is still accepted: %+v", d)
	}
	o := setup()
	for i := 0; i < 2; i++ {
		if d := o.EvaluateLegEnd(context.Background(), midStream503(), retryAll()); !d.Continue {
			t.Fatalf("retry %d: %+v", i, d)
		}
	}
	if d := o.EvaluateLegEnd(context.Background(), midStream503(), retryAll()); d.Continue {
		t.Fatal("MaxMidStreamRetries without a new checkpoint")
	}
}

func TestEOFOnResumedLegWithoutCandidateResurfacesError(t *testing.T) {
	o := NewOrchestrator(ContinuationConfig{MaxContinuationAttempts: 3, MaxMidStreamRetries: 1})
	in := usage(10, 0, 0, 5)
	in.ContinuationToken, in.HasContent = []byte("t1"), true
	o.RecordCandidate(in)
	cause := midStream503()
	if d := o.EvaluateLegEnd(context.Background(), cause, retryAll()); !d.Continue {
		t.Fatalf("first resume %+v", d)
	}
	d := o.EvaluateLegEnd(context.Background(), io.EOF, retryAll())
	if d.Continue || d.Err != cause {
		t.Fatalf("empty resumed leg must not end cleanly: %+v", d)
	}
}

func TestMaxTokensContinuationAndSuppression(t *testing.T) {
	ctx := context.Background()
	o := newOrchestrator()
	in := usage(30, 0, 20, 200)
	in.ContinuationToken, in.HasContent, in.FinishReason = []byte("t1"), true, FinishMaxTokens
	if out := o.RecordCandidate(in); !out.SuppressFinishReason {
		t.Fatal("continuable MAX_TOKENS is hidden from the client")
	}
	if d := o.EvaluateLegEnd(ctx, io.EOF, retryAll()); !d.Continue || d.FromMidStreamError {
		t.Fatalf("decision %+v", d)
	}
	next := usage(400, 0, 0, 50)
	next.ContinuationToken, next.HasContent = []byte("t2"), true
	if out := o.RecordCandidate(next); out.Usage.OutputTokens != 270 || out.Usage.InputTokens != 30 {
		t.Fatalf("full prior leg is carried over: %+v", out.Usage)
	}
}

func TestOutputBudgetStopsContinuation(t *testing.T) {
	o := NewOrchestrator(ContinuationConfig{InitialMaxOutputTokens: 220, MaxContinuationAttempts: 3, MaxMidStreamRetries: 2})
	in := usage(30, 0, 20, 200)
	in.ContinuationToken, in.HasContent, in.FinishReason = []byte("t1"), true, FinishMaxTokens
	if out := o.RecordCandidate(in); out.SuppressFinishReason {
		t.Fatal("budget reached: MAX_TOKENS passes through")
	}
	if d := o.EvaluateLegEnd(context.Background(), io.EOF, retryAll()); d != (LegDecision{}) {
		t.Fatalf("decision %+v", d)
	}
}

func TestBudgetExhaustedAfterContinuationEmitsSyntheticMaxTokens(t *testing.T) {
	ctx := context.Background()
	o := newOrchestrator()
	in := usage(30, 0, 0, 100)
	in.ContinuationToken, in.HasContent, in.FinishReason = []byte("t1"), true, FinishMaxTokens
	o.RecordCandidate(in)
	o.EvaluateLegEnd(ctx, io.EOF, retryAll())
	exhausted := &TransportError{HTTPStatus: 400, Message: "max_output_tokens has already been exhausted"}
	if d := o.EvaluateLegEnd(ctx, exhausted, retryAll()); !d.EmitSyntheticMaxTokens || d.Err != nil {
		t.Fatalf("decision %+v", d)
	}
	if d := newOrchestrator().EvaluateLegEnd(ctx, exhausted, retryAll()); d.EmitSyntheticMaxTokens || d.Err == nil {
		t.Fatalf("first leg budget errors surface: %+v", d)
	}
}
