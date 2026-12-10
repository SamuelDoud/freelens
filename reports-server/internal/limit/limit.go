// Copyright (c) Freelens Authors. All rights reserved.
// Licensed under MIT License. See LICENSE in root directory for more information.

// Package limit counts requests per client and in total within fixed time windows. The table of
// clients is bounded: when it is full, the client seen least recently is forgotten.
package limit

import (
	"container/list"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"net"
	"net/http"
	"strings"
	"sync"
	"time"
)

// Rule allows Max events per Window.
type Rule struct {
	Max    int
	Window time.Duration
}

type counter struct {
	start time.Time
	count int
}

type entry struct {
	key      string
	counters []counter
}

// Limiter applies a set of rules to each key.
type Limiter struct {
	rules   []Rule
	maxKeys int
	now     func() time.Time

	mu    sync.Mutex
	order *list.List
	keys  map[string]*list.Element
}

func New(maxKeys int, now func() time.Time, rules ...Rule) *Limiter {
	return &Limiter{rules: rules, maxKeys: maxKeys, now: now, order: list.New(), keys: map[string]*list.Element{}}
}

// Allow counts an event for the key, unless a rule is exhausted: then it returns how long until
// that rule's window ends.
func (l *Limiter) Allow(key string) (bool, time.Duration) {
	l.mu.Lock()
	defer l.mu.Unlock()
	now := l.now()

	element, ok := l.keys[key]
	if ok {
		l.order.MoveToFront(element)
	} else {
		if l.order.Len() >= l.maxKeys {
			oldest := l.order.Back()
			l.order.Remove(oldest)
			delete(l.keys, oldest.Value.(*entry).key)
		}
		element = l.order.PushFront(&entry{key: key, counters: make([]counter, len(l.rules))})
		l.keys[key] = element
	}
	e := element.Value.(*entry)

	for i, rule := range l.rules {
		c := &e.counters[i]
		if now.Sub(c.start) >= rule.Window {
			c.start, c.count = now, 0
		}
		if c.count >= rule.Max {
			return false, c.start.Add(rule.Window).Sub(now)
		}
	}
	for i := range l.rules {
		e.counters[i].count++
	}
	return true, 0
}

// Len is the number of keys remembered.
func (l *Limiter) Len() int {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.order.Len()
}

// ClientKeys turns a client's address into a key that does not keep the address itself.
type ClientKeys struct {
	salt       []byte
	trustProxy bool
}

func NewClientKeys(trustProxy bool) (*ClientKeys, error) {
	salt := make([]byte, 16)
	if _, err := rand.Read(salt); err != nil {
		return nil, err
	}
	return &ClientKeys{salt: salt, trustProxy: trustProxy}, nil
}

// Key is a salted hash of the client's address. Behind Cloudflare and ingress-nginx the address
// comes from their headers; a client that reaches the ingress directly can set them itself, which
// is why the total limits do not depend on this key.
func (k *ClientKeys) Key(r *http.Request) string {
	address := ""
	if k.trustProxy {
		for _, header := range []string{"CF-Connecting-IP", "X-Real-IP"} {
			if ip := net.ParseIP(strings.TrimSpace(r.Header.Get(header))); ip != nil {
				address = ip.String()
				break
			}
		}
	}
	if address == "" {
		host, _, err := net.SplitHostPort(r.RemoteAddr)
		if err != nil {
			host = r.RemoteAddr
		}
		address = host
	}
	sum := sha256.Sum256(append(append([]byte{}, k.salt...), address...))
	return hex.EncodeToString(sum[:12])
}
