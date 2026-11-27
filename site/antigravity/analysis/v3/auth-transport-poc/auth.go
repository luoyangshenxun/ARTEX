// Package authtransport is a loopback-only architecture experiment.
// It does not load or execute Antigravity code and is not a production client.
package authtransport

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"
)

var (
	ErrLoginRequired = errors.New("authorization requires login")
	ErrStoreConflict = errors.New("credential revision changed")
)

// Credential belongs to exactly one account. Store must atomically compare the
// previous revision and save the next revision, including any rotated refresh token.
type Credential struct {
	AccessToken  string
	RefreshToken string
	Expiry       time.Time
	Revision     uint64
}

type Store interface {
	Load(context.Context, string) (Credential, error)
	CompareAndSwap(context.Context, string, uint64, Credential) error
}

// Each account's Client is created with its own fixed proxy/TLS route. The same
// client is passed to the upstream transport; environment variables never change.
type Account struct {
	TokenURL string
	ClientID string
	BaseURL  string
	Project  string
	Client   *http.Client
}

type AuthProvider struct {
	store    Store
	accounts map[string]Account
	gates    sync.Map
}

func NewAuthProvider(store Store, accounts map[string]Account) (*AuthProvider, error) {
	if store == nil || len(accounts) == 0 {
		return nil, errors.New("store and accounts are required")
	}
	cloned := make(map[string]Account, len(accounts))
	for ref, account := range accounts {
		if ref == "" || account.Client == nil || account.Project == "" || account.ClientID == "" {
			return nil, errors.New("incomplete fixture account")
		}
		if err := checkLoopbackURL(account.TokenURL); err != nil {
			return nil, err
		}
		if err := checkLoopbackURL(account.BaseURL); err != nil {
			return nil, err
		}
		client := *account.Client
		// Do not follow a token or generation redirect, even to another loopback
		// origin. This also keeps credentials out of unintended redirect targets.
		client.CheckRedirect = func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		}
		account.Client = &client
		cloned[ref] = account
	}
	return &AuthProvider{store: store, accounts: cloned}, nil
}

func checkLoopbackURL(raw string) error {
	u, err := url.Parse(raw)
	if err != nil || u.User != nil || u.RawQuery != "" || u.Fragment != "" ||
		(u.Scheme != "http" && u.Scheme != "https") {
		return errors.New("fixture URL must be a loopback HTTP URL without userinfo or query")
	}
	// Literal IPs avoid DNS resolution changes; localhost is deliberately excluded.
	ip := net.ParseIP(u.Hostname())
	if ip == nil || !ip.IsLoopback() || u.Port() == "" {
		return errors.New("fixture URL must use a literal loopback IP and explicit port")
	}
	return nil
}

// access serializes successful refreshes per account in this provider instance.
// rejected is the access token from a 401 response: if another caller has already
// replaced that token, use its replacement rather than refreshing again.
func (p *AuthProvider) access(ctx context.Context, ref, rejected string) (Credential, error) {
	account, ok := p.accounts[ref]
	if !ok {
		return Credential{}, errors.New("unknown account")
	}
	newGate := make(chan struct{}, 1)
	existing, _ := p.gates.LoadOrStore(ref, newGate)
	gate := existing.(chan struct{})
	select {
	case gate <- struct{}{}:
		defer func() { <-gate }()
	case <-ctx.Done():
		return Credential{}, ctx.Err()
	}
	if err := ctx.Err(); err != nil {
		return Credential{}, err
	}
	current, err := p.store.Load(ctx, ref)
	if err != nil {
		return Credential{}, err
	}
	fresh := current.AccessToken != "" && time.Until(current.Expiry) > 10*time.Second
	if fresh && (rejected == "" || current.AccessToken != rejected) {
		return current, nil
	}
	if current.RefreshToken == "" {
		return Credential{}, ErrLoginRequired
	}
	form := url.Values{
		"grant_type":    {"refresh_token"},
		"refresh_token": {current.RefreshToken},
		"client_id":     {account.ClientID},
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, account.TokenURL, strings.NewReader(form.Encode()))
	if err != nil {
		return Credential{}, err
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	res, err := account.Client.Do(req)
	if err != nil {
		return Credential{}, err
	}
	defer res.Body.Close()
	body, err := io.ReadAll(io.LimitReader(res.Body, 1<<20+1))
	if err != nil {
		return Credential{}, err
	}
	if len(body) > 1<<20 {
		return Credential{}, errors.New("token response exceeds fixture limit")
	}
	var response struct {
		AccessToken  string `json:"access_token"`
		RefreshToken string `json:"refresh_token"`
		TokenType    string `json:"token_type"`
		ExpiresIn    int64  `json:"expires_in"`
		Error        string `json:"error"`
	}
	if err := json.Unmarshal(body, &response); err != nil {
		return Credential{}, errors.New("invalid token response JSON")
	}
	if res.StatusCode != http.StatusOK {
		if response.Error == "invalid_grant" {
			return Credential{}, ErrLoginRequired
		}
		// Never include token response bodies or embedded credentials in errors.
		return Credential{}, fmt.Errorf("token endpoint status %d", res.StatusCode)
	}
	if response.AccessToken == "" || !strings.EqualFold(response.TokenType, "Bearer") ||
		response.ExpiresIn <= 10 || response.ExpiresIn > 86400 {
		return Credential{}, errors.New("invalid token response fields")
	}
	next := Credential{
		AccessToken: response.AccessToken, RefreshToken: current.RefreshToken,
		Expiry: time.Now().Add(time.Duration(response.ExpiresIn) * time.Second), Revision: current.Revision + 1,
	}
	if response.RefreshToken != "" {
		next.RefreshToken = response.RefreshToken
	}
	// Persistence failure is surfaced; do not dispatch using an uncommitted
	// rotation. Recovery after a successful remote rotation is outside this PoC.
	if err := p.store.CompareAndSwap(ctx, ref, current.Revision, next); err != nil {
		return Credential{}, err
	}
	return next, nil
}
