// Copyright (c) Freelens Authors. All rights reserved.
// Licensed under MIT License. See LICENSE in root directory for more information.

package pow

import (
	"encoding/hex"
	"errors"
	"strconv"
	"testing"
	"time"
)

func solve(t *testing.T, challenge string, difficulty int, body []byte) string {
	t.Helper()
	for i := 0; i < 1<<24; i++ {
		nonce := strconv.Itoa(i)
		if LeadingZeroBits(Digest(challenge, nonce, body)) >= difficulty {
			return nonce
		}
	}
	t.Fatal("no nonce found")
	return ""
}

func newVerifier(t *testing.T, now *time.Time) *Verifier {
	t.Helper()
	v, err := New(8, 10*time.Minute, 3, func() time.Time { return *now })
	if err != nil {
		t.Fatal(err)
	}
	return v
}

func TestAcceptsASolutionOnce(t *testing.T) {
	now := time.Unix(1_800_000_000, 0)
	v := newVerifier(t, &now)
	issued, _ := v.Issue()
	body := []byte(`{"schema":1}`)
	nonce := solve(t, issued.Challenge, issued.Difficulty, body)

	if err := v.Verify(issued.Challenge, nonce, body); err != nil {
		t.Fatalf("valid solution refused: %v", err)
	}
	if err := v.Verify(issued.Challenge, nonce, body); !errors.Is(err, ErrSpent) {
		t.Fatalf("reuse: got %v, want ErrSpent", err)
	}
}

func TestRefusesAnotherBody(t *testing.T) {
	now := time.Unix(1_800_000_000, 0)
	v := newVerifier(t, &now)
	issued, _ := v.Issue()
	nonce := solve(t, issued.Challenge, issued.Difficulty, []byte("a"))
	// A nonce for one body is, with overwhelming likelihood, too weak for another.
	for i := 0; i < 64; i++ {
		other := []byte("b" + strconv.Itoa(i))
		if LeadingZeroBits(Digest(issued.Challenge, nonce, other)) < issued.Difficulty {
			if err := v.Verify(issued.Challenge, nonce, other); !errors.Is(err, ErrTooWeak) {
				t.Fatalf("got %v, want ErrTooWeak", err)
			}
			return
		}
	}
	t.Fatal("every other body happened to meet the difficulty")
}

func TestRefusesExpiredAndForged(t *testing.T) {
	now := time.Unix(1_800_000_000, 0)
	v := newVerifier(t, &now)
	issued, _ := v.Issue()
	body := []byte("x")
	nonce := solve(t, issued.Challenge, issued.Difficulty, body)

	forged := issued.Challenge[:len(issued.Challenge)-2] + "AA"
	if err := v.Verify(forged, nonce, body); !errors.Is(err, ErrMalformed) {
		t.Fatalf("forged: got %v", err)
	}
	other, _ := New(8, 10*time.Minute, 3, func() time.Time { return now })
	if err := other.Verify(issued.Challenge, nonce, body); !errors.Is(err, ErrMalformed) {
		t.Fatalf("another key: got %v", err)
	}
	now = now.Add(11 * time.Minute)
	if err := v.Verify(issued.Challenge, nonce, body); !errors.Is(err, ErrExpired) {
		t.Fatalf("expired: got %v", err)
	}
	if err := v.Verify("nodot", "1", body); !errors.Is(err, ErrMalformed) {
		t.Fatalf("no dot: got %v", err)
	}
}

func TestSpentSetIsBounded(t *testing.T) {
	now := time.Unix(1_800_000_000, 0)
	v := newVerifier(t, &now)
	body := []byte("x")
	for i := 0; i < 3; i++ {
		issued, _ := v.Issue()
		if err := v.Verify(issued.Challenge, solve(t, issued.Challenge, 8, body), body); err != nil {
			t.Fatal(err)
		}
	}
	issued, _ := v.Issue()
	nonce := solve(t, issued.Challenge, 8, body)
	if err := v.Verify(issued.Challenge, nonce, body); !errors.Is(err, ErrBusy) {
		t.Fatalf("full: got %v, want ErrBusy", err)
	}
	// The spent ones expire before the new one is issued again later.
	now = now.Add(11 * time.Minute)
	issued, _ = v.Issue()
	if err := v.Verify(issued.Challenge, solve(t, issued.Challenge, 8, body), body); err != nil {
		t.Fatalf("after expiry: %v", err)
	}
}

// The app solves the same puzzle in TypeScript; this vector is shared with its test.
func TestDigestVector(t *testing.T) {
	sum := Digest("abc.def", "42", []byte(`{"schema":1}`))
	const want = "b5220ff2e4c18845f56298f6bb86c291dd75ee4904017421270c3a6080bddee1"
	if got := hex.EncodeToString(sum[:]); got != want {
		t.Fatalf("digest = %s, want %s", got, want)
	}
}
