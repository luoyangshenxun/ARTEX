package authtransport

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"strings"
	"sync"
)

// Input contains fixture-level wire data, not an OpenAI/Claude conversion layer.
// Raw JSON preserves tool signatures; official codec equivalence is not asserted.
type Input struct {
	RequestID string
	Model     string
	Request   json.RawMessage
}

type UpstreamTransport struct{ auth *AuthProvider }

func NewUpstreamTransport(auth *AuthProvider) *UpstreamTransport {
	return &UpstreamTransport{auth: auth}
}

type HTTPError struct {
	Status int
	Code   string
}

func (e *HTTPError) Error() string {
	return fmt.Sprintf("upstream status %d (%s)", e.Status, e.Code)
}

func (t *UpstreamTransport) Generate(parent context.Context, ref string, input Input) (*Stream, error) {
	account, ok := t.auth.accounts[ref]
	if !ok {
		return nil, errors.New("unknown account")
	}
	if input.RequestID == "" || input.Model == "" || !json.Valid(input.Request) {
		return nil, errors.New("request id, model and JSON request are required")
	}
	ctx, cancel := context.WithCancel(parent)
	body, err := json.Marshal(struct {
		Project   string          `json:"project"`
		RequestID string          `json:"requestId"`
		Model     string          `json:"model"`
		Request   json.RawMessage `json:"request"`
	}{account.Project, input.RequestID, input.Model, input.Request})
	if err != nil {
		cancel()
		return nil, err
	}
	rejected := ""
	for attempt := 0; attempt < 2; attempt++ {
		credential, err := t.auth.access(ctx, ref, rejected)
		if err != nil {
			cancel()
			return nil, err
		}
		req, err := http.NewRequestWithContext(ctx, http.MethodPost,
			strings.TrimRight(account.BaseURL, "/")+"/v1internal:streamGenerateContent?alt=sse",
			bytes.NewReader(body))
		if err != nil {
			cancel()
			return nil, err
		}
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Accept", "text/event-stream")
		req.Header.Set("User-Agent", "artex-auth-transport-poc/1")
		req.Header.Set("Authorization", "Bearer "+credential.AccessToken)
		res, err := account.Client.Do(req)
		if err != nil {
			cancel()
			return nil, err
		}
		if res.StatusCode == http.StatusUnauthorized && attempt == 0 {
			// Retry only an explicit pre-stream 401, once, with identical body/ID.
			// No retry follows a partial SSE response or any transport uncertainty.
			_, _ = io.CopyN(io.Discard, res.Body, 4096)
			res.Body.Close()
			rejected = credential.AccessToken
			continue
		}
		if res.StatusCode != http.StatusOK {
			status := res.StatusCode
			errorBody, _ := io.ReadAll(io.LimitReader(res.Body, 4096))
			res.Body.Close()
			cancel()
			var response struct {
				Error struct {
					Status string `json:"status"`
				} `json:"error"`
			}
			_ = json.Unmarshal(errorBody, &response)
			code := response.Error.Status
			// Error classification is bounded to known values; no raw remote body.
			switch code {
			case "TOS_VIOLATION", "PERMISSION_DENIED", "RESOURCE_EXHAUSTED", "UNAUTHENTICATED":
			default:
				code = "UPSTREAM_ERROR"
			}
			return nil, &HTTPError{Status: status, Code: code}
		}
		mediaType, _, err := mime.ParseMediaType(res.Header.Get("Content-Type"))
		if err != nil || mediaType != "text/event-stream" {
			res.Body.Close()
			cancel()
			return nil, errors.New("upstream did not return SSE")
		}
		scanner := bufio.NewScanner(res.Body)
		scanner.Buffer(make([]byte, 4096), 256<<10)
		return &Stream{scanner: scanner, body: res.Body, ctx: ctx, cancel: cancel}, nil
	}
	cancel()
	return nil, errors.New("retry exhausted")
}

type Event struct {
	Type string
	ID   string
	Data []byte
}

// Stream is pull-based; Next and Close must be called by its owner. There is no
// unbounded channel buffering. Each event is bounded independently of TCP chunks.
type Stream struct {
	scanner  *bufio.Scanner
	body     io.ReadCloser
	ctx      context.Context
	cancel   context.CancelFunc
	once     sync.Once
	terminal error
}

func (s *Stream) Close() error {
	var err error
	s.once.Do(func() {
		s.cancel()
		err = s.body.Close()
	})
	return err
}

func (s *Stream) Next() (Event, error) {
	if s.terminal != nil {
		return Event{}, s.terminal
	}
	var event Event
	var data []string
	size := 0
	for s.scanner.Scan() {
		line := s.scanner.Text()
		if line == "" {
			if len(data) == 0 {
				event = Event{}
				continue
			}
			event.Data = []byte(strings.Join(data, "\n"))
			if string(event.Data) == "[DONE]" {
				s.terminal = io.EOF
				s.Close()
				return Event{}, io.EOF
			}
			return event, nil
		}
		if strings.HasPrefix(line, ":") {
			continue
		}
		size += len(line)
		if size > 1<<20 {
			s.terminal = errors.New("SSE event exceeds fixture limit")
			s.Close()
			return Event{}, s.terminal
		}
		field, value, _ := strings.Cut(line, ":")
		value = strings.TrimPrefix(value, " ")
		switch field {
		case "data":
			data = append(data, value)
		case "event":
			event.Type = value
		case "id":
			event.ID = value
		}
	}
	err := s.scanner.Err()
	contextError := s.ctx.Err()
	s.Close()
	if contextError != nil {
		s.terminal = contextError
	} else if err != nil {
		s.terminal = err
	} else if size != 0 || len(data) != 0 {
		s.terminal = io.ErrUnexpectedEOF
	} else {
		s.terminal = io.EOF
	}
	return Event{}, s.terminal
}
