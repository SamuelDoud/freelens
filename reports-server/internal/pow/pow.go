// Copyright (c) Freelens Authors. All rights reserved.
// Licensed under MIT License. See LICENSE in root directory for more information.

// Package pow issues and checks the proof-of-work that a report carries: a client asks for a
// challenge, then finds a nonce for which
//
//	sha256(challenge ":" nonce ":" hex(sha256(body)))
//
// starts with the challenge's number of zero bits. The work is bound to the body, and each
// challenge is accepted once. Challenges are signed rather than stored, so issuing one costs the
// server nothing to keep.
package pow

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"math/bits"
	"strings"
	"sync"
	"time"
)

var (
	ErrMalformed = errors.New("malformed challenge")
	ErrExpired   = errors.New("challenge expired")
	ErrSpent     = errors.New("challenge already used")
	ErrTooWeak   = errors.New("proof of work does not meet the difficulty")
	ErrBusy      = errors.New("too many open challenges")
)

const (
	randomBytes = 16
	payloadSize = 8 + 1 + randomBytes
	sigSize     = 16
	// MaxNonceLength bounds what a client may send as its nonce.
	MaxNonceLength = 32
)

// Issued is what a client receives.
type Issued struct {
	Challenge  string    `json:"challenge"`
	Difficulty int       `json:"difficulty"`
	ExpiresAt  time.Time `json:"expiresAt"`
}

// Verifier issues challenges and checks their solutions.
type Verifier struct {
	key        []byte
	difficulty int
	ttl        time.Duration
	maxSpent   int
	now        func() time.Time

	mu    sync.Mutex
	spent map[string]time.Time
}

// New makes a Verifier with a random key: a restart invalidates only the challenges still open.
func New(difficulty int, ttl time.Duration, maxSpent int, now func() time.Time) (*Verifier, error) {
	key := make([]byte, 32)
	if _, err := rand.Read(key); err != nil {
		return nil, err
	}
	return &Verifier{key: key, difficulty: difficulty, ttl: ttl, maxSpent: maxSpent, now: now, spent: map[string]time.Time{}}, nil
}

func (v *Verifier) sign(payload []byte) []byte {
	mac := hmac.New(sha256.New, v.key)
	mac.Write(payload)
	return mac.Sum(nil)[:sigSize]
}

// Issue makes a new challenge.
func (v *Verifier) Issue() (Issued, error) {
	payload := make([]byte, payloadSize)
	expires := v.now().Add(v.ttl).Truncate(time.Second)
	binary.BigEndian.PutUint64(payload, uint64(expires.Unix()))
	payload[8] = byte(v.difficulty)
	if _, err := rand.Read(payload[9:]); err != nil {
		return Issued{}, err
	}
	enc := base64.RawURLEncoding
	challenge := enc.EncodeToString(payload) + "." + enc.EncodeToString(v.sign(payload))
	return Issued{Challenge: challenge, Difficulty: v.difficulty, ExpiresAt: expires.UTC()}, nil
}

// Verify checks a solution for the body and spends the challenge.
func (v *Verifier) Verify(challenge, nonce string, body []byte) error {
	encodedPayload, encodedSig, ok := strings.Cut(challenge, ".")
	if !ok || nonce == "" || len(nonce) > MaxNonceLength {
		return ErrMalformed
	}
	enc := base64.RawURLEncoding
	payload, err := enc.DecodeString(encodedPayload)
	if err != nil || len(payload) != payloadSize {
		return ErrMalformed
	}
	sig, err := enc.DecodeString(encodedSig)
	if err != nil || !hmac.Equal(sig, v.sign(payload)) {
		return ErrMalformed
	}
	expires := time.Unix(int64(binary.BigEndian.Uint64(payload)), 0)
	now := v.now()
	if !now.Before(expires) {
		return ErrExpired
	}
	if LeadingZeroBits(Digest(challenge, nonce, body)) < int(payload[8]) {
		return ErrTooWeak
	}

	v.mu.Lock()
	defer v.mu.Unlock()
	if _, used := v.spent[challenge]; used {
		return ErrSpent
	}
	if len(v.spent) >= v.maxSpent {
		for c, exp := range v.spent {
			if !now.Before(exp) {
				delete(v.spent, c)
			}
		}
		if len(v.spent) >= v.maxSpent {
			return ErrBusy
		}
	}
	v.spent[challenge] = expires
	return nil
}

// Digest is the hash a solution is judged by.
func Digest(challenge, nonce string, body []byte) [32]byte {
	bodyHash := sha256.Sum256(body)
	return sha256.Sum256([]byte(challenge + ":" + nonce + ":" + hex.EncodeToString(bodyHash[:])))
}

// LeadingZeroBits counts the zero bits at the start of a hash.
func LeadingZeroBits(sum [32]byte) int {
	n := 0
	for _, b := range sum {
		if b != 0 {
			return n + bits.LeadingZeros8(b)
		}
		n += 8
	}
	return n
}
