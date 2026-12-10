// Copyright (c) Freelens Authors. All rights reserved.
// Licensed under MIT License. See LICENSE in root directory for more information.

package limit

import (
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestRulesAndWindows(t *testing.T) {
	now := time.Unix(0, 0)
	l := New(10, func() time.Time { return now }, Rule{Max: 2, Window: time.Hour}, Rule{Max: 3, Window: 24 * time.Hour})

	for i := 0; i < 2; i++ {
		if ok, _ := l.Allow("a"); !ok {
			t.Fatalf("event %d refused", i)
		}
	}
	ok, wait := l.Allow("a")
	if ok || wait != time.Hour {
		t.Fatalf("third in the hour: ok=%v wait=%v", ok, wait)
	}
	if ok, _ := l.Allow("b"); !ok {
		t.Fatal("another key shares the limit")
	}
	now = now.Add(time.Hour)
	if ok, _ := l.Allow("a"); !ok {
		t.Fatal("a new hour should allow one more")
	}
	ok, wait = l.Allow("a")
	if ok || wait != 23*time.Hour {
		t.Fatalf("the day's limit: ok=%v wait=%v", ok, wait)
	}
}

func TestTableIsBounded(t *testing.T) {
	now := time.Unix(0, 0)
	l := New(2, func() time.Time { return now }, Rule{Max: 1, Window: time.Hour})
	l.Allow("a")
	l.Allow("b")
	l.Allow("c")
	if l.Len() != 2 {
		t.Fatalf("len = %d", l.Len())
	}
	// "a" was forgotten, so it starts afresh; "c" is remembered.
	if ok, _ := l.Allow("a"); !ok {
		t.Fatal("forgotten key should start afresh")
	}
	if ok, _ := l.Allow("c"); ok {
		t.Fatal("remembered key should be limited")
	}
}

func TestClientKeys(t *testing.T) {
	keys, _ := NewClientKeys(true)
	r := httptest.NewRequest("POST", "/", nil)
	r.RemoteAddr = "10.0.0.1:1234"
	r.Header.Set("CF-Connecting-IP", "203.0.113.9")
	viaCloudflare := keys.Key(r)
	if strings.Contains(viaCloudflare, "203") || len(viaCloudflare) != 24 {
		t.Fatalf("key %q", viaCloudflare)
	}
	r.Header.Set("CF-Connecting-IP", "not an ip")
	r.Header.Set("X-Real-IP", "203.0.113.9")
	if keys.Key(r) != viaCloudflare {
		t.Fatal("the same client through X-Real-IP should get the same key")
	}

	direct, _ := NewClientKeys(false)
	r.Header.Set("CF-Connecting-IP", "198.51.100.1")
	other := httptest.NewRequest("POST", "/", nil)
	other.RemoteAddr = "10.0.0.1:999"
	if direct.Key(r) != direct.Key(other) {
		t.Fatal("without trusting proxies the headers must be ignored")
	}
}
