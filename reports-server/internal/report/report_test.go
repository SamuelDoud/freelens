// Copyright (c) Freelens Authors. All rights reserved.
// Licensed under MIT License. See LICENSE in root directory for more information.

package report

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"
)

const crashReport = `{
  "schema": 1, "kind": "crash", "source": "app", "description": "", "email": "someone@example.org",
  "app": {"version": "2.11.0", "electron": "41.2.0", "os": "linux", "arch": "x64"},
  "features": {"rowsService": true, "extensions": ["a@1.0.0"]},
  "crash": {"process": "cluster-frame", "reason": "unknown", "exitCode": null, "at": "2026-12-10T14:03:12Z", "count": 1},
  "logs": {"main": ["one", "two"]},
  "redaction": {"secrets": 1, "identifiers": 2, "truncatedLines": 0},
  "unknown": "dropped"
}`

func TestParsesAReport(t *testing.T) {
	r, err := Parse([]byte(crashReport))
	if err != nil {
		t.Fatal(err)
	}
	if r.Crash.Process != "cluster-frame" || len(r.Logs.Main) != 2 || r.Email != "someone@example.org" {
		t.Fatalf("parsed %+v", r)
	}
	out, _ := json.Marshal(r)
	if strings.Contains(string(out), "unknown\":\"dropped") {
		t.Fatal("unknown fields must be dropped")
	}
	if r.Summary() != "cluster-frame crash (unknown)" {
		t.Fatalf("summary %q", r.Summary())
	}
}

func TestRefusesWhatIsWrong(t *testing.T) {
	cases := map[string]string{
		"not json":         `{`,
		"two values":       `{"schema":1,"kind":"bug","description":"x","app":{}} {}`,
		"schema":           `{"schema":2,"kind":"bug","description":"x"}`,
		"kind":             `{"schema":1,"kind":"other","description":"x"}`,
		"bug without text": `{"schema":1,"kind":"bug","description":"  "}`,
		"crash without":    `{"schema":1,"kind":"crash"}`,
		"email":            `{"schema":1,"kind":"bug","description":"x","email":"nope"}`,
		"long description": `{"schema":1,"kind":"bug","description":"` + strings.Repeat("x", MaxDescription+1) + `"}`,
		"long log line":    `{"schema":1,"kind":"bug","description":"x","logs":{"main":["` + strings.Repeat("x", MaxLogLine+1) + `"]}}`,
		"features array":   `{"schema":1,"kind":"bug","description":"x","features":[1]}`,
		"wrong type":       `{"schema":1,"kind":"bug","description":5}`,
		"source":           `{"schema":1,"kind":"bug","description":"x","source":"bot"}`,
	}
	for name, body := range cases {
		_, err := Parse([]byte(body))
		var validation *ValidationError
		if !errors.As(err, &validation) {
			t.Errorf("%s: got %v, want a ValidationError", name, err)
		}
	}
}

func TestTooManyLogLines(t *testing.T) {
	lines := make([]string, MaxLogLines+1)
	for i := range lines {
		lines[i] = "x"
	}
	encoded, _ := json.Marshal(lines)
	if _, err := Parse([]byte(`{"schema":1,"kind":"bug","description":"x","logs":{"frame":` + string(encoded) + `}}`)); err == nil {
		t.Fatal("too many lines accepted")
	}
}
