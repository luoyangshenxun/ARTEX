package authtransport

import (
	"bytes"
	"context"
	"errors"
	"io"
	"strings"
	"time"
)

// Rules below are reconstructed from C3 continuation/transports machine code
// (see cli-retry-contract.md). Field names follow the C3 runtime type
// descriptors; this is an isolated fixture, not the official implementation.

const (
	CodeOK                 = 0
	CodeCanceled           = 1
	CodeUnknown            = 2
	CodeInvalidArgument    = 3
	CodeDeadlineExceeded   = 4
	CodeNotFound           = 5
	CodePermissionDenied   = 7
	CodeResourceExhausted  = 8
	CodeFailedPrecondition = 9
	CodeAborted            = 10
	CodeOutOfRange         = 11
	CodeUnimplemented      = 12
	CodeInternal           = 13
	CodeUnavailable        = 14
	CodeUnauthenticated    = 16
)

const (
	maxResumeDelay    = 60 * time.Second  // canResumeOnError imm 0xdf8475800
	maxRetryInfoDelay = 240 * time.Second // applyRetryDelay imm 0x37e11d6000
	maxBackoff        = 5 * time.Second   // sleepForMidStreamRetry imm 0x12a05f200
	maxBackoffShift   = 6
)

const (
	ReasonStreamInterrupted = "The stream was interrupted. Please continue the task you were working on."
	ReasonDeadline          = "Shorten your output to avoid hitting the context deadline timeout again. If you've failed multiple times, generate an even shorter output."
	ReasonOverloaded        = "The model API is currently overloaded and may experience intermittent errors."
	ReasonInternal          = "The model encountered an internal error."
	ReasonUnreachable       = "The model is currently unreachable."
)

type TransportError struct {
	HTTPStatus    int
	Code          int // canonical code; derived from HTTPStatus when zero
	Message       string
	RetryDelay    time.Duration
	HasRetryDelay bool
	Reasons       []string // google.rpc.ErrorInfo reasons
	MidStream     bool
	Cause         error
}

func (e *TransportError) Error() string { return e.Message }
func (e *TransportError) Unwrap() error { return e.Cause }

func (e *TransportError) CanonicalCode() int {
	if e.Code != CodeOK {
		return e.Code
	}
	return CodeForHTTPStatus(e.HTTPStatus)
}

// CodeForHTTPStatus is the switch inlined in AllowsRateLimitExceededHTTPStatus
// and (*TransportError).CanonicalCode.
func CodeForHTTPStatus(status int) int {
	switch status {
	case 400:
		return CodeInvalidArgument
	case 401:
		return CodeUnauthenticated
	case 403:
		return CodePermissionDenied
	case 404:
		return CodeNotFound
	case 408, 504:
		return CodeDeadlineExceeded
	case 409:
		return CodeAborted
	case 412:
		return CodeFailedPrecondition
	case 429:
		return CodeResourceExhausted
	case 499:
		return CodeCanceled
	case 500:
		return CodeInternal
	case 501:
		return CodeUnimplemented
	case 502, 503:
		return CodeUnavailable
	}
	return CodeUnknown
}

func AllowsRateLimitExceededHTTPStatus(status int, strict bool) bool {
	switch CodeForHTTPStatus(status) {
	case CodeDeadlineExceeded, CodeResourceExhausted, CodeUnavailable:
		return true
	case CodeInternal:
		return !strict
	}
	return false
}

func asTransportError(err error) *TransportError {
	var te *TransportError
	if errors.As(err, &te) && te != nil {
		return te
	}
	return nil
}

func IsResourceExhaustedError(err error) bool {
	te := asTransportError(err)
	return te != nil && te.CanonicalCode() == CodeResourceExhausted
}

func IsMidStreamError(err error) bool {
	te := asTransportError(err)
	return te != nil && (te.MidStream || IsMidStreamError(te.Cause))
}

func ExtractRetryDelay(err error) (time.Duration, bool) {
	if te := asTransportError(err); te != nil && te.HasRetryDelay {
		return te.RetryDelay, true
	}
	return 0, false
}

func hasErrorInfoReason(err error, reason string) bool {
	if te := asTransportError(err); te != nil {
		for _, r := range te.Reasons {
			if r == reason {
				return true
			}
		}
	}
	return false
}

func containsAny(s string, needles ...string) bool {
	for _, n := range needles {
		if strings.Contains(s, n) {
			return true
		}
	}
	return false
}

func IsHardQuotaExhaustedMessage(msg string) bool {
	return containsAny(strings.ToLower(msg), "per day", "daily", "billing account", "individual quota reached")
}

func IsPlainText502Error(msg string) bool {
	return containsAny(strings.ToLower(msg), "502 bad gateway", "502: bad gateway", "http 502", "status 502", "code 502)", "code: 502")
}

type Classification struct {
	Retryable bool
	Reason    string
	Delay     time.Duration
}

// classifyTransportStatus reports handled=false only when err carries no
// TransportError, or for OK/Unknown codes below HTTP 400.
func classifyTransportStatus(err error, strict, strictMidStream, assumeMidStream bool) (Classification, bool) {
	te := asTransportError(err)
	if te == nil {
		return Classification{}, false
	}
	status := te.HTTPStatus
	if status >= 400 && status < 500 && status != 408 && status != 429 {
		return Classification{}, true
	}
	code := te.CanonicalCode()
	switch code {
	case CodeCanceled, CodeInvalidArgument, 5, 6, CodePermissionDenied,
		CodeFailedPrecondition, CodeAborted, CodeOutOfRange, CodeUnimplemented, 15, CodeUnauthenticated:
	default:
		if !(strict && code == CodeInternal) && AllowsRateLimitExceededHTTPStatus(status, strict) &&
			hasErrorInfoReason(err, "RATE_LIMIT_EXCEEDED") {
			return Classification{Retryable: true, Reason: ReasonOverloaded}, true
		}
	}
	if code == CodeOK || code == CodeUnknown {
		return Classification{}, status >= 400
	}
	if !strictMidStream && (assumeMidStream || te.MidStream || IsMidStreamError(te.Cause)) {
		switch code {
		case CodeUnavailable, CodeDeadlineExceeded, CodeResourceExhausted, CodeInternal:
			return Classification{Retryable: true, Reason: ReasonStreamInterrupted}, true
		}
	}
	switch code {
	case CodeDeadlineExceeded:
		return Classification{Retryable: true, Reason: ReasonDeadline}, true
	case CodeResourceExhausted:
		return Classification{Retryable: true, Reason: ReasonOverloaded}, true
	case CodeInternal:
		if strict {
			return Classification{}, true
		}
		return Classification{Retryable: true, Reason: ReasonInternal}, true
	case CodeUnavailable:
		return Classification{Retryable: true, Reason: ReasonUnreachable}, true
	}
	return Classification{}, true
}

func applyRetryDelay(err error, c Classification) Classification {
	if d, ok := ExtractRetryDelay(err); ok {
		if d > maxRetryInfoDelay {
			return Classification{}
		}
		if c.Delay < d {
			c.Delay = d
		}
	}
	return c
}

func ClassifyTransportStatus(err error, strict, strictMidStream, assumeMidStream bool) (Classification, bool) {
	c, handled := classifyTransportStatus(err, strict, strictMidStream, assumeMidStream)
	if !handled || !c.Retryable {
		return c, handled
	}
	if assumeMidStream || IsMidStreamError(err) {
		return applyRetryDelay(err, Classification{Retryable: true, Reason: ReasonStreamInterrupted}), true
	}
	return applyRetryDelay(err, c), true
}

func IsContinuationBudgetExhaustedError(err error) bool {
	te := asTransportError(err)
	if te == nil {
		return false
	}
	if code := te.CanonicalCode(); code != CodeInvalidArgument && code != CodeOutOfRange {
		return false
	}
	msg := strings.ToLower(err.Error())
	return strings.Contains(msg, "max_output_tokens") && strings.Contains(msg, "has already been exhausted") ||
		strings.Contains(msg, "the input token count exceeds the maximum number of tokens allowed") ||
		strings.Contains(msg, "more than the max tokens limit allowed")
}

// StreamRetryClassifier mirrors (*Stream).classifyTransportRetryError around a
// transport ClassifyTransportError implementation.
func StreamRetryClassifier(classify func(error) Classification) func(error) (bool, time.Duration) {
	return func(err error) (bool, time.Duration) {
		if err == nil || classify == nil || IsResourceExhaustedError(err) {
			return false, 0
		}
		c := classify(err)
		if !c.Retryable {
			return false, 0
		}
		delay := c.Delay
		if delay < 0 {
			delay = 0
		}
		if d, ok := ExtractRetryDelay(err); ok && d > delay {
			delay = d
		}
		return true, delay
	}
}

// MidStreamRetryDelay is the wait computed by sleepForMidStreamRetry; jitter
// returns a value in [0, n).
func MidStreamRetryDelay(attempt int, base, floor time.Duration, jitter func(n int64) int64) time.Duration {
	var d time.Duration
	if base > 0 {
		shift := attempt - 1
		if shift < 0 {
			shift = 0
		}
		if shift > maxBackoffShift {
			shift = maxBackoffShift
		}
		d = base << uint(shift)
		if d > maxBackoff {
			d = maxBackoff
		}
		if half := d / 2; half > 0 {
			d = half + time.Duration(jitter(int64(half)))
		}
	}
	if floor > d {
		d = floor
	}
	return d
}

type FinishReasonKind uint8

// ccpaWireAdapter.processResponse maps Candidate_FinishReason MAX_TOKENS (2) to
// kind 2, CONTINUATION (18) to kind 1 and any other non-zero value to kind 3.
const (
	FinishNone FinishReasonKind = iota
	FinishContinuation
	FinishMaxTokens
	FinishOther
)

type ContinuationConfig struct {
	InitialMaxOutputTokens    int32
	MaxContinuationAttempts   int
	MaxMidStreamRetries       int
	MidStreamRetryBaseBackoff time.Duration
}

type CandidateInput struct {
	ContinuationToken []byte
	HasContent        bool
	FinishReason      FinishReasonKind
	HasUsage          bool
	PromptTokens      int32
	CachedTokens      int32
	ThoughtsTokens    int32
	CandidatesTokens  int32
}

type UsageSnapshot struct {
	InputTokens                   uint64
	CacheReadTokens               uint64
	PinnedPromptTokenCount        int32
	PinnedCachedContentTokenCount int32
	ThinkingOutputTokens          uint64
	ResponseOutputTokens          uint64
	OutputTokens                  uint64
	TotalTokenCount               int32
	CapturedInitialDetails        bool
	ReuseInitialDetails           bool
}

type CandidateOutcome struct {
	HasUsage             bool
	Usage                UsageSnapshot
	SuppressFinishReason bool
}

type legState struct {
	thinkingTokens, responseTokens                     uint64
	checkpointThinkingTokens, checkpointResponseTokens uint64
	lastFinishReason                                   FinishReasonKind
	hasCheckpoint, sawCandidate                        bool
}

type Orchestrator struct {
	latestContinuationToken                          []byte
	initialInputTokens, initialCacheReadTokens       uint64
	priorLegsThinkingTokens, priorLegsResponseTokens uint64
	leg                                              legState
	lastUsage                                        UsageSnapshot
	maxContinuationAttempts, continuationCount       int
	maxMidStreamRetries, midStreamRetryCount         int
	midStreamRetryBaseBackoff                        time.Duration
	initialMaxOutputTokens                           int32
	lastMidStreamErr                                 error
	hasPriorLeg, hasInitialInputTokens               bool
	hasLastUsage, suppressedMaxTokensReason          bool
	hasUncheckpointedChunks                          bool
	resumingFromMidStreamError                       bool
}

func NewOrchestrator(c ContinuationConfig) *Orchestrator {
	return &Orchestrator{
		maxContinuationAttempts:   c.MaxContinuationAttempts,
		maxMidStreamRetries:       c.MaxMidStreamRetries,
		midStreamRetryBaseBackoff: c.MidStreamRetryBaseBackoff,
		initialMaxOutputTokens:    c.InitialMaxOutputTokens,
	}
}

func nonNegative(v int32) int32 {
	if v < 0 {
		return 0
	}
	return v
}

func (o *Orchestrator) LastUsage() (UsageSnapshot, bool) { return o.lastUsage, o.hasLastUsage }
func (o *Orchestrator) ContinuationToken() []byte        { return o.latestContinuationToken }
func (o *Orchestrator) MidStreamRetryCount() int         { return o.midStreamRetryCount }

// canContinueAfterMaxTokens is the predicate shared by RecordCandidate
// (finish-reason suppression) and evaluateLegEnd (EOF continuation).
func (o *Orchestrator) canContinueAfterMaxTokens(reason FinishReasonKind) bool {
	if !o.leg.hasCheckpoint || o.hasUncheckpointedChunks || len(o.latestContinuationToken) == 0 ||
		o.maxContinuationAttempts <= o.continuationCount || reason < 1 || reason > 2 {
		return false
	}
	used := o.priorLegsThinkingTokens + o.priorLegsResponseTokens + o.leg.thinkingTokens + o.leg.responseTokens
	return o.initialMaxOutputTokens <= 0 || uint64(o.initialMaxOutputTokens) > used
}

func (o *Orchestrator) RecordCandidate(in CandidateInput) CandidateOutcome {
	o.leg.sawCandidate = true
	o.resumingFromMidStreamError = false
	o.lastMidStreamErr = nil
	if in.HasContent && o.leg.lastFinishReason == 0 {
		o.suppressedMaxTokensReason = false
	}
	if len(in.ContinuationToken) > 0 {
		same := bytes.Equal(o.latestContinuationToken, in.ContinuationToken)
		o.latestContinuationToken = append([]byte(nil), in.ContinuationToken...)
		o.hasUncheckpointedChunks = false
		o.leg.hasCheckpoint = true
		if !same {
			o.midStreamRetryCount = 0
		}
	} else if in.HasContent {
		o.hasUncheckpointedChunks = true
		if o.leg.lastFinishReason != 0 && in.FinishReason == 0 {
			o.suppressedMaxTokensReason = false
		}
	}
	var out CandidateOutcome
	if in.HasUsage {
		prompt, cached := nonNegative(in.PromptTokens), nonNegative(in.CachedTokens)
		o.leg.thinkingTokens = uint64(nonNegative(in.ThoughtsTokens))
		o.leg.responseTokens = uint64(nonNegative(in.CandidatesTokens))
		if len(in.ContinuationToken) > 0 || !o.hasUncheckpointedChunks && o.leg.hasCheckpoint {
			o.leg.checkpointThinkingTokens = o.leg.thinkingTokens
			o.leg.checkpointResponseTokens = o.leg.responseTokens
		}
		var s UsageSnapshot
		s.InputTokens, s.CacheReadTokens = uint64(nonNegative(prompt-cached)), uint64(cached)
		switch {
		case !o.hasPriorLeg:
			o.initialInputTokens, o.initialCacheReadTokens = s.InputTokens, s.CacheReadTokens
			o.hasInitialInputTokens = true
			s.CapturedInitialDetails = true
		case o.hasInitialInputTokens:
			s.InputTokens, s.CacheReadTokens = o.initialInputTokens, o.initialCacheReadTokens
			s.ReuseInitialDetails = true
		}
		s.PinnedPromptTokenCount = int32(s.InputTokens + s.CacheReadTokens)
		s.PinnedCachedContentTokenCount = int32(s.CacheReadTokens)
		s.ThinkingOutputTokens = o.priorLegsThinkingTokens + o.leg.thinkingTokens
		s.ResponseOutputTokens = o.priorLegsResponseTokens + o.leg.responseTokens
		s.OutputTokens = s.ThinkingOutputTokens + s.ResponseOutputTokens
		s.TotalTokenCount = int32(s.OutputTokens) + s.PinnedPromptTokenCount
		o.lastUsage, o.hasLastUsage = s, true
		out.HasUsage, out.Usage = true, s
	} else if len(in.ContinuationToken) > 0 {
		o.leg.checkpointThinkingTokens = o.leg.thinkingTokens
		o.leg.checkpointResponseTokens = o.leg.responseTokens
	}
	if in.FinishReason != 0 {
		o.leg.lastFinishReason = in.FinishReason
		o.suppressedMaxTokensReason = false
		if o.canContinueAfterMaxTokens(in.FinishReason) {
			o.suppressedMaxTokensReason = true
			out.SuppressFinishReason = true
		}
	}
	return out
}

func (o *Orchestrator) canResumeOnError(ctx context.Context, err error, classify func(error) (bool, time.Duration)) (bool, time.Duration) {
	if o.hasUncheckpointedChunks || len(o.latestContinuationToken) == 0 {
		return false, 0
	}
	if o.leg.lastFinishReason != 0 && !o.suppressedMaxTokensReason {
		return false, 0
	}
	if o.maxContinuationAttempts <= 0 || o.continuationCount > o.maxContinuationAttempts ||
		o.maxMidStreamRetries <= o.midStreamRetryCount {
		return false, 0
	}
	if ctx.Err() != nil || err == nil || errors.Is(err, io.EOF) || errors.Is(err, context.Canceled) ||
		IsResourceExhaustedError(err) || classify == nil {
		return false, 0
	}
	ok, delay := classify(err)
	if !ok || delay > maxResumeDelay {
		return false, 0
	}
	return true, delay
}

type LegDecision struct {
	Continue               bool
	FromMidStreamError     bool
	EmitSyntheticMaxTokens bool
	Delay                  time.Duration
	Err                    error
}

func (o *Orchestrator) startNextLeg(prior legState, fromError bool, err error) {
	if fromError {
		o.priorLegsThinkingTokens += prior.checkpointThinkingTokens
		o.priorLegsResponseTokens += prior.checkpointResponseTokens
	} else {
		o.priorLegsThinkingTokens += prior.thinkingTokens
		o.priorLegsResponseTokens += prior.responseTokens
	}
	o.continuationCount++
	o.hasPriorLeg = true
	o.resumingFromMidStreamError = fromError
	o.lastMidStreamErr = err
	o.leg = legState{}
}

func (o *Orchestrator) clearSuppression() {
	o.suppressedMaxTokensReason = false
	o.resumingFromMidStreamError = false
	o.lastMidStreamErr = nil
}

// EvaluateLegEnd decides what happens when a leg ends with err (nil or io.EOF
// for a clean end).
func (o *Orchestrator) EvaluateLegEnd(ctx context.Context, err error, classify func(error) (bool, time.Duration)) LegDecision {
	if err == nil || errors.Is(err, io.EOF) {
		if !(o.resumingFromMidStreamError && !o.leg.sawCandidate && !o.suppressedMaxTokensReason) {
			if o.canContinueAfterMaxTokens(o.leg.lastFinishReason) {
				o.startNextLeg(o.leg, false, nil)
				return LegDecision{Continue: true}
			}
			if o.suppressedMaxTokensReason {
				o.clearSuppression()
				return LegDecision{EmitSyntheticMaxTokens: true}
			}
			return LegDecision{}
		}
		err = o.lastMidStreamErr
		if err == nil {
			err = io.ErrUnexpectedEOF
		}
	}
	if (o.continuationCount > 0 || o.resumingFromMidStreamError) && !o.hasUncheckpointedChunks &&
		IsContinuationBudgetExhaustedError(err) {
		o.clearSuppression()
		return LegDecision{EmitSyntheticMaxTokens: true}
	}
	ok, delay := o.canResumeOnError(ctx, err, classify)
	if !ok {
		return LegDecision{Err: err}
	}
	o.midStreamRetryCount++
	o.startNextLeg(o.leg, true, err)
	return LegDecision{Continue: true, FromMidStreamError: true, Delay: delay}
}

// EvaluateDialError handles a failure to open a continuation leg. A retry
// reopens the same leg with the same token; no token counts are carried.
func (o *Orchestrator) EvaluateDialError(ctx context.Context, err error, classify func(error) (bool, time.Duration)) LegDecision {
	if err == nil {
		err = io.ErrUnexpectedEOF
	}
	if IsContinuationBudgetExhaustedError(err) {
		o.clearSuppression()
		return LegDecision{EmitSyntheticMaxTokens: true}
	}
	ok, delay := o.canResumeOnError(ctx, err, classify)
	if !ok {
		return LegDecision{Err: err}
	}
	o.midStreamRetryCount++
	if o.resumingFromMidStreamError {
		o.lastMidStreamErr = err
	}
	return LegDecision{Continue: true, FromMidStreamError: true, Delay: delay}
}
