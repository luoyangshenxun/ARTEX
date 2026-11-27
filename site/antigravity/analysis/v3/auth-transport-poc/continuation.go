package authtransport

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"math/rand"
	"time"
)

// Multi-leg stream reconstructed from C3 ccpaWireAdapter.processResponse,
// cloneCCPARequestWithContinuationToken and Stream.tryContinueStream; see
// cli-continuation-stream.md. Fixture only, not the official implementation.

type EventStream interface {
	Next() (Event, error)
	Close() error
}

// LegOpener sends one streamGenerateContent leg with the given outer requestId
// and inner request JSON.
type LegOpener func(ctx context.Context, requestID string, request json.RawMessage) (EventStream, error)

type wirePart map[string]json.RawMessage

// partDataKeys are the non-text members of the Part.Data oneof; thought and
// thoughtSignature are separate Part fields and do not count as content.
var partDataKeys = map[string]bool{
	"inlineData": true, "fileData": true, "functionCall": true, "functionResponse": true,
	"executableCode": true, "codeExecutionResult": true,
}

type wireCandidate struct {
	Content *struct {
		Parts []wirePart `json:"parts"`
	} `json:"content"`
	FinishReason      json.RawMessage `json:"finishReason"`
	ContinuationToken []byte          `json:"continuationToken"`
}

type wireUsage struct {
	PromptTokenCount        int32 `json:"promptTokenCount"`
	CandidatesTokenCount    int32 `json:"candidatesTokenCount"`
	ThoughtsTokenCount      int32 `json:"thoughtsTokenCount"`
	CachedContentTokenCount int32 `json:"cachedContentTokenCount"`
}

type wireResponse struct {
	Response struct {
		Candidates     []wireCandidate `json:"candidates"`
		UsageMetadata  *wireUsage      `json:"usageMetadata"`
		PromptFeedback *struct {
			BlockReason json.RawMessage `json:"blockReason"`
		} `json:"promptFeedback"`
	} `json:"response"`
}

// finishReasonKind accepts protojson enum names or numbers.
func finishReasonKind(raw json.RawMessage) FinishReasonKind {
	var name string
	var number int
	switch {
	case len(raw) == 0 || string(raw) == "null":
		return FinishNone
	case json.Unmarshal(raw, &number) == nil:
	case json.Unmarshal(raw, &name) == nil:
		number = map[string]int{"FINISH_REASON_UNSPECIFIED": 0, "MAX_TOKENS": 2, "CONTINUATION": 18}[name]
		if number == 0 && name != "" && name != "FINISH_REASON_UNSPECIFIED" {
			number = -1
		}
	default:
		number = -1
	}
	switch number {
	case 0:
		return FinishNone
	case 2:
		return FinishMaxTokens
	case 18:
		return FinishContinuation
	}
	return FinishOther
}

func nonEmptyEnum(raw json.RawMessage) bool {
	if len(raw) == 0 || string(raw) == "null" || string(raw) == "0" {
		return false
	}
	var name string
	return json.Unmarshal(raw, &name) != nil || name != "" && name != "BLOCKED_REASON_UNSPECIFIED"
}

func (u *wireUsage) apply(in *CandidateInput) {
	if u == nil {
		return
	}
	in.HasUsage = true
	in.PromptTokens, in.CachedTokens = u.PromptTokenCount, u.CachedContentTokenCount
	in.ThoughtsTokens, in.CandidatesTokens = u.ThoughtsTokenCount, u.CandidatesTokenCount
}

// CandidateFromResponse mirrors processResponse: only Candidates[0] is read,
// and content counts when any part is non-text or has non-empty text.
func CandidateFromResponse(data []byte, sawCandidate bool) (CandidateInput, bool, error) {
	var resp wireResponse
	if err := json.Unmarshal(data, &resp); err != nil {
		return CandidateInput{}, false, err
	}
	var in CandidateInput
	r := resp.Response
	if len(r.Candidates) == 0 {
		blocked := r.PromptFeedback != nil && nonEmptyEnum(r.PromptFeedback.BlockReason)
		switch {
		case blocked:
			in.HasContent, in.FinishReason = true, FinishOther
		case r.UsageMetadata == nil || !sawCandidate:
			return CandidateInput{}, false, nil
		}
		r.UsageMetadata.apply(&in)
		return in, true, nil
	}
	c := r.Candidates[0]
	in.ContinuationToken = c.ContinuationToken
	in.FinishReason = finishReasonKind(c.FinishReason)
	if c.Content != nil {
		for _, part := range c.Content.Parts {
			for key, value := range part {
				var text string
				if key == "text" && json.Unmarshal(value, &text) == nil && text != "" || partDataKeys[key] {
					in.HasContent = true
				}
			}
		}
	}
	r.UsageMetadata.apply(&in)
	return in, true, nil
}

// CloneRequestWithContinuationToken keeps every inner field (contents, tools,
// systemInstruction, generationConfig, ...) and replaces continuationToken.
func CloneRequestWithContinuationToken(request json.RawMessage, token []byte) (json.RawMessage, error) {
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(request, &fields); err != nil {
		return nil, err
	}
	encoded, err := json.Marshal(token)
	if err != nil {
		return nil, err
	}
	fields["continuationToken"] = encoded
	return json.Marshal(fields)
}

// AsContinuationError converts fixture transport errors into the classifier's
// TransportError. Mid-stream read failures become Unavailable mid-stream
// errors; that mapping is a fixture assumption, not recovered from C3.
func AsContinuationError(err error, midStream bool) error {
	var httpErr *HTTPError
	switch {
	case err == nil || errors.Is(err, io.EOF) || errors.Is(err, context.Canceled):
		return err
	case errors.As(err, &httpErr):
		return &TransportError{HTTPStatus: httpErr.Status, Message: err.Error(), MidStream: midStream, Cause: err}
	case asTransportError(err) != nil:
		return err
	}
	return &TransportError{Code: CodeUnavailable, Message: err.Error(), MidStream: midStream, Cause: err}
}

type ContinuationChunk struct {
	Data         []byte // raw upstream event; nil for a synthetic end
	FinishReason FinishReasonKind
	Suppressed   bool
	Synthetic    bool
	HasUsage     bool
	Usage        UsageSnapshot
	Leg          int
}

type ContinuationStream struct {
	ctx      context.Context
	cfg      ContinuationConfig
	request  json.RawMessage
	nextID   func() string
	open     LegOpener
	classify func(error) (bool, time.Duration)
	jitter   func(n int64) int64
	sleep    func(context.Context, time.Duration) error
	orch     *Orchestrator
	current  EventStream
	leg      int
	done     bool
}

type ContinuationOptions struct {
	Config        ContinuationConfig
	NextRequestID func() string
	Classify      func(error) (bool, time.Duration)
	Jitter        func(n int64) int64
	Sleep         func(context.Context, time.Duration) error
}

func sleepContext(ctx context.Context, d time.Duration) error {
	if d <= 0 {
		return ctx.Err()
	}
	timer := time.NewTimer(d)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-timer.C:
		return nil
	}
}

// OpenContinuationStream opens the first leg; its dial error is returned as is.
func OpenContinuationStream(ctx context.Context, firstRequestID string, request json.RawMessage, open LegOpener, opts ContinuationOptions) (*ContinuationStream, error) {
	if opts.NextRequestID == nil || open == nil {
		return nil, errors.New("next request ID and leg opener are required")
	}
	s := &ContinuationStream{
		ctx: ctx, cfg: opts.Config, request: request, nextID: opts.NextRequestID, open: open,
		classify: opts.Classify, jitter: opts.Jitter, sleep: opts.Sleep, orch: NewOrchestrator(opts.Config),
	}
	if s.jitter == nil {
		s.jitter = rand.Int63n
	}
	if s.sleep == nil {
		s.sleep = sleepContext
	}
	first, err := open(ctx, firstRequestID, request)
	if err != nil {
		return nil, err
	}
	s.current = first
	return s, nil
}

func (s *ContinuationStream) Orchestrator() *Orchestrator { return s.orch }

func (s *ContinuationStream) Close() error {
	s.done = true
	if s.current != nil {
		return s.current.Close()
	}
	return nil
}

func (s *ContinuationStream) synthetic() ContinuationChunk {
	s.done = true
	usage, ok := s.orch.LastUsage()
	return ContinuationChunk{FinishReason: FinishMaxTokens, Synthetic: true, HasUsage: ok, Usage: usage, Leg: s.leg}
}

// Next returns upstream chunks across legs. Continuable finish reasons are
// reported as Suppressed; the stream ends with io.EOF or a synthetic MAX_TOKENS.
func (s *ContinuationStream) Next() (ContinuationChunk, error) {
	for !s.done {
		event, err := s.current.Next()
		if err == nil {
			in, ok, decodeErr := CandidateFromResponse(event.Data, s.orch.leg.sawCandidate)
			if decodeErr != nil {
				s.Close()
				return ContinuationChunk{}, decodeErr
			}
			chunk := ContinuationChunk{Data: event.Data, Leg: s.leg}
			if ok {
				out := s.orch.RecordCandidate(in)
				chunk.FinishReason, chunk.Suppressed = in.FinishReason, out.SuppressFinishReason
				chunk.HasUsage, chunk.Usage = out.HasUsage, out.Usage
			}
			return chunk, nil
		}
		s.current.Close()
		decision := s.orch.EvaluateLegEnd(s.ctx, AsContinuationError(err, true), s.classify)
		for {
			switch {
			case decision.EmitSyntheticMaxTokens:
				return s.synthetic(), nil
			case decision.Err != nil:
				s.done = true
				return ContinuationChunk{}, decision.Err
			case !decision.Continue:
				s.done = true
				return ContinuationChunk{}, io.EOF
			}
			if decision.FromMidStreamError {
				wait := MidStreamRetryDelay(s.orch.midStreamRetryCount, s.orch.midStreamRetryBaseBackoff, decision.Delay, s.jitter)
				if err := s.sleep(s.ctx, wait); err != nil {
					s.done = true
					return ContinuationChunk{}, err
				}
			}
			next, err := CloneRequestWithContinuationToken(s.request, s.orch.ContinuationToken())
			if err != nil {
				s.done = true
				return ContinuationChunk{}, err
			}
			leg, err := s.open(s.ctx, s.nextID(), next)
			if err == nil {
				s.current = leg
				s.leg++
				break
			}
			decision = s.orch.EvaluateDialError(s.ctx, AsContinuationError(err, false), s.classify)
		}
	}
	return ContinuationChunk{}, io.EOF
}
